#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account;
mod collector;
mod commands;
mod config;
mod device;
mod format;
mod i18n;
mod language;
mod local;
mod menu;
mod pet;
mod quota;
mod remote;
mod tray;
mod updater;
mod window;

use std::ffi::OsString;
use std::time::Duration;

use collector_core::worker_cli;
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_window_state::StateFlags;

use crate::commands::AppState;

/// Passed by the login item: start collecting without opening the window.
const BACKGROUND_ARG: &str = "--background";

fn main() {
    // Upstream's recovery overlay merges a ledger from its shared config
    // directory; this project only counts raw agent logs.
    // SAFETY: set before any other thread exists; scan workers inherit it.
    unsafe { std::env::set_var("TOKSCALE_RECOVERY_DISABLE", "1") };
    let args: Vec<OsString> = std::env::args_os().collect();
    if args.get(1).is_some_and(|arg| arg == "pet-hook") {
        // Suppress even the default panic printer: payloads, argv and paths
        // must never escape on stderr. Only fixed, complete decisions go out.
        std::panic::set_hook(Box::new(|_| {}));
        if let Ok(Some(output)) = std::panic::catch_unwind(|| pet::run_hook(&args[2..])) {
            use std::io::Write;
            let mut stdout = std::io::stdout().lock();
            let _ = stdout
                .write_all(output.as_bytes())
                .and_then(|_| stdout.flush());
        }
        std::process::exit(0);
    }
    // This binary is also the watch loop's short-lived scan worker.
    if worker_cli::requested(&args) {
        if let Err(error) = worker_cli::serve(args.into_iter().skip(2)) {
            eprintln!("scan-worker: {error}");
            std::process::exit(1);
        }
        return;
    }
    #[cfg(all(target_os = "macos", debug_assertions))]
    if args.get(1).is_some_and(|arg| arg == "--render-pet-review") {
        if let Err(error) = pet::render_review(args.get(2).map(std::path::Path::new)) {
            eprintln!("pet review: {error}");
            std::process::exit(1);
        }
        return;
    }
    let background = args.iter().any(|arg| arg == BACKGROUND_ARG);
    // Local mode (D044) prices events with tokscale, which reads its catalogs
    // from `TOKSCALE_CONFIG_DIR`; scan workers always get their own value.
    if let Some(dir) = local::prices_dir() {
        // SAFETY: no other thread exists yet; the runtime starts below.
        unsafe { tokenlens_server::pricing::configure_dir(&dir) };
    }

    // Tauri's default runtime starts one worker per core; the app only needs
    // a couple for IPC while the window is open.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(16)
        .thread_keep_alive(Duration::from_secs(10))
        .enable_all()
        .build()
        .expect("the async runtime could not start");
    tauri::async_runtime::set(runtime.handle().clone());

    let builder = tauri::Builder::default();
    // Tao's default startup activation can foreground an otherwise
    // non-activating pet panel. An autostart/tray-only launch must not do that.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!background);
    let app = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|arg| arg == BACKGROUND_ARG) {
                window::open(app);
            }
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![BACKGROUND_ARG]),
        ))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::all() - StateFlags::VISIBLE)
                .with_denylist(&[pet::LABEL, "pet-card"])
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_menu_event(|app, event| tray::on_menu_event(app, &event))
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::CloseRequested { .. }) && window.label() == window::MAIN
            {
                window::on_close_requested(window.app_handle());
            }
            #[cfg(not(target_os = "macos"))]
            if window.label() == pet::LABEL {
                pet::on_native_event(window.app_handle(), event);
            }
        })
        .invoke_handler(tauri::generate_handler![
            language::ui_language,
            language::set_ui_language,
            commands::app_status,
            commands::dashboard_get,
            commands::pair_device,
            commands::request_login_code,
            commands::login_account,
            commands::account_pair_code,
            commands::leaderboard,
            commands::leaderboard_preview,
            commands::open_github_profile,
            commands::set_leaderboard_joined,
            commands::refresh_account,
            commands::start_github_login,
            commands::poll_github_login,
            commands::open_github_device_page,
            commands::start_google_login,
            commands::poll_google_login,
            commands::open_google_auth_page,
            commands::logout_account,
            commands::use_local_mode,
            commands::unpair_device,
            commands::remove_local_device,
            commands::set_paused,
            commands::sync_now,
            commands::set_autostart,
            commands::set_menu_bar_total,
            commands::create_pair_code,
            commands::rename_device,
            commands::set_device_form_factor,
            commands::rotate_credentials,
            commands::revoke_device,
            updater::update_status,
            updater::check_update,
            updater::install_update,
            updater::set_auto_check_updates,
            quota::subscription_quotas,
            pet::pet_import_catalog,
            pet::pet_import_archive_preview,
            pet::pet_import_archive_commit,
            pet::pet_import_sprite,
            pet::pet_import_delete,
            pet::pet_selected_imported_sprite,
            pet::pet_settings,
            pet::pet_live_status,
            pet::pet_hook_install,
            pet::pet_hook_uninstall,
            pet::pet_hook_repair,
            pet::pet_task_decide,
            pet::pet_task_focus,
            pet::pet_task_dismiss,
            pet::set_pet_settings,
            pet::pet_growth,
            pet::reset_pet_growth,
            pet::pet_snapshot,
            pet::pet_open_dashboard,
            pet::pet_context_menu,
            pet::pet_wake,
            pet::pet_start_drag,
            pet::pet_sound_test,
            pet::pet_notification_status,
            pet::pet_notification_test,
            pet::pet_open_notification_settings,
            pet::pet_card_pointer,
            pet::pet_card_focus,
            pet::pet_card_decide,
            pet::pet_card_dismiss,
        ])
        .setup(move |app| {
            let paths = config::Paths::resolve();
            app.manage(language::LanguageState::load(&paths.state_dir)?);
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                let menu = menu::build(app.handle())?;
                app.set_menu(menu)?;
            }
            let handle = app.handle().clone();
            app.manage(updater::UpdateState::load(&paths.state_dir));
            app.manage(pet::PetState::load(paths.state_dir.clone()));
            app.manage(AppState::load(paths));
            pet::start(&handle);
            tray::install(&handle)?;
            commands::initialize_autostart(&handle);
            commands::start_collector(&handle);
            updater::start_schedule(&handle);
            if !background {
                window::open(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app could not start");

    app.run(|app, event| match event {
        // Closing the last window keeps the collector running; only the
        // tray's quit item exits (with an explicit code).
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => window::open(app),
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } => {
            // RunEvent is delivered after Tauri removes the destroyed label.
            match label.as_str() {
                window::MAIN => window::on_destroyed(app),
                #[cfg(not(target_os = "macos"))]
                pet::LABEL => pet::on_destroyed(app),
                #[cfg(not(target_os = "macos"))]
                "pet-card" => pet::card_destroyed(app),
                _ => {}
            }
        }
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<pet::PetState>() {
                state.shutdown_hooks();
            }
            #[cfg(target_os = "macos")]
            pet::mac::close();
            if let Some(state) = app.try_state::<AppState>() {
                state.collector.stop();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod permission_tests {
    use serde_json::Value;
    use std::collections::BTreeSet;
    use tauri::WebviewWindowBuilder;
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder};
    use tauri::webview::InvokeRequest;

    fn permissions(value: &Value) -> BTreeSet<&str> {
        let entries = value["permissions"].as_array().unwrap();
        let names: BTreeSet<_> = entries
            .iter()
            .map(|entry| entry.as_str().unwrap())
            .collect();
        assert_eq!(entries.len(), names.len());
        names
    }

    /// The app commands listed in build.rs (the AppManifest).
    fn manifest_commands() -> Vec<&'static str> {
        include_str!("../build.rs")
            .split_once("= &[")
            .unwrap()
            .1
            .split_once(']')
            .unwrap()
            .0
            .lines()
            .filter_map(|line| line.trim().strip_prefix('"')?.strip_suffix("\","))
            .collect()
    }

    #[test]
    fn handler_manifest_and_capabilities_agree_and_have_no_wildcards() {
        let (_, handlers) = include_str!("main.rs")
            .split_once("tauri::generate_handler![")
            .unwrap();
        let handlers: BTreeSet<_> = handlers
            .split_once(']')
            .unwrap()
            .0
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with("//"))
            .map(|line| {
                let (_, cmd) = line
                    .trim_end_matches(',')
                    .rsplit_once("::")
                    .unwrap_or_else(|| panic!("unqualified handler entry: {line}"));
                cmd
            })
            .collect();
        let manifest: BTreeSet<_> = manifest_commands().into_iter().collect();
        assert_eq!(handlers, manifest);
        assert!(handlers.contains("dashboard_get"));

        let parse = |src: &str| serde_json::from_str::<Value>(src).unwrap();
        let main = parse(include_str!("../capabilities/default.json"));
        let pet = parse(include_str!("../capabilities/pet.json"));
        let card = parse(include_str!("../capabilities/pet-card.json"));
        assert_eq!(main["windows"], serde_json::json!(["main"]));
        assert_eq!(pet["windows"], serde_json::json!(["pet"]));
        assert_eq!(card["windows"], serde_json::json!(["pet-card"]));
        for capability in [&main, &pet, &card] {
            assert!(capability.get("remote").is_none());
            assert!(capability.get("webviews").is_none());
            assert!(capability.get("local").is_none());
        }
        let config = parse(include_str!("../tauri.conf.json"));
        assert_eq!(
            config["app"]["security"]["capabilities"],
            serde_json::json!(["default", "pet", "pet-card"])
        );
        // The dashboard's pet page previews the same live snapshot.
        let isolated = [
            "ui_language",
            "pet_snapshot",
            "pet_open_dashboard",
            "pet_context_menu",
            "pet_wake",
            "pet_start_drag",
            "pet_selected_imported_sprite",
            "pet_card_pointer",
        ];
        let pet_only = [
            "pet_open_dashboard",
            "pet_context_menu",
            "pet_wake",
            "pet_start_drag",
            "pet_selected_imported_sprite",
            "pet_card_pointer",
            "pet_card_focus",
            "pet_card_decide",
            "pet_card_dismiss",
        ];
        let allow = |cmd: &str| format!("allow-{}", cmd.replace('_', "-"));
        let expected_main: BTreeSet<_> = handlers
            .into_iter()
            .filter(|cmd| !pet_only.contains(cmd))
            .map(allow)
            .chain(
                [
                    "core:default",
                    "core:window:allow-start-dragging",
                    "clipboard-manager:allow-write-text",
                ]
                .map(str::to_owned),
            )
            .collect();
        let expected_pet: BTreeSet<_> = isolated
            .into_iter()
            .map(allow)
            .chain(["core:event:allow-listen", "core:event:allow-unlisten"].map(str::to_owned))
            .collect();
        let expected_card: BTreeSet<_> = [
            "pet_snapshot",
            "ui_language",
            "pet_card_pointer",
            "pet_card_focus",
            "pet_card_decide",
            "pet_card_dismiss",
        ]
        .into_iter()
        .map(allow)
        .chain(["core:event:allow-listen", "core:event:allow-unlisten"].map(str::to_owned))
        .collect();
        assert_eq!(
            permissions(&main),
            expected_main.iter().map(String::as_str).collect()
        );
        assert_eq!(
            permissions(&pet),
            expected_pet.iter().map(String::as_str).collect()
        );
        assert_eq!(
            permissions(&card),
            expected_card.iter().map(String::as_str).collect()
        );
        for entry in permissions(&card) {
            assert!(!entry.contains("dashboard"));
            assert!(!entry.contains("account"));
            assert!(!entry.contains("leaderboard"));
            assert!(!entry.contains("hook"));
            assert!(!entry.contains("*"));
        }
    }

    #[test]
    fn actual_tauri_acl_denies_dashboard_and_mutations_from_pet() {
        let app = mock_builder()
            .invoke_handler(|invoke| {
                invoke.resolver.resolve("allowed");
                true
            })
            .build(tauri::generate_context!(test = true))
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let pet = WebviewWindowBuilder::new(&app, "pet", Default::default())
            .build()
            .unwrap();
        let card = WebviewWindowBuilder::new(&app, "pet-card", Default::default())
            .build()
            .unwrap();
        let local: tauri::Url = "http://127.0.0.1:1420".parse().unwrap();
        let remote: tauri::Url = "https://evil.example".parse().unwrap();
        let send = |window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
                    command: &str,
                    url: &tauri::Url| {
            get_ipc_response(
                window,
                InvokeRequest {
                    cmd: command.to_owned(),
                    url: url.clone(),
                    body: Default::default(),
                    headers: Default::default(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    invoke_key: INVOKE_KEY.to_owned(),
                },
            )
        };
        let ipc = |window: &tauri::WebviewWindow<tauri::test::MockRuntime>, command: &str| {
            send(window, command, &local)
        };
        let isolated = [
            "ui_language",
            "pet_snapshot",
            "pet_open_dashboard",
            "pet_context_menu",
            "pet_wake",
            "pet_start_drag",
            "pet_selected_imported_sprite",
            "pet_card_pointer",
        ];
        let commands = manifest_commands();
        assert!(commands.len() > 30);
        // Every app command: the pet reaches only its explicit set, the dashboard
        // reaches everything else, and a remote page reaches nothing.
        let card_only = ["pet_card_focus", "pet_card_decide", "pet_card_dismiss"];
        for command in commands {
            if card_only.contains(&command) {
                assert!(ipc(&card, command).is_ok(), "card denied: {command}");
                assert!(ipc(&main, command).is_err(), "main card command: {command}");
                assert!(ipc(&pet, command).is_err(), "pet card command: {command}");
            } else if command == "pet_card_pointer" {
                assert!(ipc(&pet, command).is_ok(), "pet pointer denied");
                assert!(ipc(&card, command).is_ok(), "card pointer denied");
                assert!(ipc(&main, command).is_err(), "main pointer allowed");
            } else if matches!(command, "pet_snapshot" | "ui_language") {
                assert!(ipc(&pet, command).is_ok(), "pet denied: {command}");
                assert!(ipc(&card, command).is_ok(), "card denied: {command}");
                assert!(ipc(&main, command).is_ok(), "main denied: {command}");
            } else {
                let (allowed, denied) = if isolated.contains(&command) {
                    (&pet, &main)
                } else {
                    (&main, &pet)
                };
                assert!(ipc(allowed, command).is_ok(), "denied: {command}");
                assert!(
                    ipc(denied, command).is_err(),
                    "unexpectedly allowed: {command}"
                );
                assert!(
                    ipc(&card, command).is_err(),
                    "card unexpectedly allowed: {command}"
                );
            }
            for window in [&main, &pet, &card] {
                assert!(
                    send(window, command, &remote).is_err(),
                    "remote origin allowed: {command}"
                );
            }
        }
        // The second line of defence inside the command bodies.
        assert!(crate::commands::require_main(&main).is_ok());
        assert!(crate::commands::require_main(&pet).is_err());
        assert!(crate::commands::require_main(&card).is_err());
        assert!(crate::pet::require_pet(&main).is_err());
        assert!(crate::pet::require_pet(&card).is_err());
        assert!(crate::pet::require_pet_or_card(&main).is_err());
        assert!(crate::pet::require_pet(&pet).is_ok());
        assert!(crate::pet::require_pet_or_card(&card).is_ok());
        // Plugin and core commands outside the pet capability stay closed.
        for command in [
            "plugin:clipboard-manager|write_text",
            "plugin:updater|check",
            "plugin:autostart|enable",
            "plugin:window|close",
            "plugin:window|set_focus",
            "plugin:window|start_dragging",
            "plugin:webview|create_webview_window",
            "plugin:event|emit",
            "plugin:event|emit_to",
            "plugin:app|exit",
        ] {
            for window in [&pet, &card] {
                let error = ipc(window, command).expect_err(command);
                assert!(
                    error.to_string().contains("not allowed"),
                    "{command}: {error}"
                );
            }
        }
    }
}
