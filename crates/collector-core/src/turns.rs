//! Local-only completion markers. The watch loop owns cursors; only a small
//! typed result leaves it. Nothing here feeds the scan snapshot or its output.
mod markers;

use chrono::{DateTime, TimeDelta, Utc};
use std::collections::{BTreeMap, VecDeque};
use std::fs::{self, OpenOptions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, PoisonError, RwLock};
use std::time::{Duration, Instant};

use crate::probe::is_link;
use crate::roots::RootMap;

const LIMIT: u64 = 256 * 1024;
const GAP: Duration = Duration::from_secs(5);
const MAX_FILES: usize = 256;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Client {
    Claude,
    Codex,
}

#[derive(Clone, Debug)]
pub struct TurnFinished {
    pub client: Client,
    pub file_key: u64,
    pub turn_key: Option<u64>,
    pub started_at: DateTime<Utc>,
    pub finished_at: DateTime<Utc>,
    pub project: Option<String>,
}

/// Disabling waits for any in-flight bounded read. Every transition invalidates
/// earlier baselines and queued completions, even across a rapid off/on.
#[derive(Default, Clone, Debug)]
pub struct TurnGate(Arc<RwLock<(bool, u64)>>);
impl TurnGate {
    pub fn set(&self, enabled: bool) {
        let mut g = self.0.write().unwrap_or_else(PoisonError::into_inner);
        if g.0 != enabled {
            *g = (enabled, g.1.wrapping_add(1));
        }
    }
    pub fn epoch(&self) -> Option<u64> {
        let g = self.0.read().unwrap_or_else(PoisonError::into_inner);
        g.0.then_some(g.1)
    }
}

#[derive(Clone)]
pub struct TurnObserver {
    pub gate: TurnGate,
    pub finished: Arc<dyn Fn(u64, TurnFinished) + Send + Sync>,
}

impl std::fmt::Debug for TurnObserver {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TurnObserver").finish_non_exhaustive()
    }
}

fn hash(value: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}

#[derive(Default)]
struct FileState {
    key: u64,
    baseline: u64,
    cursor: u64,
    project: Option<String>,
    child: bool,
    start: Option<(DateTime<Utc>, Option<u64>)>,
    candidate: Option<(DateTime<Utc>, bool)>,
    last_read: Option<Instant>,
    due: Option<Instant>,
    #[cfg(unix)]
    identity: Option<(u64, u64)>,
}

impl FileState {
    fn end(&mut self, finished: DateTime<Utc>, fresh: bool) {
        self.candidate = Some((finished, fresh));
    }
    fn flush(&mut self, client: Client, batch: &mut Vec<Completion>) {
        let Some((finished_at, fresh)) = self.candidate.take() else {
            return;
        };
        let Some((started_at, turn_key)) = self.start.take() else {
            return;
        };
        if finished_at - started_at >= TimeDelta::seconds(60) {
            batch.push(Completion {
                fresh,
                turn: TurnFinished {
                    client,
                    file_key: self.key,
                    turn_key,
                    started_at,
                    finished_at,
                    project: self.project.clone(),
                },
            });
        }
    }
}

// Baseline completions seed in-memory dedup without notifying the observer.
struct Completion {
    fresh: bool,
    turn: TurnFinished,
}

fn eligible<'a>(map: &'a RootMap, path: &Path) -> Option<(Client, &'a Path)> {
    let (id, root) = map.usage_root_for(path)?;
    let rel = path.strip_prefix(root).ok()?;
    if !rel.components().all(|p| matches!(p, Component::Normal(_))) || path.extension()? != "jsonl"
    {
        return None;
    }
    let client = match id {
        "claude" if root.ends_with("projects") && rel.components().count() == 2 => Client::Claude,
        "codex"
            if root.ends_with("sessions")
                && path.file_name()?.to_str()?.starts_with("rollout-") =>
        {
            Client::Codex
        }
        _ => return None,
    };
    Some((client, root))
}

#[derive(Default)]
pub(crate) struct Detector {
    epoch: Option<u64>,
    files: BTreeMap<PathBuf, FileState>,
    seen: VecDeque<(u64, u64, DateTime<Utc>)>,
    #[cfg(test)]
    reads: usize,
}

