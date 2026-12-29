//! Synchronous single-shot mode. This binary must not initialize Tauri,
//! Tokio, the collector, a logger, or a second application instance here.
use std::ffi::OsString;
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::{
    Deserialize, Deserializer, Serialize,
    de::{self, IgnoredAny, MapAccess, Visitor},
};

use super::super::tasks::{project_key, session_key};
use super::{
    Event, HookClient, Reply, Request,
    classify::{Action, ToolInput},
    host::{self, Host},
    install, server,
};

const MAX_STREAM_INPUT: u64 = 4 * 1024 * 1024;
const FAST_IO: Duration = Duration::from_millis(40);
const APPROVAL_WAIT: Duration = Duration::from_secs(51);
const ALLOW: &str = r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}"#;
const DENY: &str = r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Rejected from TokenLens desktop pet."}}}"#;

struct Input {
    session_id: String,
    hook_event_name: Event,
    cwd: Option<String>,
    tool_name: Option<String>,
    tool_input: Option<ToolInput>,
}

// Skip even the tool-specific fields once we know this isn't an approval.
// If tool_input comes first, deserialize only its small whitelist, never a
// RawValue (from_reader would buffer the entire file body).
struct InputFields;

impl<'de> Visitor<'de> for InputFields {
    type Value = Input;

    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("hook event object")
    }

    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Input, M::Error> {
        #[derive(Deserialize)]
        #[serde(field_identifier, rename_all = "snake_case")]
        enum Field {
            SessionId,
            HookEventName,
            Cwd,
            ToolName,
            ToolInput,
            #[serde(other)]
            Other,
        }
        let (mut id, mut kind, mut cwd, mut name, mut input) = (None, None, None, None, None);
        // The outer Option tracks presence, including explicit null and
        // intentionally skipped fields. Neither can mask a duplicate.
        while let Some(key) = map.next_key::<Field>()? {
            match key {
                Field::SessionId if id.is_none() => id = Some(map.next_value()?),
                Field::HookEventName if kind.is_none() => kind = Some(map.next_value()?),
                Field::Cwd if cwd.is_none() => cwd = Some(map.next_value()?),
                Field::ToolName if name.is_none() => name = Some(map.next_value()?),
                Field::ToolInput if input.is_none() => {
                    input = Some(if kind.is_some_and(|k| k != Event::PermissionRequest) {
                        map.next_value::<IgnoredAny>()?;
                        None
                    } else {
                        map.next_value()?
                    });
                }
                Field::Other => {
                    map.next_value::<IgnoredAny>()?;
                }
                _ => return Err(de::Error::custom("duplicate hook field")),
            }
        }
        Ok(Input {
            session_id: id.ok_or_else(|| de::Error::missing_field("session_id"))?,
            hook_event_name: kind.ok_or_else(|| de::Error::missing_field("hook_event_name"))?,
            cwd: cwd.flatten(),
            tool_name: name.flatten(),
            tool_input: input.flatten(),
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Metadata {
    pub client: HookClient,
    pub session_id: String,
    pub kind: Event,
    pub project: Option<String>,
    pub action: Option<Action>,
    pub host: Host,
}

impl Metadata {
    pub(super) fn valid(&self) -> bool {
        self.session_id.len() == 64
            && self.session_id.bytes().all(|b| b.is_ascii_hexdigit())
            && project_key(self.project.as_deref()) == self.project
            && self.host.valid()
            && self.action.as_ref().is_none_or(Action::valid)
            && (self.kind == Event::PermissionRequest) == self.action.is_some()
            && !(self.host.host_is_t3 && self.action.is_some())
    }
}

pub(super) fn project(
    reader: impl Read,
    client: HookClient,
    capture: impl FnOnce(Option<&str>) -> Host,
) -> Option<Metadata> {
    // Probe one extra byte so even a valid JSON prefix padded to exactly
    // the limit cannot hide a second value or an oversized whitespace tail.
    let mut stream = reader.take(MAX_STREAM_INPUT + 1);
    let mut de = serde_json::Deserializer::from_reader(io::BufReader::new(&mut stream));
    let input = de.deserialize_map(InputFields).ok()?;
    de.end().ok()?;
    if stream.limit() == 0 || input.session_id.is_empty() || input.session_id.len() > 512 {
        return None;
    }
    let kind = input.hook_event_name;
    let project = project_key(input.cwd.as_deref());
    let host = capture(project.as_deref());
    if kind == Event::PermissionRequest && host.host_is_t3 {
        return None;
    }
    let action = (kind == Event::PermissionRequest)
        .then(|| Action::classify(input.tool_name.as_deref(), input.tool_input));
    let event = Metadata {
        client,
        session_id: session_key(&input.session_id),
        kind,
        project,
        action,
        host,
    };
    event.valid().then_some(event)
}

fn parse(args: &[OsString]) -> Option<(HookClient, PathBuf)> {
    let mut args = args.iter();
    let mut client = None;
    let mut state = None;
    while let Some(arg) = args.next() {
        match arg.to_str()? {
            "--client" if client.is_none() => {
                client = Some(HookClient::parse(args.next()?.to_str()?)?)
            }
            install::FLAG => (),
            "--state-dir" if cfg!(debug_assertions) && state.is_none() => {
                state = Some(PathBuf::from(args.next()?))
            }
            _ => return None,
        }
    }
    Some((
        client?,
        state.unwrap_or_else(|| crate::config::Paths::resolve().state_dir),
    ))
}

fn token(dir: &Path) -> Option<String> {
    let path = dir.join(server::TOKEN);
    install::check_path(&path).ok()?;
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() != 64 {
        return None;
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        // SAFETY: geteuid has no arguments or preconditions.
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return None;
        }
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut out = String::new();
    options
        .open(path)
        .ok()?
        .take(65)
        .read_to_string(&mut out)
        .ok()?;
    (out.len() == 64 && out.bytes().all(|b| b.is_ascii_hexdigit())).then_some(out)
}

// A mode-0600 file alone does not authenticate a server. In particular
// another program running under this UID must not be able to squat on the
// endpoint and answer a permission request with a fabricated approval.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn server_image(stream: &std::os::unix::net::UnixStream) -> Option<()> {
    use std::os::{fd::AsRawFd, unix::fs::MetadataExt};
    #[cfg(target_os = "macos")]
    let peer = {
        use std::os::unix::ffi::OsStrExt;
        let mut pid = 0i32;
        let mut size = size_of_val(&pid) as libc::socklen_t;
        let mut buf = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: kernel fills only the bounded pid and process path buffers.
        let len = unsafe {
            if libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                std::ptr::from_mut(&mut pid).cast(),
                &mut size,
            ) != 0
                || size as usize != size_of_val(&pid)
                || pid <= 1
            {
                return None;
            }
            libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32)
        };
        if len <= 0 {
            return None;
        }
        let path = buf.get(..len as usize)?;
        std::fs::metadata(std::ffi::OsStr::from_bytes(
            path.strip_suffix(&[0]).unwrap_or(path),
        ))
        .ok()?
    };
    #[cfg(target_os = "linux")]
    let peer = {
        // SAFETY: kernel writes a fixed sized ucred; reject a short result.
        let cred = unsafe {
            let mut cred: libc::ucred = std::mem::zeroed();
            let mut size = size_of_val(&cred) as libc::socklen_t;
            if libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                std::ptr::from_mut(&mut cred).cast(),
                &mut size,
            ) != 0
                || size as usize != size_of_val(&cred)
            {
                return None;
            }
            cred
        };
        std::fs::metadata(format!("/proc/{}/exe", cred.pid)).ok()?
    };
    let own = std::fs::metadata(std::env::current_exe().ok()?).ok()?;
    (peer.ino() == own.ino() && peer.dev() == own.dev()).then_some(())
}

