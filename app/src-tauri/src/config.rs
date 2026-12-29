use std::path::{Path, PathBuf};

use collector_core::credentials::DEFAULT_KEYCHAIN_SERVICE;
use collector_core::sync;

/// Where this app keeps its pairing and upload queue. Shared with the
/// `collector` CLI so either can pair the computer.
pub struct Paths {
    pub keychain_service: String,
    pub state_dir: PathBuf,
    /// Debug builds only: read agent logs below this directory instead of
    /// the real home, ignoring agent root variables.
    pub home: Option<PathBuf>,
}

#[cfg(debug_assertions)]
const COMPILE_PREVIEW_ID: Option<&str> = option_env!("TOKENLENS_PREVIEW_ID");
#[cfg(not(debug_assertions))]
const COMPILE_PREVIEW_ID: Option<&str> = None;

fn valid_preview_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.eq_ignore_ascii_case("tokenlens")
        && !id.contains("..")
        && !id.starts_with('.')
        && !id.ends_with('.')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn preview_keychain_service(id: &str) -> String {
    format!(
        "{DEFAULT_KEYCHAIN_SERVICE}-preview-{}",
        id.to_ascii_lowercase()
    )
}

fn debug_override(name: &str) -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
}

impl Paths {
    fn resolve_with(
        debug: bool,
        compile_preview_id: Option<&str>,
        env_keychain: Option<String>,
        env_state_dir: Option<String>,
        env_home: Option<String>,
        data_dir: Option<PathBuf>,
        default_state_dir: impl FnOnce() -> Option<PathBuf>,
    ) -> Self {
        let env = |value: Option<String>| {
            debug
                .then_some(value)
                .flatten()
                .filter(|v| !v.trim().is_empty())
        };
        let preview = debug
            .then_some(compile_preview_id)
            .flatten()
            .map(str::trim)
            .filter(|id| valid_preview_id(id));
        let keychain_service = env(env_keychain)
            .or_else(|| preview.map(preview_keychain_service))
            .unwrap_or_else(|| DEFAULT_KEYCHAIN_SERVICE.to_owned());
        let state_dir = env(env_state_dir)
            .map(PathBuf::from)
            .or_else(|| preview.and_then(|id| data_dir.map(|root| root.join(id).join("state"))))
            .or_else(default_state_dir)
            .expect("this system has no per-user data directory");
        let home = env(env_home).map(PathBuf::from);
        Self {
            keychain_service,
            state_dir,
            home,
        }
    }

    pub fn resolve() -> Self {
        Self::resolve_with(
            cfg!(debug_assertions),
            COMPILE_PREVIEW_ID,
            debug_override("TOKENLENS_KEYCHAIN_SERVICE"),
            debug_override("TOKENLENS_STATE_DIR"),
            debug_override("TOKENLENS_HOME"),
            dirs::data_dir(),
            sync::default_dir,
        )
    }

    pub fn paused_marker(&self) -> PathBuf {
        self.state_dir.join("app-paused")
    }
}

/// Whether the user explicitly asked for a number beside the Mac menu-bar
/// icon. Windows is deliberately left icon-only. Missing/corrupt settings
/// default to the requested display without blocking startup.
pub fn menu_bar_total_enabled(state_dir: &Path) -> bool {
    let Ok(bytes) = std::fs::read(state_dir.join("menu-bar-total.json")) else {
        return true;
    };
    serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|value| value.get("enabled")?.as_bool())
        .unwrap_or(true)
}

