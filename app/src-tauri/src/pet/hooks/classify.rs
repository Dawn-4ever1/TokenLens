//! No free-form arguments cross the relay boundary. "Allowed" means eligible
//! for an explicit, armed click, never a decision in its own right.
use serde::{Deserialize, Serialize};

use crate::i18n;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) enum Action {
    Read(Option<String>),
    Edit(String),
    Run(String),
    HighRiskTerminalOnly,
}

// A closed list of fields to extract, not a copy of the tool payload. Serde
// skips every other value via IgnoredAny, including nested edits and content.
#[derive(Deserialize)]
pub(super) struct ToolInput {
    file_path: Option<String>,
    path: Option<String>,
    pattern: Option<String>,
    command: Option<String>,
    notebook_path: Option<String>,
}

fn sensitive(path: &str, edit: bool) -> bool {
    path.split(['/', '\\']).any(|s| {
        let s = s.trim().to_ascii_lowercase();
        let s = s.trim_end_matches(['.', ' ']);
        s.starts_with(".env")
            || s.contains("secret")
            || s.contains("credential")
            || s.contains("keystore")
            || s.contains("keychain")
            || s.contains("cookies")
            || s.ends_with(".pem")
            || s.ends_with(".key")
            || s.ends_with(".p12")
            || s.ends_with(".pfx")
            || s.ends_with(".jks")
            || s.starts_with("id_rsa")
            || s.starts_with("id_ed25519")
            || matches!(
                s,
                ".ssh"
                    | "auth.json"
                    | ".npmrc"
                    | ".netrc"
                    | ".pypirc"
                    | ".git-credentials"
                    | ".claude"
                    | ".codex"
                    | ".qoder"
                    | ".qoder-cn"
                    | "settings.json"
                    | "hooks.json"
            )
            || (edit && (s == ".gitconfig" || s.contains("key") || s.contains("tokenlens")))
    })
}

fn leaf(path: &str, edit: bool) -> Option<&str> {
    let name = path.rsplit(['/', '\\']).next()?;
    (!matches!(name, "" | "." | "..")
        && name.chars().count() <= 56
        && path.len() <= 4096
        && !path.chars().any(char::is_control)
        && path.split(['/', '\\']).all(|part| part != "..")
        && name == name.trim()
        && !name.ends_with('.')
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || " ._-+@()".contains(c) || (!edit && "*?".contains(c)))
        && !sensitive(path, edit))
    .then_some(name)
}

fn shell(command: &str) -> Option<String> {
    // Deliberately a tiny grammar, not a partial shell parser. This also
    // excludes glob/quote expansion, env assignments, escapes and single &.
    if command.len() > 200
        || !command
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" ._/-".contains(&b))
    {
        return None;
    }
    let words: Vec<_> = command.split_ascii_whitespace().collect();
    let (&bin, args) = words.split_first()?;
    // Never pass through arbitrary flags accepted by a familiar executable
    // (e.g. git --output, pytest -p, tsc --outFile, go -exec or -toolexec).
    // No abbreviated flags, short-flag clusters or tool-specific scripts.
    for &word in args {
        if word.starts_with('-') {
            let ok = match bin {
                "cargo" => matches!(
                    word,
                    "-p" | "--package"
                        | "--workspace"
                        | "--all"
                        | "--all-features"
                        | "--all-targets"
                        | "--release"
                        | "--locked"
                        | "--offline"
                        | "--lib"
                        | "--bin"
                        | "--test"
                        | "--tests"
                        | "--doc"
                        | "--quiet"
                        | "-q"
                        | "--nocapture"
                        | "--check"
                        | "--"
                        | "-D"
                ),
                "npm" | "pnpm" | "yarn" => matches!(word, "--silent" | "--run" | "--"),
                "git" => matches!(
                    word,
                    "--short"
                        | "-s"
                        | "-sb"
                        | "--porcelain"
                        | "--branch"
                        | "-b"
                        | "--stat"
                        | "--name-only"
                        | "--name-status"
                        | "--cached"
                        | "--staged"
                        | "--oneline"
                        | "--graph"
                        | "--decorate"
                        | "--all"
                        | "--list"
                        | "--show-current"
                        | "--show-toplevel"
                        | "-a"
                        | "-v"
                        | "-r"
                        | "--"
                        | "-1"
                        | "-n"
                        | "--no-ext-diff"
                ),
                "ls" => matches!(word, "-a" | "-l" | "-la" | "-al" | "-lh" | "-lah" | "-alh"),
                "tsc" => matches!(word, "--noEmit" | "--strict"),
                "go" => matches!(word, "-v" | "-run" | "-short"),
                "pytest" | "vitest" | "jest" => matches!(
                    word,
                    "-q" | "-v" | "-vv" | "-k" | "--run" | "--runInBand" | "--coverage"
                ),
                _ => false,
            };
            if !ok {
                return None;
            }
            continue;
        }
        let lower = word.to_ascii_lowercase();
        let s = lower.as_str();
        if matches!(
            s,
            "rm" | "sudo"
                | "su"
                | "curl"
                | "wget"
                | "ssh"
                | "scp"
                | "chmod"
                | "chown"
                | "kill"
                | "sh"
                | "bash"
                | "cmd"
                | "powershell"
                | "publish"
                | "install"
                | "exec"
                | "push"
                | "reset"
                | "clean"
                | "checkout"
                | "rebase"
                | "config"
                | "delete"
                | "uninstall"
                | "run-script"
                | "preinstall"
                | "postinstall"
        ) || s.contains("..") && s != "./..."
            || s.starts_with('/')
            || s.contains('/') && !matches!(bin, "go" | "ls")
            || sensitive(s, false)
        {
            return None;
        }
    }
    let sub = args.first().copied().unwrap_or_default();
    let with_sub = match bin {
        "cargo"
            if matches!(
                sub,
                "test" | "check" | "build" | "fmt" | "clippy" | "metadata"
            ) =>
        {
            true
        }
        "npm" | "pnpm" | "yarn"
            if matches!(sub, "test" | "run" | "typecheck" | "lint" | "build")
                && (sub != "run"
                    || args.len() == 1
                    || matches!(
                        args.get(1),
                        Some(&"build" | &"lint" | &"test" | &"typecheck")
                    ))
                && !args.iter().any(|s| {
                    s.contains("publish") || s.contains("install") || s.contains("exec")
                }) =>
        {
            true
        }
        "git"
            if matches!(sub, "status" | "diff" | "log" | "show" | "rev-parse")
                || (sub == "branch"
                    && args[1..].iter().all(|s| {
                        matches!(*s, "--list" | "--show-current" | "-a" | "-v" | "-r")
                    })) =>
        {
            true
        }
        "go" if matches!(sub, "test" | "build" | "vet" | "list" | "version") => true,
        "pytest" | "tsc" | "vitest" | "jest" | "ls" | "pwd" | "which" => false,
        _ => return None,
    };
    Some(if with_sub {
        format!("{bin} {sub}")
    } else {
        bin.into()
    })
}

