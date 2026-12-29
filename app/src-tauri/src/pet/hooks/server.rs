//! Private one-request-per-connection IPC. All settings, request correlation,
//! hub transitions and one-shot ownership are serialized by the same mutex.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use tempfile::NamedTempFile;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{Notify, Semaphore, oneshot};
use tokio::time::timeout;

use super::super::{
    Data, PetState, lock,
    tasks::{
        ActiveTask, Channel, InlineDecisionMode, JumpTarget, PendingApproval, TaskKey, TaskPhase,
    },
};
#[cfg(windows)]
use super::windows::Listener;
use super::{
    Event, HookClient, Reply, Request, classify::Action, host, install, random_id, relay::Metadata,
};

pub(super) const TOKEN: &str = "pet-hook.token";
#[cfg(unix)]
pub(super) const SOCKET: &str = "pet-hook.sock";
pub(super) const MAX_FRAME: usize = 64 * 1024;
const DEADLINE: Duration = Duration::from_secs(50);
const POLL: Duration = Duration::from_millis(150);
const FALLBACK: Reply = Reply::FallbackToTerminal;

#[cfg(unix)]
pub(super) fn same_user(socket: &impl std::os::fd::AsRawFd) -> bool {
    // SAFETY: read peer credentials from a live descriptor into initialized
    // locals; reject on any error or unexpected credential length.
    unsafe {
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            let mut cred: libc::ucred = std::mem::zeroed();
            let mut size = size_of_val(&cred) as libc::socklen_t;
            libc::getsockopt(
                socket.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                std::ptr::from_mut(&mut cred).cast(),
                &mut size,
            ) == 0
                && size as usize == size_of_val(&cred)
                && cred.uid == libc::geteuid()
        }
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        {
            let (mut uid, mut gid) = (0, 0);
            libc::getpeereid(socket.as_raw_fd(), &mut uid, &mut gid) == 0 && uid == libc::geteuid()
        }
    }
}

#[cfg(unix)]
struct Listener(tokio::net::UnixListener);

#[cfg(unix)]
impl Listener {
    fn bind(dir: &Path) -> io::Result<Self> {
        use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
        let path = dir.join(SOCKET);
        install::check_path(&path)?;
        if let Ok(m) = fs::symlink_metadata(&path) {
            // SAFETY: geteuid has no arguments.
            if !m.file_type().is_socket() || m.uid() != unsafe { libc::geteuid() } {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            match std::os::unix::net::UnixStream::connect(&path) {
                Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => fs::remove_file(&path)?,
                _ => return Err(io::ErrorKind::AddrInUse.into()),
            }
        }
        let listener = tokio::net::UnixListener::bind(&path)?;
        if let Err(e) = fs::set_permissions(&path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(path);
            return Err(e);
        }
        Ok(Self(listener))
    }

    async fn accept(&mut self) -> io::Result<tokio::net::UnixStream> {
        loop {
            let (stream, _) = self.0.accept().await?;
            if same_user(&stream) {
                return Ok(stream);
            }
        }
    }
}

struct Files {
    dir: PathBuf,
    token: Arc<str>,
    #[cfg(unix)]
    socket_inode: u64,
}

impl Drop for Files {
    fn drop(&mut self) {
        // Never follow a replacement symlink or unlink an unrelated socket.
        #[cfg(unix)]
        {
            use std::os::unix::fs::{FileTypeExt, MetadataExt};
            let path = self.dir.join(SOCKET);
            if install::check_path(&path).is_ok()
                && fs::symlink_metadata(&path)
                    .is_ok_and(|m| m.file_type().is_socket() && m.ino() == self.socket_inode)
            {
                let _ = fs::remove_file(path);
            }
        }
        let path = self.dir.join(TOKEN);
        if install::check_path(&path).is_ok()
            && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() == 64)
            && fs::read_to_string(&path).is_ok_and(|s| s == self.token.as_ref())
        {
            let _ = fs::remove_file(path);
        }
    }
}

struct Service {
    files: Files,
    accept: tokio::task::JoinHandle<()>,
}

impl Drop for Service {
    fn drop(&mut self) {
        self.accept.abort();
    }
}

#[derive(Clone)]
struct Endpoint {
    data: Weak<Mutex<Data>>,
    wake: Arc<Notify>,
    token: Arc<str>,
}

impl Service {
    fn bind(state: &PetState) -> io::Result<Self> {
        let dir = &state.dir;
        let path = dir.join(TOKEN);
        install::check_path(&path)?;
        fs::create_dir_all(dir)?;
        install::check_path(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let m = fs::metadata(dir)?;
            // SAFETY: geteuid takes no arguments.
            if m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o022 != 0 {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
        }
        if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let token: Arc<str> = random_id()?.into();
        let mut temp = NamedTempFile::new_in(dir)?;
        #[cfg(windows)]
        super::windows::protect(temp.path())?;
        temp.write_all(token.as_bytes())?;
        temp.as_file().sync_all()?;
        let mut listener = Listener::bind(dir)?;
        let files = Files {
            dir: dir.clone(),
            token: token.clone(),
            #[cfg(unix)]
            socket_inode: std::os::unix::fs::MetadataExt::ino(&fs::symlink_metadata(
                dir.join(SOCKET),
            )?),
        };
        temp.persist(&path)?;
        let endpoint = Endpoint {
            data: Arc::downgrade(&state.data),
            wake: state.wake.clone(),
            token,
        };
        let accept = tokio::spawn(async move {
            let permits = Arc::new(Semaphore::new(64));
            while let Ok(stream) = listener.accept().await {
                let Ok(permit) = permits.clone().try_acquire_owned() else {
                    continue;
                };
                let endpoint = endpoint.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let _ = endpoint.serve(stream).await;
                });
            }
        });
        Ok(Self { files, accept })
    }
}

