//! A metadata-only backstop for file writes that the native watcher delays.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use crate::roots::{RootMap, WatchRoot};

const MAX_FILES: usize = 256;
const MAX_WALK_ENTRIES: usize = 20_000;
const ACTIVE_AGE: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: SystemTime,
}

impl Stamp {
    fn from_metadata(metadata: Metadata) -> Option<Self> {
        (metadata.is_file() && !is_link(&metadata)).then_some(Self {
            len: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }

    fn read(path: &Path) -> Option<Self> {
        Self::from_metadata(fs::symlink_metadata(path).ok()?)
    }
}

pub(crate) fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions and other reparse points must not lead discovery outside
        // a usage root, even when they are represented as directories.
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn is_sqlite(path: &Path) -> bool {
    let Some(name) = path.file_name() else {
        return false;
    };
    // A filename may have a non-UTF-8 prefix and still use a SQLite suffix.
    let lower = name.to_string_lossy().to_ascii_lowercase();
    let base = ["-wal", "-shm", "-journal"]
        .iter()
        .find_map(|suffix| lower.strip_suffix(suffix))
        .unwrap_or(&lower);
    [".db", ".sqlite", ".sqlite3", ".vscdb"]
        .iter()
        .any(|suffix| base.ends_with(suffix))
}

fn client_for<'a>(map: &'a RootMap, path: &Path) -> Option<&'a str> {
    let (client, metadata_only) = map.client_for(path)?;
    (!metadata_only && !is_sqlite(path)).then_some(client)
}

struct HotFile {
    client: String,
    stamp: Stamp,
    expires: Instant,
}

#[derive(Default)]
pub(crate) struct HotFiles(BTreeMap<PathBuf, HotFile>);

impl HotFiles {
    pub(crate) fn len(&self) -> usize {
        self.0.len()
    }

    pub(crate) fn retain_roots(&mut self, map: &RootMap) {
        self.0
            .retain(|path, hot| client_for(map, path) == Some(hot.client.as_str()));
    }

    fn insert(&mut self, path: PathBuf, file: HotFile) {
        self.0.insert(path, file);
        if self.len() > MAX_FILES {
            let oldest = self
                .0
                .iter()
                .min_by_key(|(_, hot)| (hot.stamp.modified, hot.expires))
                .map(|(path, _)| path.clone())
                .expect("hot files over capacity");
            self.0.remove(&oldest);
        }
    }

    pub(crate) fn observe(&mut self, now: Instant, map: &RootMap, path: PathBuf) {
        let Some((client, root)) = map.usage_root_for(&path) else {
            return;
        };
        if is_sqlite(&path) {
            return;
        }
        // A native event path may arrive without a prior discovery walk.
        // Reject symlink directories between the watched root and the file.
        let parent_count = path
            .components()
            .count()
            .saturating_sub(root.components().count());
        if !self.0.contains_key(&path)
            && path
                .ancestors()
                .skip(1)
                .take(parent_count)
                .any(|dir| !real_directory(dir))
        {
            return;
        }

        if let Some(stamp) = Stamp::read(&path) {
            self.insert(
                path,
                HotFile {
                    client: client.to_owned(),
                    stamp,
                    expires: now + ACTIVE_AGE,
                },
            );
        } else {
            self.0.remove(&path);
        }
    }

    pub(crate) fn merge(&mut self, now: Instant, map: &RootMap, seed: Seed) {
        for (path, file) in seed.files.0 {
            // An asynchronous seed may be older than a notification or probe.
            if file.expires > now
                && !self.0.contains_key(&path)
                && client_for(map, &path) == Some(file.client.as_str())
            {
                self.insert(path, file);
            }
        }
    }

    pub(crate) fn length(&self, path: &Path) -> Option<u64> {
        self.0.get(path).map(|f| f.stamp.len)
    }
    pub(crate) fn baselines(&self) -> impl Iterator<Item = (&Path, u64)> {
        self.0.iter().map(|(p, f)| (p.as_path(), f.stamp.len))
    }
    #[cfg(test)]
    fn check(&mut self, now: Instant) -> BTreeSet<String> {
        self.check_with(now, |_, _| {})
    }
    pub(crate) fn check_with(
        &mut self,
        now: Instant,
        mut changed_file: impl FnMut(&Path, u64),
    ) -> BTreeSet<String> {
        let mut changed = BTreeSet::new();
        self.0.retain(|path, hot| {
            let Some(stamp) = Stamp::read(path) else {
                return false;
            };
            if stamp != hot.stamp {
                hot.stamp = stamp;
                hot.expires = now + ACTIVE_AGE;
                changed_file(path, stamp.len);
                changed.insert(hot.client.clone());
            }
            now < hot.expires
        });
        changed
    }
}

