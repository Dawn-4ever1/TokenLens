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
    "set_pet_settings",
    "pet_growth",
    "reset_pet_growth",
    "pet_snapshot",
    "pet_open_dashboard",
    "pet_context_menu",
    "pet_wake",
    "pet_start_drag",
];

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let root = std::path::Path::new("../src/assets/pets");
        println!("cargo:rerun-if-changed={}", root.display());
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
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