fn authenticated(actual: &[u8], expected: &[u8]) -> bool {
    if actual.len() != 64 || expected.len() != 64 {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in actual.iter().zip(expected) {
        diff |= std::hint::black_box(a ^ b);
    }
    std::hint::black_box(diff) == 0
}

async fn read_event(stream: &mut (impl AsyncRead + Unpin), token: &str) -> Option<Metadata> {
    const PREFIX: &[u8] = b"{\"token\":\"";
    let mut bytes = vec![0u8; PREFIX.len() + 64 + 2];
    stream.read_exact(&mut bytes).await.ok()?;
    if !bytes.starts_with(PREFIX)
        || !bytes.ends_with(b"\",")
        || !authenticated(&bytes[PREFIX.len()..PREFIX.len() + 64], token.as_bytes())
    {
        return None;
    }
    let limit = MAX_FRAME - bytes.len();
    BufReader::new(stream.take(limit as u64))
        .read_until(b'\n', &mut bytes)
        .await
        .ok()?;
    if !bytes.ends_with(b"\n") {
        return None;
    }
    let req: Request = serde_json::from_slice(&bytes).ok()?;
    req.event.valid().then_some(req.event)
}

struct Waiting {
    key: TaskKey,
    id: String,
    deadline: Instant,
    answer: oneshot::Receiver<Reply>,
}

struct Sender {
    id: String,
    deadline: Instant,
    tx: oneshot::Sender<Reply>,
}

#[derive(Default)]
pub(in crate::pet) struct Runtime {
    service: Option<Service>,
    pending: HashMap<TaskKey, Sender>,
    pub(in crate::pet) connected: HashSet<HookClient>,
    #[cfg(test)]
    front: bool,
}

impl Endpoint {
    async fn serve(&self, mut stream: impl AsyncRead + AsyncWrite + Unpin) -> io::Result<()> {
        let Ok(Some(event)) =
            timeout(Duration::from_secs(1), read_event(&mut stream, &self.token)).await
        else {
            return Ok(());
        };
        let waiting = {
            let Some(shared) = self.data.upgrade() else {
                return Ok(());
            };
            let mut data = lock(&shared);
            // Reject a connection accepted by a previous off/on generation.
            if !data
                .hooks
                .service
                .as_ref()
                .is_some_and(|s| Arc::ptr_eq(&self.token, &s.files.token))
            {
                return Ok(());
            }
            data.hook_event(event)
        };
        self.wake.notify_one();
        let reply = if let Some(wait) = waiting {
            self.wait(wait, &mut stream).await
        } else {
            FALLBACK
        };
        let mut bytes = serde_json::to_vec(&reply)?;
        bytes.push(b'\n');
        let _ = timeout(Duration::from_millis(500), stream.write_all(&bytes)).await;
        #[cfg(windows)]
        {
            // Let the synchronous client drain the response before closing
            // the last pipe handle (without a blocking FlushFileBuffers).
            let _ = timeout(Duration::from_millis(500), stream.read_u8()).await;
        }
        Ok(())
    }

    async fn wait(&self, mut wait: Waiting, stream: &mut (impl AsyncRead + Unpin)) -> Reply {
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + POLL, POLL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let deadline = tokio::time::sleep_until(wait.deadline.into());
        tokio::pin!(deadline);
        loop {
            // A second byte after the frame, EOF or a broken pipe all
            // invalidate the outstanding capability. No polling when idle.
            let reason = tokio::select! {
                biased;
                _=stream.read_u8()=>Release::Disconnect,
                _=&mut deadline=>Release::Timeout,
                answer=&mut wait.answer=>return answer.unwrap_or(FALLBACK),
                _=tick.tick()=>Release::Check,
            };
            let Some(shared) = self.data.upgrade() else {
                return FALLBACK;
            };
            let mut data = lock(&shared);
            if data.release(&wait.key, &wait.id, reason) {
                self.wake.notify_one();
                return FALLBACK;
            }
        }
    }
}

enum Release {
    Disconnect,
    Timeout,
    Check,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::pet) enum Decision {
    Allow,
    Deny,
    Terminal,
}

impl Data {
    fn listening(&self) -> bool {
        let s = &self.prefs.settings;
        self.open && !self.suspended && s.enabled && s.has_hooks()
    }

    fn inline(&self) -> bool {
        let s = &self.prefs.settings;
        self.listening()
            && s.inline_approval_enabled
            && !s.click_through
            && !self.screen_suspended
            && super::super::t3::desktop_unlocked()
    }

    fn foreground(&self, target: &JumpTarget) -> bool {
        #[cfg(test)]
        if self.hooks.front {
            return true;
        }
        host::foreground(target)
    }

    pub(in crate::pet) fn sync_hooks(&mut self) {
        let live = self.listening();
        let settings = &self.prefs.settings;
        self.hooks.connected.retain(|c| c.enabled(settings));
        self.hub.retain_hooks(|slug| {
            live && HookClient::parse(slug).is_some_and(|c| c.enabled(settings))
        });
        self.prune_approvals();
        if !live {
            self.hooks.service = None;
        }
    }

    pub(in crate::pet) fn prune_approvals(&mut self) {
        let inline = !self.hooks.pending.is_empty() && self.inline();
        self.hooks.pending.retain(|key, sender| {
            let matches = self
                .hub
                .get(key)
                .and_then(|t| t.approval.as_ref())
                .is_some_and(|a| a.request_id == sender.id);
            if !inline && matches {
                self.hub.downgrade(key);
            }
            // Dropping a sender always resolves as FallbackToTerminal.
            inline && matches
        });
    }

    fn release(&mut self, key: &TaskKey, id: &str, reason: Release) -> bool {
        if !self.hooks.pending.get(key).is_some_and(|p| p.id == id) {
            return true;
        }
        let task = self.hub.get(key);
        let matched = task
            .and_then(|t| t.approval.as_ref())
            .is_some_and(|a| a.request_id == id);
        let front = matched && task.is_some_and(|t| self.foreground(&t.jump));
        if matches!(reason, Release::Check) && matched && !front && self.inline() {
            return false;
        }
        self.hooks.pending.remove(key);
        if matched {
            if front || matches!(reason, Release::Disconnect) {
                self.hub.remove(key);
            } else {
                self.hub.downgrade(key);
            }
        }
        true
    }

    fn hook_event(&mut self, event: Metadata) -> Option<Waiting> {
        use Event::*;
        if !self.listening() || !event.client.enabled(&self.prefs.settings) || !event.valid() {
            return None;
        }
        self.hooks.connected.insert(event.client);
        let key = TaskKey::Cli {
            tool: event.client.slug().into(),
            session_id: event.session_id,
        };
        let now = Instant::now();
        if matches!(event.kind, Interrupt | SessionEnd) {
            self.hooks.pending.remove(&key);
            self.hub.remove(&key);
            return None;
        }
        let old = self
            .hub
            .get(&key)
            .filter(|t| t.phase.active() && t.expires_at.is_none_or(|end| end > now));
        let jump = event.host.jump(event.project.clone());
        let mut task = ActiveTask::new(key.clone(), event.client.agent(), jump, now);
        task.project = event.project;
        task.subagents = old.map_or(0, |t| t.subagents);
        let mut wait = None;
        match event.kind {
            UserPromptSubmit | PreToolUse => (),
            SubagentStart | SubagentStop => {
                if let Some(current) = old {
                    task = current.clone();
                }
                task.subagents = if event.kind == SubagentStart {
                    task.subagents.saturating_add(1)
                } else {
                    task.subagents.saturating_sub(1)
                };
            }
            PostToolUseFailure | StopFailure => task.phase = TaskPhase::Error,
            Notification => {
                if old.is_some_and(|t| t.phase == TaskPhase::WaitingApproval) {
                    return None;
                }
                task.phase = TaskPhase::WaitingInput;
            }
            Stop => task.phase = TaskPhase::Completed,
            PermissionRequest => {
                if self.foreground(&task.jump) {
                    self.hooks.pending.remove(&key);
                    self.hub.remove(&key);
                    return None;
                }
                let action = event.action?;
                let id = random_id().ok()?;
                let inline_mode = if action == Action::HighRiskTerminalOnly {
                    InlineDecisionMode::HighRiskTerminalOnly
                } else if self.inline() {
                    let (tx, answer) = oneshot::channel();
                    let deadline = now + DEADLINE;
                    self.hooks.pending.insert(
                        key.clone(),
                        Sender {
                            id: id.clone(),
                            deadline,
                            tx,
                        },
                    );
                    wait = Some(Waiting {
                        key: key.clone(),
                        id: id.clone(),
                        deadline,
                        answer,
                    });
                    InlineDecisionMode::Allowed { armed_at: now } // TaskHub sets the actual 400ms fence.
                } else {
                    InlineDecisionMode::JumpOnly
                };
                task.phase = TaskPhase::WaitingApproval;
                task.approval = Some(PendingApproval {
                    request_id: id,
                    action_label: action.label(),
                    inline_mode,
                });
            }
            Interrupt | SessionEnd => unreachable!(),
        }
        // Arm from publication, never from before a potentially slow OS query.
        self.hub.upsert_hook(
            task,
            event.host.host_is_t3,
            &self.prefs.settings,
            Instant::now(),
        );
        self.prune_approvals();
        wait
    }

    fn decide(
        &mut self,
        task_id: &str,
        request_id: &str,
        decision: Decision,
    ) -> Option<Option<JumpTarget>> {
        let task = self.hub.by_id(task_id)?;
        let approval = task.approval.as_ref()?;
        if task.phase != TaskPhase::WaitingApproval
            || task.channel != Channel::Hook
            || approval.request_id != request_id
            || request_id.is_empty()
        {
            return None;
        }
        let key = task.dedup_key.clone();
        if decision == Decision::Terminal {
            let jump = task.jump.clone();
            self.hooks.pending.remove(&key);
            self.hub.remove(&key);
            return Some(Some(jump));
        }
        let InlineDecisionMode::Allowed { armed_at } = approval.inline_mode else {
            return None;
        };
        let TaskKey::Cli { tool, .. } = &key else {
            return None;
        };
        if !HookClient::parse(tool)?.enabled(&self.prefs.settings) {
            return None;
        }
        let pending = self.hooks.pending.get(&key)?;
        let now = Instant::now();
        if pending.id != request_id
            || pending.deadline <= now
            || !self.inline()
            || self.foreground(&task.jump)
            || (decision == Decision::Allow
                && (now < armed_at || self.hub.is_approval_ambiguous(task_id, now)))
        {
            return None;
        }
        let mut running = task.clone();
        let sender = self.hooks.pending.remove(&key)?;
        let reply = if decision == Decision::Allow {
            Reply::Allow
        } else {
            Reply::Deny
        };
        if sender.tx.send(reply).is_err() {
            self.hub.remove(&key);
            return None;
        }
        if decision == Decision::Allow {
            running.phase = TaskPhase::Running;
            self.hub
                .upsert_hook(running, false, &self.prefs.settings, now);
        } else {
            self.hub.remove(&key);
        }
        Some(None)
    }
}

impl PetState {
    // Run on the reporter's Tokio runtime, not the native UI queue. Stop
    // runs synchronously at the settings/suspension/window gate instead.
    pub(in crate::pet) fn ensure_hooks(&self) {
        let mut data = lock(&self.data);
        if !data.listening() {
            return;
        }
        if data
            .hooks
            .service
            .as_ref()
            .is_some_and(|s| s.accept.is_finished())
        {
            data.hooks.service = None;
            data.hooks.pending.clear();
            data.hub.retain_hooks(|_| false);
        }
        if data.hooks.service.is_none() {
            data.hooks.service = Service::bind(self).ok();
        }
    }

    pub(in crate::pet) fn decide_task(
        &self,
        task_id: &str,
        request_id: &str,
        decision: Decision,
    ) -> bool {
        let result = lock(&self.data).decide(task_id, request_id, decision);
        let Some(jump) = result else {
            return false;
        };
        self.wake.notify_one();
        if let Some(jump) = jump {
            host::focus_terminal_host(&jump);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        host::Host,
        install::{HookClientStatus, Operation},
        relay,
    };
    use super::*;
    use crate::pet::{
        Prefs,
        tasks::{PublicLiveTask, session_key},
    };

    fn fixture() -> (tempfile::TempDir, PetState) {
        let tmp = tempfile::tempdir().unwrap();
        let state = PetState::load(tmp.path().canonicalize().unwrap());
        {
            let mut data = lock(&state.data);
            data.open = true;
            let s = &mut data.prefs.settings;
            s.enabled = true;
            s.hook_codex_enabled = true;
            s.inline_approval_enabled = true;
            s.done_min_duration_secs = 0;
            data.sync_turn_gate();
        }
        (tmp, state)
    }

    fn event(kind: Event) -> Metadata {
        Metadata {
            kind,
            client: HookClient::Codex,
            session_id: session_key("fixture"),
            project: Some("Project".into()),
            host: Host::default(),
            action: (kind == Event::PermissionRequest).then(|| Action::Read(Some("pet.rs".into()))),
        }
    }

    fn tasks(state: &PetState) -> Vec<PublicLiveTask> {
        let data = lock(&state.data);
        data.hub
            .project(Instant::now(), data.prefs.settings.inline_approval_enabled)
            .1
    }

    fn ids(state: &PetState) -> (String, String) {
        let task = tasks(state).remove(0);
        (task.id, task.approval.unwrap().request_id)
    }

    #[test]
    fn large_write_projects_only_the_basename_and_requires_a_decision() {
        let (_tmp, state) = fixture();
        // The body precedes both the path and event kind. Do not rely on key order.
        let input = format!(
            r#"{{"tool_input":{{"content":"{}","file_path":"/SENTINEL/src/big.rs"}},"tool_name":"Write","session_id":"SENTINEL_ID","hook_event_name":"PermissionRequest","cwd":"/SENTINEL/Project"}}"#,
            "SENTINEL".repeat(600 * 1024 / 8)
        );
        let event =
            relay::project(input.as_bytes(), HookClient::Codex, |_| Host::default()).unwrap();
        assert_eq!(event.action, Some(Action::Edit("big.rs".into())));
        let wire = serde_json::to_string(&event).unwrap();
        assert!(!wire.contains("SENTINEL") && !wire.contains('/'));
        let mut wait = lock(&state.data).hook_event(event).unwrap();
        let projection = serde_json::to_string(&tasks(&state)).unwrap();
        assert!(projection.contains("big.rs") && projection.contains("Project"));
        assert!(!projection.contains("SENTINEL") && !projection.contains('/'));
        let (task, id) = ids(&state);
        assert!(!state.decide_task(&task, &id, Decision::Allow));
        assert!(state.decide_task(&task, &id, Decision::Deny));
        assert_eq!(wait.answer.try_recv(), Ok(Reply::Deny));
        assert!(!relay::output(Reply::Deny).unwrap().contains("SENTINEL"));
    }

    #[test]
    fn settings_persist_and_config_and_prefs_roll_back_on_failure() {
        let (_tmp, state) = fixture();
        let home = state.dir.join("sandbox");
        let c = HookClient::Codex;
        let root = Some(home.as_path());
        let target = home.join(".codex/hooks.json");
        let prefs = state.dir.join("pet.json");
        lock(&state.data).prefs.settings.hook_codex_enabled = false;
        fs::create_dir(&prefs).unwrap();
        assert!(state.update_hook(root, c, Operation::Install).is_err());
        assert!(!target.exists());
        fs::remove_dir(&prefs).unwrap();
        state.update_hook(root, c, Operation::Install).unwrap();
        assert!(Prefs::load(&state.dir).settings.hook_codex_enabled);
        assert_eq!(
            state.hooks_status(root).codex,
            HookClientStatus::InstalledPendingConfirmation
        );
        lock(&state.data).hook_event(event(Event::PreToolUse));
        assert_eq!(state.hooks_status(root).codex, HookClientStatus::Connected);
        state.update_hook(root, c, Operation::Uninstall).unwrap();
        assert!(!Prefs::load(&state.dir).settings.hook_codex_enabled);
        assert_eq!(
            state.hooks_status(root).codex,
            HookClientStatus::NotInstalled
        );
        assert!(tasks(&state).is_empty());
        fs::write(&target, "broken").unwrap();
        assert_eq!(
            state.hooks_status(root).codex,
            HookClientStatus::InvalidConfig
        );
        assert!(state.update_hook(root, c, Operation::Install).is_err());
        assert!(!Prefs::load(&state.dir).settings.hook_codex_enabled);
        assert!(!home.join(".qoder-cn").exists());
    }

    #[test]
    fn transitions_preserve_start_and_t3_has_priority() {
        use Event::*;
        let (_tmp, state) = fixture();
        let mut data = lock(&state.data);
        let key = TaskKey::Cli {
            tool: "codex".into(),
            session_id: session_key("fixture"),
        };
        data.hook_event(event(UserPromptSubmit));
        let start = data.hub.get(&key).unwrap().started_at;
        for (kind, subs) in [
            (SubagentStart, 1),
            (SubagentStart, 2),
            (PreToolUse, 2),
            (SubagentStop, 1),
            (SubagentStop, 0),
            (SubagentStop, 0),
        ] {
            data.hook_event(event(kind));
            let t = data.hub.get(&key).unwrap();
            assert_eq!(
                (t.started_at, t.phase, t.subagents),
                (start, TaskPhase::Running, subs)
            );
        }
        data.hook_event(event(Notification));
        assert_eq!(data.hub.get(&key).unwrap().phase, TaskPhase::WaitingInput);
        data.hook_event(event(Stop));
        let now = Instant::now();
        assert_eq!(data.hub.get(&key).unwrap().phase, TaskPhase::Completed);
        assert!(data.hub.advance(now).1.is_empty());
        assert_eq!(
            data.hub.advance(now + Duration::from_secs(10)).1[0].phase,
            TaskPhase::Completed
        );
        data.prefs.settings.done_min_duration_secs = 60;
        data.hook_event(event(UserPromptSubmit));
        data.hook_event(event(Stop));
        assert!(data.hub.get(&key).is_none());
        for (err, end) in [(StopFailure, SessionEnd), (PostToolUseFailure, Interrupt)] {
            data.hook_event(event(err));
            assert_eq!(data.hub.get(&key).unwrap().phase, TaskPhase::Error);
            data.hook_event(event(PreToolUse));
            data.hook_event(event(end));
            assert!(data.hub.get(&key).is_none());
        }
        let t3 = |kind| Metadata {
            host: Host::t3(),
            ..event(kind)
        };
        data.hook_event(t3(PermissionRequest));
        assert!(data.hub.get(&key).is_none());
        data.hook_event(t3(PreToolUse));
        assert_eq!(data.hub.get(&key).unwrap().jump, JumpTarget::T3App);
        data.prefs.settings.t3_live_enabled = true;
        data.hook_event(t3(PreToolUse));
        assert!(data.hub.get(&key).is_none());
        let mut wait = data.hook_event(event(PermissionRequest)).unwrap();
        let s = data.prefs.settings.clone();
        data.hub.replace_t3(
            Vec::new(),
            HashMap::from([("fixture".into(), "thread".into())]),
            &s,
            now,
        );
        data.prune_approvals();
        assert!(data.hooks.pending.is_empty());
        assert!(wait.answer.try_recv().is_err());
        assert!(data.hub.get(&key).is_none());
    }

    #[test]
    fn disabled_click_through_suspended_and_foreground_do_not_block() {
        for gate in 0..6 {
            let (_tmp, state) = fixture();
            let mut data = lock(&state.data);
            match gate {
                0 => data.prefs.settings.inline_approval_enabled = false,
                1 => data.prefs.settings.click_through = true,
                2 => data.screen_suspended = true,
                3 => data.hooks.front = true,
                4 => data.prefs.settings.hook_codex_enabled = false,
                _ => data.suspended = true,
            }
            let now = Instant::now();
            assert!(data.hook_event(event(Event::PermissionRequest)).is_none());
            assert!(now.elapsed() < Duration::from_millis(10));
            assert!(data.hooks.pending.is_empty());
            drop(data);
            if gate < 3 {
                let a = tasks(&state).remove(0).approval.unwrap();
                assert!(!a.can_inline_allow && !a.can_inline_deny);
                assert_eq!(tasks(&state)[0].phase, TaskPhase::WaitingApproval);
            } else {
                assert!(tasks(&state).is_empty());
            }
        }
    }

    #[test]
    fn expired_or_superseded_requests_cannot_be_reused() {
        let (_tmp, state) = fixture();
        let start = Instant::now();
        let mut first = lock(&state.data)
            .hook_event(event(Event::PermissionRequest))
            .unwrap();
        assert!(first.deadline >= start + Duration::from_secs(50));
        let (task, id) = ids(&state);
        let second = lock(&state.data)
            .hook_event(event(Event::PermissionRequest))
            .unwrap();
        let (_, new) = ids(&state);
        assert_ne!(new, id);
        assert_eq!(
            first.answer.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );
        assert!(!state.decide_task(&task, &id, Decision::Deny));
        let mut data = lock(&state.data);
        assert!(data.release(&first.key, &id, Release::Disconnect));
        assert_eq!(data.hooks.pending[&second.key].id, new);
        data.hooks.pending.get_mut(&second.key).unwrap().deadline = Instant::now();
        assert!(data.decide(&task, &new, Decision::Deny).is_none());
        assert!(data.release(&second.key, &new, Release::Timeout));
        assert!(data.hooks.pending.is_empty());
        assert_eq!(
            data.hub
                .by_id(&task)
                .unwrap()
                .approval
                .as_ref()
                .unwrap()
                .inline_mode,
            InlineDecisionMode::JumpOnly
        );
    }

    #[test]
    fn ambiguous_approvals_disable_inline_allow_and_reject_allow_while_keeping_deny_and_terminal() {
        let make = |sess: &str, project: Option<&str>| Metadata {
            session_id: session_key(sess),
            project: project.map(str::to_owned),
            ..event(Event::PermissionRequest)
        };

        // 1. Duplicate (tool, project, action_label) across >4 rows: Allow rejected, Deny works,
        //    and denying one duplicate restores inline Allow for the remaining unique request.
        let (_tmp, state) = fixture();
        let mut waits = Vec::new();
        for (sess, proj) in [
            ("dup-1", "Project"),
            ("uniq-1", "Alpha"),
            ("uniq-2", "Beta"),
            ("uniq-3", "Gamma"),
            ("dup-2", "Project"),
        ] {
            waits.push(
                lock(&state.data)
                    .hook_event(make(sess, Some(proj)))
                    .unwrap(),
            );
        }
        std::thread::sleep(Duration::from_millis(410));
        let projected = tasks(&state);
        assert_eq!(projected.len(), 5);
        let dups: Vec<_> = projected
            .iter()
            .filter(|t| t.project.as_deref() == Some("Project"))
            .collect();
        assert_eq!(dups.len(), 2);
        for task in &dups {
            let a = task.approval.as_ref().unwrap();
            assert!(!a.can_inline_allow, "duplicate must disable inline allow");
            assert!(a.can_inline_deny, "duplicate must keep inline deny");
            assert!(!a.armed);
        }
        let d1_req = &dups[0].approval.as_ref().unwrap().request_id;
        assert!(!state.decide_task(&dups[0].id, d1_req, Decision::Allow));
        assert!(state.decide_task(&dups[0].id, d1_req, Decision::Deny));
        assert!(
            waits
                .iter_mut()
                .any(|w| w.answer.try_recv() == Ok(Reply::Deny))
        );
        // The surviving previously-colliding task is now uniquely distinguishable.
        let after = tasks(&state);
        let survivor = after
            .iter()
            .find(|t| t.project.as_deref() == Some("Project"))
            .unwrap();
        let sa = survivor.approval.as_ref().unwrap();
        assert!(sa.can_inline_allow && sa.armed);
        assert!(state.decide_task(&survivor.id, &sa.request_id, Decision::Allow));

        // 2. Missing project: Allow rejected, Terminal jump still works.
        let (_tmp2, state2) = fixture();
        let mut wait_np = lock(&state2.data).hook_event(make("np", None)).unwrap();
        std::thread::sleep(Duration::from_millis(410));
        let np = tasks(&state2).remove(0);
        let np_a = np.approval.as_ref().unwrap();
        assert!(!np_a.can_inline_allow && np_a.can_inline_deny && !np_a.armed);
        assert!(!state2.decide_task(&np.id, &np_a.request_id, Decision::Allow));
        assert!(
            lock(&state2.data)
                .decide(&np.id, &np_a.request_id, Decision::Terminal)
                .is_some()
        );
        assert_eq!(
            wait_np.answer.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );

        // 3. Waiting overflow (> 8): even distinct projects reject Allow while Deny works.
        let (_tmp3, state3) = fixture();
        let mut waits9 = Vec::new();
        for i in 0..9 {
            let sess = format!("ov-{i}");
            let proj = format!("Proj{i}");
            waits9.push(
                lock(&state3.data)
                    .hook_event(make(&sess, Some(&proj)))
                    .unwrap(),
            );
        }
        std::thread::sleep(Duration::from_millis(410));
        let projected9 = tasks(&state3);
        assert_eq!(projected9.len(), 8);
        assert!(
            projected9
                .iter()
                .all(|t| !t.approval.as_ref().unwrap().can_inline_allow)
        );
        let first = &projected9[0];
        let first_req = &first.approval.as_ref().unwrap().request_id;
        assert!(!state3.decide_task(&first.id, first_req, Decision::Allow));
        assert!(state3.decide_task(&first.id, first_req, Decision::Deny));
        assert!(
            waits9
                .iter_mut()
                .any(|w| w.answer.try_recv() == Ok(Reply::Deny))
        );
        // Down to 8 waiting tasks: remaining distinct tasks become inline-allowable.
        let after8 = tasks(&state3);
        assert_eq!(after8.len(), 8);
        assert!(
            after8
                .iter()
                .all(|t| t.approval.as_ref().unwrap().can_inline_allow)
        );
    }

    #[cfg(unix)]
    mod uds {
        use super::*;
        use std::os::unix::fs::{PermissionsExt, symlink};
        use tokio::net::UnixStream;

        fn listen() -> (tempfile::TempDir, PetState) {
            let pair = fixture();
            pair.1.ensure_hooks();
            for name in [SOCKET, TOKEN] {
                assert_eq!(
                    fs::metadata(pair.1.dir.join(name))
                        .unwrap()
                        .permissions()
                        .mode()
                        & 0o777,
                    0o600
                );
            }
            pair
        }

        async fn until(mut f: impl FnMut() -> bool) {
            timeout(Duration::from_secs(2), async {
                while !f() {
                    tokio::time::sleep(Duration::from_millis(2)).await;
                }
            })
            .await
            .expect("state transition");
        }

        fn relay_job(state: &PetState) -> tokio::task::JoinHandle<Option<&'static str>> {
            let dir = state.dir.clone();
            tokio::task::spawn_blocking(move || {
                let input=br#"{"session_id":"SENTINEL_ID","hook_event_name":"PermissionRequest","cwd":"/SENTINEL/Project","tool_name":"Bash","tool_input":{"command":"cargo test SENTINEL_ARG","code":"SENTINEL"},"prompt":"SENTINEL_PROMPT"}"#;
                let metadata =
                    relay::project(input.as_slice(), HookClient::Codex, |_| Host::default())
                        .unwrap();
                relay::send(&dir, metadata)
            })
        }

        async fn pending(state: &PetState) {
            until(|| !lock(&state.data).hooks.pending.is_empty()).await;
        }

        async fn send_raw(state: &PetState, bytes: &[u8]) -> UnixStream {
            let mut stream = UnixStream::connect(state.dir.join(SOCKET)).await.unwrap();
            assert!(same_user(&stream));
            let _ = stream.write_all(bytes).await;
            stream
        }

        fn frame(state: &PetState, event: Metadata) -> Vec<u8> {
            let mut bytes = serde_json::to_vec(&Request {
                token: fs::read_to_string(state.dir.join(TOKEN)).unwrap(),
                event,
            })
            .unwrap();
            bytes.push(b'\n');
            bytes
        }

        #[tokio::test]
        async fn ordinary_event_times_out_silently_on_a_stalled_peer() {
            let (_tmp, state) = fixture();
            let socket = state.dir.join(SOCKET);
            let token = random_id().unwrap();
            let listener = tokio::net::UnixListener::bind(&socket).unwrap();
            fs::write(state.dir.join(TOKEN), &token).unwrap();
            for path in [socket, state.dir.join(TOKEN)] {
                fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
            }
            let dir = state.dir.clone();
            let job = tokio::task::spawn_blocking(move || {
                let now = Instant::now();
                let output = relay::send(&dir, event(Event::PreToolUse));
                (output, now.elapsed())
            });
            // Accept but neither read nor reply until the relay has returned.
            let (mut stalled, _) = timeout(Duration::from_secs(1), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let limit = Duration::from_millis(150);
            let (output, elapsed) = timeout(limit, job).await.unwrap().unwrap();
            assert_eq!(output, None);
            assert!(
                elapsed < limit,
                "stalled peer held the relay for {elapsed:?}"
            );
            // A pre-connect failure must not pass this test.
            assert_eq!(
                read_event(&mut stalled, &token).await.unwrap().kind,
                Event::PreToolUse
            );
        }

        #[tokio::test]
        async fn real_socket_armed_allow_deny_terminal_and_privacy() {
            let (_tmp, state) = listen();
            for decision in [Decision::Allow, Decision::Deny, Decision::Terminal] {
                let job = relay_job(&state);
                pending(&state).await;
                let (task, id) = ids(&state);
                let projection = serde_json::to_string(&tasks(&state)).unwrap();
                assert!(projection.contains("cargo test") && projection.contains("Project"));
                assert!(!projection.contains("SENTINEL") && !projection.contains('/'));
                assert!(!state.decide_task(&task, &id, Decision::Allow));
                assert!(!state.decide_task(&task, "wrong", decision));
                assert!(!state.decide_task("wrong", &id, decision));
                if decision == Decision::Allow {
                    tokio::time::sleep(Duration::from_millis(410)).await;
                    assert!(tasks(&state)[0].approval.as_ref().unwrap().armed);
                }
                assert!(state.decide_task(&task, &id, decision));
                assert!(!state.decide_task(&task, &id, decision));
                let answer = timeout(Duration::from_secs(1), job).await.unwrap().unwrap();
                assert_eq!(
                    answer,
                    match decision {
                        Decision::Allow => Some(
                            r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}"#
                        ),
                        Decision::Deny => Some(
                            r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Rejected from TokenLens desktop pet."}}}"#
                        ),
                        Decision::Terminal => None,
                    }
                );
                assert!(lock(&state.data).hooks.pending.is_empty());
                assert!(tasks(&state).iter().all(|task| task.approval.is_none()));
            }
        }

        #[tokio::test]
        async fn bad_token_oversize_unknown_fields_and_untrusted_labels() {
            let (_tmp, state) = listen();
            let valid = frame(&state, event(Event::PreToolUse));
            let mut bad = valid.clone();
            bad[11] = b'Z';
            let mut large = valid.clone();
            large.pop();
            large.resize(MAX_FRAME, b' ');
            large.push(b'\n');
            let mut extra = valid.clone();
            extra.truncate(extra.len() - 2);
            extra.extend_from_slice(b",\"untrusted\":true}\n");
            let mut inner = valid.clone();
            inner.truncate(inner.len() - 3);
            inner.extend_from_slice(b",\"args\":\"private\"}}\n");
            let forged = frame(
                &state,
                Metadata {
                    action: Some(Action::Run("git push".into())),
                    ..event(Event::PermissionRequest)
                },
            );
            let mut wrong_first = vec![b' '];
            wrong_first.extend_from_slice(&valid);
            for bytes in [bad, large, extra, inner, forged, wrong_first] {
                let mut stream = send_raw(&state, &bytes).await;
                let mut reply = Vec::new();
                let _ = timeout(Duration::from_secs(1), stream.read_to_end(&mut reply))
                    .await
                    .unwrap();
                assert!(reply.is_empty());
                assert!(tasks(&state).is_empty());
            }
            let mut ok = send_raw(&state, &valid).await;
            assert_eq!(ok.read_u8().await.unwrap(), b'"');
            assert_eq!(tasks(&state)[0].phase, TaskPhase::Running);
        }

        #[tokio::test]
        async fn disconnect_returns_to_foreground_and_shutdown_revoke_immediately() {
            let (_tmp, state) = listen();
            let bytes = frame(&state, event(Event::PermissionRequest));
            let stream = send_raw(&state, &bytes).await;
            pending(&state).await;
            drop(stream);
            until(|| tasks(&state).is_empty()).await;
            assert!(lock(&state.data).hooks.pending.is_empty());
            let job = relay_job(&state);
            pending(&state).await;
            lock(&state.data).hooks.front = true;
            assert_eq!(
                timeout(Duration::from_millis(250), job)
                    .await
                    .unwrap()
                    .unwrap(),
                None
            );
            assert!(tasks(&state).is_empty());
            lock(&state.data).hooks.front = false;
            let job = relay_job(&state);
            pending(&state).await;
            let (task, id) = ids(&state);
            {
                let mut d = lock(&state.data);
                d.prefs.settings.click_through = true;
                d.sync_turn_gate();
            }
            assert_eq!(
                timeout(Duration::from_millis(250), job)
                    .await
                    .unwrap()
                    .unwrap(),
                None
            );
            assert!(!state.decide_task(&task, &id, Decision::Deny));
            let approval = tasks(&state).remove(0).approval.unwrap();
            assert!(!approval.can_inline_allow && !approval.can_inline_deny);
            lock(&state.data).prefs.settings.click_through = false;
            let job = relay_job(&state);
            pending(&state).await;
            state.shutdown_hooks();
            assert_eq!(
                timeout(Duration::from_millis(250), job)
                    .await
                    .unwrap()
                    .unwrap(),
                None
            );
            assert!(tasks(&state).is_empty());
            assert!(!state.dir.join(TOKEN).exists() && !state.dir.join(SOCKET).exists());
        }

        #[tokio::test]
        async fn high_risk_and_disabled_inline_always_keep_only_a_jump() {
            let (_tmp, state) = listen();
            for high in [true, false] {
                lock(&state.data).prefs.settings.inline_approval_enabled = high;
                let mut e = event(Event::PermissionRequest);
                if high {
                    e.action = Some(Action::HighRiskTerminalOnly);
                }
                let dir = state.dir.clone();
                let job = tokio::task::spawn_blocking(move || relay::send(&dir, e));
                assert_eq!(
                    timeout(Duration::from_millis(200), job)
                        .await
                        .unwrap()
                        .unwrap(),
                    None
                );
                let (task, id) = ids(&state);
                let approval = tasks(&state).remove(0).approval.unwrap();
                assert_eq!(approval.high_risk, high);
                assert!(!approval.can_inline_allow && !approval.can_inline_deny);
                assert!(lock(&state.data).hooks.pending.is_empty());
                tokio::time::sleep(Duration::from_millis(410)).await;
                assert!(!state.decide_task(&task, &id, Decision::Allow));
                assert!(!state.decide_task(&task, &id, Decision::Deny));
                assert!(state.decide_task(&task, &id, Decision::Terminal));
            }
        }

        #[tokio::test]
        async fn lifecycle_ignores_aliases_and_rotates_secrets() {
            let (_tmp, state) = fixture();
            let socket = state.dir.join(SOCKET);
            let token = state.dir.join(TOKEN);
            let sentinel = state.dir.join("unrelated");
            fs::write(&sentinel, "keep").unwrap();
            for path in [&socket, &token] {
                symlink(&sentinel, path).unwrap();
                state.ensure_hooks();
                assert!(lock(&state.data).hooks.service.is_none());
                assert_eq!(fs::read_to_string(&sentinel).unwrap(), "keep");
                fs::remove_file(path).unwrap();
            }
            drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
            state.ensure_hooks();
            let old = fs::read(&token).unwrap();
            for gate in 0..3 {
                {
                    let mut d = lock(&state.data);
                    match gate {
                        0 => d.prefs.settings.hook_codex_enabled = false,
                        1 => d.open = false,
                        _ => d.suspended = true,
                    }
                    d.sync_turn_gate();
                }
                state.ensure_hooks();
                assert!(!token.exists() && !socket.exists());
                {
                    let mut d = lock(&state.data);
                    d.prefs.settings.hook_codex_enabled = true;
                    d.open = true;
                    d.suspended = false;
                    d.sync_turn_gate();
                }
                state.ensure_hooks();
                assert_ne!(fs::read(&token).unwrap(), old);
            }
        }
    }
}
