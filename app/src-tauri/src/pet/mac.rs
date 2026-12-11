//! AppKit-only pet panel. AppKit objects live exclusively on the UI thread;
//! the existing reporter crosses that boundary with a plain PetSnapshot.
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSApplicationDidChangeScreenParametersNotification, NSBackingStoreType, NSColor, NSEvent,
    NSFloatingWindowLevel, NSGraphicsContext, NSMenu, NSMenuItem, NSPanel, NSScreen,
    NSTrackingArea, NSTrackingAreaOptions, NSView, NSWindowCollectionBehavior,
    NSWindowDidChangeOcclusionStateNotification, NSWindowOcclusionState, NSWindowStyleMask,
    NSWorkspace, NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
    NSWorkspaceDidWakeNotification, NSWorkspaceScreensDidSleepNotification,
    NSWorkspaceScreensDidWakeNotification, NSWorkspaceSessionDidBecomeActiveNotification,
    NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceWillSleepNotification,
};
use objc2_core_graphics::CGDisplayModelNumber;
use objc2_foundation::{
    NSArray, NSDistributedNotificationCenter, NSNotification, NSNotificationCenter, NSNumber,
    NSObjectProtocol, NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSString, NSTimer,
    ns_string,
};
use tauri::{AppHandle, Manager};

use super::model::{PetSnapshot, Position, Prefs, Settings, State};
use super::render::{self, Frame, Motion, Popover, Scene, Sprite, rect};
use super::{PetMenuItem, PetState};

const HOVER: Duration = Duration::from_millis(300);
const BLINK: Duration = Duration::from_millis(500);
const SETTLE: Duration = Duration::from_millis(500);
const SCREEN: u8 = 1;
const SLEEP: u8 = 2;
const SESSION: u8 = 4;
const LOCK: u8 = 8;

thread_local! {
    static PANEL: RefCell<Option<(Retained<PetPanel>, Retained<PetView>)>> = const { RefCell::new(None) };
}

define_class!(
    // SAFETY: no additional layout; AppKit accesses the subclass on the main thread.
    #[unsafe(super(NSPanel, objc2_app_kit::NSWindow, objc2_app_kit::NSResponder))]
    #[thread_kind = MainThreadOnly]
    struct PetPanel;

    impl PetPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool { false }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool { false }
    }
);

enum Bubble {
    Tap(usize),
    Celebration(super::model::OneShot),
    Activity(super::life::Activity),
}

impl Bubble {
    fn text(&self, snapshot: &PetSnapshot) -> String {
        match self {
            Self::Tap(index) => render::tap_sentence(snapshot, *index),
            Self::Celebration(shot) => render::one_shot_sentence(*shot, snapshot),
            Self::Activity(activity) => activity.line().unwrap_or_default().to_owned(),
        }
    }
}

struct ViewState {
    snapshot: PetSnapshot,
    sprite: Sprite,
    settings: Settings,
    timer: Option<(Instant, Retained<NSTimer>)>,
    suspended: u8,
    visible: bool,
    reduced: bool,
    shutting_down: bool,
    /// The context menu while its nested tracking loop runs.
    menu: Option<Retained<NSMenu>>,
    burst: Option<(Instant, Motion)>,
    blink_at: Option<Instant>,
    blink_end: Option<Instant>,
    tap_reaction: Option<(Instant, render::TapMotion)>,
    drag: Option<Drag>,
    save_at: Option<Instant>,
    restore_after_drag: bool,
    hover_at: Option<Instant>,
    hover_ready: bool,
    pointer: Option<NSPoint>,
    bubble: Option<(Instant, Bubble)>,
    notice_since: Option<Instant>,
    tap_index: usize,
    frame: Frame,
    sparkle: bool,
    activity_start: Instant,
    activity_variant: usize,
    activity_pose: Option<render::ActivityPose>,
}
struct Drag {
    start: NSPoint,
    origin: NSPoint,
    last_x: f64,
    running: Option<(Instant, usize)>,
}

impl ViewState {
    fn new(settings: Settings, snapshot: PetSnapshot, reduced: bool) -> Self {
        let sprite = Sprite::load(
            render::character(&snapshot.character),
            snapshot.decoration_level(),
        );
        let motion = render::motion(snapshot.state, sprite.atlas);
        let burst = (motion.fps > 0 && !reduced && snapshot.activity.is_none())
            .then(|| (Instant::now(), motion));
        Self {
            settings,
            snapshot,
            sprite,
            burst,
            reduced,
            visible: false,
            suspended: 0,
            shutting_down: false,
            menu: None,
            timer: None,
            blink_at: None,
            blink_end: None,
            tap_reaction: None,
            drag: None,
            save_at: None,
            restore_after_drag: false,
            hover_at: None,
            hover_ready: false,
            pointer: None,
            bubble: None,
            notice_since: None,
            tap_index: 0,
            frame: Frame(motion.row, 0),
            sparkle: false,
            activity_start: Instant::now(),
            activity_variant: 0,
            activity_pose: None,
        }
    }

    fn can_animate(&self) -> bool {
        self.visible && self.suspended == 0 && !self.reduced
    }

    fn clear_hover(&mut self) {
        self.pointer = None;
        self.hover_at = None;
        self.hover_ready = false;
    }

    fn set_notice(&mut self, snapshot: &PetSnapshot, now: Instant) {
        if let Some(super::notice::Notice::AgentDone { shown_at, .. }) = &snapshot.notice {
            if snapshot.notice != self.snapshot.notice {
                let age = (chrono::Utc::now() - *shown_at)
                    .to_std()
                    .unwrap_or_default();
                self.notice_since = now.checked_sub(age).filter(|_| age < super::notice::SHOW);
                self.bubble = None;
                self.clear_hover();
            }
        } else {
            self.notice_since = None;
        }
    }