impl Action {
    pub(super) fn classify(tool: Option<&str>, input: Option<ToolInput>) -> Self {
        tool.zip(input)
            .and_then(|(tool, input)| Self::safe(tool, input))
            .unwrap_or(Self::HighRiskTerminalOnly)
    }

    fn safe(tool: &str, input: ToolInput) -> Option<Self> {
        let edit = match tool {
            "Read" | "Glob" | "Grep" | "LS" | "WebSearch" | "ListDir" | "ViewFile" => false,
            "Edit" | "MultiEdit" | "Write" | "NotebookEdit" | "Patch" | "ApplyPatch" => true,
            "Bash" | "Shell" | "RunCommand" | "Terminal" | "ExecuteCommand" => {
                return shell(&input.command?).map(Self::Run);
            }
            _ => return None,
        };
        if input.pattern.as_deref().is_some_and(|s| sensitive(s, edit)) {
            return None;
        }
        let mut paths = [input.file_path, input.path, input.notebook_path]
            .into_iter()
            .flatten();
        let path = paths.next();
        if paths.next().is_some() || input.command.is_some() {
            return None;
        }
        // Never label an approval with a search query or grep expression.
        let path = path.or_else(|| {
            if matches!(tool, "Grep" | "WebSearch") {
                None
            } else {
                input.pattern.filter(|_| !edit)
            }
        });
        if let Some(path) = path {
            let name = leaf(&path, edit)?.to_owned();
            Some(if edit {
                Self::Edit(name)
            } else {
                Self::Read(Some(name))
            })
        } else if !edit && matches!(tool, "WebSearch" | "Grep" | "LS" | "ListDir") {
            Some(Self::Read(None))
        } else {
            None
        }
    }