#[cfg(any(target_os = "macos", test))]
pub fn save_menu_bar_total_enabled(state_dir: &Path, enabled: bool) -> std::io::Result<()> {
    std::fs::create_dir_all(state_dir)?;
    let path = state_dir.join("menu-bar-total.json");
    let temporary = state_dir.join("menu-bar-total.json.tmp");
    std::fs::write(&temporary, format!("{{\"enabled\":{enabled}}}\n"))?;
    std::fs::rename(temporary, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_bar_preference_defaults_persists_and_survives_corruption() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert!(super::menu_bar_total_enabled(dir.path()));
        super::save_menu_bar_total_enabled(dir.path(), false).expect("save off");
        assert!(!super::menu_bar_total_enabled(dir.path()));
        super::save_menu_bar_total_enabled(dir.path(), true).expect("save on");
        assert!(super::menu_bar_total_enabled(dir.path()));
        std::fs::write(dir.path().join("menu-bar-total.json"), b"not json").expect("fixture");
        assert!(super::menu_bar_total_enabled(dir.path()));
    }

    #[test]
    fn preview_id_isolates_state_and_keychain_under_debug_and_yields_to_runtime_env() {
        let data_dir = PathBuf::from("/sys/data");
        let default = || Some(PathBuf::from("/sys/data/tokenlens"));

        let preview = Paths::resolve_with(
            true,
            Some("TokenLens-Preview-T111"),
            None,
            None,
            None,
            Some(data_dir.clone()),
            default,
        );
        assert_eq!(
            preview.state_dir,
            PathBuf::from("/sys/data/TokenLens-Preview-T111/state")
        );
        assert_eq!(
            preview.keychain_service,
            "tokenlens-preview-tokenlens-preview-t111"
        );
        assert_eq!(preview.home, None);

        // Runtime overrides always beat the compile-time preview ID, while
        // blank overrides fall back to the preview ID.
        let env_wins = Paths::resolve_with(
            true,
            Some("TokenLens-Preview-T111"),
            Some("custom-service".into()),
            Some("/tmp/custom-state".into()),
            Some("/tmp/custom-home".into()),
            Some(data_dir.clone()),
            default,
        );
        assert_eq!(env_wins.state_dir, PathBuf::from("/tmp/custom-state"));
        assert_eq!(env_wins.keychain_service, "custom-service");
        assert_eq!(env_wins.home, Some(PathBuf::from("/tmp/custom-home")));

        let blank_env = Paths::resolve_with(
            true,
            Some("TokenLens-Preview-T111"),
            Some("   ".into()),
            Some("".into()),
            Some("  ".into()),
            Some(data_dir),
            default,
        );
        assert_eq!(
            blank_env.state_dir,
            PathBuf::from("/sys/data/TokenLens-Preview-T111/state")
        );
        assert_eq!(
            blank_env.keychain_service,
            "tokenlens-preview-tokenlens-preview-t111"
        );
        assert_eq!(blank_env.home, None);
    }

    #[test]
    fn preview_id_rejects_traversal_separators_and_official_name() {
        let long = "a".repeat(65);
        for bad in [
            "",
            " ",
            ".",
            "..",
            "../escape",
            "a/b",
            "a\\b",
            "foo..bar",
            ".hidden",
            "trail.",
            "a:b",
            "has space",
            "tokenlens",
            "TokenLens",
            long.as_str(),
        ] {
            assert!(!valid_preview_id(bad), "should reject {bad:?}");
            let paths = Paths::resolve_with(
                true,
                Some(bad),
                None,
                None,
                None,
                Some(PathBuf::from("/sys/data")),
                || Some(PathBuf::from("/sys/data/tokenlens")),
            );
            assert_eq!(paths.state_dir, PathBuf::from("/sys/data/tokenlens"));
            assert_eq!(paths.keychain_service, DEFAULT_KEYCHAIN_SERVICE);
        }
        for good in ["T111", "TokenLens-Preview-T111", "preview_v1.2"] {
            assert!(valid_preview_id(good), "should accept {good:?}");
        }
    }

    #[test]
    fn release_mode_ignores_compile_preview_id_and_runtime_overrides() {
        let paths = Paths::resolve_with(
            false,
            Some("TokenLens-Preview-T111"),
            Some("custom-service".into()),
            Some("/tmp/custom-state".into()),
            Some("/tmp/custom-home".into()),
            Some(PathBuf::from("/sys/data")),
            || Some(PathBuf::from("/sys/data/tokenlens")),
        );
        assert_eq!(paths.state_dir, PathBuf::from("/sys/data/tokenlens"));
        assert_eq!(paths.keychain_service, DEFAULT_KEYCHAIN_SERVICE);
        assert_eq!(paths.home, None);
    }
}