    fn show_bubble(&mut self, now: Instant, duration: u64, text: Bubble) {
        if self.snapshot.bubbles && self.notice_since.is_none() {
            self.bubble = Some((now + Duration::from_millis(duration), text));
            self.hover_at = None;
            self.hover_ready = false;
        }
    }

    fn tap(&mut self, now: Instant) {
        let celebrating = self.snapshot.state == State::Celebrating
            && self
                .burst
                .is_some_and(|(at, motion)| now < at + Duration::from_millis(motion.millis));
        if celebrating
            || self
                .drag
                .as_ref()
                .is_some_and(|drag| drag.running.is_some())
        {
            return;
        }
        let index = self.tap_index;
        self.tap_index = self.sprite.atlas.next_tap_index(index);
        if self.can_animate() {
            self.tap_reaction = Some((now, render::TapMotion::for_tap(index, self.sprite.atlas)));
            self.burst = None;
        }
        self.show_bubble(now, 3200, Bubble::Tap(index));
    }

    /// Continuous timers and display links are never used. This picks the
    /// nearest one-shot deadline (blink, burst frame, hover, bubble or save).
    fn advance(&mut self, now: Instant, bounds: NSRect) -> Option<Instant> {
        let mut next = self.save_at;
        let mut until = |at: Instant| {
            next = Some(next.map_or(at, |old| old.min(at)));
        };
        let active = self.can_animate();
        let atlas = self.sprite.atlas;
        let current = render::motion(self.snapshot.state, atlas);
        self.frame = Frame(current.row, 0);
        self.activity_pose = None;
        self.sparkle = false;
        if !self.visible || self.suspended != 0 {
            self.clear_hover();
            self.notice_since = None;
            self.bubble = None;
            self.burst = None;
            self.blink_at = None;
            self.blink_end = None;
            self.tap_reaction = None;
            if self.drag.take().is_some_and(|d| d.running.is_some()) {
                self.save_at = Some(now);
                return Some(now);
            }
            return next;
        }
        if self.hover_at.is_some_and(|at| now >= at) {
            self.hover_at = None;
            self.hover_ready = true;
        }
        if let Some(at) = self.hover_at {
            until(at);
        }
        if self.bubble.as_ref().is_some_and(|(at, _)| now >= *at) {
            self.bubble = None;
        }
        if let Some((at, _)) = &self.bubble {
            until(*at);
        }
        if let Some(start) = self.notice_since {
            if now < start + super::notice::SHOW {
                until(start + super::notice::SHOW);
            } else {
                self.notice_since = None;
            }
        }
        let tap_frame = self.tap_reaction.and_then(|(start, motion)| {
            if !active {
                return None;
            }
            motion
                .frame_at(now.saturating_duration_since(start), atlas)
                .map(|(frame, deadline)| (frame, start + deadline))
        });
        if tap_frame.is_none() {
            self.tap_reaction = None;
        }
        if self
            .burst
            .is_some_and(|(at, m)| now >= at + Duration::from_millis(m.millis))
        {
            self.burst = None;
        }

        let mut row = |start: Instant, m: Motion| {
            let end = (m.millis != 0).then(|| start + Duration::from_millis(m.millis));
            if let Some(end) = end {
                until(end);
            }
            if active {
                let period = m.period();
                let step =
                    (now.saturating_duration_since(start).as_millis() / period.as_millis()) as u32;
                let at = start + period * (step + 1);
                if end.is_none_or(|end| at < end) {
                    until(at);
                }
                atlas.frame(m.row, step as usize)
            } else {
                Frame(m.row, 0)
            }
        };

        if let Some((start, direction)) = self.drag.as_ref().and_then(|d| d.running) {
            self.frame = row(
                start,
                Motion {
                    row: direction,
                    fps: 10,
                    millis: 0,
                },
            );
        } else if let Some(start) = self
            .notice_since
            .filter(|s| active && now < *s + Duration::from_secs(3))
        {
            self.frame = row(start, atlas.wave());
        } else if let Some((frame, deadline)) = tap_frame {
            self.frame = frame;
            until(deadline);
        } else if let Some((start, m)) = self.burst.filter(|_| active) {
            self.frame = row(start, m);
            self.sparkle = self.snapshot.state == State::Celebrating;
        } else if let Some(a) = self.snapshot.activity {
            let elapsed = now
                .saturating_duration_since(self.activity_start)
                .as_millis() as u64;
            let pose = atlas.activity_pose(a, elapsed, self.activity_variant, active);
            self.frame = pose.frame;
            self.activity_pose = Some(pose);
            if let Some(delay) = pose.next_ms {
                until(now + Duration::from_millis(delay));
            }
        } else if self.hover_ready
            && let Some(pointer) = self.pointer
        {
            let b = render::body(bounds.size, atlas, self.snapshot.growth.level);
            if let Some(f) = atlas.gaze(pointer.x - b.mid().x, pointer.y - b.mid().y) {
                self.frame = f;
            }
        } else if active
            && current.fps == 0
            && let Some(pose) = atlas.blink_pose(current.row)
        {
            if self.blink_end.is_some_and(|end| now >= end) {
                self.blink_end = None;
            }
            if self.blink_at.is_some_and(|at| now >= at) {
                self.blink_at = None;
                self.blink_end = Some(now + BLINK);
            }
            if let Some(end) = self.blink_end {
                self.frame = pose;
                until(end);
            } else {
                let at = *self.blink_at.get_or_insert_with(|| now + blink_delay());
                until(at);
            }
            return next;
        }
        self.blink_at = None;
        self.blink_end = None;
        next
    }
}

