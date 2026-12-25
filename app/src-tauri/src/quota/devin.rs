//! The daily and weekly quotas of Devin Desktop, formerly Windsurf (T109).
//!
//! The editor caches its plan as JSON in its own settings database, next to
//! values this module must not touch, sign-in data among them. So the database
//! is opened read-only and asked for the plan's own keys and nothing else.
//!
//! Devin Desktop has one row per account that signed in, with the quota at the
//! top level; Windsurf had a single row with the quota in `quotaUsage`. Both
//! write it when they start, not while they run.

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::{DateTime, TimeZone, Utc};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

use super::{Status, Subscription, WEEK_MINUTES, Window, clean_label, iso, percent, sorted};

const WINDSURF_KEY: &str = "windsurf.settings.cachedPlanInfo";
const DEVIN_KEYS: &str = "windsurf.reactSettings.cachedPlanInfoData*";
const DAY_MINUTES: u32 = 24 * 60;
const PLAN_MAX_BYTES: i64 = 256 * 1024;
const MAX_ACCOUNTS: i64 = 32;

/// One edition of the editor and its settings database.
#[derive(Debug, Clone)]
pub struct Source {
    pub client: &'static str,
    pub database: PathBuf,
}

/// The edition used last: Devin leaves the settings it took over from Windsurf
/// behind, with the numbers of that day.
pub fn read(sources: &[Source]) -> Option<Subscription> {
    let (_, source) = sources
        .iter()
        .filter_map(|source| Some((last_change(&source.database)?, source)))
        .max_by_key(|(changed, _)| *changed)?;
    subscription(source.client, &cached_plans(&source.database)?, Utc::now())
}

fn last_change(database: &Path) -> Option<SystemTime> {
    let meta = std::fs::symlink_metadata(database).ok()?;
    let changed = meta.is_file().then(|| meta.modified().ok()).flatten()?;
    let log = std::fs::metadata(wal(database)).and_then(|meta| meta.modified());
    Some(log.map_or(changed, |log| log.max(changed)))
}

fn wal(database: &Path) -> PathBuf {
    let mut path = database.as_os_str().to_owned();
    path.push("-wal");
    path.into()
}

/// The plans of Devin's accounts, or else the one Windsurf saved.
fn cached_plans(database: &Path) -> Option<Vec<Vec<u8>>> {
    let connection = open(database)?;
    connection.busy_timeout(Duration::from_millis(250)).ok()?;
    let rows = |key: &str| -> rusqlite::Result<Vec<Vec<u8>>> {
        connection
            .prepare(
                "SELECT CAST(value AS BLOB) FROM ItemTable
                 WHERE key GLOB ?1 AND length(value) BETWEEN 1 AND ?2
                 ORDER BY key LIMIT ?3",
            )?
            .query_map(
                rusqlite::params![key, PLAN_MAX_BYTES, MAX_ACCOUNTS],
                |row| row.get(0),
            )?
            .collect()
    };
    let devin = rows(DEVIN_KEYS).ok()?;
    if devin.is_empty() {
        rows(WINDSURF_KEY).ok()
    } else {
        Some(devin)
    }
}

/// Read-only, and without leaving anything beside the file: SQLite would create
/// `-wal` and `-shm` files next to a write-ahead database that nobody has open.
fn open(database: &Path) -> Option<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if !uses_wal(database)? || wal(database).exists() {
        return Connection::open_with_flags(database, flags).ok();
    }
    // Nobody is writing, so the file can be read as it is.
    let mut url = url::Url::from_file_path(database).ok()?;
    url.set_query(Some("immutable=1"));
    Connection::open_with_flags(url.as_str(), flags | OpenFlags::SQLITE_OPEN_URI).ok()
}

/// The "write version" of the SQLite header: 2 for write-ahead logging.
fn uses_wal(database: &Path) -> Option<bool> {
    let mut header = [0_u8; 19];
    File::open(database).ok()?.read_exact(&mut header).ok()?;
    Some(header[18] == 2)
}

