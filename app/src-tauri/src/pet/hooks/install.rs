//! Only mutate our own command sub-items. Never evaluate user commands or
//! attempt to recover a malformed/configured-by-another-writer document.
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::{
    Value, json,
    value::{RawValue, to_raw_value},
};
use tempfile::NamedTempFile;

use super::HookClient;
use crate::remote::{CmdResult, CommandError};

pub(super) const FLAG: &str = "--tokenlens-pet-hook-v1";
const LIMIT: u64 = 8 * 1024 * 1024;
const INVALID: CommandError = CommandError::new("InvalidConfig");
const IO: CommandError = CommandError::new("hook_io");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::pet) enum HookClientStatus {
    NotInstalled,
    Installed,
    InstalledPendingConfirmation,
    Connected,
    StalePath,
    InvalidConfig,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::pet) struct HooksStatus {
    pub claude: HookClientStatus,
    pub codex: HookClientStatus,
    pub qoder: HookClientStatus,
    pub inline_approval_enabled: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::pet) enum Operation {
    Install,
    Repair,
    Uninstall,
}

impl HookClient {
    fn events(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &[
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUseFailure",
                "PermissionRequest",
                "Notification",
                "Stop",
                "SessionEnd",
            ],
            Self::Codex => &[
                "UserPromptSubmit",
                "PreToolUse",
                "PermissionRequest",
                "Stop",
                "Interrupt",
                "SessionEnd",
            ],
            Self::Qoder => &[
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUseFailure",
                "PermissionRequest",
                "Notification",
                "Stop",
                "StopFailure",
                "SubagentStart",
                "SubagentStop",
                "SessionEnd",
            ],
        }
    }

    fn path(self, home: &Path, env: impl Fn(&str) -> Option<OsString>) -> CmdResult<PathBuf> {
        let var = |key| env(key).filter(|v| !v.is_empty()).map(PathBuf::from);
        let (dir, file) = match self {
            Self::Claude => (
                var("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.join(".claude")),
                "settings.json",
            ),
            Self::Codex => (
                var("CODEX_HOME").unwrap_or_else(|| home.join(".codex")),
                "hooks.json",
            ),
            Self::Qoder => (
                var("QODER_CONFIG_DIR").unwrap_or_else(|| {
                    var("QODER_CLI_HOME")
                        .as_deref()
                        .unwrap_or(home)
                        .join(".qoder")
                }),
                "settings.json",
            ),
        };
        let path = dir.join(file);
        check_path(&path).map_err(|_| INVALID)?;
        Ok(path)
    }
}

fn link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        } // junction/reparse point
    }
    meta.is_symlink()
}