fn blink_delay() -> Duration {
    let mut bytes = [0; 2];
    let _ = getrandom::fill(&mut bytes);
    Duration::from_millis(8000 + u64::from(u16::from_ne_bytes(bytes)) * 6000 / u64::from(u16::MAX))
}

struct ViewIvars {
    app: AppHandle,
    state: RefCell<ViewState>,
}

define_class!(
    // SAFETY: the view and its ivars are used only on AppKit's UI thread.
    #[unsafe(super(NSView, objc2_app_kit::NSResponder))]
    #[thread_kind = MainThreadOnly]
    #[ivars = ViewIvars]
    struct PetView;

    impl PetView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }

        #[unsafe(method(acceptsFirstMouse:))]
        fn first_mouse(&self, _event: Option<&NSEvent>) -> bool { true }

        #[unsafe(method(needsPanelToBecomeKey))]
        fn needs_key(&self) -> bool { false }

        #[unsafe(method(updateTrackingAreas))]
        fn track(&self) {
            // SAFETY: same selector as the overridden AppKit method, on its UI thread.
            unsafe { let _: () = msg_send![super(self), updateTrackingAreas]; }
            for old in self.trackingAreas().iter() { self.removeTrackingArea(&old); }
            // SAFETY: owner is the view; AppKit keeps this tracking area only
            // as long as the view owns it. No untyped userInfo is supplied.
            let area = unsafe {
                NSTrackingArea::initWithRect_options_owner_userInfo(
                    NSTrackingArea::alloc(), NSRect::ZERO,
                    NSTrackingAreaOptions::ActiveAlways | NSTrackingAreaOptions::InVisibleRect
                        | NSTrackingAreaOptions::MouseEnteredAndExited | NSTrackingAreaOptions::MouseMoved
                        | NSTrackingAreaOptions::EnabledDuringMouseDrag,
                    Some(self), None,
                )
            };
            self.addTrackingArea(&area);
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty: NSRect) {
            let Some(graphics) = NSGraphicsContext::currentContext() else { return; };
            // SAFETY: AppKit's appearance name constants are static NSStrings.
            let dark = unsafe {
                self.effectiveAppearance().bestMatchFromAppearancesWithNames(
                    &NSArray::from_slice(&[NSAppearanceNameDarkAqua, NSAppearanceNameAqua])
                ).is_some_and(|name| &*name == NSAppearanceNameDarkAqua)
            };
            let mut data = self.ivars().state.borrow_mut();
            let ViewState { snapshot, sprite, reduced, frame, activity_pose, sparkle, hover_ready, bubble, notice_since, .. } = &mut *data;
            let bubble_text = bubble.as_ref().map(|(_, message)| message.text(snapshot));
            let popover = notice_since.and(snapshot.notice.as_ref()).map(|super::notice::Notice::AgentDone{text,..}| Popover::Bubble(text))
                .or_else(|| bubble_text.as_deref().map(Popover::Bubble))
                .or_else(|| hover_ready.then_some(Popover::Hover));
            render::draw(&graphics.CGContext(), self.bounds().size, sprite,
                Scene { snapshot, reduced: *reduced, frame: *frame, activity_pose: *activity_pose, sparkle: *sparkle, popover, dark });
        }

        #[unsafe(method(mouseEntered:))]
        fn enter(&self, event: &NSEvent) { self.update_pointer(event); }

        #[unsafe(method(mouseMoved:))]
        fn moved(&self, event: &NSEvent) { self.update_pointer(event); }

        #[unsafe(method(mouseExited:))]
        fn leave(&self, _event: &NSEvent) {
            self.ivars().state.borrow_mut().clear_hover();
            self.refresh();
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let Some(window) = self.window() else { return; };
            let p = window.convertPointToScreen(event.locationInWindow());
            let mut data = self.ivars().state.borrow_mut();
            data.clear_hover();
            data.drag = Some(Drag { start: p, origin: window.frame().origin, last_x: p.x, running: None });
            drop(data);
            self.refresh();
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let Some(window) = self.window() else { return; };
            let p = window.convertPointToScreen(event.locationInWindow());
            let origin = {
                let mut data = self.ivars().state.borrow_mut();
                let Some(d) = &mut data.drag else { return; };
                let (dx,dy) = (p.x - d.start.x,p.y - d.start.y);
                if d.running.is_none() && dx.hypot(dy) <= 4. { return; }
                let step = p.x-d.last_x;
                if d.running.is_none() || step.abs() >= 1. {
                    let row = if (if d.running.is_none() { dx } else { step }) < 0. { 2 } else { 1 };
                    if d.running.is_none_or(|(_, old)| old != row) { d.running = Some((Instant::now(), row)); }
                    d.last_x = p.x;
                }
                let origin = NSPoint::new(d.origin.x+dx,d.origin.y+dy);
                data.save_at = None;
                data.tap_reaction = None;
                data.burst = None;
                origin
            };
            window.setFrameOrigin(origin);
            self.refresh();
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            let now = Instant::now();
            let mut data = self.ivars().state.borrow_mut();
            let Some(drag) = data.drag.take() else { return; };
            let double_click = drag.running.is_none() && event.clickCount() == 2;
            if drag.running.is_some() {
                data.save_at = Some(now + SETTLE);
            } else if !double_click {
                if data.snapshot.activity == Some(super::life::Activity::Sleep) {
                    super::wake_sleeping(&self.ivars().app);
                } else {data.tap(now);}
            }
            let closing = data.shutting_down;
            drop(data);
            self.refresh();
            if double_click && !closing { crate::window::open(&self.ivars().app); }
        }

        #[unsafe(method(rightMouseDown:))]
        fn context(&self, event: &NSEvent) {
            // The menu runs a nested run loop in which `mac::close()` can drop
            // every Rust reference to this view (tray, updater); keep it alive.
            let _keep: Retained<Self> = self.retain();
            {
                let mut data = self.ivars().state.borrow_mut();
                if data.shutting_down || data.menu.is_some() {
                    return;
                }
                data.clear_hover();
            }
            self.refresh();
            let menu = self.menu_from(super::context_menu(&self.ivars().app), "");
            self.ivars().state.borrow_mut().menu = Some(menu.clone());
            NSMenu::popUpContextMenu_withEvent_forView(&menu, event, self);
            self.ivars().state.borrow_mut().menu = None;
        }

        #[unsafe(method(tokenLensPetMenu:))]
        fn menu_action(&self, item: &NSMenuItem) {
            if self.ivars().state.borrow().shutting_down {
                return;
            }
            if let Some(id) = item.representedObject().and_then(|obj| obj.downcast::<NSString>().ok()) {
                super::menu_event(&self.ivars().app, &id.to_string());
            }
        }

        #[unsafe(method(tokenLensPetTick:))]
        fn tick(&self, _timer: &NSTimer) {
            self.ivars().state.borrow_mut().timer.take();
            let now = Instant::now();
            let save = {
                let mut data = self.ivars().state.borrow_mut();
                if data.save_at.is_some_and(|at| now >= at)
                    && !data.drag.as_ref().is_some_and(|d| d.running.is_some())
                {
                    data.save_at = None;
                    Some(std::mem::take(&mut data.restore_after_drag))
                } else { None }
            };
            if let Some(restore) = save { self.position(restore); }
            self.refresh();
        }

        #[unsafe(method(tokenLensPetEnvironment:))]
        fn environment(&self, event: &NSNotification) {
            let name = event.name();
            // SAFETY: all constants below are immutable notification names.
            let (flag, off) = unsafe {
                match &*name {
                    n if n == NSWorkspaceScreensDidSleepNotification => (SCREEN,true),
                    n if n == NSWorkspaceScreensDidWakeNotification => (SCREEN,false),
                    n if n == NSWorkspaceWillSleepNotification => (SLEEP,true),
                    n if n == NSWorkspaceDidWakeNotification => (SLEEP,false),
                    n if n == NSWorkspaceSessionDidResignActiveNotification => (SESSION,true),
                    n if n == NSWorkspaceSessionDidBecomeActiveNotification => (SESSION,false),
                    n if n == ns_string!("com.apple.screenIsLocked") => (LOCK,true),
                    n if n == ns_string!("com.apple.screenIsUnlocked") => (LOCK,false),
                    n if n == NSApplicationDidChangeScreenParametersNotification => {
                        let drag = {
                            let mut data = self.ivars().state.borrow_mut();
                            let drag = data.drag.as_ref().is_some_and(|d| d.running.is_some());
                            data.restore_after_drag |= drag;
                            drag
                        };
                        if !drag { self.position(true); }
                        (0,false)
                    }
                    _ => (0,false)
                }
            };
            self.update_environment(flag, off);
        }
    }

    // SAFETY: NSView already conforms to NSObjectProtocol.
    unsafe impl NSObjectProtocol for PetView {}
);

