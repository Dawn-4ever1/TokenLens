//! T111 channel B. One short read transaction per changed projection. No
//! collector watcher, persistent connection, raw payload or transcript reads.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Result};
use serde::Serialize;

use super::tasks::{
    ActiveTask, AgentTool, InlineDecisionMode, JumpTarget, PendingApproval, TaskKey, TaskPhase,
};

const BUSY: Duration = Duration::from_millis(1200);
const IDLE: Duration = Duration::from_secs(3);
const THROTTLE: Duration = Duration::from_secs(1);

pub(super) fn db_path(home: Option<&Path>) -> Option<PathBuf> {
    match home {
        Some(home) => collector_core::roots::t3_state_db_path(home, false),
        None => collector_core::roots::t3_state_db_path(&dirs::home_dir()?, true),
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum T3Status {
    Detected { running: bool },
    NotFound,
}

pub(super) fn desktop_unlocked() -> bool {
    #[cfg(windows)]
    {
        platform::unlocked()
    }
    #[cfg(not(windows))]
    {
        true
    }
}

pub(super) fn t3_status(path: Option<&Path>) -> T3Status {
    if path.and_then(Stamp::read).is_none() {
        return T3Status::NotFound;
    }
    T3Status::Detected {
        running: platform::window(false),
    }
}

/// Phase 1 activates the app only. Keep the exact (possibly child) thread
/// target private; never pass it to a shell, URL or another IPC client.
pub(super) fn focus_t3_window(_thread_id: Option<&str>) -> bool {
    platform::window(true)
}

#[cfg(target_os = "macos")]
mod platform {
    use objc2_app_kit::{NSApplicationActivationOptions, NSWorkspace};
    use objc2_foundation::ns_string;

    pub fn window(focus: bool) -> bool {
        let apps = NSWorkspace::sharedWorkspace().runningApplications();
        let target = apps
            .iter()
            .find(|app| app.bundleIdentifier().as_deref() == Some(ns_string!("com.t3tools.t3code")))
            .or_else(|| {
                apps.iter().find(|app| {
                    app.localizedName().is_some_and(|name| {
                        *name == *ns_string!("T3 Code") || *name == *ns_string!("T3 Code (Beta)")
                    })
                })
            });
        target.is_some_and(|app| {
            !focus
                || app.isActive()
                || app.activateWithOptions(NSApplicationActivationOptions::empty())
        })
    }
}

#[cfg(windows)]
mod platform {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HWND, LPARAM},
        System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
        },
        UI::WindowsAndMessaging::{
            EnumWindows, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SW_RESTORE,
            SetForegroundWindow, ShowWindowAsync,
        },
    };

    // This workspace enables Threading, but not the StationsAndDesktops
    // feature. A locked or disconnected desktop denies access to input.
    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> *mut std::ffi::c_void;
        fn CloseDesktop(desktop: *mut std::ffi::c_void) -> i32;
    }

    pub fn unlocked() -> bool {
        // SAFETY: request DESKTOP_READOBJECTS only; close our own handle.
        unsafe {
            let desktop = OpenInputDesktop(0, 0, 1);
            !desktop.is_null() && CloseDesktop(desktop) != 0
        }
    }

    unsafe extern "system" fn find(hwnd: HWND, out: LPARAM) -> i32 {
        // SAFETY: EnumWindows calls synchronously. out points to the caller's
        // HWND slot; the process handle lives only for the filename query.
        unsafe {
            let mut pid = 0;
            if IsWindowVisible(hwnd) == 0 || GetWindowThreadProcessId(hwnd, &mut pid) == 0 {
                return 1;
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return 1;
            }
            let mut path = [0u16; 1024];
            let mut len = path.len() as u32;
            let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len);
            CloseHandle(process);
            if ok != 0
                && String::from_utf16_lossy(&path[..len as usize])
                    .rsplit('\\')
                    .next()
                    .is_some_and(|name| name.eq_ignore_ascii_case("T3 Code.exe"))
            {
                *(out as *mut HWND) = hwnd;
                return 0;
            }
            1
        }
    }

    pub fn window(focus: bool) -> bool {
        let mut hwnd: HWND = std::ptr::null_mut();
        // SAFETY: find receives a live local pointer; the OS validates HWNDs.
        unsafe {
            EnumWindows(Some(find), (&mut hwnd as *mut HWND) as LPARAM);
            if hwnd.is_null() || !focus {
                return !hwnd.is_null();
            }
            if IsIconic(hwnd) != 0 {
                ShowWindowAsync(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd) != 0
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    pub fn window(_: bool) -> bool {
        false
    }
}

#[derive(PartialEq, Eq)]
struct Stamp {
    db: (u64, SystemTime),
    wal: Option<(u64, SystemTime)>,
}

impl Stamp {
    fn read(path: &Path) -> Option<Self> {
        let file = |m: fs::Metadata| {
            if !m.file_type().is_file() {
                return None;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return None;
                }
            }
            Some((m.len(), m.modified().ok()?))
        };
        let db = file(fs::symlink_metadata(path).ok()?)?;
        let mut wal = path.as_os_str().to_owned();
        wal.push("-wal");
        let wal = match fs::symlink_metadata(wal) {
            Ok(meta) => Some(file(meta)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return None,
        };
        Some(Self { db, wal })
    }
}

#[derive(Default)]
pub(super) struct Monitor {
    path: Option<PathBuf>,
    stamp: Option<Stamp>,
    sequence: Option<i64>,
    last_query: Option<Instant>,
    runs: HashMap<String, Run>,
    busy: bool,
    #[cfg(test)]
    opens: usize,
    #[cfg(test)]
    projections: usize,
}

#[derive(Default)]
pub(super) struct Frame {
    pub tasks: Vec<ActiveTask>,
    pub native: HashMap<String, String>,
}

struct Run {
    thread: String,
    start: Instant,
    wall: Option<DateTime<Utc>>,
    tool: AgentTool,
}

impl Monitor {
    pub fn interval(&self) -> Duration {
        if self.busy { BUSY } else { IDLE }
    }

    pub fn poll_home(
        &mut self,
        home: Option<&Path>,
        now: Instant,
        utc: DateTime<Utc>,
    ) -> Result<Option<Frame>> {
        #[cfg(windows)]
        if !platform::unlocked() {
            return Ok(self.reset());
        }
        self.poll(|| db_path(home), now, utc)
    }

    fn reset(&mut self) -> Option<Frame> {
        let changed = self.stamp.take().is_some();
        self.path = None;
        self.runs.clear();
        self.sequence = None;
        self.busy = false;
        changed.then(Frame::default)
    }

    /// A clean tick costs only the two gate-1 stats. Revalidate the roots
    /// before opening a changed file; on transient errors keep both gates
    /// dirty so a final write doesn't get lost.
    fn poll(
        &mut self,
        resolve: impl Fn() -> Option<PathBuf>,
        now: Instant,
        utc: DateTime<Utc>,
    ) -> Result<Option<Frame>> {
        let cached = self.path.is_some();
        let Some(path) = self.path.clone().or_else(&resolve) else {
            return Ok(self.reset());
        };
        let Some(stamp) = Stamp::read(&path) else {
            return Ok(self.reset());
        };
        if self.stamp.as_ref() == Some(&stamp) {
            return Ok(None);
        }
        if cached && resolve().as_ref() != Some(&path) {
            return Ok(self.reset());
        }
        self.path = Some(path.clone());
        #[cfg(test)]
        {
            self.opens += 1;
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW;
        let mut db = Connection::open_with_flags(path, flags)?;
        db.busy_timeout(Duration::from_millis(150))?;
        db.pragma_update(None, "query_only", "ON")?;
        db.pragma_update(None, "trusted_schema", "OFF")?;
        let tx = db.transaction()?;
        let sequence: Option<i64> = tx.query_row(
            "SELECT MAX(last_sequence) FROM orchestration_v2_projection_metadata",
            [],
            |r| r.get(0),
        )?;
        if self.stamp.is_some() && sequence == self.sequence {
            self.stamp = Some(stamp);
            return Ok(None);
        }
        if self
            .last_query
            .is_some_and(|at| now.saturating_duration_since(at) < THROTTLE)
        {
            // Leave the dirty stamp outstanding even if writing stops now.
            return Ok(None);
        }
        self.last_query = Some(now);
        #[cfg(test)]
        {
            self.projections += 1;
        }
        let previous = if sequence < self.sequence {
            &HashMap::new()
        } else {
            &self.runs
        };
        let (frame, runs) = project(&tx, previous, now, utc)?;
        self.runs = runs;
        self.busy = !self.runs.is_empty() || frame.tasks.iter().any(|t| t.phase.active());
        self.stamp = Some(stamp);
        self.sequence = sequence;
        Ok(Some(frame))
    }
}

fn provider(name: &str) -> AgentTool {
    match name.to_ascii_lowercase().as_str() {
        "claudeagent" | "claude" => AgentTool::Claude,
        "codex" => AgentTool::Codex,
        "antigravity" => AgentTool::Antigravity,
        n if n.starts_with("antigravity_") => AgentTool::Antigravity,
        n if n.contains("deepseek_harness") => AgentTool::Dsh,
        "opencode" => AgentTool::OpenCode,
        n if n.contains("qoder") => AgentTool::Qoder,
        _ => AgentTool::Other(name.to_owned()),
    }
}

/// Only hard-coded identifiers ever enter SQL. An older optional projection
/// can be absent; missing columns become NULL, not a full-payload fallback.
struct Columns(HashSet<String>);

impl Columns {
    fn of(db: &Connection, suffix: &str) -> Result<Self> {
        let name = format!("orchestration_v2_projection_{suffix}");
        Self::table(db, &name)
    }

    fn table(db: &Connection, name: &str) -> Result<Self> {
        let mut stmt = db.prepare_cached("SELECT name FROM pragma_table_info(?1)")?;
        Ok(Self(
            stmt.query_map([name], |r| r.get(0))?
                .collect::<Result<_>>()?,
        ))
    }

    fn has(&self, name: &str) -> bool {
        self.0.contains(name)
    }

    fn col(&self, names: &[&'static str]) -> &'static str {
        names
            .iter()
            .copied()
            .find(|n| self.has(n))
            .unwrap_or("NULL")
    }

    fn json(&self, field: &str) -> String {
        if self.has("payload_json") {
            format!(
                "CASE WHEN octet_length(payload_json) <= 1048576 THEN
                    CASE WHEN json_valid(payload_json) THEN
                        CASE WHEN json_type(payload_json, '$.{field}')='text'
                            THEN json_extract(payload_json, '$.{field}')
                        END
                    END
                 END"
            )
        } else {
            "NULL".to_owned()
        }
    }

    fn provider(&self) -> String {
        // Resolve per row: an instance id may be NULL or a user-defined alias
        // even when the canonical provider is present on the same run.
        format!(
            "coalesce({}, {}, {}, {}, {}, {}, {})",
            self.col(&["provider"]),
            self.col(&["provider_id"]),
            self.col(&["provider_instance_id"]),
            self.col(&["driver_kind"]),
            self.json("provider"),
            self.json("providerInstanceId"),
            self.json("modelSelection.providerInstanceId")
        )
    }
}

fn text(row: &rusqlite::Row<'_>, index: usize) -> Option<String> {
    row.get::<_, String>(index)
        .ok()
        .filter(|s| !s.trim().is_empty())
}

fn timestamp(row: &rusqlite::Row<'_>, index: usize) -> Option<DateTime<Utc>> {
    if let Some(t) = text(row, index)
        && let Ok(date) = t.parse()
    {
        return Some(date);
    }
    let n = row.get::<_, i64>(index).ok()?;
    if n > 10_000_000_000 {
        DateTime::from_timestamp_millis(n)
    } else {
        DateTime::from_timestamp(n, 0)
    }
}

struct Thread {
    title: String,
    project: Option<String>,
    provider: Option<String>,
    parent: Option<String>,
}

struct Threads<'a> {
    db: &'a Connection,
    lookup: String,
    project: Option<String>,
    provider_lookup: Option<String>,
    cache: HashMap<String, Thread>,
}

impl<'a> Threads<'a> {
    fn new(db: &'a Connection) -> Result<Self> {
        let t = Columns::of(db, "threads")?;
        let projects = Columns::table(db, "projection_projects")?;
        let (projects_table, p) = if projects.has("project_id") {
            ("projection_projects", projects)
        } else {
            (
                "orchestration_v2_projection_projects",
                Columns::of(db, "projects")?,
            )
        };
        let lookup = format!(
            "SELECT {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}
             FROM orchestration_v2_projection_threads WHERE thread_id=?1 AND {} IS NULL AND {} IS NULL",
            t.col(&["title"]), t.col(&["project_id"]), t.provider(),
            t.json("lineage.rootThreadId"), t.json("lineage.parentThreadId"),
            t.json("lineage.relationshipToParent"), t.json("delegatedFrom.threadId"),
            t.json("delegatedFrom.parentThreadId"), t.json("delegatedFrom"),
            t.col(&["parent_thread_id"]), t.json("delegatedFrom.sourceThreadId"),
            t.json("parentThreadId"), t.col(&["deleted_at"]), t.col(&["archived_at"])
        );
        let project = p.has("project_id").then(|| {
            format!(
                "SELECT {}, {} FROM {projects_table} WHERE project_id=?1",
                p.col(&["workspace_root"]),
                p.col(&["title", "name"])
            )
        });
        let pt = Columns::of(db, "provider_threads")?;
        let provider_lookup = (pt.has("provider") && pt.has("thread_id")).then(|| {
            let order = if pt.has("updated_at") {
                "ORDER BY updated_at DESC"
            } else {
                ""
            };
            format!(
                "SELECT provider FROM orchestration_v2_projection_provider_threads
                     WHERE thread_id=?1 {order} LIMIT 1"
            )
        });
        Ok(Self {
            db,
            lookup,
            project,
            provider_lookup,
            cache: HashMap::new(),
        })
    }

    fn load(&mut self, id: &str) -> Result<Option<&Thread>> {
        if !self.cache.contains_key(id) {
            let Some(mut thread) = self
                .db
                .prepare_cached(&self.lookup)?
                .query_row([id], |r| {
                    let parent = [3, 4, 6, 7, 8, 10]
                        .into_iter()
                        .filter_map(|i| text(r, i))
                        .find(|s| s != id && !s.starts_with('{') && s.len() <= 256)
                        .or_else(|| {
                            (text(r, 5).as_deref() == Some("subagent"))
                                .then(|| text(r, 9).or_else(|| text(r, 11)))
                                .flatten()
                        });
                    Ok(Thread {
                        title: text(r, 0).unwrap_or_default(),
                        project: text(r, 1),
                        provider: text(r, 2),
                        parent,
                    })
                })
                .optional()?
            else {
                return Ok(None);
            };
            thread.project = match (&self.project, thread.project) {
                (Some(sql), Some(pid)) => self
                    .db
                    .prepare_cached(sql)?
                    .query_row([pid], |r| Ok(text(r, 0).or_else(|| text(r, 1))))
                    .optional()?
                    .flatten(),
                _ => None,
            };
            if thread.provider.is_none()
                && let Some(sql) = &self.provider_lookup
            {
                thread.provider = self
                    .db
                    .prepare_cached(sql)?
                    .query_row([id], |r| Ok(text(r, 0)))
                    .optional()?
                    .flatten();
            }
            self.cache.insert(id.to_owned(), thread);
        }
        Ok(self.cache.get(id))
    }

    fn root(&mut self, thread: &str) -> Result<Option<String>> {
        let mut id = thread.to_owned();
        let mut visited = HashSet::new();
        for _ in 0..=8 {
            if !visited.insert(id.clone()) {
                return Ok(None);
            }
            let Some(t) = self.load(&id)? else {
                return Ok(None);
            };
            let Some(parent) = &t.parent else {
                return Ok(Some(id));
            };
            id.clone_from(parent);
        }
        Ok(None)
    }

    fn task(&self, root: &str, tool: Option<AgentTool>, start: Instant) -> ActiveTask {
        let t = &self.cache[root];
        let tool = tool.unwrap_or_else(|| provider(t.provider.as_deref().unwrap_or("")));
        let mut task = ActiveTask::new(
            TaskKey::T3 {
                thread_id: root.to_owned(),
            },
            tool,
            JumpTarget::T3Thread {
                thread_id: root.to_owned(),
            },
            start,
        );
        task.title.clone_from(&t.title);
        task.project = super::tasks::project_key(t.project.as_deref());
        task
    }
}

fn project(
    db: &Connection,
    previous: &HashMap<String, Run>,
    now: Instant,
    utc: DateTime<Utc>,
) -> Result<(Frame, HashMap<String, Run>)> {
    let mut threads = Threads::new(db)?;
    let mut tasks = BTreeMap::new();
    let mut runs = HashMap::new();
    let mut children: HashSet<(String, String)> = HashSet::new();
    let r = Columns::of(db, "runs")?;
    let sql = format!(
        "SELECT run_id, thread_id, {}, coalesce({}, {}, {})
         FROM orchestration_v2_projection_runs
         WHERE status IN ('queued','preparing','starting','running','waiting') ORDER BY run_id",
        r.provider(),
        r.col(&["started_at"]),
        r.col(&["requested_at", "created_at", "queued_at"]),
        r.json("startedAt")
    );
    let mut stmt = db.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let (Some(id), Some(thread)) = (text(row, 0), text(row, 1)) else {
            continue;
        };
        let Some(root) = threads.root(&thread)? else {
            continue;
        };
        let direct = root == thread;
        if !direct {
            children.insert((root.clone(), thread.clone()));
        }
        let wall = timestamp(row, 3);
        let start = previous
            .get(&id)
            .filter(|old| old.wall == wall)
            .map(|old| old.start)
            .unwrap_or_else(|| {
                wall.and_then(|t| (utc - t).to_std().ok())
                    .and_then(|d| now.checked_sub(d))
                    .unwrap_or(now)
            });
        let tool = text(row, 2)
            .or_else(|| threads.cache[&thread].provider.clone())
            .map(|p| provider(&p))
            .unwrap_or_else(|| provider(""));
        let task = tasks
            .entry(root.clone())
            .or_insert_with(|| threads.task(&root, None, start));
        task.started_at = task.started_at.min(start);
        if direct || matches!(&task.tool, AgentTool::Other(s) if s.is_empty()) {
            task.tool = tool.clone();
        }
        runs.insert(
            id,
            Run {
                thread,
                start,
                wall,
                tool,
            },
        );
    }

    let requests = Columns::of(db, "runtime_requests")?;
    if requests.has("status") {
        let sql = format!(
            "SELECT {}, {}, {}, {} FROM orchestration_v2_projection_runtime_requests
             WHERE status='pending' ORDER BY 3, 4",
            requests.col(&["thread_id"]),
            requests.col(&["run_id"]),
            requests.col(&["kind", "request_kind"]),
            requests.col(&["request_id", "runtime_request_id"])
        );
        let mut stmt = db.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let Some(thread) =
                text(row, 0).or_else(|| Some(runs.get(&text(row, 1)?)?.thread.clone()))
            else {
                continue;
            };
            let Some(root) = threads.root(&thread)? else {
                continue;
            };
            if root != thread {
                children.insert((root.clone(), thread.clone()));
            }
            let task = tasks
                .entry(root.clone())
                .or_insert_with(|| threads.task(&root, None, now));
            let input = text(row, 2).as_deref() == Some("user_input");
            let phase = if input {
                TaskPhase::WaitingInput
            } else {
                TaskPhase::WaitingApproval
            };
            if phase < task.phase {
                task.phase = phase;
                task.jump = JumpTarget::T3Thread { thread_id: thread };
                task.approval = (!input).then(|| PendingApproval {
                    request_id: text(row, 3).unwrap_or_default(),
                    action_label: crate::i18n::current().review_t3().to_owned(),
                    inline_mode: InlineDecisionMode::JumpOnly,
                });
            }
        }
    }

    let sub = Columns::of(db, "subagents")?;
    if sub.has("status") {
        let sql = format!(
            "SELECT {}, {}, {} FROM orchestration_v2_projection_subagents
             WHERE status IN ('running','starting','queued')",
            sub.col(&["parent_thread_id", "thread_id", "root_thread_id"]),
            sub.col(&["parent_run_id", "run_id"]),
            sub.col(&["child_thread_id", "subagent_thread_id"])
        );
        let mut stmt = db.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let Some(thread) =
                text(row, 0).or_else(|| Some(runs.get(&text(row, 1)?)?.thread.clone()))
            else {
                continue;
            };
            let Some(root) = threads.root(&thread)? else {
                continue;
            };
            if let Some(child) = text(row, 2) {
                children.insert((root, child));
            } else {
                let task = tasks
                    .entry(root.clone())
                    .or_insert_with(|| threads.task(&root, None, now));
                task.subagents = task.subagents.saturating_add(1);
            }
        }
    }
    for (root, _) in children {
        let task = tasks
            .entry(root.clone())
            .or_insert_with(|| threads.task(&root, None, now));
        task.subagents = task.subagents.saturating_add(1);
    }

    // Only runs we actually observed may generate terminal edges. Do not
    // synthesize completions from missing rows, deleted threads or a restart.
    let mut ended: BTreeMap<String, ActiveTask> = BTreeMap::new();
    let mut edge = db.prepare(&format!(
        "SELECT status, {} FROM orchestration_v2_projection_runs WHERE run_id = ?1",
        r.col(&["completed_at"])
    ))?;
    for (id, old) in previous {
        if runs.contains_key(id) {
            continue;
        }
        let Some((status, finish)) = edge
            .query_row([id], |row| Ok((text(row, 0), timestamp(row, 1))))
            .optional()?
        else {
            continue;
        };
        let Some(root) = threads.root(&old.thread)? else {
            continue;
        };
        let phase = match status.as_deref() {
            // A replacement run may already be in this very same sample.
            Some("failed") if !runs.values().any(|run| run.thread == old.thread) => {
                TaskPhase::Error
            }
            Some("completed") if !tasks.contains_key(&root) => TaskPhase::Completed,
            _ => continue,
        };
        let start = old
            .wall
            .zip(finish)
            .and_then(|(a, b)| (b - a).to_std().ok())
            .and_then(|d| now.checked_sub(d))
            .unwrap_or(old.start);
        if ended
            .get(&root)
            .is_some_and(|t| t.phase < phase || (t.phase == phase && t.started_at <= start))
        {
            continue;
        }
        let mut task = threads.task(&root, Some(old.tool.clone()), start);
        task.phase = phase;
        task.jump = JumpTarget::T3Thread {
            thread_id: old.thread.clone(),
        };
        ended.insert(root, task);
    }
    for (root, task) in ended {
        if tasks.get(&root).is_none_or(|t| t.phase > task.phase) {
            tasks.insert(root, task);
        }
    }
    let native = native_ids(db, &threads, utc)?;
    Ok((
        Frame {
            tasks: tasks.into_values().collect(),
            native,
        },
        runs,
    ))
}

fn native_ids(
    db: &Connection,
    threads: &Threads<'_>,
    utc: DateTime<Utc>,
) -> Result<HashMap<String, String>> {
    let pt = Columns::of(db, "provider_threads")?;
    let mut native = HashMap::new();
    if !pt.has("thread_id") || !pt.has("payload_json") {
        return Ok(native);
    }
    let sql = format!(
        "SELECT thread_id, {} FROM orchestration_v2_projection_provider_threads WHERE ",
        pt.json("nativeThreadRef.nativeId")
    );
    let mut add = |r: &rusqlite::Row<'_>| {
        if let (Some(thread), Some(id)) = (text(r, 0), text(r, 1))
            && id.len() <= 256
        {
            native.insert(id, thread);
        }
    };
    if pt.has("updated_at") {
        let mut recent = db.prepare(&format!(
            "{sql}updated_at >= ?1 ORDER BY updated_at DESC LIMIT 256"
        ))?;
        let mut rows = recent.query([(utc - chrono::TimeDelta::minutes(5)).to_rfc3339()])?;
        while let Some(row) = rows.next()? {
            add(row);
        }
    }
    let mut active = db.prepare(&format!("{sql}thread_id=?1"))?;
    for thread in threads.cache.keys() {
        let mut rows = active.query([thread])?;
        while let Some(row) = rows.next()? {
            add(row);
        }
    }
    Ok(native)
}

