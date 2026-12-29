//! Native notification banners.  The pet owns the policy; this module only
//! receives the already-coalesced `TaskHub` alert events.
use super::model::SystemNotificationMode;
use super::tasks::TaskPhase;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationStatus {
    pub state: &'static str,
    pub bundle_ready: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationTestResult {
    pub ok: bool,
    pub status: &'static str,
}

const UNAVAILABLE: NotificationStatus = NotificationStatus {
    state: "unavailable",
    bundle_ready: false,
};

/// Status is read-only: neither a system prompt nor an HKCU write.
pub(super) fn status() -> NotificationStatus {
    #[cfg(target_os = "macos")]
    {
        mac::authorization(false)
    }
    #[cfg(windows)]
    {
        NotificationStatus {
            state: "supported",
            bundle_ready: true,
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        UNAVAILABLE
    }
}

/// Only called on an explicit switch-on or test, on a blocking worker.
pub(super) fn enable() -> NotificationStatus {
    if system_suspended() {
        return UNAVAILABLE;
    }
    #[cfg(target_os = "macos")]
    {
        mac::authorization(true)
    }
    #[cfg(windows)]
    {
        if ensure_windows_identity() {
            status()
        } else {
            UNAVAILABLE
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        UNAVAILABLE
    }
}

/// A settings change only requests permission, never sends a test banner.
/// The OS may wait for a user response for up to two minutes. Do not hold
/// the state lock over that call or apply any result to newer settings.
pub(super) fn request_access(
    data: Arc<Mutex<super::Data>>,
    epoch: u64,
    check_status: impl FnOnce() -> NotificationStatus + Send + 'static,
    authorize: impl FnOnce() -> NotificationStatus + Send + 'static,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let still_current = || {
            let data = super::lock(&data);
            data.open && data.notification_epoch == epoch && data.notifications_enabled()
        };
        if !still_current() {
            return;
        }
        let current = check_status();
        // Only ask the OS when permission is undetermined (or Windows AUMID
        // registration is needed). Never re-disturb granted or denied users.
        if !matches!(current.state, "notDetermined" | "supported") {
            return;
        }
        if still_current() {
            authorize();
        }
    })
}

pub(super) fn system_suspended() -> bool {
    !super::t3::desktop_unlocked()
}

fn suspended(app: &AppHandle) -> bool {
    let state = app.state::<super::PetState>();
    let blocked = {
        let data = super::lock(&state.data);
        data.screen_suspended || data.suspended
    };
    blocked || system_suspended()
}

pub(super) fn test(app: &AppHandle) -> NotificationTestResult {
    let mut status = "unavailable";
    if !suspended(app) {
        match enable().state {
            "denied" => status = "denied",
            "granted" | "supported"
                if !suspended(app) && send(crate::i18n::current().notification_test()) =>
            {
                status = "sent"
            }
            _ => {}
        }
    }
    NotificationTestResult {
        ok: status == "sent",
        status,
    }
}

pub(super) fn enabled(mode: SystemNotificationMode, occluded: bool) -> bool {
    match mode {
        SystemNotificationMode::Off => false,
        SystemNotificationMode::WhenOccluded => occluded,
        SystemNotificationMode::Always => true,
    }
}

/// Only phase and count cross into notification copy. In particular there is
/// no task title, project, approval label or event payload in a system banner.
pub(super) fn copy(phase: TaskPhase, count: usize) -> Option<String> {
    let lang = crate::i18n::current();
    Some(match phase {
        TaskPhase::WaitingApproval if count == 1 => lang.notification_waiting_one().into(),
        TaskPhase::WaitingApproval => lang.notification_waiting_many(count),
        TaskPhase::WaitingInput if count == 1 => lang.notification_input_one().into(),
        TaskPhase::WaitingInput => lang.notification_input_many(count),
        TaskPhase::Error if count == 1 => lang.notification_error_one().into(),
        TaskPhase::Error => lang.notification_error_many(count),
        TaskPhase::Completed if count == 1 => lang.notification_done_one().into(),
        TaskPhase::Completed => lang.notification_done_many(count),
        TaskPhase::Running => return None,
    })
}

pub(super) fn enqueue(app: &AppHandle, lifetime: u64, phase: TaskPhase, count: usize) {
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        if suspended(&app) {
            return;
        }
        let state = app.state::<super::PetState>();
        let current = {
            let data = super::lock(&state.data);
            data.open && data.lifetime == lifetime && data.notifications_enabled()
        };
        if current && let Some(body) = copy(phase, count) {
            send(&body);
        }
    }));
}