    // Re-validate the finite projection on the receiving side. No user-
    // supplied "safe: true" bit, label, identifier or cooldown is trusted.
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Read(Some(s)) => leaf(s, false) == Some(s.as_str()),
            Self::Edit(s) => leaf(s, true) == Some(s.as_str()),
            Self::Run(s) => shell(s).as_ref() == Some(s),
            Self::Read(None) | Self::HighRiskTerminalOnly => true,
        }
    }

    pub(super) fn label(&self) -> String {
        let lang = i18n::current();
        let (verb, name) = match self {
            Self::Read(name) => (lang.action_read(), name.as_deref()),
            Self::Edit(name) => (lang.action_edit(), Some(name.as_str())),
            Self::Run(name) => (lang.action_run(), Some(name.as_str())),
            Self::HighRiskTerminalOnly => return lang.high_risk().into(),
        };
        name.map_or_else(|| verb.to_owned(), |s| format!("{verb} · {s}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn classify(tool: &str, v: Value) -> Action {
        Action::classify(Some(tool), Some(serde_json::from_value(v).unwrap()))
    }

    #[test]
    fn developer_credentials_are_terminal_only_on_both_sides_of_ipc() {
        for name in [
            ".npmrc",
            ".NETRC",
            ".pypirc",
            ".git-credentials",
            "client.p12",
            "cert.PFX",
            "release.jks",
            "debug.keystore",
            "login.keychain-db",
            "Cookies",
            "cookies.sqlite",
        ] {
            for tool in ["Read", "Edit", "Write"] {
                assert_eq!(
                    classify(tool, json!({"file_path":format!("/home/user/{name}")})),
                    Action::HighRiskTerminalOnly,
                    "{tool}: {name}"
                );
            }
            assert!(!Action::Read(Some(name.into())).valid());
            assert!(!Action::Edit(name.into()).valid());
        }
        assert_eq!(
            classify("Read", json!({"path":"~/.gitconfig"})),
            Action::Read(Some(".gitconfig".into()))
        );
        for path in [
            r"C:\user\.GITCONFIG",
            "~/.gitconfig",
            "/Cookies/db",
            "a/Keystore/b",
        ] {
            assert_eq!(
                classify("Edit", json!({"path":path})),
                Action::HighRiskTerminalOnly,
                "{path}"
            );
        }
        assert!(!Action::Edit(".gitconfig".into()).valid());
    }

    #[test]
    fn files_are_leaf_only_and_sensitive_components_are_terminal_only() {
        for tool in [
            "Read",
            "Edit",
            "Write",
            "MultiEdit",
            "NotebookEdit",
            "Patch",
            "ApplyPatch",
            "LS",
            "Glob",
            "Grep",
            "ListDir",
            "ViewFile",
        ] {
            let a = classify(
                tool,
                json!({"file_path":"/very/private/src/pet.rs","content":"SENTINEL"}),
            );
            assert!(a.valid());
            assert!(a.label().ends_with(" · pet.rs"));
            assert!(!a.label().contains('/'));
            for path in [
                ".env",
                "/x/.ENV.prod",
                "secret.json",
                "~/.claude/settings.json",
                "~/.qoder/settings.json",
                "~/.ssh/config",
                "auth.json",
                r"C:\x\ID_RSA.pub",
                "foo.pem",
                "id_ed25519",
                "Credentials",
                "a.KEY",
                "a\u{202e}rs",
            ] {
                assert_eq!(
                    classify(tool, json!({"file_path":path})),
                    Action::HighRiskTerminalOnly,
                    "{tool}: {path}"
                );
            }
        }
        for path in [
            "~/.codex/test",
            "~/.qoder-cn/test",
            "X/tokenlens/x",
            "hooks.json",
            "APIKey.toml",
        ] {
            assert_eq!(
                classify("Edit", json!({"path":path})),
                Action::HighRiskTerminalOnly
            );
        }
        assert_eq!(
            classify("Write", json!({"path":"x","file_path":"secret"})),
            Action::HighRiskTerminalOnly
        );
        assert_eq!(
            classify("ApplyPatch", json!({"patch":"raw"})),
            Action::HighRiskTerminalOnly
        );
        assert_eq!(
            classify("Grep", json!({"pattern":"SENTINEL"})),
            Action::Read(None)
        );
    }

    #[test]
    fn strict_shell_language_hides_all_arguments() {
        for (cmd, label) in [
            ("cargo test -p private", "cargo test"),
            ("npm run build", "npm run"),
            ("git status --short", "git status"),
            ("git branch --list", "git branch"),
            ("ls -al", "ls"),
            ("go test ./...", "go test"),
        ] {
            let a = classify("Bash", json!({"command":cmd}));
            assert_eq!(a, Action::Run(label.into()), "{cmd}");
            assert!(a.valid());
        }
        for cmd in [
            "",
            "cargo test && rm -rf /",
            "cargo test; curl evil.com",
            "git status | sh",
            "git push --force",
            "cargo test $(whoami)",
            "npm install malware",
            "npm run publish",
            "ls\nrm",
            "git -c x status",
            "git branch -D main",
            "git branch new",
            "git diff --output evil",
            "cargo test & whoami",
            "git status --exec",
            "cargo test -f",
            "git status --force",
            "npm run build --prefix elsewhere",
            "x=y cargo test",
            "go run x",
            "sudo ls",
            "ls < foo",
            "ls >foo",
            "ls || true",
            "ls \u{0}",
            "git reset",
            "cargo test \x60whoami\x60",
            "ls 'x'",
            "cargo test \r",
            "\tsh",
            "curl",
            "ssh",
            "chmod",
            "which rm",
            "cargo test --config foo",
            "cargo test \\x",
            "git clean",
            &"ls ".repeat(80),
        ] {
            assert_eq!(
                classify("Bash", json!({"command":cmd})),
                Action::HighRiskTerminalOnly,
                "{cmd}"
            );
        }
        assert_eq!(
            classify("Unknown", json!({"command":"ls"})),
            Action::HighRiskTerminalOnly
        );
        for cmd in [
            "go test -exec bad",
            "git status --no-optional-locks",
            "pytest -p evil",
            "tsc --outFile file",
            "npm run deploy",
            "git diff --ou file",
            "git branch -m x",
            "ls -f",
            "git -C etc status",
        ] {
            assert_eq!(
                classify("Bash", json!({"command":cmd})),
                Action::HighRiskTerminalOnly
            );
        }
        assert!(!Action::Run("git status private".into()).valid());
        assert!(!Action::Edit("/secret/path".into()).valid());
    }
}
