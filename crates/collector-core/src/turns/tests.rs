use super::*;
use crate::roots::WatchRoot;
use serde_json::{Value, json};
use std::io::Write;
use std::sync::Mutex;

const SENTINEL: &str = "T87_PRIVATE_SENTINEL";

struct Fixture {
    _dir: tempfile::TempDir,
    map: RootMap,
    path: PathBuf,
    wall: DateTime<Utc>,
    now: Instant,
    detector: Detector,
    observer: TurnObserver,
    out: Arc<Mutex<Vec<TurnFinished>>>,
}
impl Fixture {
    fn new(client: Client) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let (id, root, name) = match client {
            Client::Claude => ("claude", "projects", "fake/session.jsonl"),
            Client::Codex => ("codex", "sessions", "2026/rollout-fixture.jsonl"),
        };
        let root = dir.path().join(root);
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "").unwrap();
        let map = RootMap::new(
            &[WatchRoot {
                client: id.into(),
                path: root,
                metadata_only: false,
            }],
            &[],
        );
        let out = Arc::new(Mutex::new(Vec::new()));
        let save = Arc::clone(&out);
        let gate = TurnGate::default();
        gate.set(true);
        let observer = TurnObserver {
            gate,
            finished: Arc::new(move |_, turn| save.lock().unwrap().push(turn)),
        };
        Self {
            _dir: dir,
            path,
            map,
            wall: Utc::now(),
            now: Instant::now(),
            detector: Default::default(),
            observer,
            out,
        }
    }
    fn append(&self, mut value: Value) {
        value["unrelated"] = json!(SENTINEL);
        let mut writer = OpenOptions::new().append(true).open(&self.path).unwrap();
        writeln!(writer, "{value}").unwrap();
    }
    fn observe(&mut self, n: u64, changed: bool) {
        let now = self.now + Duration::from_secs(n);
        self.detector.observe(
            &self.observer,
            &self.map,
            &self.path,
            fs::metadata(&self.path).unwrap().len(),
            changed,
            now,
        );
        self.run(n);
    }
    fn run(&mut self, n: u64) {
        self.detector.run_due(
            &self.observer,
            &self.map,
            self.now + Duration::from_secs(n),
            self.wall,
        );
    }
    fn claude(&self, kind: &str, secs: i64, message: Value, side: bool) {
        self.append(
            json!({"type":kind,"timestamp":self.wall + TimeDelta::seconds(secs),"isSidechain":side,
            "cwd":format!("/private/{SENTINEL}/合成项目"),"message":message}),
        );
    }
    fn event(&self, kind: &str, secs: i64, id: &str) {
        self.append(
            json!({"type":"event_msg","timestamp":self.wall+TimeDelta::seconds(secs),
            "payload":{"type":kind,"turn_id":id,"last_agent_message":SENTINEL}}),
        );
    }
    fn meta(&self, source: Value) {
        self.append(json!({"type":"session_meta","payload":{"source":source,"cwd":format!("C:\\{SENTINEL}\\合成项目")}}));
    }
    fn assert_one(&self) {
        let out = self.out.lock().unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].project.as_deref(), Some("合成项目"));
        assert!(!format!("{out:?}").contains(SENTINEL));
    }
}

#[test]
fn codex_baseline_throttle_partial_line_recency_duration_dedup_and_restart() {
    let mut f = Fixture::new(Client::Codex);
    f.meta(json!("cli"));
    f.event("task_started", -64, "baseline");
    f.event("task_complete", -2, "baseline");
    f.observe(0, false); // Discovery knows the length but reads no content.
    assert_eq!(f.detector.reads, 0);
    f.event("task_started", -401, "expired");
    f.event("task_complete", -181, "expired");
    f.event("task_started", -59, "short");
    f.event("task_complete", 0, "short");
    f.event("task_started", -60, SENTINEL);
    f.observe(1, true);
    assert!(f.out.lock().unwrap().is_empty());
    let last=json!({"type":"event_msg","timestamp":f.wall,"payload":{"type":"task_complete","turn_id":SENTINEL,"last_agent_message":SENTINEL}}).to_string();
    let mut w = OpenOptions::new().append(true).open(&f.path).unwrap();
    write!(w, "{last}").unwrap();
    f.observe(2, true);
    assert_eq!(f.detector.reads, 1);
    f.run(6);
    assert!(f.out.lock().unwrap().is_empty()); // still no newline
    writeln!(w).unwrap();
    f.observe(7, true);
    f.run(11);
    f.assert_one();
    f.event("task_started", -64, "baseline");
    f.event("task_complete", -2, "baseline");
    f.event("task_started", -60, SENTINEL);
    f.event("task_complete", 0, SENTINEL);
    f.append(json!({"type":"response_item"}));
    f.observe(16, true);
    f.assert_one();
    f.detector = Default::default();
    f.observe(25, true);
    f.assert_one();
    f.observer.gate.set(false);
    f.observer.gate.set(true);
    f.observe(35, true);
    f.assert_one();
}

