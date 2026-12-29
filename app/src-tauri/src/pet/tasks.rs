//! Process-local task state. Only the public projections below cross IPC.
//! The hook producer is intentionally separate from this state machine.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, Instant};

use collector_core::turns::Client;
use serde::Serialize;

use super::model::Settings;

pub(super) const ARM: Duration = Duration::from_millis(400);
pub(super) const PROJECTED_MAX: usize = 8;
const T87_WINDOW: Duration = Duration::from_secs(300);
const COMPLETED: Duration = Duration::from_secs(10);
const ERROR: Duration = Duration::from_secs(180);
const HOOK_LEASE: Duration = Duration::from_secs(600);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Channel {
    Hook,
    T3,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum AgentTool {
    Claude,
    Codex,
    Antigravity,
    Dsh,
    Qoder,
    OpenCode,
    Other(String),
}

impl AgentTool {
    pub fn display_name(&self) -> &str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Antigravity => "Antigravity",
            Self::Dsh => "DSH",
            Self::Qoder => "Qoder",
            Self::OpenCode => "OpenCode",
            Self::Other(s) if identifier(s) => s,
            Self::Other(_) => "Other",
        }
    }

    fn slug(&self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Dsh => "dsh",
            Self::Qoder => "qoder",
            Self::OpenCode => "opencode",
            Self::Other(_) => "other",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum TaskKey {
    T3 { thread_id: String },
    Cli { tool: String, session_id: String },
}

#[derive(Clone, Copy, Debug, PartialOrd, Ord, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskPhase {
    WaitingApproval,
    WaitingInput,
    Error,
    Running,
    Completed,
}

impl TaskPhase {
    pub fn active(self) -> bool {
        !matches!(self, Self::Error | Self::Completed)
    }

