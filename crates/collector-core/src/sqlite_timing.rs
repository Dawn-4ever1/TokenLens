//! Optional per-request measurements, never a fallback source of usage events.
//! Match the pinned tokscale parser (e9cf104) again because the database may
//! have changed since it produced the messages, including on a cache hit.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, Row};
use tokscale_core::{PathRoot, UnifiedMessage};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Timing {
    pub(crate) ttft_ms: i64,
    pub(crate) decode_ms: i64,
    pub(crate) decode_tokens: i64,
    pub(crate) model_ms: i64,
    pub(crate) tool_ms: Option<i64>,
}

enum Candidate<'a> {
    Pending(usize, &'a UnifiedMessage),
    Matched(usize, Timing),
    Skip,
}

pub(crate) fn read_timings(
    home: &Path,
    use_env_roots: bool,
    messages: &[UnifiedMessage],
) -> HashMap<usize, Timing> {
    // SQLite's NOFOLLOW open rejects a path with a symlinked ancestor, such as
    // /var -> /private/var in a macOS temporary directory. Resolve the anchor;
    // every component below it is still checked to be a real directory.
    let home = fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let home = home.as_path();
    let mut zcode = HashMap::new();
    let mut opencode = HashMap::new();
    for (index, message) in messages.iter().enumerate() {
        let Some(key) = message.dedup_key.as_deref() else {
            continue;
        };
        let (wanted, id) = match message.client.as_str() {
            "zcode" => (
                &mut zcode,
                key.strip_prefix("zcode-sqlite:").unwrap_or_default(),
            ),
            "opencode" if !key.starts_with("legacy-json-path:") => (&mut opencode, key),
            _ => continue,
        };
        if !id.trim().is_empty() {
            wanted
                .entry(id)
                .and_modify(|entry| *entry = Candidate::Skip)
                .or_insert(Candidate::Pending(index, message));
        }
    }

    if !zcode.is_empty() {
        let path = home.join(".zcode/cli/db/db.sqlite");
        if safe_dir(path.parent().unwrap(), home, "zcode") {
            scan(&path, &mut zcode, ZCODE, zcode_timing);
        }
    }
    if !opencode.is_empty()
        && let Some(home) = home.to_str()
    {
        let data = PathRoot::XdgData.resolve_with_env_strategy(home, use_env_roots);
        let dir = Path::new(&data).join("opencode");
        if safe_dir(&dir, Path::new(&data), "opencode")
            && let Ok(entries) = fs::read_dir(dir)
        {
            for entry in entries.flatten() {
                if entry.file_name().to_str().is_some_and(opencode_db) {
                    scan(&entry.path(), &mut opencode, OPENCODE, opencode_timing);
                }
            }
        }
    }
    zcode
        .into_values()
        .chain(opencode.into_values())
        .filter_map(|entry| match entry {
            Candidate::Matched(index, timing) => Some((index, timing)),
            _ => None,
        })
        .collect()
}

// Same channel rule as scanner.rs::discover_opencode_dbs, without symlinks.
fn opencode_db(name: &str) -> bool {
    name == "opencode.db"
        || name
            .strip_prefix("opencode-")
            .and_then(|s| s.strip_suffix(".db"))
            .is_some_and(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            })
}

// Check from a trusted anchor down: ancestors above it (for example the
// /var -> private/var link in macOS temporary paths) belong to the system.
fn safe_dir(dir: &Path, anchor: &Path, client: &str) -> bool {
    if !dir.is_absolute() || !dir.starts_with(anchor) || crate::roots::is_forbidden(dir, client) {
        return false;
    }
    if !crate::roots::is_real_dir(anchor) {
        return false;
    }
    let mut path = anchor.to_path_buf();
    for part in dir
        .strip_prefix(anchor)
        .unwrap_or(Path::new(""))
        .components()
    {
        match part {
            Component::Normal(_) => {
                path.push(part);
                if !crate::roots::is_real_dir(&path) {
                    return false;
                }
            }
            Component::ParentDir => return false,
            _ => {}
        }
    }
    true
}

