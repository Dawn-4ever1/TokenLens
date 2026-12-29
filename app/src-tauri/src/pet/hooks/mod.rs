//! Channel A. The only producer of approval replies is the native decision
//! gate. Neither a CLI input nor a webview can supply a jump target or argv.
mod classify;
pub(super) mod host;
pub(super) mod install;
mod relay;
pub(super) mod server;
#[cfg(windows)]
mod windows;

use super::{Settings, tasks::AgentTool};
pub(super) use relay::run;
use serde::{Deserialize, Serialize};
pub(super) use server::Decision;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum HookClient {
    Claude,
    Codex,
    Qoder,
}

impl HookClient {
    pub(super) fn parse(s: &str) -> Option<Self> {
        match s {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "qoder" => Some(Self::Qoder),
            _ => None,
        }
    }

    fn slug(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Qoder => "qoder",
        }
    }

    fn agent(self) -> AgentTool {
        match self {
            Self::Claude => AgentTool::Claude,
            Self::Codex => AgentTool::Codex,
            Self::Qoder => AgentTool::Qoder,
        }
    }

    fn enabled(self, settings: &Settings) -> bool {
        match self {
            Self::Claude => settings.hook_claude_enabled,
            Self::Codex => settings.hook_codex_enabled,
            Self::Qoder => settings.hook_qoder_enabled,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Event {
    UserPromptSubmit,
    PreToolUse,
    PostToolUseFailure,
    PermissionRequest,
    Notification,
    Stop,
    Interrupt,
    StopFailure,
    SubagentStart,
    SubagentStop,
    SessionEnd,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    // This must be the first field. Authenticate before parsing the body.
    token: String,
    event: relay::Metadata,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Reply {
    Allow,
    Deny,
    FallbackToTerminal,
}

fn random_id() -> std::io::Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(std::io::Error::other)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
