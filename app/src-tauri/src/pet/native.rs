//! Placement and platform-specific behavior of the non-activating shell.
use super::model::{Position, Prefs};
#[cfg(not(target_os = "macos"))]
use super::{
    LABEL, PetState,
    card::{self, CardState, Pointer},
    lock,
    model::Settings,
};
#[cfg(not(target_os = "macos"))]
use std::collections::BTreeMap;
#[cfg(any(not(target_os = "macos"), test))]
use std::time::{Duration, Instant};
use tauri::PhysicalPosition;
#[cfg(not(target_os = "macos"))]
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

/// Compare scheme/host/port explicitly: `url::Origin` treats `tauri:` as
/// opaque. Userinfo is never part of a URL emitted by the local renderer.
fn allowed_pet_url(url: &url::Url, origin: &url::Url, label: &str) -> bool {
    let path_ok = if label == super::LABEL {
        url.path() == "/pet.html"
    } else if label == "pet-card" {
        url.path() == "/pet-card.html"
    } else {
        false
    };
    path_ok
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

#[cfg(any(not(target_os = "macos"), test))]
const CARD_REBUILD_COOLDOWN: Duration = Duration::from_secs(10);

/// Pure state machine for the `pet-card` WebView lifecycle so destroy/re-enable
/// races and unexpected window destruction recover without rebuild loops.
#[cfg(any(not(target_os = "macos"), test))]
#[derive(Default)]
struct CardHostGate {
    destroying: bool,
    wanted_after_destroy: bool,
    create_failed: bool,
    last_auto_rebuild: Option<Instant>,
}

#[cfg(any(not(target_os = "macos"), test))]
impl CardHostGate {
    fn on_destroy_requested(&mut self) {
        self.destroying = true;
        self.wanted_after_destroy = false;
        self.create_failed = false;
    }

    fn on_sync_needed_while_present(&mut self) {
        if self.destroying {
            self.wanted_after_destroy = true;
        }
    }

    fn on_created(&mut self) {
        self.destroying = false;
        self.wanted_after_destroy = false;
        self.create_failed = false;
    }

    #[cfg(any(windows, test))]
    fn on_create_failed(&mut self) {
        self.destroying = true;
        self.wanted_after_destroy = false;
        self.create_failed = true;
    }

    /// Returns `true` when `card_destroyed` should schedule a rebuild via
    /// `reconcile` (outside any lock).
    fn on_destroyed(&mut self, still_needed: bool, now: Instant) -> bool {
        let was_destroying = std::mem::replace(&mut self.destroying, false);
        let wanted = std::mem::take(&mut self.wanted_after_destroy);
        let failed = std::mem::take(&mut self.create_failed);
        if failed || !still_needed {
            return false;
        }
        if wanted || was_destroying {
            return true;
        }
        // Unexpected external destruction: allow one recovery per cooldown
        // window so a crashing WebView cannot spin in an infinite loop.
        if self
            .last_auto_rebuild
            .is_some_and(|at| now.saturating_duration_since(at) < CARD_REBUILD_COOLDOWN)
        {
            return false;
        }
        self.last_auto_rebuild = Some(now);
        true
    }
}

#[cfg(not(target_os = "macos"))]
#[derive(Default)]
pub(super) struct NativeState {
    layout: Option<Layout>,
    applied: Option<Settings>,
    pub(super) moved_at: Option<Instant>,
    pub(super) reset_position: bool,
    card: CardState,
    card_visible: bool,
    card_height: f64,
    card_gate: CardHostGate,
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
    let origin = local_origin(app);
    let https = origin.scheme() == "https";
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
        .on_navigation(move |url| allowed_pet_url(url, &origin, LABEL))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    let window = builder.build()?;
    if let Err(error) = prepare(&window, prefs) {
        let _ = window.close();
        return Err(error);
    }
    Ok(window)
}

fn card_enabled(settings: &super::model::Settings) -> bool {
    settings.enabled && (settings.t3_live_enabled || settings.has_hooks())
}

#[cfg(not(target_os = "macos"))]
fn local_origin(app: &AppHandle) -> url::Url {
    let config = app.config();
    let https = config
        .app
        .windows
        .iter()
        .find(|entry| entry.label == LABEL)
        .is_some_and(|entry| entry.use_https_scheme);
    let dev = cfg!(debug_assertions) && tauri::is_dev();
    config
        .build
        .dev_url
        .clone()
        .filter(|_| dev)
        .unwrap_or_else(|| bundled_origin(cfg!(windows), https))
}

#[cfg(not(target_os = "macos"))]
fn position_card(app: &AppHandle, window: &WebviewWindow, height: f64) -> Option<card::Placement> {
    let pet = app.get_webview_window(LABEL)?;
    let pos = pet.outer_position().ok()?;
    let size = pet.outer_size().ok()?;
    let monitor = pet.current_monitor().ok()??;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let w = (268. * scale).round().min(f64::from(area.size.width));
    let h = (height * scale).round().min(f64::from(area.size.height));
    let (x, y, above) = card::origin_with_side(
        [
            f64::from(pos.x) - f64::from(area.position.x),
            f64::from(pos.y) - f64::from(area.position.y),
            f64::from(size.width),
            f64::from(size.height),
        ],
        [f64::from(area.size.width), f64::from(area.size.height)],
        [w, h],
        (6. * scale).round(),
    );
    let target = PhysicalPosition::new(
        area.position.x + x.round() as i32,
        area.position.y + y.round() as i32,
    );
    if window.outer_position().ok() != Some(target) {
        window.set_position(target).ok()?;
    }
    let desired = tauri::PhysicalSize::new(w as u32, h as u32);
    if window.outer_size().ok() != Some(desired) {
        window.set_size(desired).ok()?;
    }
    Some(card::Placement {
        above,
        x: target.x,
        y: target.y,
        width: desired.width as i32,
        height: desired.height as i32,
    })
}

#[cfg(not(target_os = "macos"))]
fn create_card(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let origin = local_origin(app);
    let card = WebviewWindowBuilder::new(app, "pet-card", WebviewUrl::App("/pet-card.html".into()))
        .title(crate::i18n::current().pet_title())
        .inner_size(268., 360.)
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
        .incognito(true)
        .use_https_scheme(origin.scheme() == "https")
        .on_navigation(move |url| allowed_pet_url(url, &origin, "pet-card"))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    #[cfg(windows)]
    if let Err(e) = win::configure(&card) {
        lock(&app.state::<PetState>().native)
            .card_gate
            .on_create_failed();
        let _ = card.destroy();
        return Err(e);
    }
    lock(&app.state::<PetState>().native).card_gate.on_created();
    Ok(card)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn sync_card(app: &AppHandle, settings: &Settings) {
    if !card_enabled(settings) || app.get_webview_window(LABEL).is_none() {
        destroy_card(app);
    } else if app.get_webview_window("pet-card").is_none() {
        if create_card(app).is_ok() {
            let snapshot =
                lock(&app.state::<PetState>().data).snapshot(Instant::now(), chrono::Utc::now());
            update_card(app, &snapshot);
        }
    } else {
        lock(&app.state::<PetState>().native)
            .card_gate
            .on_sync_needed_while_present();
        if settings.click_through {
            pointer(app, Pointer::Close);
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn destroy_card(app: &AppHandle) {
    let card = app.get_webview_window("pet-card");
    if let Some(state) = app.try_state::<PetState>() {
        let mut native = lock(&state.native);
        native.card = CardState::default();
        native.card_visible = false;
        native.card_height = 0.;
        if card.is_some() {
            native.card_gate.on_destroy_requested();
        }
    }
    if let Some(card) = card {
        let _ = card.destroy();
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn card_destroyed(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<PetState>() else {
        return false;
    };
    let pet_present = app.get_webview_window(LABEL).is_some();
    let still_needed = pet_present && {
        let data = lock(&state.data);
        data.open && !data.suspended && card_enabled(&data.prefs.settings)
    };
    let mut native = lock(&state.native);
    native.card = CardState::default();
    native.card_visible = false;
    native.card_height = 0.;
    native.card_gate.on_destroyed(still_needed, Instant::now())
}

#[cfg(not(target_os = "macos"))]
pub(super) fn publish_snapshot(
    app: &AppHandle,
    lifetime: u64,
    snapshot: &super::model::PetSnapshot,
) {
    let handle = app.clone();
    let snapshot = snapshot.clone();
    let _ = app.run_on_main_thread(move || {
        if handle.state::<PetState>().session_is_open(lifetime) {
            update_card(&handle, &snapshot);
            let _ = handle.emit_to(LABEL, super::SNAPSHOT, &snapshot);
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub(super) struct CardActionGuard<'a> {
    native: &'a std::sync::Mutex<NativeState>,
}

#[cfg(not(target_os = "macos"))]
impl Drop for CardActionGuard<'_> {
    fn drop(&mut self) {
        let mut native = lock(self.native);
        let visible = native.card_visible;
        native.card.end_action(Instant::now(), visible);
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn begin_card_action<'a>(
    state: &'a PetState,
    allow_check: Option<(&str, &str)>,
) -> Option<CardActionGuard<'a>> {
    let mut native = lock(&state.native);
    let visible = native.card_visible;
    if !native
        .card
        .try_begin_action(allow_check, visible, Instant::now())
    {
        return None;
    }
    Some(CardActionGuard {
        native: &state.native,
    })
}

#[cfg(not(target_os = "macos"))]
fn update_card(app: &AppHandle, snapshot: &super::model::PetSnapshot) {
    if app.get_webview_window("pet-card").is_none() {
        return;
    }
    let state = app.state::<PetState>();
    let interactive = !snapshot.click_through && !lock(&state.data).screen_suspended;
    {
        let mut native = lock(&state.native);
        native
            .card
            .sync(&snapshot.live_tasks, snapshot.live_counts, interactive);
        #[cfg(windows)]
        if !native.card_visible && win::left_down() {
            native.card.close();
        }
        let rows = snapshot.live_tasks.iter().take(card::ROWS);
        let height = rows
            .map(|t| if t.approval.is_some() { 120. } else { 62. })
            .sum::<f64>();
        native.card_height = 100.
            + height
            + if usize::from(snapshot.live_counts.total) > card::ROWS {
                26.
            } else {
                0.
            };
    }
    let _ = app.emit_to("pet-card", super::SNAPSHOT, snapshot);
    present_card(app, true);
}

#[cfg(not(target_os = "macos"))]
fn apply_pointer(app: &AppHandle, event: Pointer) -> bool {
    #[cfg(windows)]
    if event == Pointer::PetEnter && win::left_down() {
        return false;
    }
    let state = app.state::<PetState>();
    {
        let mut native = lock(&state.native);
        if event == Pointer::PetEnter && !native.applied.as_ref().is_some_and(|s| s.hover_card) {
            return false;
        }
        native.card.pointer(event, Instant::now());
    }
    state.native_wake.notify_one();
    true
}

#[cfg(not(target_os = "macos"))]
pub(super) fn pointer(app: &AppHandle, event: Pointer) {
    if apply_pointer(app, event) {
        present_card(app, false);
    }
}

/// Updates card state immediately (preserving enter/leave arrival order) and
/// hops onto the async runtime before calling `run_on_main_thread`. Calling
/// `run_on_main_thread` directly from the main thread executes inline inside
/// `tauri-runtime-wry`'s `send_user_message`, which would still re-enter Win32/
/// WebView APIs from synchronous WebView2 IPC callbacks. Spawning first ensures
/// `present_card` posts back to the main event loop after the callback unwinds
/// and re-reads fresh state.
#[cfg(not(target_os = "macos"))]
pub(super) fn pointer_async(app: &AppHandle, event: Pointer) {
    if apply_pointer(app, event) {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let main_handle = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                present_card(&main_handle, false);
            });
        });
    }
}

#[cfg(not(target_os = "macos"))]
fn present_card(app: &AppHandle, reposition: bool) {
    let state = app.state::<PetState>();
    let (open, shown, height) = {
        let mut native = lock(&state.native);
        native.card.advance(Instant::now());
        (native.card.open, native.card_visible, native.card_height)
    };
    if !open && !shown {
        return;
    }
    let Some(card) = app.get_webview_window("pet-card") else {
        return;
    };
    let blocked = {
        let data = lock(&state.data);
        data.suspended
            || data.screen_suspended
            || data.prefs.settings.click_through
            || !card_enabled(&data.prefs.settings)
    };
    let mut placement = None;
    let visible = open
        && !blocked
        && !occluded(app)
        && !super::notify::system_suspended()
        && ((!reposition && shown) || {
            placement = position_card(app, &card, height);
            placement.is_some()
        });
    if !visible {
        lock(&state.native).card.close();
    } else if let Some(placement) = placement {
        let mut native = lock(&state.native);
        if native.card.set_placement(placement) {
            native.card.advance(Instant::now());
        }
    }
    if visible == shown {
        return;
    }
    #[cfg(windows)]
    let ok = win::show(&card, visible).is_ok();
    #[cfg(not(windows))]
    let ok = if visible { card.show() } else { card.hide() }.is_ok();
    if ok {
        lock(&state.native).card_visible = visible;
    } else if visible {
        lock(&state.native).card.close();
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn occluded(app: &AppHandle) -> bool {
    let Some(pet) = app.get_webview_window(LABEL) else {
        return true;
    };
    #[cfg(windows)]
    {
        win::is_covered(&pet).unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        !pet.is_visible().unwrap_or(false)
    }
}

#[cfg(not(target_os = "macos"))]
fn prepare(window: &WebviewWindow, prefs: &Prefs) -> tauri::Result<()> {
    apply_settings(window, &prefs.settings, None)?;
    let layout = Layout::get(window)?;
    if let Some(position) = layout.restore(prefs) {
        window.set_position(position)?;
    }
    let state = window.state::<PetState>();
    let mut native = lock(&state.native);
    let card_gate = std::mem::take(&mut native.card_gate);
    *native = NativeState {
        layout: Some(layout),
        applied: Some(prefs.settings.clone()),
        card_gate,
        ..Default::default()
    };
    drop(native);
    #[cfg(windows)]
    {
        win::configure(window)?;
        win::watch_session(window)?;
        win::check_fullscreen(window)?;
    }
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
        pointer(app, Pointer::Close);
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) async fn run(app: AppHandle, session: u64) {
    let state = app.state::<PetState>();
    let mut next_check = Instant::now() + DESKTOP_CHECK;
    while state.session_is_open(session) {
        let deadline = {
            let native = lock(&state.native);
            let settle = native.moved_at.map(|at| at + SETTLE);
            [settle, native.card.deadline()]
                .into_iter()
                .flatten()
                .fold(next_check, Instant::min)
        };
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

    present_card(app, check);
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
        Ok(())
    }

    pub(super) fn show(window: &WebviewWindow, visible: bool) -> tauri::Result<()> {
        let hwnd = window.hwnd()?.0 as HWND;
        // SAFETY: use the card handle only on the window thread. Never call
        // check_fullscreen on it: that would unhide an otherwise idle card.
        unsafe {
            ShowWindow(hwnd, if visible { SW_SHOWNOACTIVATE } else { SW_HIDE });
        }
        Ok(())
    }

    pub(super) fn left_down() -> bool {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        // SAFETY: the high bit reports the current physical button state.
        unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON)) < 0 }
    }

    pub(super) fn is_covered(window: &WebviewWindow) -> tauri::Result<bool> {
        let hwnd = window.hwnd()?.0 as HWND;
        // SAFETY: read only, live handle obtained from the pet window.
        Ok(unsafe { IsWindowVisible(hwnd) == 0 } || covered(hwnd))
    }

    pub(super) fn check_fullscreen(window: &WebviewWindow) -> tauri::Result<()> {
        let hwnd = window.hwnd()?.0 as HWND;
        let covered = covered(hwnd);
        // SAFETY: only update the pet (not the companion) on state changes.
        if covered == unsafe { IsWindowVisible(hwnd) != 0 } {
            show(window, !covered)?;
        }
        Ok(())
    }

    fn covered(hwnd: HWND) -> bool {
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
            !foreground.is_null()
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
                && rect.bottom >= screen.rcMonitor.bottom
        }
    }

    // The pet owns exactly one window subclass. Its context lives between
    // successful registration and WM_NCDESTROY, including while hidden.
    struct Session {
        app: tauri::AppHandle,
        power: windows_sys::Win32::System::Power::HPOWERNOTIFY,
        flags: u8,
    }

    pub(super) fn watch_session(pet: &WebviewWindow) -> tauri::Result<()> {
        use tauri::Manager;
        use windows_sys::Win32::System::{
            Power::RegisterPowerSettingNotification,
            RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification},
            SystemServices::GUID_SESSION_DISPLAY_STATUS,
        };
        use windows_sys::Win32::UI::{
            Shell::SetWindowSubclass, WindowsAndMessaging::DEVICE_NOTIFY_WINDOW_HANDLE,
        };
        let hwnd = pet.hwnd()?.0 as HWND;
        let ctx = Box::into_raw(Box::new(Session {
            app: pet.app_handle().clone(),
            power: 0,
            flags: 0,
        }));
        // SAFETY: UI thread only; registration failure retains ownership here.
        unsafe {
            if SetWindowSubclass(hwnd, Some(session_message), 1, ctx as usize) == 0 {
                drop(Box::from_raw(ctx));
                return Err(std::io::Error::last_os_error().into());
            }
            WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
            (*ctx).power = RegisterPowerSettingNotification(
                hwnd,
                &GUID_SESSION_DISPLAY_STATUS,
                DEVICE_NOTIFY_WINDOW_HANDLE,
            );
        }
        Ok(())
    }

    unsafe extern "system" fn session_message(
        hwnd: HWND,
        msg: u32,
        w: usize,
        l: isize,
        id: usize,
        ptr: usize,
    ) -> isize {
        use windows_sys::Win32::System::{
            Power::{POWERBROADCAST_SETTING, UnregisterPowerSettingNotification},
            RemoteDesktop::WTSUnRegisterSessionNotification,
            SystemServices::GUID_SESSION_DISPLAY_STATUS,
        };
        use windows_sys::Win32::UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass},
            WindowsAndMessaging::*,
        };
        // SAFETY: User32 calls this synchronously on the owning UI thread.
        // No reference to the context is held across another window call.
        unsafe {
            let ctx = ptr as *mut Session;
            if msg == WM_NCDESTROY {
                RemoveWindowSubclass(hwnd, Some(session_message), id);
                let session = Box::from_raw(ctx);
                if session.power != 0 {
                    UnregisterPowerSettingNotification(session.power);
                }
                WTSUnRegisterSessionNotification(hwnd);
            } else {
                let change = match (msg, w as u32) {
                    (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) => Some((1, true)),
                    (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK) => Some((1, false)),
                    (WM_POWERBROADCAST, PBT_APMSUSPEND) => Some((2, true)),
                    (WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND) => {
                        Some((2, false))
                    }
                    (WM_POWERBROADCAST, PBT_POWERSETTINGCHANGE) if l != 0 => {
                        let setting = &*(l as *const POWERBROADCAST_SETTING);
                        let g = setting.PowerSetting;
                        let id = GUID_SESSION_DISPLAY_STATUS;
                        if (g.data1, g.data2, g.data3, g.data4)
                            == (id.data1, id.data2, id.data3, id.data4)
                            && setting.DataLength == 4
                        {
                            Some((4, setting.Data[0] == 0))
                        } else {
                            None
                        }
                    }
                    _ => None,
                };
                if let Some((flag, off)) = change {
                    if off {
                        (*ctx).flags |= flag;
                    } else {
                        (*ctx).flags &= !flag;
                    }
                    let app = (*ctx).app.clone();
                    let suspended = (*ctx).flags != 0;
                    super::super::screen_suspended(&app, suspended);
                    if suspended {
                        super::pointer_async(&app, super::Pointer::Close);
                    }
                }
            }
            DefSubclassProc(hwnd, msg, w, l)
        }
    }
}