impl PetView {
    fn new(
        app: &AppHandle,
        mtm: MainThreadMarker,
        bounds: NSRect,
        prefs: &Prefs,
        snapshot: PetSnapshot,
    ) -> Retained<Self> {
        let reduced = NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion();
        let this = Self::alloc(mtm).set_ivars(ViewIvars {
            app: app.clone(),
            state: RefCell::new(ViewState::new(prefs.settings.clone(), snapshot, reduced)),
        });
        // SAFETY: initWithFrame initializes the actual NSView superclass.
        unsafe { msg_send![super(this), initWithFrame: bounds] }
    }

    fn watch(&self, panel: &PetPanel) {
        // SAFETY: registration is on the main thread, using the NSNotification
        // selector defined above. Workspace/window and distributed deliveries
        // use the UI run loop. All observers are removed before the view drops.
        unsafe {
            let local = NSNotificationCenter::defaultCenter();
            local.addObserver_selector_name_object(
                self,
                sel!(tokenLensPetEnvironment:),
                Some(NSWindowDidChangeOcclusionStateNotification),
                Some(panel),
            );
            local.addObserver_selector_name_object(
                self,
                sel!(tokenLensPetEnvironment:),
                Some(NSApplicationDidChangeScreenParametersNotification),
                None,
            );
            let ws = NSWorkspace::sharedWorkspace().notificationCenter();
            for name in [
                NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
                NSWorkspaceWillSleepNotification,
                NSWorkspaceDidWakeNotification,
                NSWorkspaceScreensDidSleepNotification,
                NSWorkspaceScreensDidWakeNotification,
                NSWorkspaceSessionDidResignActiveNotification,
                NSWorkspaceSessionDidBecomeActiveNotification,
            ] {
                ws.addObserver_selector_name_object(
                    self,
                    sel!(tokenLensPetEnvironment:),
                    Some(name),
                    None,
                );
            }
            let system = NSDistributedNotificationCenter::defaultCenter();
            // Distributed names cover quick lock/unlock (not just display sleep).
            for name in [
                ns_string!("com.apple.screenIsLocked"),
                ns_string!("com.apple.screenIsUnlocked"),
            ] {
                system.addObserver_selector_name_object(
                    self,
                    sel!(tokenLensPetEnvironment:),
                    Some(name),
                    None,
                );
            }
        }
    }