#[cfg(test)]
mod tests {
    use super::super::{Data, Prefs, State, tasks::LivePose};
    use super::*;
    use rusqlite::params;
    use serde_json::json;

    // Never resolve the process home. A genuine open WAL writer is retained
    // across polls; no conversation or search projection exists in this DB.
    struct Fixture {
        writer: Connection,
        path: PathBuf,
        _dir: tempfile::TempDir,
        at: Instant,
        utc: DateTime<Utc>,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let home = dir.path().canonicalize().unwrap();
            let data = home.join(".t3/userdata");
            fs::create_dir_all(&data).unwrap();
            let path = data.join("statev2.sqlite");
            let writer = Connection::open(&path).unwrap();
            writer.execute_batch(
                "PRAGMA journal_mode=WAL;
                 PRAGMA wal_autocheckpoint=0;
                 CREATE TABLE orchestration_v2_projection_metadata (last_sequence INTEGER);
                 INSERT INTO orchestration_v2_projection_metadata VALUES (1);
                 CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT);
                 INSERT INTO projection_projects VALUES ('p','Display','/private/owner/Fixture');
                 CREATE TABLE orchestration_v2_projection_threads (
                    thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, payload_json TEXT, deleted_at TEXT, archived_at TEXT);
                 CREATE TABLE orchestration_v2_projection_runs (
                    run_id TEXT PRIMARY KEY, thread_id TEXT, provider TEXT NOT NULL, status TEXT, started_at TEXT, completed_at TEXT);
                 CREATE TABLE orchestration_v2_projection_runtime_requests (
                    request_id TEXT PRIMARY KEY, thread_id TEXT, kind TEXT, status TEXT);
                 CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, status TEXT, child_thread_id TEXT);
                 CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, updated_at TEXT, payload_json TEXT);"
            ).unwrap();
            assert_eq!(db_path(Some(&home)).as_ref(), Some(&path));
            Self {
                writer,
                path,
                _dir: dir,
                at: Instant::now(),
                utc: "2026-11-27T12:00:00Z".parse().unwrap(),
            }
        }

        fn run(&self, thread: &str, provider: &str, status: &str, payload: &str) {
            self.writer.execute(
                "INSERT INTO orchestration_v2_projection_threads VALUES (?1,'p',?2,?3,NULL,NULL)",
                params![thread,format!("Label {thread}"),payload]
            ).unwrap();
            self.writer
                .execute(
                    "INSERT INTO orchestration_v2_projection_runs VALUES (?1,?2,?3,?4,?5,NULL)",
                    params![
                        format!("run-{thread}"),
                        thread,
                        provider,
                        status,
                        self.utc.to_rfc3339()
                    ],
                )
                .unwrap();
        }

        fn change(&self, sql: &str) {
            self.writer.execute_batch(sql).unwrap();
            self.writer
                .execute(
                    "UPDATE orchestration_v2_projection_metadata SET last_sequence=last_sequence+1",
                    [],
                )
                .unwrap();
        }

        fn poll(&self, m: &mut Monitor, ms: u64) -> Option<Frame> {
            let elapsed = Duration::from_millis(ms);
            m.poll(
                || Some(self.path.clone()),
                self.at + elapsed,
                self.utc + elapsed,
            )
            .unwrap()
        }

        fn publish(&self, m: &mut Monitor, d: &mut Data, ms: u64) {
            let frame = self.poll(m, ms).expect("changed projection");
            d.hub.replace_t3(
                frame.tasks,
                frame.native,
                &d.prefs.settings,
                self.at + Duration::from_millis(ms),
            );
        }
    }

    #[test]
    fn wal_unchanged_opens_zero_sequence_and_throttle_do_not_lose_last_write() {
        let f = Fixture::new();
        let mut m = Monitor::default();
        assert_eq!(m.interval(), IDLE);
        assert!(f.poll(&mut m, 0).unwrap().tasks.is_empty());
        assert_eq!((m.opens, m.projections), (1, 1));
        m.opens = 0;
        for ms in 1..=64 {
            let at = f.at + Duration::from_millis(ms);
            assert!(
                m.poll(|| panic!("no root lookup on clean tick"), at, f.utc)
                    .unwrap()
                    .is_none()
            );
        }
        assert_eq!(m.opens, 0);
        // Force a WAL append with unchanged MAX(last_sequence).
        f.writer
            .execute(
                "INSERT INTO orchestration_v2_projection_metadata VALUES(0)",
                [],
            )
            .unwrap();
        assert!(f.poll(&mut m, 100).is_none());
        assert_eq!((m.opens, m.projections), (1, 1));
        f.run("root", "codex", "running", "{}");
        f.change("");
        assert!(f.poll(&mut m, 999).is_none());
        assert_eq!(m.projections, 1);
        assert_eq!(f.poll(&mut m, 1000).unwrap().tasks.len(), 1);
        assert_eq!(m.interval(), BUSY);
        assert_eq!(m.projections, 2);
        let opens = m.opens;
        for i in 1..=64 {
            assert!(f.poll(&mut m, 1000 + i * 1200).is_none());
        }
        assert_eq!(m.opens, opens);
        assert_eq!(m.projections, 2);
        assert_eq!(
            f.writer
                .query_row(
                    "SELECT count(*) FROM sqlite_schema WHERE name LIKE '%message%'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert_eq!(
            f.writer
                .query_row(
                    "SELECT max(last_sequence) FROM orchestration_v2_projection_metadata",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
    }

    #[test]
    fn provider_aliases_are_case_insensitive_and_unknown_names_are_preserved() {
        for name in ["acpRegistry_qoder", "qoder_cli", "qoder-intl", "QodER_CN"] {
            assert_eq!(provider(name), AgentTool::Qoder, "{name}");
        }
        assert_eq!(provider("AntiGravity_P"), AgentTool::Antigravity);
        assert_eq!(provider("acpRegistry_DeepSeek_Harness"), AgentTool::Dsh);
        assert_eq!(provider("Custom"), AgentTool::Other("Custom".into()));
    }

    #[test]
    fn provider_falls_back_per_row_in_column_priority_order_then_to_json() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"CREATE TABLE sources (provider TEXT, provider_id TEXT, provider_instance_id TEXT,
                                     driver_kind TEXT, payload_json TEXT);
               INSERT INTO sources VALUES
                ('a', 'b', 'c', 'd', '{}'),
                (NULL, 'b', 'c', 'd', '{}'),
                (NULL, NULL, 'c', 'd', '{}'),
                (NULL, NULL, NULL, 'd', '{"provider":"e"}'),
                (NULL, NULL, NULL, NULL, '{"provider":"e","providerInstanceId":"alias"}'),
                (NULL, NULL, NULL, NULL, '{"providerInstanceId":"f"}'),
                (NULL, NULL, NULL, NULL, '{"modelSelection":{"providerInstanceId":"g"}}');"#,
        )
        .unwrap();
        let expr = Columns::table(&db, "sources").unwrap().provider();
        let mut stmt = db
            .prepare(&format!("SELECT {expr} FROM sources ORDER BY rowid"))
            .unwrap();
        let names = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>>>()
            .unwrap();
        assert_eq!(names, ["a", "b", "c", "d", "e", "f", "g"]);
    }

    #[test]
    fn providers_native_ids_filters_and_cold_start_without_historical_edges() {
        let f = Fixture::new();
        let mut m = Monitor::default();
        for (id, tool, status) in [
            ("a", "claudeAgent", "running"),
            ("b", "codex", "preparing"),
            ("c", "antigravity_p", "starting"),
            ("d", "acpRegistry_deepseek_harness", "queued"),
            ("e", "opencode", "waiting"),
            ("f", "acpRegistry_qoder", "running"),
            ("old", "codex", "completed"),
            ("failed", "codex", "failed"),
            ("arch", "codex", "running"),
            ("del", "codex", "running"),
        ] {
            f.run(id, tool, status, "{invalid");
        }
        f.change(
            r#"
            ALTER TABLE orchestration_v2_projection_runs ADD COLUMN provider_instance_id TEXT;
            UPDATE orchestration_v2_projection_runs SET provider_instance_id='custom-alias'
                WHERE thread_id IN ('b', 'd', 'f');
            UPDATE orchestration_v2_projection_threads SET archived_at='now' WHERE thread_id='arch';
            UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id='del';
            INSERT INTO orchestration_v2_projection_provider_threads VALUES
            ('b','2026-01-01','{"nativeThreadRef":{"nativeId":"native-private"}}'),
            ('a','2026-01-01','{bad-json'),
            ('old','2026-11-27T11:59:30Z','{"nativeThreadRef":{"nativeId":"recent"}}'),
            ('failed','2026-01-01','{"nativeThreadRef":{"nativeId":"stale"}}');
        "#,
        );
        let first = f.poll(&mut m, 0).unwrap();
        assert_eq!(
            first.native,
            HashMap::from([
                ("native-private".into(), "b".into()),
                ("recent".into(), "old".into())
            ])
        );
        assert_eq!(
            first
                .tasks
                .iter()
                .map(|t| t.tool.display_name())
                .collect::<Vec<_>>(),
            [
                "Claude Code",
                "Codex",
                "Antigravity",
                "DSH",
                "OpenCode",
                "Qoder"
            ]
        );
        assert!(first.tasks.iter().all(|t| t.phase == TaskPhase::Running));
        assert_eq!(provider("antigravity"), AgentTool::Antigravity);
        assert_eq!(provider("some_deepseek_harness_provider"), AgentTool::Dsh);
        assert_eq!(provider("else"), AgentTool::Other("else".into()));
        let mut d = Data::new(Prefs::default());
        d.hub
            .replace_t3(first.tasks, first.native, &d.prefs.settings, f.at);
        let json = serde_json::to_value(d.snapshot(f.at, f.utc)).unwrap();
        assert_eq!(json["liveTasks"][0]["channel"], "t3");
        assert_eq!(json["liveTasks"][0]["project"], "Fixture");
        assert_eq!(json["liveTasks"][0]["title"], "Label a");
        assert!(!json.to_string().contains("private"));
        assert!(d.hub.advance(f.at + IDLE * 10).1.is_empty());
        f.change("");
        assert!(
            f.poll(&mut m, 31000)
                .unwrap()
                .tasks
                .iter()
                .all(|t| t.phase == TaskPhase::Running)
        );
    }

    #[test]
    fn completion_thresholds_use_actual_duration_not_delayed_detection_and_wave_once() {
        for (min, elapsed, notify) in [
            (60, 60, true),
            (60, 59, false),
            (15, 15, true),
            (15, 14, false),
            (0, 1, true),
        ] {
            let f = Fixture::new();
            let mut m = Monitor::default();
            let mut d = Data::new(Prefs::default());
            d.prefs.settings.done_min_duration_secs = min;
            f.run("root", "antigravity_p", "running", "{}");
            f.publish(&mut m, &mut d, 0);
            let end = f.utc + chrono::TimeDelta::seconds(elapsed);
            f.writer.execute("UPDATE orchestration_v2_projection_runs SET status='completed', completed_at=?1",[end.to_rfc3339()]).unwrap();
            f.change("");
            f.publish(&mut m, &mut d, 63000);
            assert_eq!(m.interval(), IDLE);
            let at = f.at + Duration::from_secs(63);
            let s = d.snapshot(at, f.utc);
            assert_eq!(s.live_tasks.len(), usize::from(notify));
            if notify {
                assert_eq!(s.live_tasks[0].phase, TaskPhase::Completed);
                assert_eq!(s.live_tasks[0].elapsed_secs, elapsed as u64);
            }
            assert!(s.notice.is_none());
            f.change("");
            f.publish(&mut m, &mut d, 65000);
            let due = at + super::super::notice::MERGE;
            d.advance_alerts(due, end);
            let snap = d.snapshot(due, end);
            assert!(snap.live_tasks.is_empty());
            let json = serde_json::to_value(snap).unwrap();
            if notify {
                assert_eq!(json["notice"]["kind"], "agentDone");
                assert!(
                    json["notice"]["text"]
                        .as_str()
                        .unwrap()
                        .contains("Antigravity")
                );
            } else {
                assert_eq!(json["notice"], json!(null));
            }
            assert!(d.hub.advance(due + IDLE).1.is_empty());
        }
    }

    #[test]
    fn failed_is_actionable_cancelled_and_interrupted_are_silent() {
        let f = Fixture::new();
        let mut m = Monitor::default();
        let mut d = Data::new(Prefs::default());
        for id in ["failed", "cancelled", "interrupted", "deleted"] {
            f.run(id, "codex", "running", "{}");
        }
        f.publish(&mut m, &mut d, 0);
        f.change("UPDATE orchestration_v2_projection_runs SET status=thread_id;
            UPDATE orchestration_v2_projection_threads SET deleted_at='now' WHERE thread_id='deleted';");
        f.publish(&mut m, &mut d, 2000);
        let at = f.at + Duration::from_secs(2);
        let s = d.snapshot(at, f.utc);
        assert_eq!(s.live_tasks.len(), 1);
        assert_eq!(s.live_pose, Some(LivePose::Error));
        assert_eq!(s.live_tasks[0].phase, TaskPhase::Error);
        let alerts = d.hub.advance(at).1;
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].phase, TaskPhase::Error);
        assert!(d.hub.advance(at + Duration::from_secs(10)).1.is_empty());
        assert_eq!(
            d.hub.focus(&s.live_tasks[0].id),
            Some(JumpTarget::T3Thread {
                thread_id: "failed".into()
            })
        );
        f.change("");
        f.publish(&mut m, &mut d, 15000);
        assert!(d.snapshot(at, f.utc).live_tasks.is_empty());
    }

    #[test]
    fn native_and_delegated_children_collapse_block_at_child_and_guard_cycles() {
        let f = Fixture::new();
        f.run("root", "codex", "running", "{}");
        f.run(
            "a",
            "antigravity",
            "running",
            r#"{"lineage":{"rootThreadId":"root","relationshipToParent":"subagent"}}"#,
        );
        f.run(
            "b",
            "codex",
            "waiting",
            r#"{"lineage":{"parentThreadId":"a"}}"#,
        );
        f.run(
            "c",
            "claudeAgent",
            "running",
            r#"{"delegatedFrom":{"threadId":"root"}}"#,
        );
        f.run(
            "cycle1",
            "codex",
            "running",
            r#"{"lineage":{"parentThreadId":"cycle2"}}"#,
        );
        f.run(
            "cycle2",
            "codex",
            "running",
            r#"{"lineage":{"parentThreadId":"cycle1"}}"#,
        );
        f.change("INSERT INTO orchestration_v2_projection_subagents VALUES
            ('root','queued',NULL),('root','running',NULL),('root','starting','a'),('root','completed',NULL);
            INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('q','c','user_input','pending');");
        let mut m = Monitor::default();
        let mut d = Data::new(Prefs::default());
        d.prefs.settings.inline_approval_enabled = true;
        f.publish(&mut m, &mut d, 0);
        let s = d.snapshot(f.at, f.utc);
        assert_eq!(s.state, State::Attention);
        assert_eq!(s.live_counts.waiting, 1);
        assert_eq!(s.live_tasks.len(), 1);
        let t = &s.live_tasks[0];
        assert_eq!(t.phase, TaskPhase::WaitingInput);
        assert_eq!(t.tool, "codex");
        assert_eq!(t.title, "Label root");
        assert_eq!(t.subagents, 5);
        assert_eq!(
            d.hub.focus(&t.id),
            Some(JumpTarget::T3Thread {
                thread_id: "c".into()
            })
        );
        f.change("INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('request','b','command','pending');");
        f.publish(&mut m, &mut d, 2000);
        let s = d.snapshot(f.at + IDLE, f.utc);
        let approval = s.live_tasks[0].approval.as_ref().unwrap();
        assert_eq!(s.live_tasks[0].phase, TaskPhase::WaitingApproval);
        assert_eq!(s.live_tasks[0].id, t.id);
        assert_eq!(approval.request_id, "request");
        assert!(!approval.can_inline_allow && !approval.can_inline_deny && !approval.armed);
        assert_eq!(
            d.hub.focus(&t.id),
            Some(JumpTarget::T3Thread {
                thread_id: "b".into()
            })
        );
        f.change(
            "UPDATE orchestration_v2_projection_runtime_requests SET status='resolved';
            UPDATE orchestration_v2_projection_runs SET status='completed' WHERE thread_id='b';",
        );
        f.publish(&mut m, &mut d, 66000);
        let s = d.snapshot(f.at + Duration::from_secs(66), f.utc);
        assert_eq!(s.live_tasks[0].phase, TaskPhase::Running);
        assert_eq!(s.live_tasks[0].subagents, 4);
        assert_eq!(
            d.hub.focus(&t.id),
            Some(JumpTarget::T3Thread {
                thread_id: "root".into()
            })
        );
        assert!(d.hub.advance(f.at + Duration::from_secs(80)).1.is_empty());
    }

    #[test]
    fn immediate_retry_wins_over_previous_failure_and_pending_can_stand_alone() {
        let f = Fixture::new();
        let mut m = Monitor::default();
        f.run("root", "codex", "running", "{}");
        f.poll(&mut m, 0).unwrap();
        f.change("UPDATE orchestration_v2_projection_runs SET status='failed';
            INSERT INTO orchestration_v2_projection_runs VALUES ('retry','root','codex','running',NULL,NULL);");
        let frame = f.poll(&mut m, 1200).unwrap();
        assert_eq!(frame.tasks.len(), 1);
        assert_eq!(frame.tasks[0].phase, TaskPhase::Running);
        f.change("UPDATE orchestration_v2_projection_runs SET status='interrupted';
            ALTER TABLE orchestration_v2_projection_provider_threads ADD COLUMN provider TEXT;
            INSERT INTO orchestration_v2_projection_provider_threads VALUES ('root',NULL,'{}','codex');
            INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('req','root','user_input','pending');");
        let frame = f.poll(&mut m, 2400).unwrap();
        assert_eq!(frame.tasks[0].phase, TaskPhase::WaitingInput);
        assert_eq!(frame.tasks[0].tool, AgentTool::Codex);
        assert_eq!(m.interval(), BUSY);
    }

    #[test]
    fn absent_optional_tables_and_columns_do_not_hide_active_runs() {
        let f = Fixture::new();
        f.change("DROP TABLE orchestration_v2_projection_runtime_requests;
            DROP TABLE orchestration_v2_projection_provider_threads;
            DROP TABLE projection_projects;
            DROP TABLE orchestration_v2_projection_subagents;
            DROP TABLE orchestration_v2_projection_runs;
            DROP TABLE orchestration_v2_projection_threads;
            CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, title TEXT);
            CREATE TABLE orchestration_v2_projection_runs(run_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT);
            INSERT INTO orchestration_v2_projection_threads VALUES ('t','Old');
            INSERT INTO orchestration_v2_projection_runs VALUES ('r','t','running');");
        let mut m = Monitor::default();
        assert_eq!(f.poll(&mut m, 0).unwrap().tasks[0].title, "Old");
        f.change("UPDATE orchestration_v2_projection_runs SET status='completed'");
        let done = f.poll(&mut m, 60000).unwrap();
        assert_eq!(done.tasks[0].phase, TaskPhase::Completed);
        assert_eq!(done.tasks[0].started_at, f.at);
        assert!(m.reset().unwrap().tasks.is_empty());
        assert_eq!(t3_status(None), T3Status::NotFound);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_root_db_and_wal_before_opening() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let data = home.join(".t3/userdata");
        fs::create_dir_all(&data).unwrap();
        let db = data.join("statev2.sqlite");
        let file = home.join("outside");
        fs::write(&file, []).unwrap();
        symlink(&file, &db).unwrap();
        assert!(db_path(Some(home)).is_none());
        fs::remove_file(&db).unwrap();
        fs::write(&db, []).unwrap();
        symlink(&file, data.join("statev2.sqlite-wal")).unwrap();
        let mut m = Monitor::default();
        assert!(
            m.poll(|| Some(db.clone()), Instant::now(), Utc::now())
                .unwrap()
                .is_none()
        );
        assert_eq!(m.opens, 0);
        fs::rename(home.join(".t3"), home.join("elsewhere")).unwrap();
        symlink(home.join("elsewhere"), home.join(".t3")).unwrap();
        assert!(db_path(Some(home)).is_none());
    }
}