    fn priority(self) -> u8 {
        match self {
            Self::WaitingApproval | Self::WaitingInput => 0,
            Self::Error => 1,
            Self::Running => 2,
            Self::Completed => 3,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum InlineDecisionMode {
    Allowed { armed_at: Instant },
    HighRiskTerminalOnly,
    JumpOnly,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct PendingApproval {
    pub request_id: String,
    pub action_label: String,
    pub inline_mode: InlineDecisionMode,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum JumpTarget {
    T3Thread {
        thread_id: String,
    },
    T3App,
    TerminalHost {
        host_pid: Option<u32>,
        bundle_id: Option<String>,
        project_hint: Option<String>,
    },
}

#[derive(Clone, Debug)]
pub(super) struct ActiveTask {
    pub id: String,
    pub dedup_key: TaskKey,
    pub channel: Channel,
    pub tool: AgentTool,
    pub title: String,
    pub project: Option<String>,
    pub subagents: u16,
    pub phase: TaskPhase,
    pub approval: Option<PendingApproval>,
    pub jump: JumpTarget,
    pub started_at: Instant,
    pub updated_at: Instant,
    pub expires_at: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LivePose {
    Waiting,
    Error,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicApproval {
    pub request_id: String,
    pub action_label: String,
    pub can_inline_allow: bool,
    pub can_inline_deny: bool,
    pub high_risk: bool,
    pub armed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicLiveTask {
    pub id: String,
    pub channel: Channel,
    pub tool: &'static str,
    pub tool_label: String,
    pub title: String,
    pub project: Option<String>,
    pub subagents: u16,
    pub phase: TaskPhase,
    pub elapsed_secs: u64,
    pub approval: Option<PublicApproval>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCounts {
    pub waiting: u16,
    pub error: u16,
    pub running: u16,
    pub total: u16,
}

impl LiveCounts {
    pub fn pose(self) -> Option<LivePose> {
        if self.waiting > 0 {
            Some(LivePose::Waiting)
        } else if self.error > 0 {
            Some(LivePose::Error)
        } else {
            None
        }
    }
}

pub(super) fn session_key(id: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(id.as_bytes()))
}

fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
}

// Use the same conservative non-ASCII width convention as T87. Never use a
// command or request payload as a title or action label.
fn clean(text: &str, width: usize) -> String {
    let mut used = 0;
    let clean: String = text
        .trim()
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(
                    c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                        | '\u{2060}'..='\u{206f}' | '\u{feff}'
                )
        })
        .take_while(|c| {
            used += if c.is_ascii() { 1 } else { 2 };
            used <= width
        })
        .collect();
    clean.trim().to_owned()
}

pub(super) fn project_key(project: Option<&str>) -> Option<String> {
    let leaf = project?
        .trim()
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()?;
    let name = clean(leaf, 48);
    (!matches!(name.as_str(), "" | "." | "..") && !name.ends_with(':')).then_some(name)
}

pub(super) fn approval_is_ambiguous<'a>(
    task_id: &str,
    tool: &str,
    project: Option<&str>,
    action_label: &str,
    waiting_overflow: bool,
    peers: impl IntoIterator<Item = (&'a str, &'a str, Option<&'a str>, Option<&'a str>)>,
) -> bool {
    project.is_none_or(|p| p.trim().is_empty())
        || waiting_overflow
        || peers
            .into_iter()
            .any(|(other_id, other_tool, other_project, other_label)| {
                other_id != task_id
                    && other_tool == tool
                    && other_project == project
                    && other_label == Some(action_label)
            })
}

pub(super) fn public_approval_is_ambiguous(
    task: &PublicLiveTask,
    tasks: &[PublicLiveTask],
    counts: LiveCounts,
) -> bool {
    let Some(approval) = &task.approval else {
        return false;
    };
    if task.phase != TaskPhase::WaitingApproval {
        return false;
    }
    let projected_waiting = tasks
        .iter()
        .filter(|t| {
            matches!(
                t.phase,
                TaskPhase::WaitingApproval | TaskPhase::WaitingInput
            )
        })
        .count();
    let waiting_overflow = usize::from(counts.waiting) > projected_waiting;
    approval_is_ambiguous(
        &task.id,
        task.tool,
        task.project.as_deref(),
        &approval.action_label,
        waiting_overflow,
        tasks.iter().map(|other| {
            (
                other.id.as_str(),
                other.tool,
                other.project.as_deref(),
                (other.phase == TaskPhase::WaitingApproval)
                    .then(|| other.approval.as_ref().map(|a| a.action_label.as_str()))
                    .flatten(),
            )
        }),
    )
}

impl ActiveTask {
    pub fn new(dedup_key: TaskKey, tool: AgentTool, jump: JumpTarget, now: Instant) -> Self {
        let channel = match dedup_key {
            TaskKey::T3 { .. } => Channel::T3,
            TaskKey::Cli { .. } => Channel::Hook,
        };
        Self {
            id: String::new(),
            dedup_key,
            channel,
            tool,
            jump,
            title: String::new(),
            project: None,
            subagents: 0,
            phase: TaskPhase::Running,
            approval: None,
            started_at: now,
            updated_at: now,
            expires_at: None,
        }
    }

    fn public(&self, now: Instant, inline: bool, ambiguous: bool) -> PublicLiveTask {
        let approval = self.approval.as_ref().map(|request| {
            let deny_allowed = inline
                && self.channel == Channel::Hook
                && matches!(request.inline_mode, InlineDecisionMode::Allowed { .. });
            let allow_allowed = deny_allowed && !ambiguous;
            let armed = matches!(request.inline_mode, InlineDecisionMode::Allowed { armed_at } if now >= armed_at);
            PublicApproval {
                request_id: request.request_id.clone(),
                action_label: request.action_label.clone(),
                can_inline_allow: allow_allowed,
                can_inline_deny: deny_allowed,
                high_risk: request.inline_mode == InlineDecisionMode::HighRiskTerminalOnly,
                armed: allow_allowed && armed,
            }
        });
        let end = if self.phase.active() {
            now
        } else {
            self.updated_at
        };
        PublicLiveTask {
            id: self.id.clone(),
            channel: self.channel,
            tool: self.tool.slug(),
            tool_label: clean(self.tool.display_name(), 28),
            title: self.title.clone(),
            project: self.project.clone(),
            subagents: self.subagents,
            phase: self.phase,
            elapsed_secs: end.saturating_duration_since(self.started_at).as_secs(),
            approval,
        }
    }
}

/// Urgent edges are ready on the same reporter pass. Only completions wait
/// for a fixed (not sliding) merge window. Each batch is consumed once.
pub(super) struct LiveAlertEvent {
    pub phase: TaskPhase,
    pub items: Vec<AlertItem>,
}

pub(super) struct AlertItem {
    pub id: String,
    pub tool: AgentTool,
    pub project: Option<String>,
}

#[derive(Default)]
pub(super) struct TaskHub {
    next_id: u64,
    tasks: HashMap<TaskKey, ActiveTask>,
    native_to_t3: HashMap<String, String>,
    recent: HashMap<(AgentTool, Option<String>), Instant>,
    alerts: BTreeMap<TaskPhase, (Instant, LiveAlertEvent)>,
}

impl TaskHub {
    fn active_approval_is_ambiguous(
        task: &ActiveTask,
        all: &[&ActiveTask],
        waiting_overflow: bool,
    ) -> bool {
        let Some(approval) = &task.approval else {
            return false;
        };
        if task.phase != TaskPhase::WaitingApproval {
            return false;
        }
        approval_is_ambiguous(
            &task.id,
            task.tool.slug(),
            task.project.as_deref(),
            &approval.action_label,
            waiting_overflow,
            all.iter().map(|other| {
                (
                    other.id.as_str(),
                    other.tool.slug(),
                    other.project.as_deref(),
                    (other.phase == TaskPhase::WaitingApproval)
                        .then(|| other.approval.as_ref().map(|a| a.action_label.as_str()))
                        .flatten(),
                )
            }),
        )
    }

    pub fn is_approval_ambiguous(&self, task_id: &str, now: Instant) -> bool {
        let all: Vec<&ActiveTask> = self
            .tasks
            .values()
            .filter(|t| t.expires_at.is_none_or(|at| at > now))
            .collect();
        let Some(task) = all.iter().copied().find(|t| t.id == task_id) else {
            return true;
        };
        let waiting = all
            .iter()
            .filter(|t| {
                matches!(
                    t.phase,
                    TaskPhase::WaitingApproval | TaskPhase::WaitingInput
                )
            })
            .count();
        Self::active_approval_is_ambiguous(task, &all, waiting > PROJECTED_MAX)
    }

    pub fn project(&self, now: Instant, inline: bool) -> (LiveCounts, Vec<PublicLiveTask>) {
        let mut counts = LiveCounts::default();
        let mut list = Vec::new();
        for task in self
            .tasks
            .values()
            .filter(|t| t.expires_at.is_none_or(|at| at > now))
        {
            counts.total = counts.total.saturating_add(1);
            list.push(task);
            let counter = match task.phase {
                TaskPhase::WaitingApproval | TaskPhase::WaitingInput => &mut counts.waiting,
                TaskPhase::Error => &mut counts.error,
                TaskPhase::Running => &mut counts.running,
                TaskPhase::Completed => continue,
            };
            *counter = counter.saturating_add(1);
        }
        list.sort_unstable_by_key(|t| (t.phase.priority(), std::cmp::Reverse(t.updated_at), &t.id));
        let projected_waiting = list
            .iter()
            .take(PROJECTED_MAX)
            .filter(|t| {
                matches!(
                    t.phase,
                    TaskPhase::WaitingApproval | TaskPhase::WaitingInput
                )
            })
            .count();
        let waiting_overflow = usize::from(counts.waiting) > projected_waiting;
        let projected = list
            .iter()
            .take(PROJECTED_MAX)
            .map(|t| {
                let ambiguous = Self::active_approval_is_ambiguous(t, &list, waiting_overflow);
                t.public(now, inline, ambiguous)
            })
            .collect();
        (counts, projected)
    }

    pub fn should_suppress_t87(&self, client: Client, project: Option<&str>, now: Instant) -> bool {
        let tool = match client {
            Client::Claude => AgentTool::Claude,
            Client::Codex => AgentTool::Codex,
        };
        let project = project_key(project);
        self.recent
            .get(&(tool, project))
            .is_some_and(|at| now.saturating_duration_since(*at) < T87_WINDOW)
    }

    /// T111-3 supplies vetted metadata only (never argv). Host routing is
    /// stronger than native-id matching, including before B's first sample.
    pub fn upsert_hook(
        &mut self,
        mut task: ActiveTask,
        host_is_t3: bool,
        settings: &Settings,
        now: Instant,
    ) {
        let TaskKey::Cli { session_id, .. } = &task.dedup_key else {
            return;
        };
        if settings.t3_live_enabled && (host_is_t3 || self.native_to_t3.contains_key(session_id)) {
            self.remove(&task.dedup_key);
            return;
        }
        if host_is_t3 {
            task.jump = JumpTarget::T3App;
        }
        // A heartbeat or stop marker may have no independent start time.
        if let Some(old) = self.tasks.get(&task.dedup_key)
            && old.phase.active()
            && old.expires_at.is_none_or(|end| end > now)
        {
            task.started_at = task.started_at.min(old.started_at);
            if task.project.is_none() {
                task.project.clone_from(&old.project);
            }
        }
        self.upsert(task, settings, now);
    }

    pub fn replace_t3(
        &mut self,
        tasks: Vec<ActiveTask>,
        native: HashMap<String, String>,
        settings: &Settings,
        now: Instant,
    ) {
        self.native_to_t3 = native
            .into_iter()
            .map(|(id, thread)| (session_key(&id), thread))
            .collect();
        let keys: HashSet<_> = tasks.iter().map(|t| &t.dedup_key).collect();
        let stale: Vec<_> = self
            .tasks
            .iter()
            .filter(|&(key, t)| match key {
                TaskKey::Cli { session_id, .. } => {
                    self.native_to_t3.contains_key(session_id) || t.jump == JumpTarget::T3App
                }
                TaskKey::T3 { .. } => t.phase.active() && !keys.contains(key),
            })
            .map(|(key, _)| key.clone())
            .collect();
        for key in stale {
            self.remove(&key);
        }
        for task in tasks {
            self.upsert(task, settings, now);
        }
    }

    pub fn clear_t3(&mut self) {
        self.native_to_t3.clear();
        self.tasks.retain(|_, t| t.channel != Channel::T3);
        self.alerts.retain(|_, (_, event)| {
            event
                .items
                .retain(|a| self.tasks.values().any(|t| t.id == a.id));
            !event.items.is_empty()
        });
    }

    fn upsert(&mut self, mut task: ActiveTask, settings: &Settings, now: Instant) {
        use TaskPhase::*;
        let key = task.dedup_key.clone();
        task.project = project_key(task.project.as_deref());
        if matches!(task.tool, AgentTool::Claude | AgentTool::Codex) {
            self.recent
                .insert((task.tool.clone(), task.project.clone()), now);
        }
        let old = self.tasks.get(&key);
        if let Some(t) = old
            && t.phase.active()
            && task.started_at == now
            && matches!(task.phase, WaitingApproval | WaitingInput)
        {
            task.started_at = t.started_at;
        }
        if task.phase == Completed
            && now.saturating_duration_since(task.started_at).as_secs()
                < settings.done_min_duration_secs
        {
            self.remove(&key);
            return;
        }
        task.title = if task.title.contains(['/', '\\']) {
            String::new()
        } else {
            clean(&task.title, 28)
        };
        if task.title.is_empty() {
            task.title = clean(task.tool.display_name(), 28);
        }
        if task.phase != WaitingApproval {
            task.approval = None;
        }
        if let Some(request) = &mut task.approval {
            if !identifier(&request.request_id) {
                request.request_id.clear();
                request.inline_mode = InlineDecisionMode::JumpOnly;
            }
            request.action_label = if request.action_label.contains(['/', '\\']) {
                String::new()
            } else {
                clean(&request.action_label, 160).chars().take(80).collect()
            };
            if task.channel == Channel::T3 || request.action_label.is_empty() {
                request.inline_mode = InlineDecisionMode::JumpOnly;
            }
            if let InlineDecisionMode::Allowed { armed_at } = &mut request.inline_mode {
                *armed_at = old
                    .and_then(|t| t.approval.as_ref())
                    .and_then(|prev| match prev.inline_mode {
                        InlineDecisionMode::Allowed { armed_at }
                            if prev.request_id == request.request_id
                                && prev.action_label == request.action_label =>
                        {
                            Some(armed_at)
                        }
                        _ => None,
                    })
                    .unwrap_or(now + ARM);
            }
        }
        let entered = old.is_none_or(|t| t.phase != task.phase || t.approval != task.approval);
        if let Some(t) = old {
            task.id.clone_from(&t.id);
            // A projection refresh isn't a heartbeat from every thread.
            if !entered
                && (!task.phase.active()
                    || (task.channel == Channel::T3
                        && task.subagents == t.subagents
                        && task.title == t.title
                        && task.jump == t.jump
                        && task.project == t.project
                        && task.tool == t.tool
                        && task.started_at == t.started_at))
            {
                return;
            }
        } else {
            self.next_id += 1;
            task.id = format!("t_{}", self.next_id);
        }
        task.updated_at = now;
        task.expires_at = match task.phase {
            Error => Some(now + ERROR),
            Completed => Some(now + COMPLETED),
            Running if task.channel == Channel::Hook => Some(now + HOOK_LEASE),
            _ => None,
        };
        if entered {
            self.cancel_alert(&task.id);
            if task.phase != Running && (task.phase != Completed || settings.agent_done_reminder) {
                let (_, burst) = self.alerts.entry(task.phase).or_insert_with(|| {
                    let due = if task.phase == Completed {
                        now + super::notice::MERGE
                    } else {
                        now
                    };
                    (
                        due,
                        LiveAlertEvent {
                            phase: task.phase,
                            items: Vec::new(),
                        },
                    )
                });
                burst.items.push(AlertItem {
                    id: task.id.clone(),
                    tool: task.tool.clone(),
                    project: task.project.clone(),
                });
            }
        }
        self.tasks.insert(key, task);
    }

    fn cancel_alert(&mut self, id: &str) {
        self.alerts.retain(|_, (_, e)| {
            e.items.retain(|item| item.id != id);
            !e.items.is_empty()
        });
    }

    pub fn cancel_done(&mut self) {
        self.alerts.remove(&TaskPhase::Completed);
    }

    pub fn get(&self, key: &TaskKey) -> Option<&ActiveTask> {
        self.tasks.get(key)
    }

    pub fn by_id(&self, id: &str) -> Option<&ActiveTask> {
        self.tasks.values().find(|t| t.id == id)
    }

    pub fn downgrade(&mut self, key: &TaskKey) {
        if let Some(p) = self.tasks.get_mut(key).and_then(|t| t.approval.as_mut())
            && matches!(p.inline_mode, InlineDecisionMode::Allowed { .. })
        {
            p.inline_mode = InlineDecisionMode::JumpOnly;
        }
    }

    pub fn retain_hooks(&mut self, keep: impl Fn(&str) -> bool) {
        let removed: Vec<_> = self
            .tasks
            .keys()
            .filter(|key| matches!(key, TaskKey::Cli { tool, .. } if !keep(tool)))
            .cloned()
            .collect();
        for key in removed {
            self.remove(&key);
        }
    }

    pub fn remove(&mut self, key: &TaskKey) {
        if let Some(t) = self.tasks.remove(key) {
            self.cancel_alert(&t.id);
        }
    }

    pub fn dismiss(&mut self, id: &str) -> bool {
        let Some(key) = self
            .tasks
            .values()
            .find(|t| t.id == id && !t.phase.active())
            .map(|t| t.dedup_key.clone())
        else {
            return false;
        };
        self.remove(&key);
        true
    }

    pub fn focus(&mut self, id: &str) -> Option<JumpTarget> {
        let task = self.tasks.values().find(|t| t.id == id)?;
        let jump = task.jump.clone();
        if task.phase == TaskPhase::Error {
            self.dismiss(id);
        }
        Some(jump)
    }

    pub fn advance(&mut self, now: Instant) -> (Option<Instant>, Vec<LiveAlertEvent>) {
        let ready = self
            .alerts
            .extract_if(.., |_, (due, _)| *due <= now)
            .map(|(_, (_, e))| e)
            .collect();
        self.tasks
            .retain(|_, t| t.expires_at.is_none_or(|at| at > now));
        self.recent
            .retain(|_, at| now.saturating_duration_since(*at) < T87_WINDOW);
        let next = self
            .alerts
            .values()
            .map(|(at, _)| *at)
            .chain(self.tasks.values().filter_map(|t| {
                if let Some(PendingApproval {
                    inline_mode: InlineDecisionMode::Allowed { armed_at },
                    ..
                }) = &t.approval
                    && *armed_at > now
                {
                    return Some(*armed_at);
                }
                t.expires_at
            }))
            .min();
        (next, ready)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        Data, Prefs, SettingsPatch, State, SystemNotificationMode, snapshot_changed,
    };
    use super::*;
    use TaskPhase::*;
    use chrono::Utc;
    use serde_json::json;

    fn hook(id: &str, phase: TaskPhase, now: Instant) -> ActiveTask {
        let mut task = ActiveTask::new(
            TaskKey::Cli {
                tool: "codex".into(),
                session_id: session_key(id),
            },
            AgentTool::Codex,
            JumpTarget::TerminalHost {
                host_pid: Some(912345),
                bundle_id: Some("private.app".into()),
                project_hint: Some("/private/nonpublic".into()),
            },
            now - Duration::from_secs(60),
        );
        task.title = id.to_owned();
        task.project = Some("/secret/Fixture".into());
        task.phase = phase;
        task
    }

    #[test]
    fn audio_and_banners_share_a_single_merged_event_and_skip_suspended_edges() {
        let now = Instant::now();
        let utc = Utc::now();
        let mut d = Data::new(Prefs::default());
        d.prefs.settings.sound_enabled = true;
        d.prefs.settings.system_notification_mode = SystemNotificationMode::Always;
        let settings = d.prefs.settings.clone();
        for id in ["a", "b"] {
            d.hub
                .upsert_hook(hook(id, Completed, now), false, &settings, now);
        }
        assert!(d.advance_alerts(now, utc).1.is_empty());
        let due = now + super::super::notice::MERGE;
        assert_eq!(d.advance_alerts(due, utc).1, [(Completed, 2)]);
        assert!(d.notices.current(due).is_some());
        assert!(d.advance_alerts(due, utc).1.is_empty());
        d.screen_suspended = true;
        d.hub
            .upsert_hook(hook("c", Error, due), false, &settings, due);
        assert!(d.advance_alerts(due, utc).1.is_empty());
        d.screen_suspended = false;
        assert!(d.advance_alerts(due, utc).1.is_empty());
        d.hub
            .upsert_hook(hook("d", WaitingInput, due), false, &settings, due);
        assert_eq!(d.advance_alerts(due, utc).1, [(WaitingInput, 1)]);
    }

    #[test]
    fn snapshot_legacy_states_priority_elapsed_and_truncation() {
        let mut d = Data::new(Prefs::default());
        let now = Instant::now();
        let utc = Utc::now();
        let original = d.snapshot(now, utc);
        assert_eq!(original.state, State::Idle);
        assert_eq!(original.live_pose, None);
        assert_eq!(original.live_counts, LiveCounts::default());
        assert!(original.live_tasks.is_empty());
        let settings = Settings::default();
        d.today = Some(0.0);
        assert_eq!(d.snapshot(now, utc).state, State::Sleeping);
        d.hub
            .upsert_hook(hook("done", Completed, now), false, &settings, now);
        d.hub
            .upsert_hook(hook("work", Running, now), false, &settings, now);
        assert_eq!(d.snapshot(now, utc).state, State::Working);
        let day = utc.date_naive();
        d.day = Some(day);
        d.today = Some(100.0);
        d.growth = Some(super::super::history::History {
            day,
            zone: chrono_tz::UTC,
            today_active: true,
            mean: 99.0,
            previous_record: 0,
            growth: Default::default(),
        });
        assert_eq!(d.snapshot(now, utc).state, State::Thinking);
        d.hub
            .upsert_hook(hook("oops", Error, now), false, &settings, now);
        let error = d.snapshot(now, utc);
        assert_eq!(error.state, State::Attention);
        assert_eq!(error.live_pose, Some(LivePose::Error));
        d.hub
            .upsert_hook(hook("review", WaitingApproval, now), false, &settings, now);
        let later = now + Duration::from_secs(1);
        d.hub
            .upsert_hook(hook("question", WaitingInput, now), false, &settings, later);
        let s = d.snapshot(later, utc);
        assert_eq!(s.live_pose, Some(LivePose::Waiting));
        assert_eq!(s.state, State::Attention);
        assert!(s.activity.is_none());
        assert_eq!(
            s.live_tasks.iter().map(|t| t.phase).collect::<Vec<_>>(),
            [WaitingInput, WaitingApproval, Error, Running, Completed]
        );
        assert_eq!(s.live_tasks[0].elapsed_secs, 61);
        assert_eq!(s.live_tasks[4].elapsed_secs, 60);
        for n in 0..7 {
            d.hub.upsert_hook(
                hook(&format!("work{n}"), Running, now),
                false,
                &settings,
                later,
            );
        }
        let json = serde_json::to_value(d.snapshot(later, utc)).unwrap();
        assert_eq!(
            json["liveCounts"],
            json!({"waiting":2,"error":1,"running":8,"total":12})
        );
        assert_eq!(json["livePose"], "waiting");
        assert_eq!(json["liveTasks"].as_array().unwrap().len(), 8);
        assert_eq!(json["liveTasks"][0]["phase"], "waitingInput");
        assert_eq!(json["liveTasks"][0]["toolLabel"], "Codex");
        assert_eq!(json["liveTasks"][0]["project"], "Fixture");
        assert_eq!(json["liveTasks"][7]["phase"], "running");
        assert_eq!(json["liveTasks"][0].as_object().unwrap().len(), 10);
        for bad in [
            "912345",
            "private.app",
            "/private",
            "secret",
            "sessionId",
            "jump",
            "startedAt",
        ] {
            assert!(!json.to_string().contains(bad));
        }
    }

    #[test]
    fn snapshot_ignores_elapsed_ticks_but_emits_task_changes_and_arming() {
        let mut d = Data::new(Prefs::default());
        d.prefs.settings.inline_approval_enabled = true;
        let now = Instant::now();
        let utc = Utc::now();
        let mut request = hook("review", WaitingApproval, now);
        request.approval = Some(PendingApproval {
            request_id: "req".into(),
            action_label: "Review".into(),
            inline_mode: InlineDecisionMode::Allowed { armed_at: now },
        });
        for task in [request, hook("work", Running, now)] {
            d.hub.upsert_hook(task, false, &d.prefs.settings, now);
        }
        let initial = (d.lifetime, d.snapshot(now, utc));
        let armed = (d.lifetime, d.snapshot(now + ARM, utc + ARM));
        assert!(snapshot_changed(d.lifetime, Some(&initial), &armed.1));

        let tick = ARM + Duration::from_millis(1200);
        let next = d.snapshot(now + tick, utc + tick);
        assert_eq!(next.live_tasks.len(), 2);
        assert!(next.live_tasks.iter().all(|t| t.elapsed_secs == 61));
        assert!(!snapshot_changed(d.lifetime, Some(&armed), &next));
        assert!(snapshot_changed(d.lifetime + 1, Some(&armed), &next));

        let check = |edit: fn(&mut PublicLiveTask)| {
            let mut changed = next.clone();
            edit(&mut changed.live_tasks[0]);
            assert!(snapshot_changed(d.lifetime, Some(&armed), &changed));
        };
        check(|t| t.phase = WaitingInput);
        check(|t| t.subagents += 1);
        check(|t| t.approval.as_mut().unwrap().request_id = "another".into());
        check(|t| t.title.push('!'));
    }

    #[test]
    fn host_native_id_and_t87_are_independent_dedup_layers() {
        let now = Instant::now();
        let mut hub = TaskHub::default();
        let mut settings = Settings {
            t3_live_enabled: true,
            ..Default::default()
        };
        let cli = hook("native-private", Running, now);
        hub.upsert_hook(cli.clone(), true, &settings, now);
        assert!(hub.tasks.is_empty());
        settings.t3_live_enabled = false;
        hub.upsert_hook(cli.clone(), true, &settings, now);
        assert_eq!(hub.focus("t_1"), Some(JumpTarget::T3App));
        assert!(!hub.dismiss("t_1"));
        hub.upsert_hook(cli.clone(), false, &settings, now);
        settings.t3_live_enabled = true;
        let t3 = ActiveTask::new(
            TaskKey::T3 {
                thread_id: "parent".into(),
            },
            AgentTool::Claude,
            JumpTarget::T3App,
            now,
        );
        hub.replace_t3(
            vec![t3],
            HashMap::from([("native-private".into(), "parent".into())]),
            &settings,
            now,
        );
        hub.upsert_hook(cli.clone(), false, &settings, now);
        let (counts, tasks) = hub.project(now, false);
        assert_eq!(counts.total, 1);
        assert_eq!(tasks[0].channel, Channel::T3);
        assert_eq!(tasks[0].id, "t_2");
        assert!(hub.should_suppress_t87(Client::Claude, None, now));
        assert!(!hub.should_suppress_t87(Client::Claude, Some("Fixture"), now));
        assert!(hub.should_suppress_t87(
            Client::Codex,
            Some("Fixture"),
            now + Duration::from_secs(299)
        ));
        assert!(!hub.should_suppress_t87(Client::Codex, Some("Other"), now));
        assert!(!hub.should_suppress_t87(Client::Codex, Some("Fixture"), now + T87_WINDOW));
        hub.clear_t3();
        hub.upsert_hook(cli, false, &settings, now + Duration::from_secs(299));
        assert!(hub.should_suppress_t87(Client::Codex, Some("Fixture"), now + T87_WINDOW));
        assert_eq!(hub.project(now, false).0.total, 1);
    }

    #[test]
    fn approvals_are_clean_armed_once_and_never_armed_for_high_risk() {
        let now = Instant::now();
        let mut hub = TaskHub::default();
        let mut task = hook("req", WaitingApproval, now);
        task.title = format!("\0\u{061c}{}\n\u{202e}", "鲸".repeat(42));
        task.project = Some(format!("C:\\users\\me\\\u{2066}{}\n", "x".repeat(200)));
        task.approval = Some(PendingApproval {
            request_id: "req-1".into(),
            action_label: format!("ok\u{202e}\n{}", "x".repeat(100)),
            inline_mode: InlineDecisionMode::Allowed { armed_at: now },
        });
        let settings = Settings::default();
        hub.upsert_hook(task.clone(), false, &settings, now);
        assert_eq!(hub.advance(now).0, Some(now + ARM));
        let before = now + Duration::from_millis(399);
        hub.upsert_hook(task.clone(), false, &settings, before);
        let public = hub.project(before, true).1.remove(0);
        assert_eq!(public.title, "鲸".repeat(14));
        assert_eq!(public.project, Some("x".repeat(48)));
        let approval = public.approval.unwrap();
        assert!(!approval.armed);
        assert_eq!(approval.action_label, format!("ok{}", "x".repeat(78)));
        let approval =
            |hub: &TaskHub, at, inline| hub.project(at, inline).1.remove(0).approval.unwrap();
        let armed = approval(&hub, now + ARM, true);
        assert!(armed.armed && armed.can_inline_allow && armed.can_inline_deny && !armed.high_risk);
        assert_eq!(
            serde_json::to_value(&armed)
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            6
        );
        assert!(!approval(&hub, now + ARM, false).armed);
        task.approval.as_mut().unwrap().request_id = "req-2".into();
        hub.upsert_hook(task.clone(), false, &settings, now + ARM);
        assert!(!approval(&hub, now + ARM, true).armed);
        task.approval.as_mut().unwrap().inline_mode = InlineDecisionMode::HighRiskTerminalOnly;
        hub.upsert_hook(task, false, &settings, now + ARM);
        let risky = approval(&hub, now + ARM * 2, true);
        assert!(
            risky.high_risk && !risky.armed && !risky.can_inline_allow && !risky.can_inline_deny
        );
    }

    #[test]
    fn leases_restarts_dismiss_and_focus_clear_only_terminal_phases() {
        let now = Instant::now();
        let settings = Settings::default();
        let mut hub = TaskHub::default();
        for (phase, ttl) in [
            (Running, HOOK_LEASE),
            (Error, ERROR),
            (Completed, COMPLETED),
        ] {
            hub.upsert_hook(hook("lease", phase, now), false, &settings, now);
            hub.advance(now + ttl - Duration::from_millis(1));
            assert_eq!(hub.tasks.len(), 1);
            hub.advance(now + ttl);
            assert!(hub.tasks.is_empty());
        }
        hub.upsert_hook(hook("err", Error, now), false, &settings, now);
        let id = hub.project(now, false).1.remove(0).id;
        assert!(hub.focus(&id).is_some());
        assert!(hub.tasks.is_empty());
        hub.upsert_hook(hook("err", Error, now), false, &settings, now);
        let id = hub.project(now, false).1.remove(0).id;
        hub.upsert_hook(hook("err", Running, now), false, &settings, now);
        assert_eq!(hub.project(now, false).0.running, 1);
        assert!(!hub.dismiss(&id));
        hub.upsert_hook(hook("err", Completed, now), false, &settings, now);
        assert!(hub.dismiss(&id));
        assert!(hub.advance(now + COMPLETED).1.is_empty());
    }

    #[test]
    fn hook_heartbeats_extend_lease_not_start_time_and_disabled_wave_stays_off() {
        let now = Instant::now();
        let mut hub = TaskHub::default();
        let settings = Settings {
            agent_done_reminder: false,
            ..Default::default()
        };
        let mut task = hook("live", Running, now);
        task.started_at = now;
        hub.upsert_hook(task.clone(), false, &settings, now);
        let beat = now + Duration::from_secs(540);
        task.started_at = beat;
        hub.upsert_hook(task.clone(), false, &settings, beat);
        let finish = now + HOOK_LEASE;
        hub.advance(finish);
        assert_eq!(hub.project(finish, false).1[0].elapsed_secs, 600);
        task.started_at = finish;
        task.phase = Completed;
        task.project = None;
        hub.upsert_hook(task, false, &settings, finish);
        assert_eq!(hub.project(finish, false).1[0].elapsed_secs, 600);
        assert!(hub.should_suppress_t87(Client::Codex, Some("Fixture"), finish));
        assert!(hub.advance(finish + COMPLETED).1.is_empty());
    }

    #[test]
    fn urgent_alerts_are_immediate_and_only_completions_wait_for_a_fixed_window() {
        let now = Instant::now();
        let mut hub = TaskHub::default();
        let tasks = [WaitingApproval, WaitingInput, Error, Completed]
            .map(|phase| hook(&format!("{phase:?}"), phase, now));
        for t in &tasks {
            hub.upsert_hook(t.clone(), false, &Settings::default(), now);
        }
        let (next, urgent) = hub.advance(now);
        assert_eq!(
            urgent
                .iter()
                .map(|e| (e.phase, e.items.len()))
                .collect::<Vec<_>>(),
            [(WaitingApproval, 1), (WaitingInput, 1), (Error, 1)]
        );
        let due = now + Duration::from_secs(10);
        assert_eq!(next, Some(due));
        for t in tasks {
            hub.upsert_hook(t, false, &Settings::default(), now + Duration::from_secs(4));
        }
        hub.upsert_hook(
            hook("more", Completed, now),
            false,
            &Settings::default(),
            now + Duration::from_secs(9),
        );
        assert!(hub.advance(due - Duration::from_millis(1)).1.is_empty());
        let (_, events) = hub.advance(due);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].phase, Completed);
        assert_eq!(events[0].items.len(), 2);
        assert!(hub.advance(now + Duration::from_secs(30)).1.is_empty());
    }

    #[test]
    fn legacy_prefs_roundtrip_and_duration_validation() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("pet.json"),
            r#"{"enabled":true,"size":"small"}"#,
        )
        .unwrap();
        let mut prefs = Prefs::load(dir.path());
        let s = &prefs.settings;
        assert!(
            s.enabled
                && !s.t3_live_enabled
                && !s.hook_claude_enabled
                && !s.hook_codex_enabled
                && !s.hook_qoder_enabled
                && !s.inline_approval_enabled
                && !s.sound_enabled
        );
        assert_eq!(s.done_min_duration_secs, 60);
        assert_eq!(s.system_notification_mode, SystemNotificationMode::Off);
        for n in [0, 1, 14, 15, 16, 59, 60, 61, u64::MAX] {
            let p: SettingsPatch =
                serde_json::from_value(json!({"doneMinDurationSecs":n})).unwrap();
            assert_eq!(p.valid(), matches!(n, 0 | 15 | 60));
        }
        let patch:SettingsPatch = serde_json::from_value(json!({
            "t3LiveEnabled":true,"hookClaudeEnabled":true,"hookCodexEnabled":true,"hookQoderEnabled":true,
            "inlineApprovalEnabled":true,"doneMinDurationSecs":15,"soundEnabled":true,"systemNotificationMode":"whenOccluded"
        })).unwrap();
        assert!(patch.valid());
        assert!(patch.merge(&mut prefs).is_err());
        // Installation is a separate, explicit command. A patch may echo
        // already-installed clients but cannot install or re-enable them.
        prefs.settings.hook_claude_enabled = true;
        prefs.settings.hook_codex_enabled = true;
        prefs.settings.hook_qoder_enabled = true;
        patch.merge(&mut prefs).unwrap();
        prefs.save(dir.path()).unwrap();
        let read = Prefs::load(dir.path());
        assert_eq!(prefs, read);
        assert!(
            read.settings.hook_claude_enabled
                && read.settings.hook_codex_enabled
                && read.settings.hook_qoder_enabled
                && read.settings.t3_live_enabled
                && read.settings.inline_approval_enabled
                && read.settings.sound_enabled
        );
        assert_eq!(read.settings.done_min_duration_secs, 15);
        assert_eq!(
            read.settings.system_notification_mode,
            SystemNotificationMode::WhenOccluded
        );
        assert!(
            !std::fs::read_to_string(dir.path().join("pet.json"))
                .unwrap()
                .contains("liveTasks")
        );
    }