fn readonly(path: &Path) -> Option<Connection> {
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut file = path.as_os_str().to_owned();
        file.push(suffix);
        match fs::symlink_metadata(file) {
            Ok(m) if m.is_file() && !crate::probe::is_link(&m) => {}
            Err(e) if !suffix.is_empty() && e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return None,
        }
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .ok()?;
    db.busy_timeout(Duration::from_millis(250)).ok()?;
    // Keep messages and their tool intervals in the same read snapshot.
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN;")
        .ok()?;
    Some(db)
}

fn scan(
    path: &Path,
    wanted: &mut HashMap<&str, Candidate<'_>>,
    sql: &str,
    measure: fn(&Connection, &Row<'_>, &UnifiedMessage) -> Option<Timing>,
) {
    let Some(db) = readonly(path) else { return };
    let Ok(mut statement) = db.prepare(sql) else {
        return;
    };
    // Both stores index id. Do not read every payload for a date-limited scan.
    for (&id, candidate) in wanted.iter_mut() {
        if matches!(candidate, Candidate::Skip) {
            continue;
        }
        let Ok(mut rows) = statement.query([id]) else {
            return;
        };
        let row = match rows.next() {
            Ok(None) => continue,
            Ok(Some(row)) => row,
            Err(_) => {
                *candidate = Candidate::Skip;
                continue;
            }
        };
        // Never let either traversal order or the first valid copy win when
        // the id occurs twice, including in different OpenCode channels.
        let Candidate::Pending(index, msg) = std::mem::replace(candidate, Candidate::Skip) else {
            continue;
        };
        if text(row, 0) == Some(id)
            && !msg.session_id.trim().is_empty()
            && text(row, 1) == Some(msg.session_id.as_str())
            && !msg.model_id.trim().is_empty()
            && !msg.model_attribution_conflicted
            && msg.message_count == 1
            && let Some(timing) = measure(&db, row, msg)
            && matches!(rows.next(), Ok(None))
        {
            *candidate = Candidate::Matched(index, timing);
        }
    }
}

fn text<'a>(row: &'a Row<'_>, index: usize) -> Option<&'a str> {
    row.get_ref(index).ok()?.as_str().ok()
}

fn timing(
    msg: &UnifiedMessage,
    start: i64,
    first: i64,
    streamed: i64,
    completed: i64,
) -> Option<Timing> {
    let t = &msg.tokens;
    if start <= 0
        || start != msg.timestamp
        || first < start
        || streamed <= first
        || completed < streamed
        || msg.duration_ms != Some(completed - start)
        || t.cache_write_1h != 0
        || [t.input, t.output, t.reasoning, t.cache_read, t.cache_write]
            .iter()
            .any(|&n| n < 0)
    {
        return None;
    }
    let decode_tokens = t.output.checked_add(t.reasoning)?;
    (decode_tokens > 0).then_some(Timing {
        ttft_ms: first - start,
        decode_ms: streamed - first,
        decode_tokens,
        model_ms: streamed - start,
        tool_ms: None,
    })
}

const ZCODE: &str = "
    SELECT id, session_id, model_id, status, started_at, first_token_at, completed_at,
           duration_ms, time_to_first_token_ms, input_tokens, output_tokens, reasoning_tokens,
           cache_read_input_tokens, cache_creation_input_tokens, computed_total_tokens
    FROM model_usage WHERE id = ?1 LIMIT 2";

fn zcode_timing(_: &Connection, row: &Row<'_>, msg: &UnifiedMessage) -> Option<Timing> {
    let n = |i: usize| row.get::<_, i64>(i).ok();
    if text(row, 2)?.to_lowercase() != msg.model_id.as_str() || text(row, 3)? != "completed" {
        return None;
    }
    let end = n(6)?;
    let result = timing(msg, n(4)?, n(5)?, end, end)?;
    let t = &msg.tokens;
    let input = t
        .input
        .checked_add(t.cache_read)?
        .checked_add(t.cache_write)?;
    // A computed total must prove one of the two shapes supported upstream:
    // cache/reasoning already included, or all buckets disjoint. Never use
    // the parser's legacy-schema guess or its clamping of corrupt counters.
    let raw = (n(9)?, n(10)?);
    if n(7)? != result.model_ms
        || n(8)? != result.ttft_ms
        || (n(11)?, n(12)?, n(13)?) != (t.reasoning, t.cache_read, t.cache_write)
        || n(14)? != input.checked_add(result.decode_tokens)?
        || (raw != (input, result.decode_tokens) && raw != (t.input, t.output))
    {
        return None;
    }
    // tool_usage is turn/trace scoped, not keyed by model_usage.id.
    Some(result)
}

// Project only identity, clocks and counters. The multi-path json_extract
// preserves JSON integer types (in particular, booleans must not become 0/1).
const OPENCODE: &str = "
    WITH message AS (
        SELECT id, session_id,
               CASE WHEN type = 'assistant' AND json_valid(data) THEN data END AS j
        FROM session_message WHERE id = ?1 LIMIT 2
    )
    SELECT id, session_id, json_extract(j, '$.model.id'), json_extract(j, '$.model.providerID'),
           CASE WHEN json_extract(j, '$.finish') IN ('stop', 'tool-calls', 'length')
                 AND json_type(j, '$.error') IS NULL
                 AND ifnull(json_extract(j, '$.role'), 'assistant') = 'assistant'
                 AND ifnull(json_extract(j, '$.id'), id) = id
                 AND ifnull(json_extract(j, '$.sessionID'), session_id) = session_id
                 AND ifnull(json_extract(j, '$.modelID'), json_extract(j, '$.model.id')) = json_extract(j, '$.model.id')
                 AND ifnull(json_extract(j, '$.providerID'), json_extract(j, '$.model.providerID')) = json_extract(j, '$.model.providerID')
                THEN json_extract(j, '$.time.created', '$.time.firstToken', '$.time.streamed',
                    '$.time.completed', '$.tokens.input', '$.tokens.output', '$.tokens.reasoning',
                    '$.tokens.cache.read', '$.tokens.cache.write') END
    FROM message";

fn opencode_timing(db: &Connection, row: &Row<'_>, msg: &UnifiedMessage) -> Option<Timing> {
    let provider = tokscale_core::sessions::normalize_billing_provider(text(row, 3)?)?;
    if text(row, 2)? != msg.model_id.as_str()
        || provider
            != msg
                .billing_identity
                .id()
                .unwrap_or(msg.provider_id.as_str())
    {
        return None;
    }
    let [
        start,
        first,
        streamed,
        completed,
        input,
        output,
        reasoning,
        read,
        write,
    ]: [i64; 9] = serde_json::from_str(text(row, 4)?).ok()?;
    // OpenCode v2 stores output and reasoning as independent counters (even
    // reasoning > output is valid). Neither is a subset of the other.
    let t = &msg.tokens;
    if [input, output, reasoning, read, write]
        != [t.input, t.output, t.reasoning, t.cache_read, t.cache_write]
    {
        return None;
    }
    let mut result = timing(msg, start, first, streamed, completed)?;
    result.tool_ms = tool_time(db, text(row, 0)?, text(row, 1)?, first, completed);
    Some(result)
}

fn tool_time(db: &Connection, id: &str, session: &str, first: i64, completed: i64) -> Option<i64> {
    let mut stmt = db
        .prepare_cached(
            "
        SELECT call_id, json_extract(data, '$.state.status'),
               json_extract(data, '$.time.ran', '$.time.completed')
        FROM session_part WHERE message_id = ?1 AND session_id = ?2 AND type = 'tool'",
        )
        .ok()?;
    let mut rows = stmt.query([id, session]).ok()?;
    let mut intervals = Vec::new();
    let mut calls = HashSet::new();
    while let Some(row) = rows.next().ok()? {
        let call = text(row, 0)?;
        let [ran, done]: [i64; 2] = serde_json::from_str(text(row, 2)?).ok()?;
        if call.trim().is_empty()
            || !calls.insert(call.to_owned())
            || !matches!(text(row, 1)?, "completed" | "error")
            || ran < first
            || done <= ran
            || done > completed
        {
            return None;
        }
        intervals.push((ran, done));
    }
    // Union actual tool intervals, not the message tail or a sum of parallel
    // calls. A tool can start before streaming ends; never subtract it from
    // the measured model stream or assume the two durations are additive.
    intervals.sort_unstable();
    let mut total = 0;
    let mut end = first;
    for (ran, done) in intervals {
        if done > end {
            total += done - ran.max(end);
            end = done;
        }
    }
    (total > 0).then_some(total)
}