// Passed between the discovery thread and watch loop. Paths are never logged.
pub struct Seed {
    files: HotFiles,
}

impl Seed {
    pub(crate) fn discover(roots: &[WatchRoot], map: &RootMap) -> Self {
        Self::walk(
            roots,
            map,
            Instant::now(),
            SystemTime::now(),
            MAX_WALK_ENTRIES,
        )
    }

    fn walk(
        roots: &[WatchRoot],
        map: &RootMap,
        now: Instant,
        wall: SystemTime,
        limit: usize,
    ) -> Self {
        let mut files = HotFiles::default();
        let roots = roots.iter().filter(|root| !root.metadata_only);
        let count = roots.clone().count();
        for (index, root) in roots.enumerate() {
            // A large root (including its rejected entries) cannot consume
            // the whole budget and starve the other usage roots.
            let budget = limit / count + usize::from(index < limit % count);
            let mut dirs = VecDeque::new();
            let mut visit = |path: PathBuf, dirs: &mut VecDeque<PathBuf>| {
                let Some(client) = client_for(map, &path) else {
                    return;
                };
                let Ok(metadata) = fs::symlink_metadata(&path) else {
                    return;
                };
                if metadata.is_dir() && !is_link(&metadata) {
                    dirs.push_back(path);
                    return;
                }
                let Some(stamp) = Stamp::from_metadata(metadata) else {
                    return;
                };
                let age = wall.duration_since(stamp.modified).unwrap_or_default();
                if age < ACTIVE_AGE {
                    files.insert(
                        path,
                        HotFile {
                            client: client.to_owned(),
                            stamp,
                            expires: now + (ACTIVE_AGE - age),
                        },
                    );
                }
            };
            if budget == 0 {
                continue;
            }
            visit(root.path.clone(), &mut dirs);
            let mut remaining = budget - 1;
            while remaining > 0 {
                let Some(dir) = dirs.pop_front() else { break };
                if !real_directory(&dir) {
                    continue;
                }
                if let Ok(entries) = fs::read_dir(dir) {
                    for entry in entries.take(remaining) {
                        remaining -= 1;
                        if let Ok(entry) = entry {
                            visit(entry.path(), &mut dirs);
                        }
                    }
                }
            }
        }
        Self { files }
    }
}

fn real_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir() && !is_link(&metadata))
}

#[cfg(test)]
mod tests {
    use std::fs::{File, FileTimes, OpenOptions};
    use std::io::Write;

    use super::*;

    fn root(path: &Path, metadata_only: bool) -> WatchRoot {
        WatchRoot {
            path: path.to_path_buf(),
            client: "codex".to_owned(),
            metadata_only,
        }
    }

    fn set_modified(path: &Path, modified: SystemTime) {
        File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_times(FileTimes::new().set_modified(modified))
            .unwrap();
    }

    #[test]
    fn held_open_append_triggers_once_for_the_right_client() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("rollout.jsonl");
        let mut open = OpenOptions::new()
            .create_new(true)
            .append(true)
            .open(&log)
            .unwrap();
        writeln!(open, "first").unwrap();
        open.flush().unwrap();

        let roots = [root(dir.path(), false)];
        let map = RootMap::new(&roots, &[]);
        let now = Instant::now();
        let mut hot = HotFiles::default();
        hot.merge(now, &map, Seed::discover(&roots, &map));
        assert_eq!(hot.len(), 1);
        assert!(hot.check(now).is_empty());