#[cfg(unix)]
fn connect(dir: &Path) -> Option<std::os::unix::net::UnixStream> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    let path = dir.join(server::SOCKET);
    install::check_path(&path).ok()?;
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_socket() || meta.mode() & 0o077 != 0 {
        return None;
    }
    let stream = std::os::unix::net::UnixStream::connect(path).ok()?;
    if !server::same_user(&stream) {
        return None;
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    server_image(&stream)?;
    Some(stream)
}
#[cfg(windows)]
use super::windows::connect;

#[cfg(test)]
pub(super) fn send(dir: &Path, event: Metadata) -> Option<&'static str> {
    // Exercise the real exchange without a process-exiting thread in the test runner.
    let (tx, _rx) = mpsc::channel();
    exchange(dir, event, &tx)
}

fn exchange(dir: &Path, event: Metadata, watchdog: &mpsc::Sender<Instant>) -> Option<&'static str> {
    let started = Instant::now();
    let blocking = event.kind == Event::PermissionRequest;
    let (write_timeout, read_timeout, budget) = if blocking {
        (Duration::from_millis(200), APPROVAL_WAIT, APPROVAL_WAIT)
    } else {
        (FAST_IO, FAST_IO, Duration::from_millis(250))
    };
    let deadline = started + budget;
    watchdog.send(deadline).ok()?;
    let eligible = blocking
        && event
            .action
            .as_ref()
            .is_some_and(|a| *a != Action::HighRiskTerminalOnly && a.valid())
        && !event.host.host_is_t3;
    let request = Request {
        token: token(dir)?,
        event,
    };
    let mut bytes = serde_json::to_vec(&request).ok()?;
    bytes.push(b'\n');
    if bytes.len() > server::MAX_FRAME {
        return None;
    }
    let mut stream = connect(dir)?;
    #[cfg(unix)]
    {
        stream.set_write_timeout(Some(write_timeout)).ok()?;
        stream.set_read_timeout(Some(read_timeout)).ok()?;
    }
    // Synchronous Windows pipe handles have no socket timeouts. Arm the
    // same watchdog per operation, never extending the overall deadline.
    #[cfg(windows)]
    watchdog
        .send(deadline.min(Instant::now() + write_timeout))
        .ok()?;
    stream.write_all(&bytes).ok()?;
    #[cfg(windows)]
    watchdog
        .send(deadline.min(Instant::now() + read_timeout))
        .ok()?;
    let mut line = Vec::new();
    io::BufReader::new(stream.take(64))
        .read_until(b'\n', &mut line)
        .ok()?;
    if !eligible || line.last() != Some(&b'\n') || Instant::now() >= deadline {
        return None;
    }
    let answer = serde_json::from_slice(&line).ok()?;
    // Fail closed to the terminal even on a malformed/early server reply.
    if answer == Reply::Allow && started.elapsed() < super::super::tasks::ARM {
        return None;
    }
    output(answer)
}

