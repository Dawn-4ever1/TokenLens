//! Upstream warns about broken DSH transcripts with their full paths; the
//! scan command must show that warning without the home folder.

use std::process::Command;

const BIN: &str = env!("CARGO_BIN_EXE_collector");

#[test]
fn scan_warnings_hide_the_home_folder() {
    let temp = tempfile::tempdir().expect("temp");
    let home = temp.path().join("home");
    let session = home
        .join(".dsh")
        .join("sessions")
        .join("synthetic-project")
        .join("synthetic-session");
    std::fs::create_dir_all(&session).expect("dir");
    std::fs::write(session.join("session.jsonl"), "not json\n").expect("write");

    for json in [false, true] {
        let mut command = Command::new(BIN);
        command
            .args(["scan", "--dry-run", "--since", "1970-01-01", "--home"])
            .arg(&home);
        if json {
            command.arg("--json");
        }
        let output = command.output().expect("run");
        assert!(output.status.success(), "json={json}");
        let stderr = String::from_utf8_lossy(&output.stderr);
        let home = home.to_string_lossy();
        assert!(stderr.contains("incomplete DSH transcript"), "{stderr}");
        assert!(stderr.contains('~'), "{stderr}");
        assert!(!stderr.contains(home.as_ref()));
        assert!(!stderr.contains(&home.escape_debug().to_string()));
        assert!(!String::from_utf8_lossy(&output.stdout).contains(home.as_ref()));
    }
}

#[test]
fn dsh_home_worker_only_emits_numeric_timing_and_explicit_home_ignores_override() {
    let temp = tempfile::tempdir().unwrap();
    let dsh = temp.path().join("private-override");
    let dir = dsh.join("sessions/project/dsh-synthetic");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("session.v3.jsonl"),
        include_str!("../../fixtures/dsh-decode.jsonl"),
    )
    .unwrap();
    for isolated in [false, true] {
        let mut command = Command::new(BIN);
        command
            .args(["scan-worker", "--clients", "dsh"])
            .env("HOME", temp.path())
            .env("USERPROFILE", temp.path())
            .env("DSH_HOME", &dsh);
        if isolated {
            command.arg("--home").arg(temp.path());
        }
        let output = command.output().unwrap();
        assert!(output.status.success());
        let out = String::from_utf8(output.stdout).unwrap();
        assert!(!out.contains("private-"));
        assert!(!String::from_utf8_lossy(&output.stderr).contains("private-"));
        assert_eq!(
            out.matches("\"decodeTokens\":24").count(),
            usize::from(!isolated)
        );
        assert_eq!(
            out.matches("\"type\":\"event\"").count(),
            if isolated { 0 } else { 3 }
        );
    }
}