impl Detector {
    fn bind(&mut self, epoch: Option<u64>) -> bool {
        if self.epoch != epoch {
            self.files.clear();
            self.seen.clear();
            self.epoch = epoch;
        }
        epoch.is_some()
    }
    pub(crate) fn observe(
        &mut self,
        observer: &TurnObserver,
        map: &RootMap,
        path: &Path,
        len: u64,
        changed: bool,
        now: Instant,
    ) {
        if !self.bind(observer.gate.epoch()) || eligible(map, path).is_none() {
            return;
        }
        if !self.files.contains_key(path) && self.files.len() >= MAX_FILES {
            // Prefer retaining actively observed files over seed-only entries.
            if let Some(old) = self
                .files
                .iter()
                .min_by_key(|(_, f)| f.last_read)
                .map(|(p, _)| p.clone())
            {
                self.files.remove(&old);
            }
        }
        let file = self
            .files
            .entry(path.to_owned())
            .or_insert_with(|| FileState {
                key: hash(path),
                baseline: len,
                ..Default::default()
            });
        if changed {
            file.due = Some(file.last_read.map_or(now, |last| now.max(last + GAP)));
        }
    }

    pub(crate) fn forget(&mut self, path: &Path) {
        self.files.remove(path);
    }
    pub(crate) fn retain(&mut self, keep: impl Fn(&Path) -> bool) {
        self.files.retain(|p, _| keep(p));
    }
    pub(crate) fn deadline(&self) -> Option<Instant> {
        self.files.values().filter_map(|f| f.due).min()
    }

    pub(crate) fn run_due(
        &mut self,
        observer: &TurnObserver,
        map: &RootMap,
        now: Instant,
        wall: DateTime<Utc>,
    ) {
        let guard = observer
            .gate
            .0
            .read()
            .unwrap_or_else(PoisonError::into_inner);
        if !self.bind(guard.0.then_some(guard.1)) {
            return;
        }
        let epoch = guard.1;
        let mut batch = Vec::new();
        self.files.retain(|path, f| {
            if !f.due.is_some_and(|t| t <= now) {
                return true;
            }
            f.due = None;
            let Some((client, root)) = eligible(map, path) else {
                return false;
            };
            f.last_read = Some(now);
            let result = read_changed(root, path, client, f, &mut batch);
            #[cfg(test)]
            if result.is_some() {
                self.reads += 1;
            }
            result.is_some()
        });
        drop(guard); // application delivery may acquire its own settings lock
        self.seen
            .retain(|(_, _, at)| wall - *at <= TimeDelta::minutes(3));
        for Completion { fresh, turn } in batch {
            let id = turn.turn_key.unwrap_or_else(|| hash(turn.finished_at));
            let age = wall - turn.finished_at;
            if (TimeDelta::zero()..=TimeDelta::minutes(3)).contains(&age)
                && !self
                    .seen
                    .iter()
                    .any(|(key, other, _)| *key == turn.file_key && *other == id)
            {
                self.seen.push_back((turn.file_key, id, turn.finished_at));
                if fresh {
                    (observer.finished)(epoch, turn);
                }
            }
        }
    }
}

fn read_changed(
    root: &Path,
    path: &Path,
    client: Client,
    f: &mut FileState,
    batch: &mut Vec<Completion>,
) -> Option<()> {
    // A directory may have become a link since discovery (including Windows junctions).
    for dir in path.ancestors().skip(1) {
        let md = fs::symlink_metadata(dir).ok()?;
        if !md.is_dir() || is_link(&md) {
            return None;
        }
        if dir == root {
            break;
        }
    }
    let md = fs::symlink_metadata(path).ok()?;
    if !md.is_file() || is_link(&md) {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let mut file = options.open(path).ok()?;
    let md = file.metadata().ok()?;
    if !md.is_file() || is_link(&md) {
        return None;
    }
    let len = md.len();
    let replaced = len < f.cursor || len < f.baseline;
    #[cfg(unix)]
    let replaced = {
        use std::os::unix::fs::MetadataExt;
        let id = (md.dev(), md.ino());
        f.identity.replace(id).is_some_and(|prev| prev != id) || replaced
    };
    if replaced {
        f.cursor = 0;
        f.baseline = len;
        f.start = None;
        f.child = false;
        f.project = None;
    }
    let from = f.cursor.max(len.saturating_sub(LIMIT));
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut buf = Vec::with_capacity((len - from) as usize);
    file.take(len - from).read_to_end(&mut buf).ok()?;
    let mut offset = from;
    let gap = from > f.cursor;
    if gap && client == Client::Claude {
        f.start = None;
    }
    for (i, line) in buf.split_inclusive(|b| *b == b'\n').enumerate() {
        if line.last() != Some(&b'\n') {
            break;
        }
        offset += line.len() as u64;
        if !(gap && i == 0) {
            f.line(client, line, offset > f.baseline, batch);
        }
    }
    if offset != from || !gap {
        f.cursor = offset;
    }
    f.flush(client, batch);
    Some(())
}

#[cfg(test)]
mod tests;
