//! End-to-end: `watch` on a synthetic home must end with exactly the snapshot
//! a single uncached full scan produces.

use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::Value;

mod common;
use common::*;

#[test]
fn watch_snapshot_matches_a_full_uncached_scan() {
    let temp = tempfile::tempdir().expect("home");
    let home = temp.path();
    let files = paths(home);
    append(&files.claude, &[claude(1), claude(2)]);
    let mut codex = codex_header();
    codex.push(codex_count(100, 100));
    append(&files.codex, &codex);
    append(&files.qoder, &[qoder_fragment(1, 0.5)]);
    // The mirror must never be read or counted.
    append(&files.mirror, &[qoder_fragment(9, 7.0)]);

    let mut child = Command::new(BIN)
        .arg("watch")
        .arg("--home")
        .arg(home)
        .args(["--debounce-ms", "300", "--max-delay-ms", "1500"])
        .args(["--cooldown-ms", "500", "--exit-after-secs", "14"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("watch");
    let stdout = child.stdout.take().expect("stdout");
    let (sender, lines) = mpsc::channel::<Value>();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let value: Value = serde_json::from_str(&line.expect("line")).expect("json line");
            let _ = sender.send(value);
        }
    });
    let mut seen = Vec::new();
    loop {
        let line = lines
            .recv_timeout(Duration::from_secs(30))
            .expect("initial full scan");
        let is_roots = line["watch"] == "roots";
        seen.push(line);
        if is_roots {
            break;
        }
    }
    assert_eq!(seen[0]["scan"], "full");
    assert_eq!(seen[0]["ok"], true);
    assert_eq!(seen[1]["ok"], true);
    assert_eq!(seen[1]["roots"], 3, "claude, codex and qoder roots");

    for index in 3..6 {
        append(&files.claude, &[claude(index)]);
        std::thread::sleep(Duration::from_millis(200));
    }
    append(&files.codex, &[codex_count(250, 150)]);
    // Same message.id: merges into the existing event (updated, not new).
    append(&files.qoder, &[qoder_fragment(2, 0.75)]);
    append(&files.mirror, &[qoder_fragment(10, 7.0)]);
    std::thread::sleep(Duration::from_secs(3));
    append(&files.claude, &[claude(6)]);
    append(&files.qoder, &[qoder_fragment(3, 0.75)]);

    let status = child.wait().expect("exit");
    reader.join().expect("reader");
    assert!(status.success());
    seen.extend(lines.try_iter());
    let summary = seen
        .iter()
        .find_map(|line| line.get("summary"))
        .expect("summary")
        .clone();
    let scans = seen
        .iter()
        .filter(|line| line.get("scan").is_some())
        .collect::<Vec<_>>();
    assert!(scans.iter().all(|line| line["ok"] == true));
    assert!(summary["triggeredScans"].as_u64().unwrap() >= 1);
    assert_eq!(summary["failures"], 0);
    assert_eq!(summary["vanished"], 0);
    let updated: u64 = scans
        .iter()
        .map(|line| line["updated"].as_u64().unwrap())
        .sum();
    assert!(updated >= 1, "the merged Qoder fragment updates its event");

    let full = full_scan_digest(home);
    // claude 6 + codex 2 + qoder 1 merged turn; nothing from the mirror.
    assert_eq!(full["event_count"], 9);
    assert_eq!(summary["snapshotEvents"], full["event_count"]);
    assert_eq!(summary["keySetSha256"], full["key_set_sha256"]);
    assert_eq!(summary["valueSha256"], full["value_sha256"]);
}

