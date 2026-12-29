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

use super::card::{CardState, HOVER, Pointer};
use super::hooks::Decision;
use super::model::{PetSnapshot, Position, Prefs, Settings, State};
use super::render::{self, Frame, Motion, Popover, Scene, Sprite, rect};
use super::{PetMenuItem, PetState};

const BLINK: Duration = Duration::from_millis(500);
const SETTLE: Duration = Duration::from_millis(500);
const SCREEN: u8 = 1;
const SLEEP: u8 = 2;
const SESSION: u8 = 4;
const LOCK: u8 = 8;

thread_local! {
    static PANEL: RefCell<Option<(Retained<PetPanel>, Retained<PetView>)>> = const { RefCell::new(None) };
    static HUD: RefCell<Option<(Retained<PetHudPanel>, Retained<PetHudView>)>> = const { RefCell::new(None) };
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

define_class!(
    #[unsafe(super(NSPanel, objc2_app_kit::NSWindow, objc2_app_kit::NSResponder))]
    #[thread_kind = MainThreadOnly]
    struct PetHudPanel;

    impl PetHudPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool { false }
        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool { false }
    }
);

struct HudIvars {
    // Clearing the rendered frame on orderOut also invalidates queued clicks.
    frame: RefCell<Option<(PetSnapshot, render::PetHudLayout)>>,
    painted: std::cell::Cell<bool>,
    pressed: std::cell::Cell<Option<render::HitRegion>>,
}

define_class!(
    #[unsafe(super(NSView, objc2_app_kit::NSResponder))]
    #[thread_kind = MainThreadOnly]
    #[ivars = HudIvars]
    struct PetHudView;

    impl PetHudView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool { true }
        #[unsafe(method(acceptsFirstMouse:))]
        fn first_mouse(&self, _event: Option<&NSEvent>) -> bool { true }
        #[unsafe(method(needsPanelToBecomeKey))]
        fn needs_key(&self) -> bool { false }
        #[unsafe(method(updateTrackingAreas))]
        fn track(&self) {
            // SAFETY: use the superclass implementation and track this view's bounds.
            unsafe { let _: () = msg_send![super(self), updateTrackingAreas]; }
            for old in self.trackingAreas().iter() { self.removeTrackingArea(&old); }
            let area = unsafe {
                NSTrackingArea::initWithRect_options_owner_userInfo(
                    NSTrackingArea::alloc(), NSRect::ZERO,
                    NSTrackingAreaOptions::ActiveAlways | NSTrackingAreaOptions::InVisibleRect
                        | NSTrackingAreaOptions::MouseEnteredAndExited,
                    Some(self), None,
                )
            };
            self.addTrackingArea(&area);
        }
        #[unsafe(method(wantsUpdateLayer))]
        fn wants_update_layer(&self) -> bool { true }

        #[unsafe(method(viewDidChangeEffectiveAppearance))]
        fn appearance_changed(&self) {
            unsafe { let _: () = msg_send![super(self), viewDidChangeEffectiveAppearance]; }
            self.setNeedsDisplay(true);
        }

        #[unsafe(method(updateLayer))]
        fn update_layer(&self) {
            let dark = unsafe {
                self.effectiveAppearance().bestMatchFromAppearancesWithNames(
                    &NSArray::from_slice(&[NSAppearanceNameDarkAqua, NSAppearanceNameAqua])
                ).is_some_and(|name| &*name == NSAppearanceNameDarkAqua)
            };
            let scale = self.window().map_or(1., |w| w.backingScaleFactor());
            let image = self.ivars().frame.borrow().as_ref().and_then(|(snapshot, layout)|
                render::hud_bitmap(snapshot, layout, dark, layout.backing_scale(scale)));
            self.set_image(image.as_deref());
        }
        #[unsafe(method(mouseEntered:))]
        fn enter(&self, _event: &NSEvent) { hud_pointer(Pointer::CardEnter); }
        #[unsafe(method(mouseExited:))]
        fn leave(&self, _event: &NSEvent) { hud_pointer(Pointer::CardLeave); }
        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            self.ivars().pressed.set(None);
            if !self.ivars().painted.get() || event.clickCount()!=1 { return; }
            let point = self.convertPoint_fromView(event.locationInWindow(), None);
            self.ivars().pressed.set(self.ivars().frame.borrow().as_ref()
                .and_then(|(_,layout)| layout.hit(point)));
        }
        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            let Some(pressed) = self.ivars().pressed.take() else { return; };
            let point = self.convertPoint_fromView(event.locationInWindow(), None);
            let Some((target,snapshot))=self.ivars().frame.borrow().as_ref().and_then(|(s,layout)|
                layout.hit(point).map(|target|(target,s.clone()))) else { return; };
            if pressed == target { self.activate(target,&snapshot); }
        }
    }

    unsafe impl NSObjectProtocol for PetHudView {}
);