        writeln!(open, "second").unwrap();
        open.flush().unwrap();
        assert_eq!(hot.check(now), BTreeSet::from(["codex".to_owned()]));
        assert!(hot.check(now).is_empty());
        drop(open);
    }

    #[test]
    fn truncation_mtime_only_replacement_and_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("rollout.jsonl");
        fs::write(&log, "some usage").unwrap();
        let map = RootMap::new(&[root(dir.path(), false)], &[]);
        let now = Instant::now();
        let mut hot = HotFiles::default();
        hot.observe(now, &map, log.clone());

        File::options()
            .write(true)
            .open(&log)
            .unwrap()
            .set_len(1)
            .unwrap();
        assert_eq!(hot.check(now), BTreeSet::from(["codex".to_owned()]));

        // Replace the file with a different file of the same size.
        let replacement = dir.path().join("replacement");
        fs::write(&replacement, "X").unwrap();
        let old_mtime = Stamp::read(&log).unwrap().modified;
        set_modified(&replacement, old_mtime - Duration::from_secs(60));
        fs::remove_file(&log).unwrap();
        fs::rename(&replacement, &log).unwrap();
        assert_eq!(hot.check(now), BTreeSet::from(["codex".to_owned()]));

        fs::remove_file(&log).unwrap();
        assert!(hot.check(now).is_empty());
        assert_eq!(hot.len(), 0);
    }

    #[test]
    fn seed_and_native_paths_exclude_sqlite_metadata_ignored_and_links() {
        let dir = tempfile::tempdir().unwrap();
        let usage = dir.path().join("usage");
        let ignored = usage.join("tokenlens");
        let metadata = usage.join("metadata");
        for path in [&ignored, &metadata] {
            fs::create_dir_all(path).unwrap();
        }
        let good = usage.join("rollout.jsonl");
        let mut excluded = vec![ignored.join("own.jsonl"), metadata.join("titles.jsonl")];
        for extension in ["db", "SQLITE", "sqlite3", "vscdb"] {
            for suffix in ["", "-wal", "-shm", "-JOURNAL"] {
                excluded.push(usage.join(format!("ledger.{extension}{suffix}")));
            }
        }
        for path in excluded.iter().chain([&good]) {
            fs::write(path, "test").unwrap();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            let file_link = usage.join("file-link.jsonl");
            let dir_link = usage.join("dir-link");
            symlink(&good, &file_link).unwrap();
            symlink(&ignored, &dir_link).unwrap();
            excluded.push(file_link);
            excluded.push(dir_link.join("own.jsonl"));
        }

        let roots = [root(&usage, false), root(&metadata, true)];
        let map = RootMap::new(&roots, &[ignored]);
        let now = Instant::now();
        let mut hot = HotFiles::default();
        hot.merge(now, &map, Seed::discover(&roots, &map));
        assert_eq!(hot.0.keys().collect::<Vec<_>>(), [&good]);
        for path in &excluded {
            hot.observe(now, &map, path.clone());
        }
        assert_eq!(hot.0.keys().collect::<Vec<_>>(), [&good]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            let destination = dir.path().join("target.jsonl");
            fs::write(&destination, "replacement target").unwrap();
            fs::remove_file(&good).unwrap();
            symlink(&destination, &good).unwrap();
            assert!(hot.check(now).is_empty());
            assert_eq!(hot.len(), 0);
        }
    }

    #[test]
    fn bounds_discovery_and_keeps_only_recent_files() {
        let dir = tempfile::tempdir().unwrap();
        let wall = SystemTime::now();
        let now = Instant::now();
        for index in 0..MAX_FILES + 2 {
            let path = dir.path().join(format!("{index}.jsonl"));
            fs::write(&path, "usage").unwrap();
            set_modified(
                &path,
                wall - Duration::from_secs((MAX_FILES + 2 - index) as u64),
            );
        }
        let expired = dir.path().join("old.jsonl");
        fs::write(&expired, "").unwrap();
        set_modified(&expired, wall - ACTIVE_AGE - Duration::from_secs(1));

        let roots = [root(dir.path(), false)];
        let map = RootMap::new(&roots, &[]);
        assert!(Seed::walk(&roots, &map, now, wall, 2).files.len() <= 1);
        let mut hot = HotFiles::default();
        hot.merge(
            now,
            &map,
            Seed::walk(&roots, &map, now, wall, MAX_WALK_ENTRIES),
        );
        assert_eq!(hot.len(), MAX_FILES);
        for path in [
            expired,
            dir.path().join("0.jsonl"),
            dir.path().join("1.jsonl"),
        ] {
            assert!(!hot.0.contains_key(&path));
        }

        let fresh = dir.path().join("fresh.jsonl");
        fs::write(&fresh, "new").unwrap();
        hot.observe(now + Duration::from_secs(5), &map, fresh.clone());
        assert_eq!(hot.len(), MAX_FILES);
        assert!(hot.check(now + ACTIVE_AGE).is_empty());
        assert_eq!(hot.0.keys().collect::<Vec<_>>(), [&fresh]);
        assert!(
            hot.check(now + ACTIVE_AGE + Duration::from_secs(5))
                .is_empty()
        );
        assert_eq!(hot.len(), 0);
    }

    #[test]
    fn merging_an_async_seed_keeps_the_live_baseline() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("rollout.jsonl");
        fs::write(&log, "first").unwrap();
        let roots = [root(dir.path(), false)];
        let map = RootMap::new(&roots, &[]);
        let old_seed = Seed::discover(&roots, &map);
        let now = Instant::now();
        let mut hot = HotFiles::default();
        fs::write(&log, "longer content").unwrap();
        hot.observe(now, &map, log);
        hot.merge(now, &map, old_seed);
        assert!(hot.check(now).is_empty());
    }
}