#[test]
fn worker_nonzero_exit_is_reported_without_touching_the_snapshot() {
    let temp = tempfile::tempdir().expect("home");
    // An invalid config makes every worker fail with a non-zero exit.
    let config = temp.path().join(".config/tokenlens/collector.toml");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    std::fs::write(&config, "clients = 3\n").unwrap();
    let output = Command::new(BIN)
        .arg("watch")
        .arg("--home")
        .arg(temp.path())
        .args(["--exit-after-secs", "2"])
        .output()
        .expect("watch");
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).expect("utf8");
    let lines = text
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).expect("json"))
        .collect::<Vec<_>>();
    assert_eq!(lines[0]["scan"], "full");
    assert_eq!(lines[0]["ok"], false);
    assert_eq!(lines[0]["error"], "exit-1");
    let summary = &lines.last().unwrap()["summary"];
    assert_eq!(summary["failures"], 1);
    assert_eq!(summary["snapshotEvents"], 0);
    // Numbers only: no path fragment of the temporary home is printed.
    let name = temp.path().file_name().unwrap().to_string_lossy();
    assert!(!text.contains(name.as_ref()));
}

#[test]
fn watch_reads_a_held_open_codex_log() {
    let temp = tempfile::tempdir().expect("home");
    let log = paths(temp.path()).codex;
    let mut initial = codex_header();
    initial.push(codex_count(100, 100));
    append(&log, &initial);
    // The manual macOS negative control uses a probe interval longer than
    // the test. Native FSEvents should not see the held-open append.
    let interval = std::env::var("TOKENLENS_TEST_HELD_OPEN_PROBE_INTERVAL_MS")
        .unwrap_or_else(|_| "1000".to_owned());
    let mut child = Command::new(BIN)
        .args(["watch", "--home"])
        .arg(temp.path())
        .args(["--probe-interval-ms", &interval])
        .args(["--debounce-ms", "200", "--cooldown-ms", "300"])
        .args(["--exit-after-secs", "10"])
        .stdout(Stdio::piped())
        .spawn()
        .expect("watch");
    let stdout = child.stdout.take().unwrap();
    let (sender, receiver) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let line = serde_json::from_str::<Value>(&line.unwrap()).expect("JSON line");
            let _ = sender.send((Instant::now(), line));
        }
    });
    let mut ready = receiver.iter();
    let full = ready.next().unwrap().1;
    assert_eq!(full["scan"], "full");
    assert_eq!(full["ok"], true);
    assert_eq!(full["events"], 1);
    let roots = ready.next().unwrap().1;
    assert_eq!(roots["watch"], "roots");
    assert_eq!(roots["roots"], 1);
    assert_eq!(ready.next().unwrap().1["probeFiles"], 1);

    let mut writer = OpenOptions::new().append(true).open(&log).unwrap();
    let appended_at = Instant::now();
    writeln!(writer, "{}", codex_count(250, 150)).unwrap();
    writer.flush().unwrap();

    assert!(child.wait().unwrap().success());
    reader.join().unwrap();
    let lines: Vec<_> = receiver.try_iter().collect();
    let scan = lines
        .iter()
        .find(|(_, line)| line["scan"] == "triggered" && line["new"] == 1)
        .expect("append scanned while file is still open");
    assert_eq!(scan.1["ok"], true);
    assert_eq!(scan.1["clients"], 1);
    assert!(scan.0.saturating_duration_since(appended_at) < Duration::from_secs(6));

    let summary = &lines.last().unwrap().1["summary"];
    assert_eq!(summary["failures"], 0);
    assert_eq!(summary["snapshotEvents"], 2);
    let full = full_scan_digest(temp.path());
    assert_eq!(summary["snapshotEvents"], full["event_count"]);
    assert_eq!(summary["keySetSha256"], full["key_set_sha256"]);
    assert_eq!(summary["valueSha256"], full["value_sha256"]);

    // An open handle can be detected by inotify as well as by the probe.
    // The macOS positive case specifically demonstrates the probe trigger.
    if cfg!(target_os = "macos") {
        assert!(summary["probeTriggers"].as_u64().unwrap() >= 1);
    }
    drop(writer);
}