// Check *before* create_dir_all, including a missing leaf below an alias.
// Reject CN even when supplied in an environment override for a different CLI.
pub(super) fn check_path(path: &Path) -> io::Result<()> {
    let denied = || io::Error::from(io::ErrorKind::PermissionDenied);
    if !path.is_absolute()
        || path.components().any(|c| {
            matches!(c, Component::ParentDir)
                || c.as_os_str()
                    .to_string_lossy()
                    .trim_end_matches(['.', ' '])
                    .eq_ignore_ascii_case(".qoder-cn")
        })
    {
        return Err(denied());
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        // Never follow a UNC/device path or alternate stream in an override.
        for part in path.components() {
            match part {
                Component::Prefix(p)
                    if !matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) =>
                {
                    return Err(denied());
                }
                Component::Normal(s) if s.to_string_lossy().contains(':') => return Err(denied()),
                _ => (),
            }
        }
    }
    let mut prefix = PathBuf::new();
    for c in path.components() {
        prefix.push(c);
        if matches!(c, Component::Prefix(_)) {
            continue;
        }
        match fs::symlink_metadata(&prefix) {
            Ok(m) if link(&m) => return Err(denied()),
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn quoted(exe: &str, windows: bool) -> CmdResult<String> {
    if exe.is_empty() || exe.chars().any(char::is_control) {
        return Err(INVALID);
    }
    if windows {
        if exe.contains(['"', '&', '|', '^', '%', '!', '<', '>']) {
            return Err(INVALID);
        }
        Ok(format!("\"{exe}\""))
    } else {
        Ok(format!("'{}'", exe.replace('\'', "'\\''")))
    }
}

fn command(client: HookClient, exe: &str, windows: bool) -> CmdResult<String> {
    let x = quoted(exe, windows)?;
    let args = format!("pet-hook --client {} {FLAG}", client.slug());
    Ok(if windows {
        format!(r#"cmd /d /s /c "if exist {x} ({x} {args}) else exit /b 0""#)
    } else {
        format!("test -x {x} && exec {x} {args} || exit 0")
    })
}

// A user command mentioning the flag (e.g. echo/grep) isn't ours. Verify
// both copies of the quoted executable and the complete, fixed argument list.
fn ours(item: &Value, client: HookClient) -> bool {
    let Some(cmd) = item["command"].as_str() else {
        return false;
    };
    if item["type"] != "command" || !cmd.contains(FLAG) {
        return false;
    }
    let (windows, exe) = if let Some(rest) = cmd.strip_prefix("test -x '")
        && let Some((raw, _)) = rest.split_once("' && exec '")
    {
        (false, raw.replace("'\\''", "'"))
    } else if let Some(rest) = cmd.strip_prefix("cmd /d /s /c \"if exist \"")
        && let Some((raw, _)) = rest.split_once("\" (\"")
    {
        (true, raw.to_owned())
    } else {
        return false;
    };
    command(client, &exe, windows).is_ok_and(|expected| expected == cmd)
}

fn read(path: &Path) -> CmdResult<Option<Vec<u8>>> {
    check_path(path).map_err(|_| INVALID)?;
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.is_file() && !link(&m) && m.len() <= LIMIT => (),
        _ => return Err(INVALID),
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut buf = Vec::new();
    options
        .open(path)
        .and_then(|f| f.take(LIMIT + 1).read_to_end(&mut buf))
        .map_err(|_| IO)?;
    if buf.len() as u64 > LIMIT {
        return Err(INVALID);
    }
    Ok(Some(buf))
}

fn parse(bytes: Option<&[u8]>) -> CmdResult<Value> {
    let Some(bytes) = bytes else {
        return Ok(json!({}));
    };
    let value: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !value.is_object() {
        return Err(INVALID);
    }
    // Value silently collapses duplicate keys. In valid JSON each colon
    // outside a string denotes exactly one object member, at any depth.
    fn members(v: &Value) -> usize {
        match v {
            Value::Object(m) => m.len() + m.values().map(members).sum::<usize>(),
            Value::Array(a) => a.iter().map(members).sum(),
            _ => 0,
        }
    }
    let (mut string, mut escape, mut colons) = (false, false, 0);
    for b in bytes {
        if escape {
            escape = false;
            continue;
        }
        match b {
            b'\\' if string => escape = true,
            b'"' => string = !string,
            b':' if !string => colons += 1,
            _ => (),
        }
    }
    if colons != members(&value) {
        return Err(INVALID);
    }
    Ok(value)
}

// Keep non-hook values as literal JSON, including user-specific numbers
// with more precision than a serde_json::Number can represent.
fn encode(original: Option<&[u8]>, next: &Value) -> CmdResult<Vec<u8>> {
    let mut fields: BTreeMap<String, &RawValue> =
        serde_json::from_slice(original.unwrap_or(b"{}")).map_err(|_| INVALID)?;
    let hooks = next
        .get("hooks")
        .map(to_raw_value)
        .transpose()
        .map_err(|_| INVALID)?;
    fields.remove("hooks");
    if let Some(hooks) = &hooks {
        fields.insert("hooks".to_owned(), hooks);
    }
    let mut bytes = serde_json::to_vec_pretty(&fields).map_err(|_| INVALID)?;
    bytes.push(b'\n');
    Ok(bytes)
}

pub(in crate::pet) struct Config {
    path: PathBuf,
    client: HookClient,
    cmd: String,
}

impl Config {
    pub(in crate::pet) fn resolve(client: HookClient, sandbox: Option<&Path>) -> CmdResult<Self> {
        let path = match sandbox {
            Some(home) => client.path(home, |_| None)?,
            None => client.path(&dirs::home_dir().ok_or(IO)?, |k| std::env::var_os(k))?,
        };
        let exe = std::env::current_exe().map_err(|_| IO)?;
        let cmd = command(client, exe.to_str().ok_or(INVALID)?, cfg!(windows))?;
        Ok(Self { path, client, cmd })
    }

    fn merge(&self, root: &mut Value, install: bool) -> CmdResult<bool> {
        let mut found = false;
        let mut removed = false;
        let obj = root.as_object_mut().ok_or(INVALID)?;
        if !obj.contains_key("hooks") && !install {
            return Ok(false);
        }
        let hooks = obj
            .entry("hooks")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or(INVALID)?;
        // Include old event names on withdrawal. Do not normalize empty
        // user groups, matchers, unknown future keys or sibling commands.
        if install {
            for event in self.client.events() {
                hooks.entry(*event).or_insert_with(|| json!([]));
            }
        }
        let mut empty = Vec::new();
        for (event, groups) in hooks.iter_mut() {
            let supported = self.client.events().contains(&event.as_str());
            if install && !supported {
                continue;
            }
            let Some(groups) = groups.as_array_mut() else {
                if supported {
                    return Err(INVALID);
                }
                continue;
            };
            let mut present = false;
            let before = groups.len();
            groups.retain_mut(|group| {
                let Some(items) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                    return true;
                };
                let mut touched = false;
                items.retain_mut(|item| {
                    if !ours(item, self.client) {
                        return true;
                    }
                    found = true;
                    touched = true;
                    if !install {
                        removed = true;
                        return false;
                    }
                    present = true;
                    item["command"] = json!(self.cmd);
                    true
                });
                !touched || !items.is_empty()
            });
            if install && !present {
                let mut group = json!({"hooks":[{"type":"command","command":self.cmd}]});
                // Missing matcher means all tools. Filter waiting notifications
                // here, so the relay never reads notification text.
                if event == "Notification" {
                    group["matcher"] =
                        json!("^(idle_prompt|elicitation_dialog|permission_prompt)$");
                }
                groups.push(group);
            }
            if groups.is_empty() && before != 0 {
                empty.push(event.clone());
            }
        }
        for event in empty {
            hooks.remove(&event);
        }
        if removed && hooks.is_empty() {
            obj.remove("hooks");
        }
        Ok(found)
    }

    pub(in crate::pet) fn status(&self, connected: bool) -> CmdResult<HookClientStatus> {
        use HookClientStatus::*;
        let v = parse(read(&self.path)?.as_deref())?;
        let mut next = v.clone();
        Ok(if !self.merge(&mut next, true)? {
            NotInstalled
        } else if v != next {
            StalePath
        } else if connected {
            Connected
        } else if self.client == HookClient::Codex {
            InstalledPendingConfirmation
        } else {
            Installed
        })
    }

    pub(in crate::pet) fn apply(&self, state: &Path, op: Operation) -> CmdResult<Option<Change>> {
        let original = read(&self.path)?;
        let v = parse(original.as_deref())?;
        let mut next = v.clone();
        let found = self.merge(&mut next, op != Operation::Uninstall)?;
        if op == Operation::Repair && !found {
            return Err(CommandError::new("hook_not_installed"));
        }
        if v == next {
            return Ok(None);
        }
        let bytes = encode(original.as_deref(), &next)?;
        if bytes.len() as u64 > LIMIT || parse(Some(&bytes))? != next {
            return Err(INVALID);
        }
        if let Some(old) = original.as_ref() {
            backup(state, self.client, old).map_err(|_| IO)?;
        }
        replace(&self.path, original.as_deref(), &bytes)?;
        Ok(Some(Change {
            path: self.path.clone(),
            original,
            written: bytes,
        }))
    }
}

pub(in crate::pet) struct Change {
    path: PathBuf,
    original: Option<Vec<u8>>,
    written: Vec<u8>,
}

impl Change {
    pub(in crate::pet) fn undo(self) -> CmdResult<()> {
        if let Some(old) = self.original {
            replace(&self.path, Some(&self.written), &old)
        } else if read(&self.path)?.as_deref() == Some(self.written.as_slice()) {
            fs::remove_file(self.path).map_err(|_| IO)
        } else {
            Err(IO)
        }
    }
}

fn replace(path: &Path, expected: Option<&[u8]>, bytes: &[u8]) -> CmdResult<()> {
    let parent = path.parent().ok_or(INVALID)?;
    check_path(path).map_err(|_| INVALID)?;
    fs::create_dir_all(parent).map_err(|_| IO)?;
    check_path(path).map_err(|_| INVALID)?;
    let mut file = NamedTempFile::new_in(parent).map_err(|_| IO)?;
    #[cfg(windows)]
    super::windows::protect(file.path()).map_err(|_| IO)?;
    file.write_all(bytes).map_err(|_| IO)?;
    #[cfg(unix)]
    if expected.is_some() {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::symlink_metadata(path)
            .map_err(|_| IO)?
            .permissions()
            .mode()
            & 0o777;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|_| IO)?;
    }
    file.as_file().sync_all().map_err(|_| IO)?;
    if read(path)?.as_deref() != expected {
        return Err(CommandError::new("hook_config_changed"));
    }
    if expected.is_none() {
        file.persist_noclobber(path)
    } else {
        file.persist(path)
    }
    .map_err(|_| IO)?;
    Ok(())
}

fn backup(state: &Path, client: HookClient, bytes: &[u8]) -> io::Result<()> {
    let dir = state.join("hook-backups");
    check_path(&dir)?;
    fs::create_dir_all(&dir)?;
    check_path(&dir)?;
    let prefix = format!("{}-", client.slug());
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_nanos();
    let mut temp = NamedTempFile::new_in(&dir)?;
    #[cfg(windows)]
    super::windows::protect(temp.path())?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(dir.join(format!("{prefix}{stamp}.json")))?;
    let mut old = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        if entry.file_type()?.is_file()
            && let Some(n) = entry
                .file_name()
                .to_str()
                .and_then(|s| s.strip_prefix(&prefix))
                .and_then(|s| s.strip_suffix(".json"))
                .and_then(|s| s.parse::<u128>().ok())
        {
            old.push((n, entry.path()));
        }
    }
    old.sort_unstable();
    for (_, p) in old.iter().rev().skip(5) {
        fs::remove_file(p)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use HookClient::*;
    use HookClientStatus::*;
    use Operation::*;

    fn config(home: &Path, client: HookClient, exe: &str) -> Config {
        Config {
            path: client.path(home, |_| None).unwrap(),
            client,
            cmd: command(client, exe, cfg!(windows)).unwrap(),
        }
    }

    #[test]
    fn empty_home_schema_status_install_and_repair() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        for (client, count) in [(Claude, 7), (Codex, 6), (Qoder, 10)] {
            let c = config(&home, client, "/old app/I'm here");
            assert_eq!(c.status(false).unwrap(), NotInstalled);
            assert!(c.apply(&home, Repair).is_err());
            assert!(c.apply(&home, Uninstall).unwrap().is_none());
            assert!(!c.path.exists());
            assert!(c.apply(&home, Install).unwrap().is_some());
            let bytes = fs::read(&c.path).unwrap();
            let v = parse(Some(&bytes)).unwrap();
            let hooks = v["hooks"].as_object().unwrap();
            assert_eq!(hooks.len(), count);
            for (event, groups) in hooks {
                assert_eq!(groups.as_array().unwrap().len(), 1);
                let group = &groups[0];
                assert_eq!(
                    group.as_object().unwrap().len(),
                    1 + usize::from(event == "Notification")
                );
                assert_eq!(group["hooks"], json!([{"type":"command","command":c.cmd}]));
            }
            assert!(c.apply(&home, Install).unwrap().is_none());
            assert_eq!(fs::read(&c.path).unwrap(), bytes);
            assert_eq!(
                c.status(false).unwrap(),
                if client == Codex {
                    InstalledPendingConfirmation
                } else {
                    Installed
                }
            );
            assert_eq!(c.status(true).unwrap(), Connected);
            let new = config(&home, client, "/new/App");
            assert_eq!(new.status(true).unwrap(), StalePath);
            new.apply(&home, Repair).unwrap();
            assert!(!fs::read_to_string(&new.path).unwrap().contains("old app"));
            assert_eq!(new.status(true).unwrap(), Connected);
            new.apply(&home, Uninstall).unwrap();
            assert_eq!(parse(read(&c.path).unwrap().as_deref()).unwrap(), json!({}));
            assert!(!home.join(".qoder-cn").exists());
        }
    }

    #[test]
    fn eleven_user_hooks_mixed_group_and_backups_survive() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let c = config(&home, Qoder, "/opt/TokenLens");
        fs::create_dir(c.path.parent().unwrap()).unwrap();
        let user: Vec<_> = (0..11)
            .map(|i| {
                json!({
                    "matcher":format!("Read|Write{i}"),
                    "hooks":[{"type":"command","timeout":i+1,"command":format!("echo {FLAG} {i}")},
                             {"type":"command","command":"existing"}]
                })
            })
            .collect();
        let before = json!({"custom":{"s":"a:b\\\"c","a":[1,true,null]},"hooks":{"PreToolUse":user,"Other":[],"Stop":[{"hooks":[]}]}});
        let original = format!(" {}  \n", before);
        fs::write(&c.path, &original).unwrap();
        c.apply(&home, Install).unwrap();
        let dir = home.join("hook-backups");
        let first = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
        assert_eq!(fs::read_to_string(&first).unwrap(), original);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(first).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let mut mixed = parse(read(&c.path).unwrap().as_deref()).unwrap();
        let groups = mixed["hooks"]["PreToolUse"].as_array_mut().unwrap();
        assert_eq!(groups.len(), 12);
        let own = groups.pop().unwrap()["hooks"][0].clone();
        groups[2]["hooks"].as_array_mut().unwrap().insert(1, own);
        fs::write(&c.path, mixed.to_string()).unwrap();
        let new = config(&home, Qoder, "/different");
        new.apply(&home, Repair).unwrap();
        new.apply(&home, Uninstall).unwrap();
        assert_eq!(parse(read(&c.path).unwrap().as_deref()).unwrap(), before);
        for _ in 0..4 {
            c.apply(&home, Install).unwrap();
            c.apply(&home, Uninstall).unwrap();
        }
        assert_eq!(fs::read_dir(dir).unwrap().count(), 5);
        assert_eq!(parse(read(&c.path).unwrap().as_deref()).unwrap(), before);
    }

    #[test]
    fn preserves_unrelated_number_precision_and_permissions() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let c = config(&home, Claude, "/test");
        fs::create_dir(c.path.parent().unwrap()).unwrap();
        let n = "12345678901234567890123456789";
        fs::write(&c.path, format!("{{\"user\":{n}}}")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&c.path, fs::Permissions::from_mode(0o640)).unwrap();
        }
        for op in [Install, Uninstall] {
            c.apply(&home, op).unwrap();
            assert!(fs::read_to_string(&c.path).unwrap().contains(n));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    fs::metadata(&c.path).unwrap().permissions().mode() & 0o777,
                    0o640
                );
            }
        }
    }

    #[test]
    fn corrupt_documents_conflicting_writes_and_undo() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let c = config(&home, Claude, "/test");
        c.apply(&home, Install).unwrap().unwrap().undo().unwrap();
        assert!(!c.path.exists());
        for s in [
            "",
            "{",
            "null",
            "[]",
            r#"{"x":{"a":0,"a":1}}"#,
            r#"{"hooks":[]}"#,
            r#"{"hooks":{"Stop":true}}"#,
        ] {
            fs::write(&c.path, s).unwrap();
            for op in [Install, Repair, Uninstall] {
                assert_eq!(c.apply(&home, op).err().unwrap().kind, "InvalidConfig");
                assert_eq!(fs::read_to_string(&c.path).unwrap(), s);
            }
        }
        fs::write(&c.path, "{ }").unwrap();
        c.apply(&home, Install).unwrap().unwrap().undo().unwrap();
        assert_eq!(fs::read_to_string(&c.path).unwrap(), "{ }");
        let undo = c.apply(&home, Install).unwrap().unwrap();
        fs::write(&c.path, "{}").unwrap();
        assert!(undo.undo().is_err());
        assert_eq!(fs::read_to_string(&c.path).unwrap(), "{}");
    }

    #[test]
    fn roots_and_quoting() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let env = |key: &str| Some(home.join(key).into_os_string());
        assert_eq!(
            Qoder.path(&home, env).unwrap(),
            home.join("QODER_CONFIG_DIR/settings.json")
        );
        assert_eq!(
            Qoder
                .path(&home, |k| (k == "QODER_CLI_HOME")
                    .then(|| home.join("cli").into_os_string()))
                .unwrap(),
            home.join("cli/.qoder/settings.json")
        );
        assert_eq!(
            Codex.path(&home, env).unwrap(),
            home.join("CODEX_HOME/hooks.json")
        );
        assert_eq!(
            Claude.path(&home, env).unwrap(),
            home.join("CLAUDE_CONFIG_DIR/settings.json")
        );
        assert!(
            Qoder
                .path(&home, |_| Some(home.join(".qoder-cn").into_os_string()))
                .is_err()
        );
        assert!(check_path(&home.join("sub/../.qoder")).is_err());
        assert_eq!(quoted("a'b", false).unwrap(), "'a'\\''b'");
        for c in ['\0', '\r', '\n', '&', '|', '^', '%', '!', '"', '>', '<'] {
            assert!(quoted(&format!("a{c}"), true).is_err());
            if c.is_control() {
                assert!(quoted(&format!("a{c}"), false).is_err());
            }
        }
        for win in [true, false] {
            let cmd = command(Claude, "C:/Program Files/A (x86)/I'm", win).unwrap();
            assert!(ours(&json!({"type":"command","command":cmd}), Claude));
            assert!(!ours(
                &json!({"type":"command","command":format!("echo {cmd}")}),
                Claude
            ));
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlink_parent_file_and_backup_are_rejected() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap();
        let c = config(&home, Qoder, "/test");
        let dir = c.path.parent().unwrap();
        symlink(&home, dir).unwrap();
        assert!(c.apply(&home, Install).is_err());
        fs::remove_file(dir).unwrap();
        fs::create_dir(dir).unwrap();
        let other = home.join("other");
        fs::write(&other, "{}").unwrap();
        symlink(&other, &c.path).unwrap();
        assert!(c.apply(&home, Install).is_err());
        fs::remove_file(&c.path).unwrap();
        fs::write(&c.path, "{}").unwrap();
        symlink(&home, home.join("hook-backups")).unwrap();
        assert!(c.apply(&home, Install).is_err());
        assert_eq!(fs::read_to_string(&other).unwrap(), "{}");
        assert_eq!(fs::read_to_string(&c.path).unwrap(), "{}");
    }
}