    fn stop(&self) {
        let (save, menu) = {
            let mut data = self.ivars().state.borrow_mut();
            data.shutting_down = true;
            if let Some((_, timer)) = data.timer.take() {
                timer.invalidate();
            }
            (
                data.save_at.is_some() || data.drag.as_ref().is_some_and(|d| d.running.is_some()),
                data.menu.take(),
            )
        };
        // A menu still on screen must not outlive the pet it acts on.
        if let Some(menu) = menu {
            menu.cancelTrackingWithoutAnimation();
        }
        if save {
            self.position(false);
        }
        // SAFETY: these are the same centers we registered with, on the UI thread.
        unsafe {
            NSNotificationCenter::defaultCenter().removeObserver(self);
            NSWorkspace::sharedWorkspace()
                .notificationCenter()
                .removeObserver(self);
            NSDistributedNotificationCenter::defaultCenter().removeObserver(self);
        }
    }

    fn refresh(&self) {
        let now = Instant::now();
        let bounds = self.bounds();
        let mut data = self.ivars().state.borrow_mut();
        if data.shutting_down {
            return;
        }
        let deadline = data.advance(now, bounds);
        if data.timer.as_ref().map(|(at, _)| *at) != deadline {
            if let Some((_, timer)) = data.timer.take() {
                timer.invalidate();
            }
            data.timer = deadline.map(|at| {
                // SAFETY: timer callback takes an NSTimer; both are retained
                // until a one-shot fires or stop() invalidates the timer.
                unsafe {
                    let timer = NSTimer::timerWithTimeInterval_target_selector_userInfo_repeats(
                        at.saturating_duration_since(now).as_secs_f64().max(0.001),
                        self,
                        sel!(tokenLensPetTick:),
                        None,
                        false,
                    );
                    let tolerance = if at.saturating_duration_since(now) >= Duration::from_secs(8) {
                        0.5
                    } else {
                        0.005
                    };
                    timer.setTolerance(tolerance);
                    NSRunLoop::currentRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes);
                    (at, timer)
                }
            });
        }
        let visible = data.visible && data.suspended == 0;
        drop(data);
        if visible {
            self.setNeedsDisplay(true);
        }
    }

    fn update_environment(&self, flag: u8, off: bool) {
        let visible = self
            .window()
            .is_some_and(|w| w.occlusionState().contains(NSWindowOcclusionState::Visible));
        let reduced = NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion();
        let mut data = self.ivars().state.borrow_mut();
        let was_visible = data.visible;
        data.visible = visible;
        if off {
            data.suspended |= flag;
        } else {
            data.suspended &= !flag;
        }
        data.reduced = reduced;
        if !data.can_animate() {
            data.burst = None;
            data.tap_reaction = None;
            data.blink_at = None;
            data.blink_end = None;
        }
        // On initial orderFront there may not yet be an occlusion notification.
        // Don't discard an initial animation merely because the window first
        // gets a screen-parameters notification before becoming visible.
        if visible || was_visible || flag != 0 {
            drop(data);
            self.refresh();
        }
    }

    fn update_pointer(&self, event: &NSEvent) {
        let point = self.convertPoint_fromView(event.locationInWindow(), None);
        let mut data = self.ivars().state.borrow_mut();
        if data.drag.is_some() || data.settings.click_through || !data.snapshot.hover_card {
            return;
        }
        data.pointer = Some(point);
        if !data.hover_ready && data.hover_at.is_none() && data.bubble.is_none() {
            data.hover_at = Some(Instant::now() + HOVER);
        }
        drop(data);
        self.refresh();
    }

    fn position(&self, restore: bool) {
        let Some(window) = self.window() else {
            return;
        };
        let state = self.ivars().app.state::<PetState>();
        let prefs = state.prefs();
        if let Some(pos) = place(&window, &prefs, restore, self.mtm())
            && !restore
        {
            state.save_position(pos);
        }
    }

    fn menu_from(&self, items: Vec<PetMenuItem>, title: &str) -> Retained<NSMenu> {
        let mtm = self.mtm();
        let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(title));
        menu.setAutoenablesItems(false);
        for item in items {
            let make = |title: &str| {
                // SAFETY: action is initially nil; interactive items get our
                // compatible selector and this view as target below.
                unsafe {
                    NSMenuItem::initWithTitle_action_keyEquivalent(
                        NSMenuItem::alloc(mtm),
                        &NSString::from_str(title),
                        None,
                        ns_string!(""),
                    )
                }
            };
            let item = match item {
                PetMenuItem::Separator => NSMenuItem::separatorItem(mtm),
                PetMenuItem::Item {
                    id,
                    title,
                    enabled,
                    checked,
                } => {
                    let item = make(&title);
                    if enabled {
                        // SAFETY: target is this live view and selector takes NSMenuItem.
                        unsafe {
                            item.setTarget(Some(self));
                            item.setAction(Some(sel!(tokenLensPetMenu:)));
                            item.setRepresentedObject(Some(&NSString::from_str(&id)));
                        }
                    }
                    item.setEnabled(enabled);
                    item.setState(isize::from(checked == Some(true)));
                    item
                }
                PetMenuItem::Submenu { title, items } => {
                    let item = make(title);
                    item.setEnabled(!items.is_empty());
                    item.setSubmenu(Some(&self.menu_from(items, title)));
                    item
                }
            };
            menu.addItem(&item);
        }
        menu
    }
}