fn subscription(
    client: &'static str,
    plans: &[Vec<u8>],
    now: DateTime<Utc>,
) -> Option<Subscription> {
    if plans.is_empty() {
        return None;
    }
    // Of several accounts, the one whose plan runs longest; free plans have no
    // end (0) and still come before a plan that is over.
    let Some(info) = plans
        .iter()
        .filter_map(|plan| serde_json::from_slice::<Value>(plan).ok())
        .filter(Value::is_object)
        .max_by_key(|info| {
            let end = info
                .get("endTimestamp")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            (end <= 0 || end > now.timestamp_millis(), end)
        })
    else {
        return Some(Subscription {
            client,
            plan: None,
            updated_at: None,
            status: Status::Unreadable,
            windows: Vec::new(),
        });
    };
    // Plans without a quota (signed out, or billed by use) have nothing to show.
    let windows = quota_windows(&info);
    if windows.is_empty() {
        return None;
    }
    Some(Subscription {
        client,
        plan: info
            .get("planName")
            .and_then(Value::as_str)
            .and_then(clean_label),
        // The cache does not say when it was read, and the database changes
        // for other reasons too, so its file time would only look like it.
        updated_at: None,
        status: Status::Ok,
        windows: sorted(windows),
    })
}

fn quota_windows(info: &Value) -> Vec<Window> {
    let quota = info
        .get("quotaUsage")
        .filter(|quota| quota.is_object())
        .unwrap_or(info);
    let hidden = |flag: &str| {
        [quota, info]
            .iter()
            .any(|at| at.get(flag) == Some(&true.into()))
    };
    let mut windows: Vec<_> = [
        (
            "dailyRemainingPercent",
            "dailyResetAtUnix",
            "hideDailyQuota",
            DAY_MINUTES,
        ),
        (
            "weeklyRemainingPercent",
            "weeklyResetAtUnix",
            "hideWeeklyQuota",
            WEEK_MINUTES,
        ),
    ]
    .into_iter()
    .filter(|(_, _, hide, _)| !hidden(hide))
    .filter_map(|(remaining, reset, _, minutes)| {
        Some(Window {
            minutes: Some(minutes),
            scope: None,
            used_percent: percent(100.0 - quota.get(remaining)?.as_f64()?),
            resets_at: quota
                .get(reset)
                .and_then(Value::as_i64)
                .filter(|seconds| *seconds > 0)
                .and_then(|seconds| Utc.timestamp_opt(seconds, 0).single())
                .map(iso),
        })
    })
    .collect();
    // Free plans also have a fixed number of messages; paid ones say -1.
    let messages = |name| info.get(name).and_then(Value::as_f64);
    if let (Some(total), Some(left)) = (messages("totalMessages"), messages("remainingMessages"))
        && total > 0.0
        && left >= 0.0
    {
        windows.push(Window {
            minutes: None,
            scope: Some("Messages".to_owned()),
            used_percent: percent(100.0 - left / total * 100.0),
            resets_at: None,
        });
    }
    windows
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAN: &str = r#"{"planName":"Pro","startTimestamp":1771610750000,"endTimestamp":1774029950000,
        "usage":{"messages":50000,"usedMessages":35650},
        "quotaUsage":{"dailyRemainingPercent":9,"weeklyRemainingPercent":54,
        "dailyResetAtUnix":1774080000,"weeklyResetAtUnix":1774166400}}"#;
    // The shapes Devin Desktop 3.10 writes; the account ids are made up.
    const DEVIN_KEY: &str =
        "windsurf.reactSettings.cachedPlanInfoData:user-0123456789abcdef0123456789abcdef";
    const OTHER_KEY: &str =
        "windsurf.reactSettings.cachedPlanInfoData:user-ffffffffffffffffffffffffffffffff";
    const DEVIN_PRO: &str = r#"{"planName":"Pro","billingStrategy":"quota","startTimestamp":1789296110000,
        "endTimestamp":1791888110000,"remainingMessages":-1,"totalMessages":-1,
        "dailyRemainingPercent":98,"weeklyRemainingPercent":99,"overageBalanceMicros":10000000,
        "dailyResetAtUnix":1789372800,"weeklyResetAtUnix":1789891200,
        "hideDailyQuota":false,"hideWeeklyQuota":false}"#;
    const DEVIN_FREE: &str = r#"{"planName":"Free","endTimestamp":0,"remainingMessages":1750,
        "totalMessages":2500,"dailyRemainingPercent":100,"weeklyRemainingPercent":100,
        "dailyResetAtUnix":1789372800,"weeklyResetAtUnix":1789891200}"#;

    fn database(dir: &Path, name: &str, rows: &[(&str, &str)]) -> PathBuf {
        let path = dir.join(name);
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
                 INSERT INTO ItemTable VALUES ('windsurfAuthStatus', 'SECRET');",
            )
            .unwrap();
        for (key, value) in rows {
            connection
                .execute(
                    "INSERT INTO ItemTable VALUES (?1, ?2)",
                    rusqlite::params![key, value],
                )
                .unwrap();
        }
        path
    }

    fn source(client: &'static str, database: PathBuf) -> Source {
        Source { client, database }
    }

    fn read_one(rows: &[(&str, &str)]) -> Option<Subscription> {
        let dir = tempfile::tempdir().unwrap();
        read(&[source(
            "devin-desktop",
            database(dir.path(), "state.vscdb", rows),
        )])
    }

    fn used(found: &Subscription) -> Vec<(Option<u32>, f64)> {
        let windows = found.windows.iter();
        windows.map(|w| (w.minutes, w.used_percent)).collect()
    }

    /// 2026-09-13, while the Devin plans above run.
    fn during() -> DateTime<Utc> {
        Utc.timestamp_opt(1_789_300_000, 0).unwrap()
    }

    #[test]
    fn windsurf_kept_the_quota_in_its_own_object() {
        let found = read_one(&[(WINDSURF_KEY, PLAN)]).unwrap();
        assert_eq!(found.plan.as_deref(), Some("Pro"));
        assert_eq!(found.updated_at, None);
        assert_eq!(
            found.windows,
            vec![
                Window {
                    minutes: Some(1440),
                    scope: None,
                    used_percent: 91.0,
                    resets_at: Some("2026-03-21T08:00:00Z".to_owned()),
                },
                Window {
                    minutes: Some(10080),
                    scope: None,
                    used_percent: 46.0,
                    resets_at: Some("2026-03-22T08:00:00Z".to_owned()),
                },
            ]
        );
        assert!(!format!("{found:?}").contains("SECRET"));
    }

    #[test]
    fn devin_rows_come_before_the_one_taken_over_from_windsurf() {
        let found = read_one(&[(WINDSURF_KEY, PLAN), (DEVIN_KEY, DEVIN_PRO)]).unwrap();
        assert_eq!(used(&found), [(Some(1440), 2.0), (Some(10080), 1.0)]);
        assert!(!format!("{found:?}").contains("0123456789abcdef"));
    }

    #[test]
    fn of_several_accounts_the_plan_that_runs_longest_counts() {
        let plan = |rows: &[&str]| {
            let rows: Vec<_> = rows.iter().map(|row| row.as_bytes().to_vec()).collect();
            subscription("devin-desktop", &rows, during()).unwrap().plan
        };
        let over = DEVIN_PRO
            .replace("1791888110000", "1789299000000")
            .replace("Pro", "Old");
        let team = DEVIN_PRO
            .replace("Pro", "Team")
            .replace("1791888", "1792888");
        assert_eq!(plan(&[&over, DEVIN_PRO]).as_deref(), Some("Pro"));
        assert_eq!(plan(&[&team, DEVIN_PRO]).as_deref(), Some("Team"));
        assert_eq!(plan(&[&over, DEVIN_FREE]).as_deref(), Some("Free"));
        assert_eq!(plan(&["not json", DEVIN_PRO]).as_deref(), Some("Pro"));
        // A second account never mixes into the first one's numbers.
        let both = read_one(&[(OTHER_KEY, &over), (DEVIN_KEY, DEVIN_PRO)]).unwrap();
        assert_eq!(both.windows.len(), 2);
    }

    #[test]
    fn free_plans_show_their_messages_and_hidden_windows_stay_hidden() {
        let free = read_one(&[(DEVIN_KEY, DEVIN_FREE)]).unwrap();
        assert_eq!(
            used(&free),
            [(Some(1440), 0.0), (Some(10080), 0.0), (None, 30.0)]
        );
        assert_eq!(free.windows[2].scope.as_deref(), Some("Messages"));
        let hidden = DEVIN_PRO.replace("\"hideDailyQuota\":false", "\"hideDailyQuota\":true");
        let weekly = read_one(&[(DEVIN_KEY, &hidden)]).unwrap();
        assert_eq!(used(&weekly), [(Some(10080), 1.0)]);
        let hidden = DEVIN_PRO.replace("\"hideWeeklyQuota\":false", "\"hideWeeklyQuota\":true");
        let daily = read_one(&[(DEVIN_KEY, &hidden)]).unwrap();
        assert_eq!(used(&daily), [(Some(1440), 2.0)]);
    }

    #[test]
    fn only_the_edition_used_last_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let windsurf = database(dir.path(), "windsurf.vscdb", &[(WINDSURF_KEY, PLAN)]);
        let devin = database(dir.path(), "devin.vscdb", &[(DEVIN_KEY, DEVIN_PRO)]);
        let signed_out = database(dir.path(), "signed-out.vscdb", &[]);
        let missing = dir.path().join("missing.vscdb");
        let age = |path: &Path, hours: u64| {
            let time = SystemTime::now() - Duration::from_secs(hours * 3600);
            let file = File::options().write(true).open(path).unwrap();
            file.set_modified(time).unwrap();
        };
        let client = |devin: &Path| {
            read(&[
                source("devin-desktop", devin.to_owned()),
                source("windsurf", windsurf.clone()),
            ])
            .map(|found| found.client)
        };
        age(&windsurf, 48);
        assert_eq!(client(&devin), Some("devin-desktop"));
        // Not the numbers from before the move to Devin.
        assert_eq!(client(&signed_out), None);
        assert_eq!(client(&missing), Some("windsurf"));
        age(&devin, 72);
        assert_eq!(client(&devin), Some("windsurf"));
    }

    #[test]
    fn plans_without_a_quota_are_left_out_and_unknown_values_reported() {
        let status = |plan: &str| {
            subscription("windsurf", &[plan.as_bytes().to_vec()], during()).map(|s| s.status)
        };
        assert_eq!(status("{}"), None);
        assert_eq!(status(r#"{"planName":"Free"}"#), None);
        assert_eq!(status(r#"{"quotaUsage":{}}"#), None);
        assert_eq!(status(r#"{"quotaUsage":null}"#), None);
        assert_eq!(status("[]"), Some(Status::Unreadable));
        assert_eq!(status("not json"), Some(Status::Unreadable));
        assert_eq!(read_one(&[]), None);
    }

    #[test]
    fn a_file_that_is_no_settings_database_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.vscdb");
        std::fs::write(&path, "plain text").unwrap();
        assert_eq!(read(&[source("windsurf", path)]), None);
    }

    #[test]
    fn reading_leaves_the_settings_folder_unchanged() {
        for mode in ["delete", "wal"] {
            let dir = tempfile::tempdir().unwrap();
            // Characters that a file URL has to escape.
            let folder = dir.path().join("Application Support ?#%20 设置");
            std::fs::create_dir(&folder).unwrap();
            let path = database(&folder, "state.vscdb", &[(WINDSURF_KEY, PLAN)]);
            Connection::open(&path)
                .unwrap()
                .pragma_update(None, "journal_mode", mode)
                .unwrap();
            let state = || {
                (
                    std::fs::read(&path).unwrap(),
                    std::fs::read_dir(&folder).unwrap().count(),
                )
            };
            let before = state();
            assert_eq!(before.1, 1, "{mode}");
            assert!(
                read(&[source("windsurf", path.clone())]).is_some(),
                "{mode}"
            );
            assert_eq!(before, state(), "{mode}");
        }
    }

    #[test]
    fn a_plan_still_in_the_log_of_a_running_editor_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = database(dir.path(), "state.vscdb", &[]);
        let editor = Connection::open(&path).unwrap();
        editor.pragma_update(None, "journal_mode", "wal").unwrap();
        editor
            .execute(
                "INSERT INTO ItemTable VALUES (?1, ?2)",
                rusqlite::params![DEVIN_KEY, DEVIN_PRO],
            )
            .unwrap();
        assert!(dir.path().join("state.vscdb-wal").exists());
        assert!(read(&[source("devin-desktop", path)]).is_some());
    }
}