pub(super) fn output(reply: Reply) -> Option<&'static str> {
    match reply {
        Reply::Allow => Some(ALLOW),
        Reply::Deny => Some(DENY),
        Reply::FallbackToTerminal => None,
    }
}

pub(in crate::pet) fn run(args: &[OsString]) -> Option<&'static str> {
    let (client, dir) = parse(args)?;
    // Bound even a producer that leaves stdin open or a blocked synchronous
    // Windows pipe. This watchdog lives only in the disposable relay.
    let (tx, rx) = mpsc::channel();
    let mut deadline = Instant::now() + Duration::from_secs(2);
    std::thread::Builder::new()
        .spawn(move || {
            loop {
                match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                    Ok(next) => deadline = next,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => std::process::exit(0),
                }
            }
        })
        .ok()?;
    let event = project(io::stdin().lock(), client, host::capture)?;
    exchange(&dir, event, &tx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_permissions_arm_a_long_ipc_watchdog_before_token_lookup() {
        let tmp = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        for (kind, millis) in [
            ("UserPromptSubmit", 250),
            ("PreToolUse", 250),
            ("Stop", 250),
            ("PermissionRequest", 51_000),
        ] {
            let input = format!(r#"{{"session_id":"s","hook_event_name":"{kind}"}}"#);
            let event = project(input.as_bytes(), HookClient::Claude, |_| Host::default()).unwrap();
            let start = Instant::now();
            assert_eq!(exchange(tmp.path(), event, &tx), None);
            let budget = Duration::from_millis(millis);
            let deadline = rx.try_recv().unwrap();
            assert!((start + budget..=Instant::now() + budget).contains(&deadline));
        }
    }

    #[test]
    fn ordinary_events_ignore_tool_schema_but_not_duplicate_fields() {
        let input = br#"{"session_id":"x","hook_event_name":"PreToolUse","tool_input":{"command":["SENTINEL"]}}"#;
        let event = project(input.as_slice(), HookClient::Claude, |_| Host::default()).unwrap();
        assert_eq!(event.kind, Event::PreToolUse);
        assert_eq!(event.action, None);
        assert!(!serde_json::to_string(&event).unwrap().contains("SENTINEL"));
        let duplicate = br#"{"session_id":"x","hook_event_name":"PreToolUse","tool_input":null,"tool_input":{}}"#;
        assert!(project(duplicate.as_slice(), HookClient::Claude, |_| panic!()).is_none());
    }

    #[test]
    fn large_edit_and_stop_skip_bodies_without_losing_the_event() {
        let body = "SENTINEL".repeat(40 * 1024);
        let edit = format!(
            r#"{{"session_id":"s","hook_event_name":"PermissionRequest","tool_name":"Edit","tool_input":{{"old_string":"{body}","new_string":"{body}","file_path":"src/a.rs"}}}}"#
        );
        let stop = format!(
            r#"{{"session_id":"s","last_assistant_message":"{body}","hook_event_name":"Stop","prompt":"{body}"}}"#
        );
        for (input, kind, action) in [
            (
                edit,
                Event::PermissionRequest,
                Some(Action::Edit("a.rs".into())),
            ),
            (stop, Event::Stop, None),
        ] {
            let event = project(input.as_bytes(), HookClient::Qoder, |_| Host::default()).unwrap();
            assert_eq!(event.kind, kind);
            assert_eq!(event.action, action);
            assert!(!serde_json::to_string(&event).unwrap().contains("SENTINEL"));
        }
    }

    #[test]
    fn stream_limit_includes_both_the_body_and_trailing_whitespace() {
        let prefix = br#"{"session_id":"x","hook_event_name":"Stop","prompt":""#;
        let suffix = br#""}"#;
        let sized = |len: u64| {
            prefix
                .as_slice()
                .chain(io::repeat(b'x').take(len - (prefix.len() + suffix.len()) as u64))
                .chain(suffix.as_slice())
        };
        let limit = 4 * 1024 * 1024;
        assert!(project(sized(limit), HookClient::Claude, |_| Host::default()).is_some());
        assert!(project(sized(limit + 1), HookClient::Claude, |_| panic!()).is_none());
        let padded = sized(limit).chain(b" ".as_slice());
        assert!(project(padded, HookClient::Claude, |_| panic!()).is_none());
    }

    #[test]
    fn duplicate_fields_and_trailing_json_never_reach_host_capture() {
        for duplicate in [
            r#""session_id":"b""#,
            r#""hook_event_name":"Stop""#,
            r#""tool_name":null"#,
            r#""tool_\u0069nput":null"#,
            r#""cwd":null"#,
        ] {
            let input = format!(
                r#"{{"session_id":"a","hook_event_name":"PermissionRequest","tool_name":"Read","tool_input":{{"path":"a"}},"cwd":null,{duplicate}}}"#
            );
            assert!(project(input.as_bytes(), HookClient::Claude, |_| panic!()).is_none());
        }
        let trailing = br#"{"session_id":"a","hook_event_name":"Stop"} {}"#;
        assert!(project(trailing.as_slice(), HookClient::Claude, |_| panic!()).is_none());
        let ambiguous = br#"{"session_id":"a","hook_event_name":"PermissionRequest","tool_name":"Read","tool_input":{"path":".env","path":"a"}}"#;
        assert!(project(ambiguous.as_slice(), HookClient::Claude, |_| panic!()).is_none());
    }

    #[test]
    fn drops_bodies_session_and_command_arguments_before_ipc() {
        let bytes=serde_json::to_vec(&json!({"session_id":"SENTINEL_SESSION","hook_event_name":"PermissionRequest",
            "prompt":"SENTINEL_PROMPT".repeat(10000),"answer":"SENTINEL_ANSWER","cwd":"/SENTINEL_DIR/Project",
            "tool_name":"Bash","tool_input":{"command":"cargo test SENTINEL_ARG","code":"SENTINEL_CODE","secret":"SENTINEL_SECRET"}})).unwrap();
        let event = project(&bytes[..], HookClient::Codex, |_| Host::default()).unwrap();
        let wire = serde_json::to_string(&event).unwrap();
        assert!(!wire.contains("SENTINEL") && !wire.contains('/'));
        assert!(wire.contains("Project") && wire.contains("cargo test"));
    }

    #[test]
    fn t3_approval_is_dropped_before_token_lookup_and_ordinary_event_is_routed() {
        for kind in ["PermissionRequest", "PreToolUse"] {
            let bytes=serde_json::to_vec(&json!({"session_id":"s","hook_event_name":kind,"tool_input":{"command":"do not parse"}})).unwrap();
            let event = project(&bytes[..], HookClient::Qoder, |_| Host::t3());
            if kind == "PermissionRequest" {
                assert!(event.is_none());
            } else {
                assert!(event.unwrap().host.host_is_t3);
            }
        }
    }

    #[test]
    fn no_server_and_bad_arguments_fail_open() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path().canonicalize().unwrap();
        let event = project(
            br#"{"session_id":"a","hook_event_name":"Stop"}"#.as_slice(),
            HookClient::Claude,
            |_| Host::default(),
        )
        .unwrap();
        let now = std::time::Instant::now();
        assert_eq!(send(&home, event), None);
        assert!(now.elapsed() < Duration::from_millis(50));
        for args in [
            vec!["--client", "unknown"],
            vec!["--client"],
            vec!["--state-dir", "x"],
            vec!["--client", "codex", "--client", "qoder"],
        ] {
            assert!(parse(&args.into_iter().map(OsString::from).collect::<Vec<_>>()).is_none());
        }
    }
}