pub(super) fn is_open() -> bool {
    PANEL.with_borrow(Option::is_some)
}

pub(super) fn open(app: &AppHandle, prefs: &Prefs, snapshot: PetSnapshot) -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let (w, h) = prefs.settings.size.dimensions();
    let bounds = rect(0., 0., w, h);
    let view = PetView::new(app, mtm, bounds, prefs, snapshot);
    // SAFETY: same NSPanel initializer as the superclass. We preserve
    // nonactivation from creation (never toggle the style mask later).
    let panel: Retained<PetPanel> = unsafe {
        msg_send![super(PetPanel::alloc(mtm).set_ivars(())), initWithContentRect: bounds,
            styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            backing: NSBackingStoreType::Buffered, defer: false]
    };
    // SAFETY: only our Retained releases this panel, not AppKit's close().
    unsafe {
        panel.setReleasedWhenClosed(false);
    }
    panel.setTitle(&NSString::from_str(crate::i18n::current().pet_title()));
    panel.setFloatingPanel(true);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setHidesOnDeactivate(false);
    panel.setExcludedFromWindowsMenu(true);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
    panel.setMovableByWindowBackground(false);
    panel.setAcceptsMouseMovedEvents(true);
    panel.setLevel(NSFloatingWindowLevel);
    panel.setContentView(Some(&view));
    apply(&panel, &prefs.settings);
    place(&panel, prefs, true, mtm);
    view.watch(&panel);
    PANEL.with_borrow_mut(|slot| *slot = Some((panel.clone(), view.clone())));
    panel.orderFrontRegardless();
    view.update_environment(0, false);
    true
}

fn apply(panel: &PetPanel, settings: &Settings) {
    let mut collection = NSWindowCollectionBehavior::Transient
        | NSWindowCollectionBehavior::IgnoresCycle
        | NSWindowCollectionBehavior::FullScreenNone
        | NSWindowCollectionBehavior::FullScreenDisallowsTiling;
    if settings.mac_all_spaces {
        collection |= NSWindowCollectionBehavior::CanJoinAllSpaces;
    }
    panel.setCollectionBehavior(collection);
    panel.setIgnoresMouseEvents(settings.click_through);
    panel.setAlphaValue(if settings.click_through { 0.8 } else { 1.0 });
}

pub(super) fn reconcile(prefs: &Prefs, reset: bool) {
    let Some((panel, view)) = PANEL.with_borrow(Clone::clone) else {
        return;
    };
    let resize = {
        let mut data = view.ivars().state.borrow_mut();
        let resize = data.settings.size != prefs.settings.size;
        data.settings = prefs.settings.clone();
        if data.settings.click_through || !data.settings.hover_card {
            data.clear_hover();
        }
        if !data.settings.agent_done_reminder {
            data.notice_since = None;
        }
        if !data.settings.bubbles {
            data.bubble = None;
        }
        if reset || resize || data.settings.click_through {
            data.drag = None;
            if reset || resize {
                data.save_at = None;
            }
        }
        resize
    };
    apply(&panel, &prefs.settings);
    if reset || resize {
        place(&panel, prefs, true, view.mtm());
    }
    view.refresh();
}

pub(crate) fn close() -> bool {
    let Some((panel, view)) = PANEL.with_borrow_mut(Option::take) else {
        return false;
    };
    view.stop();
    panel.close();
    panel.setContentView(None);
    true
}

pub(super) fn snapshot(snapshot: PetSnapshot, imported: Option<super::import::NativeSprite>) {
    let Some((_, view)) = PANEL.with_borrow(Clone::clone) else {
        return;
    };
    let now = Instant::now();
    let mut data = view.ivars().state.borrow_mut();
    let custom = imported.and_then(Sprite::custom);
    let character_changed = custom.is_some() || snapshot.character != data.snapshot.character;
    let crown_changed =
        (snapshot.decoration_level() == 5) != (data.snapshot.decoration_level() == 5);
    if let Some(sprite) = custom {
        data.sprite = sprite;
    } else if character_changed || (crown_changed && !data.sprite.imported) {
        data.sprite = Sprite::load(
            render::character(&snapshot.character),
            snapshot.decoration_level(),
        );
    }
    if character_changed {
        data.tap_reaction = None;
        data.tap_index = 0;
        data.blink_at = None;
        data.blink_end = None;
    }
    if !snapshot.hover_card || snapshot.click_through {
        data.clear_hover();
    }
    if !snapshot.bubbles {
        data.bubble = None;
    }
    let changed = snapshot.state != data.snapshot.state;
    let retrigger =
        matches!(snapshot.state, State::Thinking | State::Working) || snapshot.one_shot.is_some();
    if character_changed || snapshot.activity != data.snapshot.activity {
        data.activity_start = now;
        data.activity_variant = getrandom::u32().unwrap_or_default() as usize;
    }
    if snapshot.activity.is_some() {
        data.burst = None;
    } else if changed || retrigger || (character_changed && data.sprite.imported) {
        let m = render::motion(snapshot.state, data.sprite.atlas);
        data.burst = (m.fps > 0 && data.can_animate()).then_some((now, m));
        if snapshot.state == State::Celebrating {
            data.tap_reaction = None;
        }
        if changed {
            data.blink_at = None;
            data.blink_end = None;
        }
    }
    data.set_notice(&snapshot, now);
    let shot = snapshot.one_shot;
    let chatter = snapshot
        .activity
        .filter(|_| snapshot.activity_line.is_some());
    data.snapshot = snapshot;
    if let Some(shot) = shot
        && data.visible
        && data.suspended == 0
    {
        data.show_bubble(now, 3600, Bubble::Celebration(shot));
    } else if let Some(activity) = chatter
        && data.visible
        && data.suspended == 0
    {
        data.show_bubble(now, 3200, Bubble::Activity(activity));
    }
    drop(data);
    view.refresh();
}