fn hud_pointer(event: Pointer) {
    let Some((_, pet)) = PANEL.with_borrow(Clone::clone) else {
        return;
    };
    pet.ivars()
        .state
        .borrow_mut()
        .card
        .pointer(event, Instant::now());
    pet.refresh();
}

impl PetHudView {
    fn set_image(&self, image: Option<&objc2_core_graphics::CGImage>) {
        use objc2::runtime::AnyObject;
        self.ivars().painted.set(false);
        // SAFETY: this is a layer-backed NSView on the main thread. CALayer
        // explicitly accepts and retains CGImageRef (or nil) as its contents.
        unsafe {
            let layer: Option<Retained<AnyObject>> = msg_send![self, layer];
            if let Some(layer) = layer {
                let contents = image.map_or(std::ptr::null::<AnyObject>(), |img| {
                    std::ptr::from_ref(img).cast()
                });
                let _: () = msg_send![&*layer, setContents: contents];
                self.ivars().painted.set(image.is_some());
            }
        }
    }

    fn activate(&self, target: render::HitRegion, snapshot: &PetSnapshot) {
        use render::HitRegion::*;
        let Some((_, pet)) = PANEL.with_borrow(Clone::clone) else {
            return;
        };
        if target == Close {
            hud_pointer(Pointer::Close);
            return;
        }
        let (index, decision) = match target {
            Task(i) | Dismiss(i) => (i, None),
            Allow(i) => (i, Some(Decision::Allow)),
            Deny(i) => (i, Some(Decision::Deny)),
            Terminal(i) => (i, Some(Decision::Terminal)),
            Close => return,
        };
        let Some(task) = snapshot.live_tasks.get(index) else {
            return;
        };
        {
            let mut data = pet.ivars().state.borrow_mut();
            if data.hud_busy
                || !data.card.open
                || data.shutting_down
                || data.suspended != 0
                || data.snapshot.live_tasks.get(index) != Some(task)
                || (decision == Some(Decision::Allow)
                    && !task.approval.as_ref().is_some_and(|a| {
                        a.armed && data.card.allows(&task.id, &a.request_id, Instant::now())
                    }))
            {
                return;
            }
            data.hud_busy = true;
            data.card.reset_arm();
        }
        // focus_task can re-enter AppKit; release all RefCell borrows first.
        let state = pet.ivars().app.state::<PetState>();
        match target {
            Task(_) => {
                state.focus_task(&task.id);
            }
            Dismiss(_) => {
                state.dismiss_task(&task.id);
            }
            _ => {
                if let (Some(a), Some(d)) = (&task.approval, decision) {
                    state.decide_task(&task.id, &a.request_id, d);
                }
            }
        }
        {
            let mut data = pet.ivars().state.borrow_mut();
            data.hud_busy = false;
            data.card.reset_arm();
            data.hud_dirty = true;
        }
        pet.refresh();
    }
}

fn hide_hud() {
    if let Some((panel, view)) = HUD.with_borrow(Clone::clone) {
        view.ivars().pressed.set(None);
        view.set_image(None);
        view.ivars().frame.borrow_mut().take();
        if panel.isVisible() {
            panel.orderOut(None);
        }
    }
}