#[test]
fn intermediate_assistant_fragments_sidechains_and_tool_results() {
    for (stop, count) in [
        ("end_turn", 1),
        ("stop_sequence", 1),
        ("tool_use", 0),
        ("max_tokens", 0),
        ("refusal", 0),
    ] {
        let mut f = Fixture::new(Client::Claude);
        f.observe(0, true);
        f.claude("user", -90, json!({"content":SENTINEL}), false);
        f.claude(
            "assistant",
            -10,
            json!({"stop_reason":"end_turn","content":SENTINEL}),
            false,
        );
        f.claude("user",-8,json!({"content":[{"type":"text","text":SENTINEL},{"type":"tool_result","content":SENTINEL}]}),false);
        f.claude("user", -1, json!({"content":SENTINEL}), true);
        f.claude(
            "assistant",
            0,
            json!({"stop_reason":stop,"content":SENTINEL}),
            false,
        );
        f.claude("assistant", 0, json!({"stop_reason":"end_turn"}), true);
        f.append(json!({"type":"system","subtype":"stop_hook_summary"}));
        f.observe(5, true);
        assert_eq!(f.out.lock().unwrap().len(), count);
        if count > 0 {
            f.assert_one();
        }
    }
    let mut f = Fixture::new(Client::Claude);
    f.observe(0, true);
    for (start, end) in [(-250, -181), (-59, 0), (0, 65), (-70, 0)] {
        f.claude(
            "user",
            start,
            json!({"content":[{"type":"text","text":SENTINEL}]}),
            false,
        );
        f.claude("assistant", end, json!({"stop_reason":"end_turn"}), false);
    }
    f.observe(5, true);
    f.assert_one();
    f.append(json!({"type":"system"}));
    f.observe(10, true);
    f.assert_one();
}

#[test]
fn excluded_files_abort_and_mismatched_turn_never_remind() {
    for (source, abort, finish_id) in [
        (
            json!({"subagent":{"thread_spawn":{"parent_thread_id":SENTINEL}}}),
            false,
            "a",
        ),
        (json!("cli"), true, "a"),
        (json!("cli"), false, "wrong"),
    ] {
        let mut f = Fixture::new(Client::Codex);
        f.meta(source);
        f.observe(0, false);
        f.event("task_started", -70, "a");
        if abort {
            f.event("turn_aborted", -1, "a");
        }
        f.event("task_complete", 0, finish_id);
        f.observe(10, true);
        assert!(f.out.lock().unwrap().is_empty());
    }
    let f = Fixture::new(Client::Claude);
    assert!(eligible(&f.map, &f.path.with_extension("db")).is_none());
    assert!(
        eligible(
            &f.map,
            &f.path.with_extension("").join("subagents/agent-a.jsonl")
        )
        .is_none()
    );
}

#[test]
fn disabled_pending_and_rapidly_reenabled_have_no_reads_or_old_alerts() {
    let mut f = Fixture::new(Client::Codex);
    f.observer.gate.set(false);
    f.observe(0, true);
    assert_eq!(f.detector.reads, 0);
    f.observer.gate.set(true);
    f.observe(1, true);
    assert_eq!(f.detector.reads, 1);
    f.event("task_started", -90, "a");
    f.event("task_complete", 0, "a");
    f.observe(2, true);
    f.observer.gate.set(false);
    f.run(7);
    assert_eq!(f.detector.reads, 1);
    f.observer.gate.set(true);
    f.observe(8, true);
    assert!(f.out.lock().unwrap().is_empty());
}

#[test]
fn large_partial_prefix_is_skipped_but_cached_codex_start_survives() {
    let mut f = Fixture::new(Client::Codex);
    f.meta(json!("cli"));
    f.event("task_started", -90, "a");
    f.observe(0, true);
    f.append(json!({"type":"response_item","text":"x".repeat(LIMIT as usize+12)}));
    f.event("task_complete", 0, "a");
    f.observe(5, true);
    f.assert_one();
    #[cfg(unix)]
    {
        std::fs::remove_file(&f.path).unwrap();
        std::os::unix::fs::symlink("/dev/null", &f.path).unwrap();
        f.observe(10, true);
        assert_eq!(f.detector.reads, 2);
    }
}

/// Identical writes and wakeups in both processes; only the gate differs.
/// Run with /usr/bin/time -l on macOS for peak RSS and user+system CPU.
#[test]
#[ignore = "one-minute synthetic resource measurement"]
fn two_active_files_resource_sample() {
    let enabled = std::env::var("T87_SAMPLE").as_deref() == Ok("on");
    let mut c = Fixture::new(Client::Claude);
    let mut x = Fixture::new(Client::Codex);
    for f in [&mut c, &mut x] {
        f.observer.gate.set(enabled);
        f.observe(0, false);
    }
    x.meta(json!("cli"));
    x.event("task_started", -65, "a");
    c.claude("user", -65, json!({"content":SENTINEL}), false);
    let noise = json!({"type":"response_item","payload":{"text":"x".repeat(32*1024)}}).to_string();
    let start = Instant::now();
    for n in 0..=65 {
        for f in [&mut c, &mut x] {
            let mut w = OpenOptions::new().append(true).open(&f.path).unwrap();
            writeln!(w, "{noise}").unwrap();
        }
        if n == 60 {
            x.event("task_complete", 0, "a");
            c.claude("assistant", 0, json!({"stop_reason":"end_turn"}), false);
        }
        c.observe(n, true);
        x.observe(n, true);
        if n < 65 {
            std::thread::sleep(
                (start + Duration::from_secs(n + 1)).saturating_duration_since(Instant::now()),
            );
        }
    }
    let reads = c.detector.reads + x.detector.reads;
    let events = c.out.lock().unwrap().len() + x.out.lock().unwrap().len();
    assert_eq!(events, if enabled { 2 } else { 0 });
    println!(
        "enabled={enabled} elapsed={:.3} reads={reads} completions={events}",
        start.elapsed().as_secs_f64()
    );
}

#[test]
fn a_classified_child_stays_excluded_after_its_metadata_leaves_the_tail() {
    let mut f = Fixture::new(Client::Codex);
    f.meta(json!({"subagent":{}}));
    f.observe(0, true);
    f.append(json!({"type":"response_item","text":"x".repeat(LIMIT as usize)}));
    f.observe(0, false);
    f.event("task_started", -90, "a");
    f.event("task_complete", 0, "a");
    f.observe(5, true);
    assert!(f.out.lock().unwrap().is_empty());
}