struct Screen {
    key: String,
    primary: bool,
    frame: NSRect,
    scale: f64,
}

fn place(
    window: &objc2_app_kit::NSWindow,
    prefs: &Prefs,
    restore: bool,
    mtm: MainThreadMarker,
) -> Option<Position> {
    let mut screens: Vec<_> = NSScreen::screens(mtm)
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let desc = s.deviceDescription();
            let display = desc
                .objectForKey(ns_string!("NSScreenNumber"))
                .and_then(|obj| obj.downcast::<NSNumber>().ok());
            let name = display
                .map(|id| format!("Monitor #{}", CGDisplayModelNumber(id.as_u32())))
                .unwrap_or_else(|| s.localizedName().to_string());
            (
                Screen {
                    key: name,
                    primary: i == 0,
                    frame: s.visibleFrame(),
                    scale: s.backingScaleFactor(),
                },
                s.frame(),
            )
        })
        .collect();
    // Same monitor key names/order as the former Tao window.
    screens.sort_by(|(_, a), (_, b)| {
        a.origin
            .x
            .total_cmp(&b.origin.x)
            .then_with(|| b.max().y.total_cmp(&a.max().y))
    });
    let mut used = BTreeMap::<String, usize>::new();
    for (s, _) in &mut screens {
        let count = used.entry(s.key.clone()).or_default();
        *count += 1;
        if *count > 1 {
            s.key = format!("{}#{count}", s.key);
        }
    }
    let primary = || {
        screens
            .iter()
            .find(|(s, _)| s.primary)
            .or_else(|| screens.first())
            .map(|(s, _)| s)
    };
    let old = window.frame();
    let overlap = |b: NSRect| {
        (old.max().x.min(b.max().x) - old.min().x.max(b.min().x)).max(0.)
            * (old.max().y.min(b.max().y) - old.min().y.max(b.min().y)).max(0.)
    };
    let containing = || {
        screens
            .iter()
            .max_by(|(_, a), (_, b)| overlap(*a).total_cmp(&overlap(*b)))
            .filter(|(_, b)| overlap(*b) > 0.)
            .map(|(s, _)| s)
    };
    let selected = if restore {
        screens
            .iter()
            .find(|(s, _)| prefs.last_monitor.as_ref() == Some(&s.key))
            .map(|(s, _)| s)
    } else {
        containing()
    };
    let screen = selected.or_else(primary)?;
    let area = screen.frame;
    let (width, height) = prefs.settings.size.dimensions();
    let max_x = (area.size.width - width).max(0.);
    let max_y = (area.size.height - height).max(0.);
    let default = (max_x - 32., max_y - 32.);
    let (x, y) = if restore {
        prefs
            .positions
            .get(&screen.key)
            .filter(|saved| saved.scale > 0.)
            .map_or(default, |saved| {
                (saved.x / saved.scale, saved.y / saved.scale)
            })
    } else if selected.is_some() {
        (old.origin.x - area.origin.x, area.max().y - old.max().y)
    } else {
        default
    };
    let (x, y) = (x.clamp(0., max_x), y.clamp(0., max_y));
    let frame = rect(area.origin.x + x, area.max().y - y - height, width, height);
    if frame != old {
        window.setFrame_display(frame, true);
    }
    Some(Position {
        monitor: screen.key.clone(),
        x: x * screen.scale,
        y: y * screen.scale,
        scale: screen.scale,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visible(state: State) -> ViewState {
        let mut snapshot = render::fixture();
        snapshot.state = state;
        let mut data = ViewState::new(Settings::default(), snapshot, false);
        data.visible = true;
        data
    }

    #[test]
    fn static_poses_wake_only_for_a_brief_blink_and_stop_when_inactive() {
        let bounds = rect(0., 0., 136., 168.);
        let now = Instant::now();
        for (state, row, blink_col) in [
            (State::Idle, 0, 6),
            (State::Paused, 0, 6),
            (State::Sleeping, 11, 4),
        ] {
            let mut data = visible(state);
            let blink = data.advance(now, bounds).unwrap();
            assert_eq!(data.frame, Frame(row, 0));
            assert!((Duration::from_secs(8)..=Duration::from_secs(14)).contains(&(blink - now)));
            assert_eq!(data.advance(blink, bounds), Some(blink + BLINK));
            assert_eq!(data.frame, Frame(row, blink_col));
            data.advance(blink + BLINK, bounds);
            assert_eq!(data.frame, Frame(row, 0));
            data.reduced = true;
            assert!(data.advance(blink + BLINK, bounds).is_none());
            data.reduced = false;
            data.suspended = LOCK;
            assert!(data.advance(blink + BLINK, bounds).is_none());
        }
    }

    #[test]
    fn a_burst_settles_and_hover_uses_the_delayed_gaze_frame() {
        let bounds = rect(0., 0., 136., 168.);
        let mut data = visible(State::Celebrating);
        let now = Instant::now();
        data.burst = Some((now, render::motion(State::Celebrating, data.sprite.atlas)));
        assert_eq!(
            data.advance(now, bounds),
            Some(now + Duration::from_millis(100))
        );
        assert!(data.sparkle);
        assert_eq!(data.frame, Frame(4, 0));
        data.advance(now + Duration::from_millis(101), bounds);
        assert_eq!(data.frame, Frame(4, 1));
        assert!(
            data.advance(now + Duration::from_millis(2200), bounds)
                .is_none()
        );
        assert_eq!(data.frame, Frame(4, 0));
        assert!(!data.sparkle);
        data.pointer = Some(NSPoint::new(68., 3.));
        data.hover_at = Some(now + Duration::from_millis(2300));
        assert_eq!(
            data.advance(now + Duration::from_millis(2250), bounds),
            data.hover_at
        );
        assert!(!data.hover_ready);
        assert!(
            data.advance(now + Duration::from_millis(2300), bounds)
                .is_none()
        );
        assert_eq!(data.frame, Frame(9, 0));
        assert!(data.hover_ready);
        data.visible = false;
        assert!(
            data.advance(now + Duration::from_millis(2301), bounds)
                .is_none()
        );
        assert!(!data.hover_ready);
    }

    #[test]
    fn activity_suspends_under_notice_lock_and_reduced_motion() {
        use super::super::life::Activity;
        let mut data = visible(State::Idle);
        data.snapshot.activity = Some(Activity::Work);
        let now = Instant::now();
        let bounds = rect(0., 0., 136., 168.);
        data.activity_start = now;
        assert!(data.advance(now, bounds).is_some());
        assert_eq!(data.frame.0, 12);
        data.notice_since = Some(now);
        data.advance(now + Duration::from_millis(150), bounds);
        assert_eq!(data.frame.0, 3);
        assert!(data.activity_pose.is_none());
        data.notice_since = None;
        data.reduced = true;
        assert!(data.advance(now, bounds).is_none());
        assert_eq!(data.frame, Frame(12, 0));
        data.reduced = false;
        data.suspended = LOCK;
        assert!(data.advance(now, bounds).is_none());
        data.suspended = 0;
        data.visible = false;
        assert!(data.advance(now, bounds).is_none());
    }

    #[test]
    fn native_wave_preserves_state_and_chatter_off_notice_expires() {
        let now = Instant::now();
        let bounds = rect(0., 0., 136., 168.);
        let mut snap = render::fixture();
        snap.state = State::Sleeping;
        snap.bubbles = false;
        let mut view = ViewState::new(Settings::default(), snap.clone(), false);
        view.visible = true;
        snap.notice = Some(super::super::notice::Notice::AgentDone {
            text: "Codex 做完了 · Fixture".into(),
            shown_at: chrono::Utc::now(),
        });
        view.set_notice(&snap, now);
        view.snapshot = snap.clone();
        view.advance(now + Duration::from_millis(250), bounds);
        assert_eq!(view.frame.0, 3);
        assert_ne!(view.frame.1, 0);
        view.set_notice(&snap, now + Duration::from_secs(2));
        view.advance(now + Duration::from_secs(4), bounds);
        assert_eq!(
            view.frame.0,
            render::motion(State::Sleeping, view.sprite.atlas).row
        );
        assert!(view.notice_since.is_some());
        view.advance(now + Duration::from_secs(8), bounds);
        assert!(view.notice_since.is_none());
    }

    #[test]
    fn native_click_uses_the_clawd_sequence_even_with_bubbles_off() {
        if !render::catalog().iter().any(|c| c.id == "clawd") {
            return;
        }
        let now = Instant::now();
        let bounds = rect(0., 0., 136., 168.);
        let mut snapshot = render::fixture();
        snapshot.character = "clawd".into();
        snapshot.state = State::Idle;
        snapshot.bubbles = false;
        let mut data = ViewState::new(Settings::default(), snapshot, false);
        data.visible = true;
        for row in [12, 15, 20, 23, 28, 32, 37, 43, 46, 12] {
            data.tap(now);
            data.advance(now, bounds);
            assert_eq!(data.frame, Frame(row, 0));
            assert!(data.bubble.is_none());
        }
        data.advance(now + Duration::from_secs(4), bounds);
        assert_eq!(data.frame, Frame(0, 0));
        assert!(data.tap_reaction.is_none());
    }

    #[test]
    fn taps_cycle_without_bubbles_and_yield_to_reduced_motion_and_celebration() {
        let bounds = rect(0., 0., 136., 168.);
        let now = Instant::now();
        let mut data = visible(State::Idle);
        data.snapshot.bubbles = false;
        for (frame, millis) in [
            (Frame(3, 0), 888),
            (Frame(20, 0), 1336),
            (Frame(4, 0), 800),
            (Frame(21, 0), 1336),
            (Frame(22, 0), 1336),
            (Frame(23, 0), 1336),
            (Frame(24, 0), 600),
            (Frame(25, 0), 1336),
            (Frame(26, 0), 1336),
            (Frame(3, 0), 888),
        ] {
            data.tap(now);
            data.advance(now, bounds);
            assert_eq!(data.frame, frame);
            if frame.0 == 24 {
                data.advance(now + Duration::from_millis(300), bounds);
                assert_eq!(data.frame, Frame(24, 3));
            }
            let end = now + Duration::from_millis(millis);
            assert!(data.advance(end, bounds).unwrap() >= end + Duration::from_secs(8));
            assert_eq!(data.frame, Frame(0, 0));
            assert!(data.bubble.is_none());
        }
        data.reduced = true;
        data.tap(now);
        assert!(data.advance(now, bounds).is_none());
        assert_eq!(data.frame, Frame(0, 0));
        data.reduced = false;
        data.snapshot.state = State::Celebrating;
        data.burst = Some((now, render::motion(State::Celebrating, data.sprite.atlas)));
        let slot = data.tap_index;
        data.tap(now);
        data.advance(now, bounds);
        assert_eq!(data.tap_index, slot);
        assert!(data.sparkle);
    }
}