#[cfg(any(test, target_os = "macos"))]
fn executable_in_app(exe: &std::path::Path) -> bool {
    exe.parent().is_some_and(|macos| {
        macos.file_name().is_some_and(|n| n == "MacOS")
            && macos.parent().is_some_and(|contents| {
                contents.file_name().is_some_and(|n| n == "Contents")
                    && contents
                        .parent()
                        .is_some_and(|bundle| bundle.extension().is_some_and(|n| n == "app"))
            })
    })
}

#[cfg(any(target_os = "macos", all(test, unix)))]
fn bundle_paths_match(exe: &std::path::Path, bundle_exe: &std::path::Path) -> bool {
    let Ok(exe) = std::fs::canonicalize(exe) else {
        return false;
    };
    let Ok(bundle_exe) = std::fs::canonicalize(bundle_exe) else {
        return false;
    };
    executable_in_app(&exe) && exe == bundle_exe
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use objc2::{
        class, msg_send,
        rc::{Retained, autoreleasepool},
        runtime::AnyObject,
    };
    use objc2_foundation::{NSBundle, NSString};

    unsafe extern "C" {
        fn tokenlens_authorization(center: *const AnyObject, request: bool) -> i32;
        fn tokenlens_banner(
            center: *const AnyObject,
            title: *const NSString,
            body: *const NSString,
        ) -> bool;
    }

    fn is_valid_app_bundle() -> bool {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        let bundle = NSBundle::mainBundle();
        bundle
            .bundleIdentifier()
            .is_some_and(|id| !id.to_string().trim().is_empty())
            && bundle.executablePath().is_some_and(|path| {
                bundle_paths_match(&exe, std::path::Path::new(&path.to_string()))
            })
    }

    // D032: this is the only entry to UserNotifications, including tests.
    fn center() -> Option<Retained<AnyObject>> {
        if !is_valid_app_bundle() {
            return None;
        }
        // SAFETY: currentNotificationCenter returns a shared Objective-C object.
        unsafe { msg_send![class!(UNUserNotificationCenter), currentNotificationCenter] }
    }

    pub(super) fn authorization(request: bool) -> NotificationStatus {
        autoreleasepool(|_| {
            let Some(center) = center() else {
                return UNAVAILABLE;
            };
            // SAFETY: the SDK bridge borrows the center for this call, and its
            // ARC completion blocks own any state outliving the timeout.
            let state = match unsafe { tokenlens_authorization(&*center, request) } {
                0 => "notDetermined",
                1 => "denied",
                2..=4 => "granted",
                _ => "unavailable",
            };
            NotificationStatus {
                state,
                bundle_ready: true,
            }
        })
    }

    pub(super) fn send(body: &str) -> bool {
        autoreleasepool(|_| {
            let Some(center) = center() else {
                return false;
            };
            let body = NSString::from_str(body);
            let title = NSString::from_str(crate::i18n::current().pet_title());
            // SAFETY: the bridge copies both strings into notification content.
            unsafe { tokenlens_banner(&*center, &*title, &*body) }
        })
    }
}
#[cfg(target_os = "macos")]
use mac::send;

#[cfg(target_os = "macos")]
pub(super) fn open_settings() -> bool {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSURL, ns_string};
    NSURL::URLWithString(ns_string!(
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
    ))
    .is_some_and(|url| NSWorkspace::sharedWorkspace().openURL(&url))
}

#[cfg(windows)]
fn ensure_windows_identity() -> bool {
    use std::ptr::null_mut;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        HKEY_CURRENT_USER, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RegCloseKey,
        RegCreateKeyExW, RegSetValueExW,
    };
    static REGISTERED: AtomicBool = AtomicBool::new(false);
    if REGISTERED.load(Ordering::Acquire) {
        return true;
    }
    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(Some(0)).collect()
    }
    let path = wide("Software\\Classes\\AppUserModelId\\dev.tokenlens.desktop");
    let name = wide("DisplayName");
    let value = wide("TokenLens");
    unsafe {
        let mut key = null_mut();
        if RegCreateKeyExW(
            HKEY_CURRENT_USER,
            path.as_ptr(),
            0,
            null_mut(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            null_mut(),
            &mut key,
            null_mut(),
        ) != ERROR_SUCCESS
        {
            return false;
        }
        let result = RegSetValueExW(
            key,
            name.as_ptr(),
            0,
            REG_SZ,
            value.as_ptr().cast(),
            (value.len() * 2) as u32,
        );
        RegCloseKey(key);
        if result == ERROR_SUCCESS {
            REGISTERED.store(true, Ordering::Release);
            true
        } else {
            false
        }
    }
}

#[cfg(windows)]
fn send(body: &str) -> bool {
    // notify-rust passes an absent sound_name as Toast::sound(None), which
    // emits <audio silent="true"/>. The chime is the only audio source.
    notify_rust::Notification::new()
        .app_id("dev.tokenlens.desktop")
        .summary(crate::i18n::current().pet_title())
        .body(body)
        .show()
        .is_ok()
}

