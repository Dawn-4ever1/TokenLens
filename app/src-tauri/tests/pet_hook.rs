//! Exercise the actual early binary dispatch. No Tauri setup, real home,
//! external CLI configuration or system GUI interaction.
#![cfg(debug_assertions)]
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

const INPUT: &[u8]=br#"{"session_id":"SENTINEL_ID","hook_event_name":"PermissionRequest","cwd":"/SENTINEL/Project","prompt":"SENTINEL_PROMPT","tool_name":"Bash","tool_input":{"command":"cargo test SENTINEL_ARG","content":"SENTINEL_CODE"}}"#;

fn silent(dir: &Path, input: &[u8], t3: bool) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_tokenlens-app"));
    command
        .args([
            "pet-hook",
            "--client",
            "codex",
            "--tokenlens-pet-hook-v1",
            "--state-dir",
        ])
        .arg(dir)
        .env("TOKENLENS_HOME", dir)
        .env("TOKENLENS_STATE_DIR", dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if t3 {
        command.env("T3_ACP_MCP_CALL", "1");
    }
    let mut child = command.spawn().unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(0));
    assert!(output.stdout.is_empty());
    assert!(output.stderr.is_empty());
}

#[test]
fn absent_app_and_corrupt_input_never_print_or_start_the_app() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    silent(&dir, INPUT, false);
    silent(&dir, b"{\"SENTINEL\":", false);
    assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn t3_permission_does_not_connect_even_with_a_live_socket_and_token() {
    use std::os::unix::{fs::PermissionsExt, net::UnixListener};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let path = dir.join("pet-hook.sock");
    let token = dir.join("pet-hook.token");
    let socket = UnixListener::bind(&path).unwrap();
    socket.set_nonblocking(true).unwrap();
    std::fs::write(&token, "0".repeat(64)).unwrap();
    for file in [path, token] {
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    silent(&dir, INPUT, true);
    assert_eq!(
        socket.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}