fn show_hud(snapshot: PetSnapshot, all_spaces: bool, armed: bool) {
    let Some((pet, _)) = PANEL.with_borrow(Clone::clone) else {
        return;
    };
    let mtm = pet.mtm();
    let Some(screen) = pet
        .screen()
        .or_else(|| NSScreen::screens(mtm).iter().next())
    else {
        return;
    };
    let layout = render::hud_layout(&snapshot, armed);
    let frame = render::hud_frame(pet.frame(), screen.visibleFrame(), layout.size);
    let (panel, view) = HUD.with_borrow(Clone::clone).unwrap_or_else(|| {
        let this = PetHudView::alloc(mtm).set_ivars(HudIvars {
            frame: RefCell::new(None),
            painted: std::cell::Cell::new(false),
            pressed: std::cell::Cell::new(None),
        });
        // SAFETY: NSView and NSPanel superclass initializers, on the main thread.
        let bounds = rect(0., 0., frame.size.width, frame.size.height);
        let view: Retained<PetHudView> = unsafe { msg_send![super(this),initWithFrame: bounds] };
        view.setWantsLayer(true);
        view.setLayerContentsPlacement(
            objc2_app_kit::NSViewLayerContentsPlacement::ScaleAxesIndependently,
        );
        let panel: Retained<PetHudPanel> = unsafe {
            msg_send![super(PetHudPanel::alloc(mtm).set_ivars(())),initWithContentRect: frame,
                styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
                backing: NSBackingStoreType::Buffered, defer: false]
        };
        unsafe {
            panel.setReleasedWhenClosed(false);
        }
        panel.setFloatingPanel(true);
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setHidesOnDeactivate(false);
        panel.setExcludedFromWindowsMenu(true);
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(false);
        panel.setLevel(NSFloatingWindowLevel);
        panel.setContentView(Some(&view));
        panel.setAcceptsMouseMovedEvents(true);
        HUD.with_borrow_mut(|slot| *slot = Some((panel.clone(), view.clone())));
        (panel, view)
    });
    // A press must not carry across replacement, reorder, or rearming.
    view.ivars().pressed.set(None);
    view.ivars().painted.set(false);
    let size = layout.size;
    *view.ivars().frame.borrow_mut() = Some((snapshot, layout));
    panel.setCollectionBehavior(collection_behavior(all_spaces));
    if panel.frame() != frame {
        panel.setFrame_display(frame, false);
    }
    // On very small work areas AppKit scales both drawing and hit coordinates.
    view.setBoundsSize(size);
    view.setNeedsDisplay(true);
    if !panel.isVisible() {
        panel.orderFrontRegardless();
    }
}

const URGENT_WAITING: Duration = Duration::from_secs(6);
const URGENT_ERROR: Duration = Duration::from_secs(10);

type UrgentKey = (super::tasks::LivePose, Option<String>, Option<String>);

fn urgent_task(snapshot: &PetSnapshot) -> Option<&super::tasks::PublicLiveTask> {
    let pose = snapshot.live_pose?;
    snapshot.live_tasks.iter().find(|task| match pose {
        super::tasks::LivePose::Waiting => matches!(
            task.phase,
            super::tasks::TaskPhase::WaitingApproval | super::tasks::TaskPhase::WaitingInput
        ),
        super::tasks::LivePose::Error => task.phase == super::tasks::TaskPhase::Error,
    })
}