#[cfg(test)]
mod navigation_tests {
    use super::{allowed_pet_url, bundled_origin};
    use crate::pet::LABEL;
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
            let ok = |raw: &str, origin| allowed_pet_url(&Url::parse(raw).unwrap(), origin, LABEL);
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
            let card =
                |raw: &str, origin| allowed_pet_url(&Url::parse(raw).unwrap(), origin, "pet-card");
            assert!(card("http://127.0.0.1:5511/pet-card.html", &dev));
            assert!(!card("http://127.0.0.1:5511/pet.html", &dev));
            assert!(!ok("http://127.0.0.1:5511/pet-card.html", &dev));
            assert!(!card("http://user@127.0.0.1:5511/pet-card.html", &dev));
            assert!(!card("https://evil.example/pet-card.html", &dev));
            let local = bundled.join("/pet-card.html").unwrap();
            assert!(card(local.as_str(), &bundled));
            assert!(!ok(local.as_str(), &bundled));
            assert!(!allowed_pet_url(&local, &bundled, "main"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pet::model::Size;

    #[test]
    fn card_host_requires_both_pet_and_a_live_channel() {
        let mut prefs = Prefs::default();
        prefs.settings.enabled = true;
        assert!(!card_enabled(&prefs.settings));
        for channel in 0..4 {
            let mut settings = prefs.settings.clone();
            match channel {
                0 => settings.t3_live_enabled = true,
                1 => settings.hook_claude_enabled = true,
                2 => settings.hook_codex_enabled = true,
                _ => settings.hook_qoder_enabled = true,
            }
            assert!(card_enabled(&settings));
            settings.enabled = false;
            assert!(!card_enabled(&settings));
        }
    }

    #[test]
    fn card_host_gate_rebuilds_after_destroy_race_without_looping() {
        let mut gate = CardHostGate::default();
        let now = Instant::now();
        let secs = |s| now + Duration::from_secs(s);

        // 1. Intentional destroy while disabled stays destroyed.
        gate.on_destroy_requested();
        assert!(!gate.on_destroyed(false, now));

        // 2. Rapid disable -> re-enable before WindowEvent::Destroyed arrives:
        //    sync_card sees the dying window still registered, then card_destroyed rebuilds.
        gate.on_destroy_requested();
        gate.on_sync_needed_while_present();
        assert!(gate.on_destroyed(true, secs(1)));
        gate.on_created();

        // 3. Rapid disable -> re-enable where WindowEvent::Destroyed beats reconcile:
        //    still_needed is already true in PetState, so card_destroyed still rebuilds.
        gate.on_destroy_requested();
        assert!(gate.on_destroyed(true, secs(2)));
        gate.on_created();

        // 4. Failed create/configure tears down the half-built window without looping.
        gate.on_create_failed();
        assert!(!gate.on_destroyed(true, secs(3)));

        // 5. Unexpected external destruction rebuilds once, then rate-limits repeats
        //    inside the cooldown window to avoid infinite crash loops.
        assert!(gate.on_destroyed(true, secs(4)));
        gate.on_created();
        assert!(!gate.on_destroyed(true, secs(5)));
        assert!(!gate.on_destroyed(true, secs(13)));
        assert!(gate.on_destroyed(true, secs(14)));
    }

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
