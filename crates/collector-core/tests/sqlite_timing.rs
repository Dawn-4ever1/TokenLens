//! Regression at the production scan boundary: attach only the clocks observed
//! on the matching SQLite message, without disturbing the original token split.
use collector_core::{Clients, Config, DateRange, ScanOptions, scan_with};
use rusqlite::Connection;
use serde_json::json;

#[test]
fn generation_clocks_are_scoped_to_the_matching_sqlite_call() {
    const START: i64 = 1_797_500_000_000;
    let root = tempfile::tempdir().unwrap();
    let z_dir = root.path().join(".zcode/cli/db");
    let o_dir = root.path().join(".local/share/opencode");
    std::fs::create_dir_all(&z_dir).unwrap();
    std::fs::create_dir_all(&o_dir).unwrap();
    let z = Connection::open(z_dir.join("db.sqlite")).unwrap();
    let o = Connection::open(o_dir.join("opencode.db")).unwrap();
    z.execute_batch(
        "CREATE TABLE model_usage (
            id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, model_id TEXT,
            started_at INTEGER, completed_at INTEGER, duration_ms INTEGER,
            input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
            cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
            computed_total_tokens INTEGER, agent TEXT, mode TEXT,
            first_token_at INTEGER, time_to_first_token_ms INTEGER, status TEXT
        );
        CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, path TEXT);",
    )
    .unwrap();
    o.execute_batch(
        "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT);
         CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, data TEXT);",
    ).unwrap();
    // Same local ids and token totals across clients. Include both missing
    // timing and an impossible first token after streaming already ended.
    for (index, delay) in [Some(3000), None, Some(5900)].into_iter().enumerate() {
        let id = format!("msg-{index}");
        let start = START + 10000 * index as i64;
        let first = delay.map(|ms| start + ms);
        z.execute(
            "INSERT INTO model_usage VALUES
             (?1,'sample',?1,'glm-5',?2,?2+5000,5000,100,600,350,0,0,700,'test','test',?3,?4,'completed')",
            rusqlite::params![&id, start, first, delay],
        ).unwrap();
        let payload = json!({
            "time": { "created":start, "firstToken":first, "streamed":start+5000, "completed":start+9000 },
            "agent":"build","model":{"id":"glm-5","providerID":"synthetic"},"finish":"stop",
            "tokens":{"input":100,"output":250,"reasoning":350,"cache":{"read":0,"write":0}}
        });
        o.execute(
            "INSERT INTO session_message VALUES (?1,'sample','assistant',?2)",
            rusqlite::params![&id, payload.to_string()],
        )
        .unwrap();
    }
    drop((z, o));
    let options = ScanOptions {
        home: root.path().into(),
        use_env_roots: false,
        upstream_cache: false,
        project_salt: None,
        range: DateRange {
            since: None,
            until: None,
        },
        clients: None,
    };
    let config = Config {
        clients: Clients::Explicit(vec!["zcode".into(), "opencode".into()]),
        ..Default::default()
    };
    let report = scan_with(&config, &options).unwrap();
    assert_eq!(report.events.len(), 6);
    for client in ["zcode", "opencode"] {
        let calls: Vec<_> = report
            .events
            .iter()
            .filter(|e| e.client == client)
            .collect();
        assert_eq!(calls.len(), 3);
        for e in calls {
            assert_eq!((e.output, e.reasoning), (250, 350));
            assert_eq!(
                e.duration_ms,
                Some(if client == "opencode" { 9000 } else { 5000 })
            );
            let value = e.to_json_value().unwrap();
            if e.ts == START {
                assert_eq!(value["ttftMs"], 3000, "{client}");
                assert_eq!(value["decodeMs"], 2000, "{client}");
            } else {
                assert!(value["decodeMs"].is_null());
            }
        }
    }
}