#[cfg(windows)]
pub(super) fn open_settings() -> bool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let uri: Vec<_> = "ms-settings:notifications"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    // SAFETY: a fixed, NUL-terminated settings URI, no shell command.
    unsafe {
        ShellExecuteW(
            null_mut(),
            null(),
            uri.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        ) as isize
            > 32
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn send(_: &str) -> bool {
    false
}
#[cfg(not(any(target_os = "macos", windows)))]
pub(super) fn open_settings() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn permission_does_not_block_saves_or_outlive_an_off_edge() {
        use super::super::{PetState, SettingsPatch, lock};
        use SystemNotificationMode::{Always, Off, WhenOccluded};
        use std::{sync::mpsc, time::Duration};

        let tmp = tempfile::tempdir().unwrap();
        let pet = PetState::load(tmp.path().to_owned());
        let set = |enabled, mode| {
            pet.save_patch(SettingsPatch {
                enabled: Some(enabled),
                system_notification_mode: Some(mode),
                ..Default::default()
            })
            .unwrap()
            .2
        };
        assert_eq!(set(false, Always), None);
        assert_eq!(set(true, Off), None);
        lock(&pet.data).open = true;
        let first = set(true, Always).unwrap();
        assert_eq!(set(true, WhenOccluded), None);

        let undetermined = || NotificationStatus {
            state: "notDetermined",
            bundle_ready: true,
        };
        let (started, prompt) = mpsc::channel();
        let (answer, response) = mpsc::channel();
        let timeout = Duration::from_secs(5);
        let pending = request_access(pet.data.clone(), first, undetermined, move || {
            started.send(()).unwrap();
            response.recv_timeout(timeout).unwrap();
            UNAVAILABLE
        });
        prompt.recv_timeout(timeout).unwrap();
        assert!(pet.data.try_lock().is_ok());
        assert_eq!(set(true, Off), None);
        answer.send(()).unwrap();
        pending.await.unwrap();
        assert_eq!(pet.prefs().settings.system_notification_mode, Off);

        let second = set(true, Always).unwrap();
        assert_ne!(first, second);
        let stale = || panic!("a canceled request reached the OS");
        request_access(pet.data.clone(), first, stale, stale)
            .await
            .unwrap();
        assert_eq!(set(false, Always), None);
        let re_enabled = set(true, Always).unwrap();
        assert_ne!(second, re_enabled);
        request_access(pet.data.clone(), second, stale, stale)
            .await
            .unwrap();
        assert_eq!(set(true, Off), None);
        let third = set(true, Always).unwrap();
        lock(&pet.data).open = false;
        request_access(pet.data.clone(), third, stale, stale)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn permission_requests_on_effective_activation_in_either_order_and_skips_decided_status()
    {
        use super::super::{PetState, SettingsPatch, lock};
        use SystemNotificationMode::{Always, Off, WhenOccluded};
        use std::sync::atomic::{AtomicUsize, Ordering};

        // Order A: pick banner mode first while pet is off, then enable the pet.
        let tmp = tempfile::tempdir().unwrap();
        let pet = PetState::load(tmp.path().to_owned());
        let set = |enabled, mode| {
            pet.save_patch(SettingsPatch {
                enabled: Some(enabled),
                system_notification_mode: Some(mode),
                ..Default::default()
            })
            .unwrap()
            .2
        };
        assert_eq!(set(false, Always), None);
        let on_pet_enable = set(true, Always)
            .expect("enabling pet after choosing Always must request authorization");
        // Switching between WhenOccluded and Always must not re-request.
        assert_eq!(set(true, WhenOccluded), None);
        assert_eq!(set(true, Always), None);
        // Verify reconcile opening the pet preserves the returned epoch.
        {
            let mut data = lock(&pet.data);
            data.open = true;
            data.sync_turn_gate();
            assert_eq!(data.notification_epoch, on_pet_enable);
        }

        // Granted, denied, or unavailable statuses must never re-prompt the OS.
        let prompts = Arc::new(AtomicUsize::new(0));
        for state in ["granted", "denied", "unavailable"] {
            let count = Arc::clone(&prompts);
            request_access(
                pet.data.clone(),
                on_pet_enable,
                move || NotificationStatus {
                    state,
                    bundle_ready: state != "unavailable",
                },
                move || {
                    count.fetch_add(1, Ordering::SeqCst);
                    UNAVAILABLE
                },
            )
            .await
            .unwrap();
        }
        assert_eq!(prompts.load(Ordering::SeqCst), 0);

        // Undetermined status prompts once.
        let count = Arc::clone(&prompts);
        request_access(
            pet.data.clone(),
            on_pet_enable,
            || NotificationStatus {
                state: "notDetermined",
                bundle_ready: true,
            },
            move || {
                count.fetch_add(1, Ordering::SeqCst);
                NotificationStatus {
                    state: "granted",
                    bundle_ready: true,
                }
            },
        )
        .await
        .unwrap();
        assert_eq!(prompts.load(Ordering::SeqCst), 1);

        // Disabling notifications while check_status is running cancels authorize.
        let data_for_cancel = pet.data.clone();
        request_access(
            pet.data.clone(),
            on_pet_enable,
            move || {
                let mut data = lock(&data_for_cancel);
                data.prefs.settings.system_notification_mode = Off;
                data.sync_turn_gate();
                NotificationStatus {
                    state: "notDetermined",
                    bundle_ready: true,
                }
            },
            || panic!("must not prompt after epoch invalidated during status check"),
        )
        .await
        .unwrap();

        // Order B: enable pet first, then turn on WhenOccluded; switching to Always is silent.
        let tmp_b = tempfile::tempdir().unwrap();
        let pet_b = PetState::load(tmp_b.path().to_owned());
        let set_b = |enabled, mode| {
            pet_b
                .save_patch(SettingsPatch {
                    enabled: Some(enabled),
                    system_notification_mode: Some(mode),
                    ..Default::default()
                })
                .unwrap()
                .2
        };
        assert_eq!(set_b(true, Off), None);
        assert!(set_b(true, WhenOccluded).is_some());
        assert_eq!(set_b(true, Always), None);
        assert_eq!(set_b(true, WhenOccluded), None);

        // Order C: enabling pet and banners together in a single patch requests once.
        let tmp_c = tempfile::tempdir().unwrap();
        let pet_c = PetState::load(tmp_c.path().to_owned());
        assert!(
            pet_c
                .save_patch(SettingsPatch {
                    enabled: Some(true),
                    system_notification_mode: Some(Always),
                    ..Default::default()
                })
                .unwrap()
                .2
                .is_some()
        );
    }

    #[test]
    fn banner_policy_and_camel_case_contract() {
        use SystemNotificationMode::*;
        for covered in [false, true] {
            assert!(!enabled(Off, covered));
            assert!(enabled(Always, covered));
            assert_eq!(enabled(WhenOccluded, covered), covered);
        }
        assert_eq!(
            serde_json::to_value(UNAVAILABLE).unwrap(),
            serde_json::json!({"state":"unavailable","bundleReady":false})
        );
        assert!(copy(TaskPhase::Running, 1).is_none());
        for phase in [
            TaskPhase::WaitingApproval,
            TaskPhase::WaitingInput,
            TaskPhase::Error,
            TaskPhase::Completed,
        ] {
            let body = copy(phase, 3).unwrap();
            assert!(body.contains('3') && !body.contains(['/', '\\']));
        }
    }
    #[test]
    fn only_real_bundle_layout_may_reach_the_center() {
        use std::path::Path;
        assert!(executable_in_app(Path::new(
            "/Applications/TokenLens.app/Contents/MacOS/TokenLens"
        )));
        for path in [
            "/tmp/target/debug/deps/test",
            "/T.app/Contents/test",
            "/T/Contents/MacOS/T",
            "/T.app/Contents/MacOS/bin/T",
        ] {
            assert!(!executable_in_app(Path::new(path)));
        }
        #[cfg(target_os = "macos")]
        if !executable_in_app(&std::env::current_exe().unwrap()) {
            assert_eq!(status(), UNAVAILABLE);
            assert_eq!(enable(), UNAVAILABLE);
        }
        #[cfg(unix)]
        {
            let tmp = tempfile::tempdir().unwrap();
            let real_exe = tmp.path().join("TokenLens.app/Contents/MacOS/TokenLens");
            std::fs::create_dir_all(real_exe.parent().unwrap()).unwrap();
            std::fs::write(&real_exe, b"").unwrap();
            let alias_app = tmp.path().join("Alias.app");
            std::os::unix::fs::symlink(tmp.path().join("TokenLens.app"), &alias_app).unwrap();
            let alias_exe = alias_app.join("Contents/MacOS/TokenLens");
            assert!(bundle_paths_match(&alias_exe, &real_exe));

            // A symlink inside a fake .app pointing to a bare binary outside must fail.
            let bare = tmp.path().join("bare-bin");
            std::fs::write(&bare, b"").unwrap();
            let fake_exe = tmp.path().join("Fake.app/Contents/MacOS/TokenLens");
            std::fs::create_dir_all(fake_exe.parent().unwrap()).unwrap();
            std::os::unix::fs::symlink(&bare, &fake_exe).unwrap();
            assert!(!bundle_paths_match(&fake_exe, &bare));
            assert!(!bundle_paths_match(&fake_exe, &fake_exe));
        }
    }
}
