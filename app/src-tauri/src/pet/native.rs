//! Placement and platform-specific behavior of the non-activating shell.
use super::model::{Position, Prefs};
#[cfg(not(target_os = "macos"))]
use super::{LABEL, PetState, lock, model::Settings};
#[cfg(not(target_os = "macos"))]
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
use tauri::PhysicalPosition;
#[cfg(not(target_os = "macos"))]
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

/// Compare scheme/host/port explicitly: `url::Origin` treats `tauri:` as
/// opaque. Userinfo is never part of a URL emitted by the local renderer.
fn allowed_pet_url(url: &url::Url, origin: &url::Url) -> bool {
    url.path() == "/pet.html"
        && url.username().is_empty()
        && url.password().is_none()
        && url.scheme() == origin.scheme()
        && url.host() == origin.host()
        && url.port_or_known_default() == origin.port_or_known_default()
}

fn bundled_origin(windows: bool, https: bool) -> url::Url {
    match (windows, https) {
        (true, true) => "https://tauri.localhost",
        (true, false) => "http://tauri.localhost",
        (false, _) => "tauri://localhost",
    }
    .parse()
    .expect("valid Tauri origin")
}

#[cfg(not(target_os = "macos"))]
const SETTLE: Duration = Duration::from_millis(500);
#[cfg(not(target_os = "macos"))]
const DESKTOP_CHECK: Duration = Duration::from_secs(if cfg!(windows) { 2 } else { 10 });

#[derive(Clone, Debug, PartialEq)]
struct Display {
    key: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

impl Display {
    #[cfg(not(target_os = "macos"))]
    fn from_monitor(key: String, monitor: &Monitor) -> Self {
        let area = monitor.work_area();
        Self {
            key,
            x: area.position.x,
            y: area.position.y,
            width: area.size.width,
            height: area.size.height,
            scale: monitor.scale_factor(),
        }
    }

    fn place(&self, saved: Option<&Position>, dimensions: (f64, f64)) -> PhysicalPosition<i32> {
        let max = |room: u32, size: f64| (f64::from(room) - size * self.scale).max(0.0);
        let max_x = max(self.width, dimensions.0);
        let max_y = max(self.height, dimensions.1);
        let inset = 32.0 * self.scale;
        // Coordinates are physical offsets in the saved monitor's work area.
        // Rescale the offsets after a DPI change, without moving to another screen.
        let (x, y) = match saved.filter(|p| p.monitor == self.key && p.scale > 0.0) {
            Some(p) => (p.x * self.scale / p.scale, p.y * self.scale / p.scale),
            None => (max_x - inset, max_y - inset),
        };
        PhysicalPosition::new(
            self.x.saturating_add(x.clamp(0.0, max_x).round() as i32),
            self.y.saturating_add(y.clamp(0.0, max_y).round() as i32),
        )
    }

    fn store(&self, point: PhysicalPosition<i32>) -> Position {
        Position {
            monitor: self.key.clone(),
            x: f64::from(point.x) - f64::from(self.x),
            y: f64::from(point.y) - f64::from(self.y),
            scale: self.scale,
        }
    }