    #[test]
    fn poll_generation_follows_open_settings_lock_and_suspend() {
        let mut d = Data::new(Prefs::default());
        d.prefs.settings.enabled = true;
        d.prefs.settings.t3_live_enabled = true;
        d.sync_turn_gate();
        assert!(!d.t3_enabled && d.t3_poll.is_none());
        d.open = true;
        d.sync_turn_gate();
        let epoch = d.t3_epoch;
        assert!(d.t3_enabled && d.t3_poll.is_some());
        d.screen_suspended = true;
        d.sync_turn_gate();
        assert!(!d.t3_enabled && d.t3_poll.is_none());
        d.screen_suspended = false;
        d.sync_turn_gate();
        assert!(d.t3_epoch > epoch && d.t3_poll.is_some());
        d.suspended = true;
        d.sync_turn_gate();
        assert!(!d.t3_enabled);
        d.suspended = false;
        d.prefs.settings.t3_live_enabled = false;
        d.sync_turn_gate();
        assert!(!d.t3_enabled);
    }

    #[test]
    fn full_set_ambiguity_checks_missing_project_duplicates_beyond_projection_and_waiting_overflow()
    {
        let mut hub = TaskHub::default();
        let settings = Settings::default();
        let now = Instant::now();
        let armed = now + ARM;
        let approval_task = |id: &str, project: Option<&str>, action: &str, at: Instant| {
            let mut task = hook(id, WaitingApproval, at);
            task.project = project.map(str::to_owned);
            task.approval = Some(PendingApproval {
                request_id: format!("req-{id}"),
                action_label: action.into(),
                inline_mode: InlineDecisionMode::Allowed { armed_at: at },
            });
            task
        };

        // 1. Missing project is ambiguous even alone.
        hub.upsert_hook(
            approval_task("no-proj", None, "Read", now),
            false,
            &settings,
            now,
        );
        let (_, projected) = hub.project(armed, true);
        let a = projected[0].approval.as_ref().unwrap();
        assert!(!a.can_inline_allow && a.can_inline_deny && !a.armed);
        assert!(hub.is_approval_ambiguous(&projected[0].id, armed));
        hub.remove(&TaskKey::Cli {
            tool: "codex".into(),
            session_id: session_key("no-proj"),
        });

        // 2. Duplicate across row 0 and row 4 (beyond 4-row card) marks both ambiguous,
        //    leaving distinct siblings inline-allowable.
        for (i, (id, proj)) in [
            ("d1", "/p/Dup"),
            ("u1", "/p/One"),
            ("u2", "/p/Two"),
            ("u3", "/p/Three"),
            ("d2", "/p/Dup"),
        ]
        .into_iter()
        .enumerate()
        {
            let at = now + Duration::from_millis(i as u64);
            hub.upsert_hook(
                approval_task(id, Some(proj), "Read", at),
                false,
                &settings,
                at,
            );
        }
        let check_at = now + ARM + Duration::from_millis(20);
        let (counts, projected) = hub.project(check_at, true);
        assert_eq!(counts.waiting, 5);
        assert_eq!(projected.len(), 5);
        for task in &projected {
            let a = task.approval.as_ref().unwrap();
            let dup = task.project.as_deref() == Some("Dup");
            assert_eq!(a.can_inline_allow, !dup, "{task:?}");
            assert!(a.can_inline_deny);
            assert_eq!(a.armed, !dup);
            assert_eq!(hub.is_approval_ambiguous(&task.id, check_at), dup);
        }

        // 3. Adding enough unique waiting approvals to exceed PROJECTED_MAX (8) marks
        //    every waiting task ambiguous (including tasks beyond index 7).
        let mut hub9 = TaskHub::default();
        let mut all_ids = Vec::new();
        for i in 0..=PROJECTED_MAX {
            let id = format!("w{i}");
            let proj = format!("/p/Unique{i}");
            let at = now + Duration::from_millis(i as u64);
            hub9.upsert_hook(
                approval_task(&id, Some(&proj), "Read", at),
                false,
                &settings,
                at,
            );
            all_ids.push(
                hub9.get(&TaskKey::Cli {
                    tool: "codex".into(),
                    session_id: session_key(&id),
                })
                .unwrap()
                .id
                .clone(),
            );
        }
        let (counts9, projected9) = hub9.project(check_at, true);
        assert_eq!(usize::from(counts9.waiting), PROJECTED_MAX + 1);
        assert_eq!(projected9.len(), PROJECTED_MAX);
        for task in &projected9 {
            let a = task.approval.as_ref().unwrap();
            assert!(!a.can_inline_allow && a.can_inline_deny && !a.armed);
        }
        for id in &all_ids {
            assert!(hub9.is_approval_ambiguous(id, check_at));
        }
    }
}