fn urgent_key(snapshot: &PetSnapshot) -> Option<UrgentKey> {
    let pose = snapshot.live_pose?;
    let task = urgent_task(snapshot);
    Some((
        pose,
        task.map(|t| t.id.clone()),
        task.and_then(|t| t.approval.as_ref().map(|a| a.request_id.clone())),
    ))
}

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
    urgent_key: Option<UrgentKey>,
    urgent_bubble: Option<(Instant, super::tasks::LivePose, String)>,
    notice_since: Option<Instant>,
    tap_index: usize,
    frame: Frame,
    sparkle: bool,
    activity_start: Instant,
    activity_variant: usize,
    activity_pose: Option<render::ActivityPose>,
    live_wave_at: Option<Instant>,
    card: CardState,
    hud_shown: bool,
    hud_dirty: bool,
    hud_armed: bool,
    hud_busy: bool,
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
        let motion = render::motion_for_snapshot(&snapshot, sprite.atlas);
        let now = Instant::now();
        let burst =
            (motion.fps > 0 && !reduced && snapshot.activity.is_none()).then_some((now, motion));
        let mut state = Self {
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
            urgent_key: None,
            urgent_bubble: None,
            notice_since: None,
            tap_index: 0,
            frame: Frame(motion.row, 0),
            sparkle: false,
            activity_start: now,
            activity_variant: 0,
            activity_pose: None,
            live_wave_at: None,
            card: CardState::default(),
            hud_shown: false,
            hud_dirty: false,
            hud_armed: false,
            hud_busy: false,
        };
        let initial = state.snapshot.clone();
        state.sync_urgent(&initial, now);
        state
    }

    fn can_animate(&self) -> bool {
        self.visible && self.suspended == 0 && !self.reduced
    }

    fn clear_hover(&mut self) {
        self.pointer = None;
        self.hover_at = None;
        self.hover_ready = false;
    }

    fn sync_card(&mut self, left_down: bool) {
        let was_open = self.card.open;
        self.card.sync(
            &self.snapshot.live_tasks,
            self.snapshot.live_counts,
            !self.settings.click_through && !self.snapshot.click_through && self.suspended == 0,
        );
        if left_down || self.drag.is_some() {
            if self.pointer.is_some() {
                self.leave_pet(Instant::now());
            }
            if !was_open || self.drag.as_ref().is_some_and(|d| d.running.is_some()) {
                self.card.close();
            }
        } else if self.pointer.is_some() && self.settings.hover_card {
            self.card.pointer(Pointer::PetEnter, Instant::now());
        }
        self.hud_dirty = true;
    }

    fn apply_placement(&mut self, placement: super::card::Placement) {
        if self.card.set_placement(placement) {
            self.hud_dirty = true;
        }
    }

    fn leave_pet(&mut self, now: Instant) {
        self.card.pointer(Pointer::PetLeave, now);
        self.clear_hover();
    }

    fn recover_release(&mut self, now: Instant, left_down: bool) {
        if !left_down && let Some(drag) = self.drag.take() {
            if drag.running.is_some() {
                self.save_at = Some(now + SETTLE);
            }
            self.leave_pet(now);
        }
    }

    fn done_visible(&self) -> bool {
        self.notice_since.is_some() && self.snapshot.live_pose.is_none()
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

    fn sync_urgent(&mut self, snapshot: &PetSnapshot, now: Instant) {
        let next = urgent_key(snapshot);
        if let Some((pose, _, _)) = &next {
            if next != self.urgent_key {
                let tool = urgent_task(snapshot)
                    .map(|task| task.tool_label.as_str())
                    .filter(|label| !label.is_empty())
                    .unwrap_or("AI")
                    .to_owned();
                let duration = match pose {
                    super::tasks::LivePose::Error => URGENT_ERROR,
                    super::tasks::LivePose::Waiting => URGENT_WAITING,
                };
                self.urgent_bubble = Some((now + duration, *pose, tool));
                self.bubble = None;
                self.clear_hover();
            }
            self.urgent_key = next;
        } else {
            self.urgent_key = None;
            self.urgent_bubble = None;
        }
    }

    fn urgent_bubble_text(&self) -> Option<String> {
        let (_, pose, tool) = self.urgent_bubble.as_ref()?;
        let lang = crate::i18n::current();
        Some(match pose {
            super::tasks::LivePose::Waiting => lang.live_waiting(tool),
            super::tasks::LivePose::Error => lang.live_error(tool),
        })
    }

    fn show_bubble(&mut self, now: Instant, duration: u64, text: Bubble) {
        if self.snapshot.bubbles && self.notice_since.is_none() && self.snapshot.live_pose.is_none()
        {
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
        if !self.visible || self.suspended != 0 || self.settings.click_through {
            self.card.close();
        }
        if self.drag.is_some() {
            // Only while a press is pending: AppKit may lose mouseUp when
            // the active space, another app or a context menu changes.
            until(now + Duration::from_millis(100));
        }
        if !self.hud_busy
            && let Some(at) = self.card.advance(now)
        {
            until(at);
        }
        let armed = self.card.armed(now);
        self.hud_dirty |= armed != self.hud_armed;
        self.hud_armed = armed;
        if self.snapshot.live_pose == Some(super::tasks::LivePose::Waiting)
            && !self.reduced
            && active
        {
            let at = *self
                .live_wave_at
                .get_or_insert(now + Duration::from_secs(12));
            if now >= at {
                self.burst = Some((
                    now,
                    Motion {
                        millis: 1200,
                        ..atlas.wave()
                    },
                ));
                self.live_wave_at = Some(now + Duration::from_secs(12));
            }
            if let Some(next) = self.live_wave_at {
                until(next);
            }
        } else {
            self.live_wave_at = None;
        }
        let current = render::motion_for_snapshot(&self.snapshot, atlas);
        self.frame = Frame(current.row, 0);
        self.activity_pose = None;
        self.sparkle = false;
        if !self.visible || self.suspended != 0 {
            self.leave_pet(now);
            self.notice_since = None;
            self.urgent_bubble = None;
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
        if self
            .urgent_bubble
            .as_ref()
            .is_some_and(|(at, _, _)| now >= *at)
        {
            self.urgent_bubble = None;
        }
        if let Some((at, _, _)) = &self.urgent_bubble {
            until(*at);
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
            .filter(|s| self.done_visible() && active && now < *s + Duration::from_secs(3))
        {
            self.frame = row(start, atlas.wave());
        } else if self.snapshot.live_pose.is_some() {
            if let Some((start, m)) = self.burst.filter(|_| active) {
                self.frame = row(start, m);
            }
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
            let urgent = data.urgent_bubble_text();
            let ViewState { snapshot, sprite, reduced, frame, activity_pose, sparkle, hover_ready, bubble, notice_since, .. } = &mut *data;
            let bubble_text = bubble.as_ref().map(|(_, message)| message.text(snapshot));
            let popover = urgent.as_deref().map(Popover::Bubble)
                .or_else(|| notice_since.filter(|_|snapshot.live_pose.is_none()).and(snapshot.notice.as_ref()).map(|super::notice::Notice::AgentDone{text,..}| Popover::Bubble(text)))
                .or_else(|| bubble_text.as_deref().map(Popover::Bubble))
                .or_else(|| (*hover_ready && snapshot.live_tasks.is_empty()).then_some(Popover::Hover));
            render::draw(&graphics.CGContext(), self.bounds().size, sprite,
                Scene { snapshot, reduced: *reduced, frame: *frame, activity_pose: *activity_pose, sparkle: *sparkle, popover, dark });
        }

        #[unsafe(method(mouseEntered:))]
        fn enter(&self, event: &NSEvent) { self.update_pointer(event); }

        #[unsafe(method(mouseMoved:))]
        fn moved(&self, event: &NSEvent) { self.update_pointer(event); }

        #[unsafe(method(mouseExited:))]
        fn leave(&self, _event: &NSEvent) {
            self.ivars().state.borrow_mut().leave_pet(Instant::now());
            self.refresh();
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            let Some(window) = self.window() else { return; };
            let p = window.convertPointToScreen(event.locationInWindow());
            let mut data = self.ivars().state.borrow_mut();
            data.leave_pet(Instant::now());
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
                data.card.close();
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
                if !data.snapshot.live_tasks.is_empty() {
                    // Mouse-down cancelled the pending hover. Mark the pet as
                    // occupied so a second click stays closed until a real exit.
                    data.card.pointer(Pointer::PetEnter,now);
                    data.card.pointer(Pointer::Pin,now);
                    drop(data);
                    self.refresh();
                    return;
                }
                if data.snapshot.activity == Some(super::life::Activity::Sleep) {
                    super::wake_sleeping(&self.ivars().app);
                } else { data.tap(now); }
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
                if data.drag.is_some() { data.recover_release(now,NSEvent::pressedMouseButtons() & 1 != 0); }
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
                        self.ivars().state.borrow_mut().hud_dirty=true;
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
        let needs_placement = {
            let data = self.ivars().state.borrow();
            !data.shutting_down
                && !data.snapshot.live_tasks.is_empty()
                && (data.card.open || data.card.hover_pending())
        };
        let screen_geo = needs_placement
            .then(|| {
                let pet = self.window()?;
                let screen = pet
                    .screen()
                    .or_else(|| NSScreen::screens(self.mtm()).iter().next())?;
                Some((pet.frame(), screen.visibleFrame()))
            })
            .flatten();
        let mut data = self.ivars().state.borrow_mut();
        if data.shutting_down {
            return;
        }
        if let Some((pet_frame, visible_frame)) = screen_geo {
            let (_, placement) = render::hud_frame_placement(
                pet_frame,
                visible_frame,
                render::hud_size(&data.snapshot),
            );
            data.apply_placement(placement);
        }
        let deadline = data.advance(now, bounds);
        let hide_card = data.hud_shown && !data.card.open;
        let show_card = (data.card.open && (!data.hud_shown || data.hud_dirty)).then(|| {
            (
                data.snapshot.clone(),
                data.settings.mac_all_spaces,
                data.hud_armed,
            )
        });
        data.hud_shown = data.card.open;
        data.hud_dirty = false;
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
        if hide_card {
            hide_hud();
        }
        if let Some((snapshot, spaces, armed)) = show_card {
            show_hud(snapshot, spaces, armed);
        }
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
        if flag != 0 {
            super::screen_suspended(&self.ivars().app, data.suspended != 0);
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
        let should_refresh = visible || was_visible || flag != 0;
        drop(data);
        if should_refresh {
            self.refresh();
        }
    }

    fn update_pointer(&self, event: &NSEvent) {
        let point = self.convertPoint_fromView(event.locationInWindow(), None);
        let mut data = self.ivars().state.borrow_mut();
        let held = NSEvent::pressedMouseButtons() & 1 != 0;
        data.recover_release(Instant::now(), held);
        if held || data.drag.is_some() || data.settings.click_through || !data.snapshot.hover_card {
            data.leave_pet(Instant::now());
            return;
        }
        data.card.pointer(Pointer::PetEnter, Instant::now());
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

pub(super) fn is_occluded() -> bool {
    PANEL.with_borrow(|slot| {
        slot.as_ref().is_none_or(|(panel, _)| {
            !panel
                .occlusionState()
                .contains(NSWindowOcclusionState::Visible)
        })
    })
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
    view.ivars()
        .state
        .borrow_mut()
        .sync_card(NSEvent::pressedMouseButtons() & 1 != 0);
    view.refresh();
    true
}

fn collection_behavior(all_spaces: bool) -> NSWindowCollectionBehavior {
    let mut collection = NSWindowCollectionBehavior::Transient
        | NSWindowCollectionBehavior::IgnoresCycle
        | NSWindowCollectionBehavior::FullScreenNone
        | NSWindowCollectionBehavior::FullScreenDisallowsTiling;
    if all_spaces {
        collection |= NSWindowCollectionBehavior::CanJoinAllSpaces;
    }
    collection
}

fn apply(panel: &PetPanel, settings: &Settings) {
    panel.setCollectionBehavior(collection_behavior(settings.mac_all_spaces));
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
        data.sync_card(NSEvent::pressedMouseButtons() & 1 != 0);
        if !data.settings.hover_card {
            data.card.close();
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
    if let Some((panel, _)) = HUD.with_borrow_mut(Option::take) {
        panel.orderOut(None);
        panel.close();
        panel.setContentView(None);
    }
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
    let changed =
        snapshot.state != data.snapshot.state || snapshot.live_pose != data.snapshot.live_pose;
    let retrigger =
        matches!(snapshot.state, State::Thinking | State::Working) || snapshot.one_shot.is_some();
    if character_changed || snapshot.activity != data.snapshot.activity {
        data.activity_start = now;
        data.activity_variant = getrandom::u32().unwrap_or_default() as usize;
    }
    if snapshot.activity.is_some() {
        data.burst = None;
    } else if changed || retrigger || (character_changed && data.sprite.imported) {
        let m = render::motion_for_snapshot(&snapshot, data.sprite.atlas);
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
    data.sync_urgent(&snapshot, now);
    let shot = snapshot.one_shot;
    let chatter = snapshot
        .activity
        .filter(|_| snapshot.activity_line.is_some());
    data.snapshot = snapshot;
    data.sync_card(NSEvent::pressedMouseButtons() & 1 != 0);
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
    fn urgent_poses_mask_done_without_restarting_its_original_eight_seconds() {
        use super::super::tasks::LivePose;
        let bounds = rect(0., 0., 136., 168.);
        let now = Instant::now();
        let mut data = visible(State::Idle);
        let mut snap = data.snapshot.clone();
        snap.notice = Some(super::super::notice::Notice::AgentDone {
            text: "Done".into(),
            shown_at: chrono::Utc::now(),
        });
        data.set_notice(&snap, now);
        let start = data.notice_since.unwrap();
        let at = |s| start + Duration::from_secs(s);
        data.snapshot = snap.clone();
        for (second, pose, row) in [(1, LivePose::Waiting, 6), (5, LivePose::Error, 5)] {
            snap.live_pose = Some(pose);
            data.set_notice(&snap, at(second));
            data.snapshot = snap.clone();
            data.advance(at(second), bounds);
            assert!(!data.done_visible());
            assert_eq!(data.frame.0, row);
            assert_eq!(data.notice_since, Some(start));
            snap.live_pose = None;
            let end = at(if second == 1 { 2 } else { 9 });
            data.set_notice(&snap, end);
            data.snapshot = snap.clone();
            data.advance(end, bounds);
            if second == 1 {
                assert!(data.done_visible());
                assert_eq!(data.frame.0, 3);
                assert_eq!(data.advance(at(4), bounds), Some(at(8)));
            } else {
                assert!(!data.done_visible());
                assert_eq!(data.notice_since, None);
            }
        }
    }

    #[test]
    fn urgent_bubbles_match_web_durations_and_tool_copy_while_keeping_pose() {
        use super::super::tasks::{LivePose, TaskPhase};
        let bounds = rect(0., 0., 136., 168.);
        let now = Instant::now();
        let ms = |t| now + Duration::from_millis(t);
        let mut data = visible(State::Idle);
        data.snapshot.bubbles = false; // Urgent bubbles show even when idle chatter is off.

        // 1. Waiting bubble lasts 6s with tool name; expiry preserves pose row 6 and does not replay.
        let mut snap = data.snapshot.clone();
        snap.live_pose = Some(LivePose::Waiting);
        snap.live_counts.waiting = 1;
        snap.live_counts.total = 1;
        snap.live_tasks = vec![super::super::card::tests::approval("t1")];
        data.sync_urgent(&snap, now);
        data.snapshot = snap.clone();
        data.advance(now, bounds);
        assert_eq!(
            data.urgent_bubble_text(),
            Some(crate::i18n::current().live_waiting("Codex"))
        );
        data.advance(ms(5999), bounds);
        assert!(data.urgent_bubble_text().is_some());
        data.advance(ms(6000), bounds);
        assert_eq!(data.urgent_bubble_text(), None);
        assert_eq!(data.snapshot.live_pose, Some(LivePose::Waiting));
        assert_eq!(data.frame.0, 6);
        // Heartbeat with the same task + request_id must not replay the expired bubble.
        data.sync_urgent(&snap, ms(6500));
        assert_eq!(data.urgent_bubble_text(), None);

        // 2. A new approval request replays a fresh 6s bubble.
        snap.live_tasks[0].approval.as_mut().unwrap().request_id = "r2".into();
        data.sync_urgent(&snap, ms(7000));
        data.snapshot = snap.clone();
        assert_eq!(
            data.urgent_bubble_text(),
            Some(crate::i18n::current().live_waiting("Codex"))
        );

        // 3. Error bubble lasts 10s with tool name and preserves pose row 5 on expiry.
        let mut err_task = super::super::card::tests::approval("e1");
        err_task.tool = "qoder";
        err_task.tool_label = "Qoder".into();
        err_task.phase = TaskPhase::Error;
        err_task.approval = None;
        snap.live_pose = Some(LivePose::Error);
        snap.live_counts.waiting = 0;
        snap.live_counts.error = 1;
        snap.live_tasks = vec![err_task];
        data.sync_urgent(&snap, ms(8000));
        data.snapshot = snap.clone();
        data.advance(ms(8000), bounds);
        assert_eq!(
            data.urgent_bubble_text(),
            Some(crate::i18n::current().live_error("Qoder"))
        );
        data.advance(ms(17999), bounds);
        assert!(data.urgent_bubble_text().is_some());
        data.advance(ms(18000), bounds);
        assert_eq!(data.urgent_bubble_text(), None);
        assert_eq!(data.snapshot.live_pose, Some(LivePose::Error));
        assert_eq!(data.frame.0, 5);
        data.sync_urgent(&snap, ms(19000));
        assert_eq!(data.urgent_bubble_text(), None);

        // 4. Clearing live_pose clears urgent key so a later urgent task shows again.
        snap.live_pose = None;
        snap.live_counts.error = 0;
        snap.live_counts.total = 0;
        snap.live_tasks.clear();
        data.sync_urgent(&snap, ms(20000));
        data.snapshot = snap.clone();
        assert_eq!(data.urgent_bubble_text(), None);
        snap.live_pose = Some(LivePose::Error);
        data.sync_urgent(&snap, ms(21000));
        assert_eq!(
            data.urgent_bubble_text(),
            Some(crate::i18n::current().live_error("AI"))
        );
    }

    #[test]
    fn lost_release_settles_drag_and_held_entry_does_not_open_or_poison_hover() {
        let bounds = rect(0., 0., 136., 168.);
        let mut data = visible(State::Idle);
        let now = Instant::now();
        data.drag = Some(Drag {
            start: NSPoint::ZERO,
            origin: NSPoint::ZERO,
            last_x: 2.,
            running: Some((now, 1)),
        });
        data.recover_release(now, true);
        data.advance(now, bounds);
        assert_eq!(data.frame.0, 1);
        data.recover_release(now, false);
        assert!(data.drag.is_none());
        assert_eq!(data.save_at, Some(now + SETTLE));
        data.advance(now, bounds);
        assert_eq!(data.frame.0, 0);
        data.snapshot
            .live_tasks
            .push(super::super::card::tests::approval("first"));
        data.sync_card(true);
        data.advance(now + HOVER, bounds);
        assert!(!data.card.open);
        data.card.pointer(Pointer::PetEnter, now);
        data.advance(now + HOVER, bounds);
        assert!(data.card.open);
    }

    #[test]
    fn visible_hud_requests_one_arming_repaint_and_waiting_waves_stop_when_reduced() {
        let mut data = visible(State::Attention);
        data.snapshot.live_pose = Some(super::super::tasks::LivePose::Waiting);
        data.snapshot
            .live_tasks
            .push(super::super::card::tests::approval("first"));
        data.sync_card(false);
        let now = Instant::now();
        let bounds = rect(0., 0., 136., 168.);
        data.burst = None;
        let armed = now + super::super::tasks::ARM;
        assert_eq!(data.advance(now, bounds), Some(armed));
        assert!(!data.hud_armed);
        data.hud_dirty = false;
        let wave = now + Duration::from_secs(12);
        assert_eq!(data.advance(armed, bounds), Some(wave));
        assert!(data.hud_armed && data.hud_dirty);
        data.hud_dirty = false;
        data.advance(wave, bounds);
        assert_eq!(data.frame.0, 3);
        assert!(!data.hud_dirty);
        data.reduced = true;
        assert_eq!(data.advance(wave + Duration::from_secs(12), bounds), None);
        assert_eq!(data.frame.0, 6);
        data.suspended = LOCK;
        data.advance(wave + Duration::from_secs(13), bounds);
        assert!(!data.card.open && !data.hud_armed);
    }

    #[test]
    fn hud_placement_shift_rearms_while_animation_ticks_keep_allow_armed() {
        let mut data = visible(State::Attention);
        data.snapshot.live_pose = Some(super::super::tasks::LivePose::Waiting);
        data.snapshot
            .live_tasks
            .push(super::super::card::tests::approval("first"));
        data.snapshot.live_counts.total = 1;
        data.snapshot.live_counts.waiting = 1;
        data.sync_card(false);
        let now = Instant::now();
        let bounds = rect(0., 0., 136., 168.);
        let visible_frame = rect(0., 0., 1200., 800.);
        let (_, above) = render::hud_frame_placement(
            rect(800., 100., 136., 168.),
            visible_frame,
            render::hud_size(&data.snapshot),
        );
        assert!(above.above);
        data.apply_placement(above);
        data.advance(now, bounds);
        assert!(!data.hud_armed);
        // Animation frames with identical placement must never reset the 400ms timer.
        for step in [100, 200, 300, 399] {
            data.apply_placement(above);
            data.advance(now + Duration::from_millis(step), bounds);
            assert!(!data.hud_armed);
        }
        data.apply_placement(above);
        data.advance(now + Duration::from_millis(400), bounds);
        assert!(data.hud_armed);
        // Waiting wave animation tick at 12s keeps Allow armed when card did not move.
        data.apply_placement(above);
        data.advance(now + Duration::from_secs(12), bounds);
        assert!(data.hud_armed);
        // Flipping card below pet or shifting its screen rect re-arms Allow for 400ms.
        let (_, below) = render::hud_frame_placement(
            rect(800., 620., 136., 168.),
            visible_frame,
            render::hud_size(&data.snapshot),
        );
        assert!(!below.above);
        data.apply_placement(below);
        let rearm = now + Duration::from_secs(13);
        data.advance(rearm, bounds);
        assert!(!data.hud_armed && data.hud_dirty);
        data.advance(rearm + Duration::from_millis(399), bounds);
        assert!(!data.hud_armed);
        data.advance(rearm + Duration::from_millis(400), bounds);
        assert!(data.hud_armed);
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