#[test]
fn watch_probes_an_idle_log_without_triggering() {
    let temp = tempfile::tempdir().expect("home");
    let mut initial = codex_header();
    initial.push(codex_count(100, 100));
    append(&paths(temp.path()).codex, &initial);
    let output = Command::new(BIN)
        .args(["watch", "--home"])
        .arg(temp.path())
        .args(["--probe-interval-ms", "300", "--exit-after-secs", "4"])
        .output()
        .expect("watch");
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(!stdout.contains("rollout-synthetic-codex-session"));
    let lines: Vec<Value> = stdout
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines[0]["scan"], "full");
    assert_eq!(lines[0]["ok"], true);
    assert!(lines.iter().any(|line| line["probeFiles"] == 1));
    let summary = &lines.last().unwrap()["summary"];
    assert_eq!(summary["probeFiles"], 1);
    assert_eq!(summary["probeTriggers"], 0);
    assert_eq!(summary["triggeredScans"], 0);
}

#[test]
fn optional_local_observer_receives_a_held_open_completion_but_watch_logs_do_not() {
    use collector_core::turns::{Client, TurnGate, TurnObserver};
    use collector_core::watch::{self, Msg, WatchOptions};
    use std::sync::Arc;

    struct Capture {
        bytes: Vec<u8>,
        ready: mpsc::Sender<()>,
    }
    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.bytes.extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            if self
                .bytes
                .rsplit(|b| *b == b'\n')
                .nth(1)
                .is_some_and(|line| line.starts_with(b"{\"probeFiles\""))
            {
                let _ = self.ready.send(());
            }
            Ok(())
        }
    }
    const PRIVATE: &str = "T87_PRIVATE_SENTINEL";
    let dir = tempfile::tempdir().unwrap();
    let log = paths(dir.path()).codex;
    let mut init = codex_header();
    init[0]=serde_json::json!({"type":"session_meta","payload":{"id":"synthetic-codex-session","source":"cli","cwd":format!("/{PRIVATE}/Fixture")}}).to_string();
    init.push(codex_count(100, 100));
    init.push(serde_json::json!({"type":"event_msg","timestamp":iso_now(-70000),"payload":{"type":"task_started","turn_id":PRIVATE}}).to_string());
    append(&log, &init);
    let (ready, baseline) = mpsc::channel();
    let (post, events) = mpsc::channel();
    let (sender, receiver) = watch::channel();
    let stop = sender.clone();
    let gate = TurnGate::default();
    gate.set(true);
    let options = WatchOptions {
        home: dir.path().to_owned(),
        explicit_home: true,
        use_env_roots: false,
        worker_program: BIN.into(),
        timing: collector_core::schedule::Timing {
            probe_interval: Duration::from_millis(300),
            ..Default::default()
        },
        worker_timeout: Duration::from_secs(30),
        exit_after: Some(Duration::from_secs(20)),
        ignored: vec![],
        upstream_cache_dir: None,
        project_salt: None,
        turn_observer: Some(TurnObserver {
            gate,
            finished: Arc::new(move |_, turn| {
                let _ = post.send(turn);
            }),
        }),
    };
    let handle = std::thread::spawn(move || {
        let mut capture = Capture {
            bytes: Vec::new(),
            ready,
        };
        let summary = watch::run(&options, sender, receiver, &mut capture, None);
        (summary, capture.bytes)
    });
    baseline.recv_timeout(Duration::from_secs(12)).unwrap();
    let mut writer = OpenOptions::new().append(true).open(&log).unwrap();
    writeln!(writer,"{}",serde_json::json!({"type":"event_msg","timestamp":iso_now(0),"payload":{"type":"task_complete","turn_id":PRIVATE,"last_agent_message":PRIVATE}})).unwrap();
    writer.flush().unwrap();
    let turn = events
        .recv_timeout(Duration::from_secs(7))
        .expect("completed turn while handle stays open");
    assert_eq!(turn.client, Client::Codex);
    assert_eq!(turn.project.as_deref(), Some("Fixture"));
    assert!(!format!("{turn:?}").contains(PRIVATE));
    stop.send(Msg::Stop).unwrap();
    let (summary, bytes) = handle.join().unwrap();
    assert_eq!(summary.failures, 0);
    let stdout = std::str::from_utf8(&bytes).unwrap();
    for secret in [PRIVATE, "Fixture", "rollout-synthetic-codex-session"] {
        assert!(!stdout.contains(secret));
    }
}
