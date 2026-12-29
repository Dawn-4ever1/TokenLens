mod build_pet_catalog;

const COMMANDS: &[&str] = &[
    "app_status",
    "ui_language",
    "set_ui_language",
    "dashboard_get",
    "pair_device",
    "request_login_code",
    "login_account",
    "account_pair_code",
    "leaderboard",
    "leaderboard_preview",
    "open_github_profile",
    "set_leaderboard_joined",
    "refresh_account",
    "start_github_login",
    "poll_github_login",
    "open_github_device_page",
    "start_google_login",
    "poll_google_login",
    "open_google_auth_page",
    "logout_account",
    "use_local_mode",
    "unpair_device",
    "remove_local_device",
    "set_paused",
    "sync_now",
    "set_autostart",
    "set_menu_bar_total",
    "create_pair_code",
    "rename_device",
    "set_device_form_factor",
    "rotate_credentials",
    "revoke_device",
    "update_status",
    "check_update",
    "install_update",
    "set_auto_check_updates",
    "subscription_quotas",
    "pet_import_catalog",
    "pet_import_archive_preview",
    "pet_import_archive_commit",
    "pet_import_sprite",
    "pet_import_delete",
    "pet_selected_imported_sprite",
    "pet_settings",
    "pet_live_status",
    "pet_hook_install",
    "pet_hook_uninstall",
    "pet_hook_repair",
    "pet_task_decide",
    "pet_task_focus",
    "pet_task_dismiss",
    "set_pet_settings",
    "pet_growth",
    "reset_pet_growth",
    "pet_snapshot",
    "pet_open_dashboard",
    "pet_context_menu",
    "pet_wake",
    "pet_start_drag",
    "pet_sound_test",
    "pet_notification_status",
    "pet_notification_test",
    "pet_open_notification_settings",
    "pet_card_pointer",
    "pet_card_focus",
    "pet_card_decide",
    "pet_card_dismiss",
];

// Compile the SDK's typed Objective-C completion blocks with ARC rather than
// spelling out the Blocks ABI in Rust or introducing a new dependency.
fn notification_bridge(out: &std::path::Path) {
    let source = "src/pet/notification_blocks.m";
    println!("cargo:rerun-if-changed={source}");
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        arch => panic!("unsupported macOS arch: {arch}"),
    };
    let obj = out.join("notification_blocks.o");
    let lib = out.join("libpet_notifications.a");
    let mut clang = std::process::Command::new("xcrun");
    clang
        .args([
            "--sdk",
            "macosx",
            "clang",
            "-arch",
            arch,
            "-mmacosx-version-min=11.0",
            "-fobjc-arc",
            "-fblocks",
            "-c",
            source,
            "-o",
        ])
        .arg(&obj);
    let mut ar = std::process::Command::new("xcrun");
    ar.args(["--sdk", "macosx", "ar", "rcs"]).arg(lib).arg(obj);
    for mut cmd in [clang, ar] {
        assert!(
            cmd.status().expect("running Apple SDK tools").success(),
            "{cmd:?}"
        );
    }
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=pet_notifications");
    println!("cargo:rustc-link-lib=framework=UserNotifications");
}

fn main() {
    println!("cargo:rerun-if-env-changed=TOKENLENS_PREVIEW_ID");
    if std::env::var_os("CARGO_CFG_DEBUG_ASSERTIONS").is_some()
        && let Ok(raw) = std::env::var("TOKENLENS_PREVIEW_ID")
    {
        let id = raw.trim();
        assert!(
            !id.is_empty()
                && id.len() <= 64
                && !id.eq_ignore_ascii_case("tokenlens")
                && !id.contains("..")
                && !id.starts_with('.')
                && !id.ends_with('.')
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
            "invalid TOKENLENS_PREVIEW_ID: must be 1..=64 ASCII [A-Za-z0-9._-], no '..', not 'tokenlens'"
        );
    }

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let root = std::path::Path::new("../src/assets/pets");
        println!("cargo:rerun-if-changed={}", root.display());
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        notification_bridge(&out);
        let (catalog, watch) = build_pet_catalog::generate(root, &out).unwrap();
        // Editing one manifest or adding/removing a character must rebuild.
        for path in watch {
            println!("cargo:rerun-if-changed={}", path.display());
        }
        std::fs::write(out.join("pet_catalog.rs"), catalog)
            .expect("failed to write native pet catalog");
    }

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to generate Tauri command permissions");
}