    fn intersection(&self, pos: PhysicalPosition<i32>, size: (u32, u32)) -> i64 {
        let overlap = |a: i32, w: u32, b: i32, v: u32| {
            let (a, b) = (i64::from(a), i64::from(b));
            (a + i64::from(w))
                .min(b + i64::from(v))
                .saturating_sub(a.max(b))
                .max(0)
        };
        overlap(self.x, self.width, pos.x, size.0) * overlap(self.y, self.height, pos.y, size.1)
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Layout {
    primary: Option<usize>,
    displays: Vec<Display>,
}

impl Layout {
    #[cfg(not(target_os = "macos"))]
    fn get(window: &WebviewWindow) -> tauri::Result<Self> {
        let primary = window.primary_monitor()?;
        let mut monitors = window.available_monitors()?;
        // A name identifies a display across moves/resizes. Identical monitor
        // names are disambiguated by their left-to-right, top-to-bottom order.
        monitors.sort_by_key(|monitor| (monitor.position().x, monitor.position().y));
        let primary = primary.and_then(|primary| {
            monitors.iter().position(|monitor| {
                monitor.position() == primary.position() && monitor.name() == primary.name()
            })
        });
        let mut used = BTreeMap::<String, usize>::new();
        let displays = monitors
            .iter()
            .map(|monitor| {
                let name = monitor
                    .name()
                    .cloned()
                    .unwrap_or_else(|| "display".to_owned());
                let count = used.entry(name.clone()).or_default();
                *count += 1;
                let key = if *count == 1 {
                    name
                } else {
                    format!("{name}#{}", *count)
                };
                Display::from_monitor(key, monitor)
            })
            .collect();
        Ok(Self { primary, displays })
    }

    fn primary(&self) -> Option<&Display> {
        self.primary
            .and_then(|i| self.displays.get(i))
            .or_else(|| self.displays.first())
    }

    fn restore(&self, prefs: &Prefs) -> Option<PhysicalPosition<i32>> {
        let display = prefs
            .last_monitor
            .as_ref()
            .and_then(|key| self.displays.iter().find(|display| &display.key == key))
            .or_else(|| self.primary())?;
        let saved = prefs.positions.get(&display.key);
        Some(display.place(saved, prefs.settings.size.dimensions()))
    }

    fn settle(
        &self,
        point: PhysicalPosition<i32>,
        size: (u32, u32),
        dimensions: (f64, f64),
    ) -> Option<(PhysicalPosition<i32>, Position)> {
        let display = self
            .displays
            .iter()
            .max_by_key(|display| display.intersection(point, size))
            .filter(|display| display.intersection(point, size) > 0);
        if let Some(display) = display {
            let point = display.place(Some(&display.store(point)), dimensions);
            Some((point, display.store(point)))
        } else {
            let primary = self.primary()?;
            let point = primary.place(None, dimensions);
            Some((point, primary.store(point)))
        }
    }
}

#[cfg(not(target_os = "macos"))]
#[derive(Default)]
pub(super) struct NativeState {
    layout: Option<Layout>,
    applied: Option<Settings>,
    pub(super) moved_at: Option<Instant>,
    pub(super) reset_position: bool,
}

#[cfg(not(target_os = "macos"))]
fn apply_settings(
    window: &WebviewWindow,
    settings: &Settings,
    before: Option<&Settings>,
) -> tauri::Result<()> {
    if before.is_some_and(|old| old.size != settings.size) {
        let (width, height) = settings.size.dimensions();
        window.set_size(LogicalSize::new(width, height))?;
    }
    if before.is_none_or(|old| old.click_through != settings.click_through) {
        window.set_ignore_cursor_events(settings.click_through)?;
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn open(app: &AppHandle, prefs: &Prefs) -> tauri::Result<WebviewWindow> {
    let settings = &prefs.settings;
    let (width, height) = settings.size.dimensions();
    let config = app.config();
    let https = config
        .app
        .windows
        .iter()
        .find(|entry| entry.label == LABEL)
        .is_some_and(|entry| entry.use_https_scheme);
    let dev = cfg!(debug_assertions) && tauri::is_dev();
    let origin = config
        .build
        .dev_url
        .clone()
        .filter(|_| dev)
        .unwrap_or_else(|| bundled_origin(cfg!(windows), https));
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("/pet.html".into()))
        .title(crate::i18n::current().pet_title())
        .inner_size(width, height)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .resizable(false)
        .visible(false)
        .disable_drag_drop_handler()
        // Its own storage: the dashboard's localStorage (source, filters) is
        // none of the pet page's business, and the pet persists nothing.
        .incognito(true)
        .use_https_scheme(https)
        .on_navigation(move |url| allowed_pet_url(url, &origin))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    let window = builder.build()?;
    if let Err(error) = prepare(&window, prefs) {
        let _ = window.close();
        return Err(error);
    }
    Ok(window)
}

#[cfg(not(target_os = "macos"))]
fn prepare(window: &WebviewWindow, prefs: &Prefs) -> tauri::Result<()> {
    apply_settings(window, &prefs.settings, None)?;
    let layout = Layout::get(window)?;
    if let Some(position) = layout.restore(prefs) {
        window.set_position(position)?;
    }
    let state = window.state::<PetState>();
    *lock(&state.native) = NativeState {
        layout: Some(layout),
        applied: Some(prefs.settings.clone()),
        ..Default::default()
    };
    #[cfg(windows)]
    win::configure(window)?;
    #[cfg(not(windows))]
    window.show()?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn event(app: &AppHandle, event: &WindowEvent) {
    if matches!(
        event,
        WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. }
    ) {
        let state = app.state::<PetState>();
        lock(&state.native).moved_at = Some(Instant::now());
        state.native_wake.notify_one();
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn run(app: AppHandle, session: u64) {
    let state = app.state::<PetState>();
    let mut next_check = Instant::now() + DESKTOP_CHECK;
    while state.session_is_open(session) {
        let move_at = lock(&state.native).moved_at.map(|at| at + SETTLE);
        let deadline = move_at.map_or(next_check, |at| at.min(next_check));
        let tick_app = app.clone();
        tokio::select! {
            _ = state.native_wake.notified() => {},
            _ = tokio::time::sleep_until(deadline.into()) => {
                let check_displays = Instant::now() >= next_check;
                if check_displays {
                    next_check = Instant::now() + DESKTOP_CHECK;
                }
                let (done, wait) = tokio::sync::oneshot::channel();
                if app.run_on_main_thread(move || {
                    tick(&tick_app, session, check_displays);
                    let _ = done.send(());
                }).is_err() {
                    return;
                }
                let _ = wait.await;
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn reconcile(
    window: &WebviewWindow,
    settings: &Settings,
    reset: bool,
) -> tauri::Result<()> {
    let state = window.state::<PetState>();
    let previous = lock(&state.native).applied.clone();
    apply_settings(window, settings, previous.as_ref())?;
    let mut native = lock(&state.native);
    native.applied = Some(settings.clone());
    native.reset_position |= reset;
    if reset || previous.is_some_and(|old| old.size != settings.size) {
        native.moved_at = Some(
            Instant::now()
                .checked_sub(SETTLE)
                .unwrap_or_else(Instant::now),
        );
        state.native_wake.notify_one();
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn tick(app: &AppHandle, session: u64, check: bool) {
    let state = app.state::<PetState>();
    if !state.session_is_open(session) {
        return;
    }
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    #[cfg(windows)]
    if check {
        let _ = win::check_fullscreen(&window);
    }

    let mut native = lock(&state.native);
    let settled = native.moved_at.is_some_and(|at| at.elapsed() >= SETTLE);
    if !check && !settled {
        return;
    }
    let Ok(layout) = Layout::get(&window) else {
        if settled {
            native.moved_at = None;
        }
        return;
    };
    let topology_changed = native.layout.as_ref() != Some(&layout);
    native.layout = Some(layout.clone());
    // Don't tug the window back mid-drag, even if a display was disconnected.
    if !settled && (native.moved_at.is_some() || !topology_changed) {
        if topology_changed {
            native.reset_position = true;
        }
        return;
    }
    let reset = std::mem::take(&mut native.reset_position);
    native.moved_at = None;
    drop(native);
    let prefs = state.prefs();
    if reset || topology_changed {
        if let Some(pos) = layout.restore(&prefs) {
            let _ = window.set_position(pos);
        }
    } else if let (Ok(point), Ok(size)) = (window.outer_position(), window.outer_size())
        && let Some((target, saved)) = layout.settle(
            point,
            (size.width, size.height),
            prefs.settings.size.dimensions(),
        )
    {
        if target != point {
            let _ = window.set_position(target);
        }
        state.save_position(saved);
    }
}

#[cfg(windows)]
pub(super) use win::popup_without_pet_activation;

#[cfg(windows)]
mod win {
    use std::ptr::null_mut;
    use tauri::WebviewWindow;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
        DwmSetWindowAttribute,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MONITOR_DEFAULTTONULL, MONITORINFO, MonitorFromWindow,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GWL_STYLE, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
        IsWindowVisible, IsZoomed, SW_HIDE, SW_SHOWNOACTIVATE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        WS_CAPTION, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    /// Track a normal Win32 menu against a disposable hidden tool window.
    /// Muda's popup unconditionally foregrounds its owner; the pet HWND must
    /// never be that owner. TPM_RETURNCMD routes the choice to the same Rust
    /// handler as the tray and does not send WM_COMMAND to another window.
    /// `open_ours` runs for 「打开看板」/「宠物设置…」 while the helper window
    /// still holds the foreground, so the dashboard may take focus.
    pub(in crate::pet) fn popup_without_pet_activation(
        items: &[crate::pet::PetMenuItem],
        open_ours: impl FnOnce(&str),
    ) -> Option<String> {
        use crate::pet::PetMenuItem;
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::*;

        fn wide(s: &str) -> Vec<u16> {
            // Win32 treats a single ampersand as a menu mnemonic.
            s.replace('&', "&&").encode_utf16().chain(Some(0)).collect()
        }

        fn build(items: &[PetMenuItem], ids: &mut Vec<String>) -> Option<HMENU> {
            // SAFETY: menus are created and owned entirely on this UI thread.
            // AppendMenuW copies strings; an attached submenu is freed by its
            // parent. Explicitly free unattached menus on any failure.
            unsafe {
                let menu = CreatePopupMenu();
                if menu.is_null() {
                    return None;
                }
                for item in items {
                    let inserted = match item {
                        PetMenuItem::Separator => {
                            AppendMenuW(menu, MF_SEPARATOR, 0, std::ptr::null())
                        }
                        PetMenuItem::Item {
                            id,
                            title,
                            enabled,
                            checked,
                        } => {
                            ids.push(id.clone());
                            let flags = MF_STRING
                                | if *enabled { 0 } else { MF_GRAYED }
                                | if *checked == Some(true) {
                                    MF_CHECKED
                                } else {
                                    0
                                };
                            AppendMenuW(menu, flags, ids.len(), wide(title).as_ptr())
                        }
                        PetMenuItem::Submenu { title, items } => {
                            if let Some(sub) = build(items, ids) {
                                let flags = MF_POPUP | if items.is_empty() { MF_GRAYED } else { 0 };
                                let result =
                                    AppendMenuW(menu, flags, sub as usize, wide(title).as_ptr());
                                if result == 0 {
                                    DestroyMenu(sub);
                                }
                                result
                            } else {
                                0
                            }
                        }
                    };
                    if inserted == 0 {
                        DestroyMenu(menu);
                        return None;
                    }
                }
                Some(menu)
            }
        }

        // TrackPopupMenuEx runs a nested message loop in which another
        // `pet_context_menu` (run_on_main_thread) can arrive; never nest menus.
        static MENU_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        struct Open;
        impl Drop for Open {
            fn drop(&mut self) {
                MENU_OPEN.store(false, std::sync::atomic::Ordering::Release);
            }
        }
        if MENU_OPEN.swap(true, std::sync::atomic::Ordering::AcqRel) {
            return None;
        }
        let _open = Open;

        // Free the menu and helper window on every path, unwinding included.
        struct MenuHandle(HMENU);
        impl Drop for MenuHandle {
            fn drop(&mut self) {
                // SAFETY: created by this function and not attached elsewhere.
                unsafe { DestroyMenu(self.0) };
            }
        }
        struct Helper(HWND);
        impl Drop for Helper {
            fn drop(&mut self) {
                // SAFETY: created by this function on this thread.
                unsafe { DestroyWindow(self.0) };
            }
        }

        let mut ids = Vec::new();
        let menu = MenuHandle(build(items, &mut ids)?);
        // SAFETY: both handles are owned until the synchronous menu loop exits;
        // the helper uses a system window class, is never shown, and is created
        // without any owner/parent. Only restore focus if it actually took it.
        unsafe {
            let before = GetForegroundWindow();
            // Remember whose window it was; a recycled handle must not get focus.
            let before_thread = if before.is_null() {
                0
            } else {
                GetWindowThreadProcessId(before, std::ptr::null_mut())
            };
            let owner = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                wide("STATIC").as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                std::ptr::null(),
            );
            let mut point = POINT::default();
            let mut chosen = None;
            if !owner.is_null() {
                let helper = Helper(owner);
                if GetCursorPos(&mut point) != 0 {
                    // Best effort: if Windows refuses, the menu still works but may
                    // not close on an outside click; the choices below still apply.
                    SetForegroundWindow(owner);
                    let selected = TrackPopupMenuEx(
                        menu.0,
                        TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                        point.x,
                        point.y,
                        owner,
                        std::ptr::null(),
                    );
                    // KB135788: let the menu loop finish before the owner goes.
                    PostMessageW(owner, WM_NULL, 0, 0);
                    chosen = (selected > 0)
                        .then(|| ids.get(selected as usize - 1).cloned())
                        .flatten();
                    // Opening the dashboard needs our foreground rights: do it
                    // before the helper goes. Otherwise hand focus back.
                    match chosen.as_deref() {
                        Some(id @ ("pet-dashboard" | "pet-settings")) => open_ours(id),
                        _ => {
                            if GetForegroundWindow() == owner
                                && !before.is_null()
                                && IsWindow(before) != 0
                                && GetWindowThreadProcessId(before, std::ptr::null_mut())
                                    == before_thread
                            {
                                SetForegroundWindow(before);
                            }
                        }
                    }
                }
                drop(helper);
            }
            drop(menu);
            chosen
        }
    }

    pub(super) fn configure(window: &WebviewWindow) -> tauri::Result<()> {
        let hwnd = window.hwnd()?.0 as HWND;
        // SAFETY: this runs on the window's UI thread while its HWND is alive.
        // DWM attributes are optional on older Windows; unsupported is harmless.
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(
                hwnd,
                GWL_EXSTYLE,
                (style & !(WS_EX_APPWINDOW as isize))
                    | (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) as isize,
            );
            SetWindowPos(
                hwnd,
                null_mut(),
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
            );
            let corners = DWMWCP_DONOTROUND;
            let no_border: u32 = 0xfffffffe; // DWMWA_COLOR_NONE
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                (&corners as *const i32).cast(),
                size_of::<i32>() as u32,
            );
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR as u32,
                (&no_border as *const u32).cast(),
                size_of::<u32>() as u32,
            );
        }
        check_fullscreen(window)
    }

    pub(super) fn check_fullscreen(window: &WebviewWindow) -> tauri::Result<()> {
        let hwnd = window.hwnd()?.0 as HWND;
        // SAFETY: User32 owns the handles; all output buffers live through the
        // calls. A foreground window that disappears is treated as not fullscreen.
        unsafe {
            let foreground = GetForegroundWindow();
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
            let mut screen = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            let mut rect = RECT::default();
            let covered = foreground != null_mut()
                && foreground != hwnd
                && IsIconic(foreground) == 0
                && (IsZoomed(foreground) == 0
                    || GetWindowLongPtrW(foreground, GWL_STYLE) & WS_CAPTION as isize
                        != WS_CAPTION as isize)
                && !monitor.is_null()
                && GetMonitorInfoW(monitor, &mut screen) != 0
                && GetWindowRect(foreground, &mut rect) != 0
                && rect.left <= screen.rcMonitor.left
                && rect.top <= screen.rcMonitor.top
                && rect.right >= screen.rcMonitor.right
                && rect.bottom >= screen.rcMonitor.bottom;
            if covered == (IsWindowVisible(hwnd) != 0) {
                ShowWindow(hwnd, if covered { SW_HIDE } else { SW_SHOWNOACTIVATE });
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod navigation_tests {
    use super::{allowed_pet_url, bundled_origin};
    use url::Url;

    #[test]
    fn pet_window_accepts_only_configured_origins_and_exact_path() {
        let urls = [
            "tauri://localhost/pet.html",
            "http://tauri.localhost/pet.html",
            "https://tauri.localhost/pet.html",
        ];
        let dev = Url::parse("http://127.0.0.1:5511/some/base/").unwrap();
        for (i, (windows, https)) in [(false, false), (true, false), (true, true)]
            .into_iter()
            .enumerate()
        {
            let bundled = bundled_origin(windows, https);
            let ok = |raw: &str, origin| allowed_pet_url(&Url::parse(raw).unwrap(), origin);
            for (j, candidate) in urls.iter().enumerate() {
                assert_eq!(ok(candidate, &bundled), i == j);
                assert!(!ok(candidate, &dev));
            }
            assert!(ok("http://127.0.0.1:5511/pet.html", &dev));
            assert!(!ok("http://127.0.0.1:5511/pet.html", &bundled));
            for bad in [
                "tauri://localhost/index.html",
                "tauri://localhost:9/pet.html",
                "http://tauri.localhost:9/pet.html",
                "https://tauri.localhost:9/pet.html",
                "http://127.0.0.1:1420/pet.html",
                "http://127.0.0.1:5511/index.html",
                "http://user@127.0.0.1:5511/pet.html",
                "file:///pet.html",
                "https://evil.example/pet.html",
                "tauri://evil/pet.html",
            ] {
                assert!(!ok(bad, &bundled), "{bad}");
                assert!(!ok(bad, &dev), "{bad}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pet::model::Size;

    #[test]
    fn restores_and_clamps_across_monitors_dpi_and_disconnect() {
        let primary = Display {
            key: "primary".into(),
            x: 0,
            y: 25,
            width: 1200,
            height: 900,
            scale: 1.0,
        };
        let left = Display {
            key: "left".into(),
            x: -1800,
            y: -200,
            width: 1800,
            height: 1200,
            scale: 2.0,
        };
        let layout = Layout {
            primary: Some(1),
            displays: vec![left.clone(), primary.clone()],
        };
        let mut prefs = Prefs::default();
        assert_eq!(
            layout.restore(&prefs),
            Some(PhysicalPosition::new(1032, 725))
        );
        let previous = Position {
            monitor: "left".into(),
            x: 60.0,
            y: 9999.0,
            scale: 1.0,
        };
        prefs.positions.insert("left".into(), previous);
        prefs.last_monitor = Some("left".into());
        prefs.settings.size = Size::Large;
        assert_eq!(
            layout.restore(&prefs),
            Some(PhysicalPosition::new(-1680, 580))
        );
        let unplugged = Layout {
            primary: Some(0),
            displays: vec![primary],
        };
        assert_eq!(
            unplugged.restore(&prefs),
            Some(PhysicalPosition::new(998, 683))
        );
        let (point, saved) = layout
            .settle(
                PhysicalPosition::new(-1900, -500),
                (340, 420),
                (170.0, 210.0),
            )
            .unwrap();
        assert_eq!(point, PhysicalPosition::new(-1800, -200));
        assert_eq!(saved.monitor, "left");
    }
}
