//! The native and WebView cards share one event-driven clock. No polling,
//! timer tasks per mouse event, or OS calls while the model is borrowed.
use super::tasks::{LiveCounts, PublicLiveTask, TaskPhase, public_approval_is_ambiguous};
use std::time::{Duration, Instant};

pub(super) const HOVER: Duration = Duration::from_millis(300);
pub(super) const ROWS: usize = 4;
const BRIDGE: Duration = Duration::from_millis(180);
const PIN: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pointer {
    PetEnter,
    PetLeave,
    CardEnter,
    CardLeave,
    Pin,
    Close,
}

impl Pointer {
    pub fn parse(label: &str, source: &str, state: &str) -> Option<Self> {
        let pet = match (label, source) {
            (super::LABEL, "pet") => true,
            ("pet-card", "card") => false,
            _ => return None,
        };
        Some(match state {
            "enter" if pet => Self::PetEnter,
            "leave" if pet => Self::PetLeave,
            "enter" => Self::CardEnter,
            "leave" => Self::CardLeave,
            "pin" => Self::Pin,
            "unpin" => Self::Close,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct LayoutFingerprint {
    /// Height class of each visible row (up to `ROWS`): `true` when the row
    /// renders an approval action block, `false` for a compact row.
    rows: Vec<bool>,
    /// Whether the `+N background tasks` overflow line is displayed.
    overflow: bool,
}

impl LayoutFingerprint {
    fn from_snapshot(tasks: &[PublicLiveTask], total_tasks: usize) -> Self {
        let rows: Vec<bool> = tasks
            .iter()
            .take(ROWS)
            .map(|task| task.phase == TaskPhase::WaitingApproval && task.approval.is_some())
            .collect();
        let overflow = total_tasks.max(tasks.len()) > rows.len();
        Self { rows, overflow }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Placement {
    pub above: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Default)]
pub(super) struct CardState {
    available: bool,
    pub open: bool,
    pet_inside: bool,
    card_inside: bool,
    busy: bool,
    hover_at: Option<Instant>,
    close_at: Option<Instant>,
    pinned_until: Option<Instant>,
    arm_at: Option<Instant>,
    // Only opaque request IDs, never labels, host information or payloads.
    requests: Vec<(usize, String, String)>,
    layout: LayoutFingerprint,
    placement: Option<Placement>,
}

impl CardState {
    pub fn sync(&mut self, tasks: &[PublicLiveTask], counts: LiveCounts, interactive: bool) {
        if !interactive || tasks.is_empty() {
            let busy = self.busy;
            *self = Self::default();
            self.busy = busy;
            return;
        }
        self.available = true;
        let layout = LayoutFingerprint::from_snapshot(tasks, usize::from(counts.total));
        let requests: Vec<_> = tasks
            .iter()
            .enumerate()
            .filter_map(|(row, task)| {
                let a = task.approval.as_ref()?;
                (task.phase == TaskPhase::WaitingApproval
                    && a.can_inline_allow
                    && !a.high_risk
                    && !public_approval_is_ambiguous(task, tasks, counts))
                .then(|| (row, task.id.clone(), a.request_id.clone()))
            })
            .collect();
        // Moving an existing request into a different hit region re-arms it
        // but must not reopen a card that the user explicitly closed.
        if requests.iter().any(|(_, id, req)| {
            !self
                .requests
                .iter()
                .any(|(_, old_id, old_req)| old_id == id && old_req == req)
        }) {
            self.open = true;
            self.hover_at = None;
            self.close_at = None;
        } else if !self.requests.is_empty()
            && requests.is_empty()
            && self.pinned_until.is_none()
            && !self.pet_inside
            && !self.card_inside
        {
            self.close();
        }
        if self.requests != requests || self.layout != layout {
            self.reset_arm();
        }
        self.requests = requests;
        self.layout = layout;
    }

    pub fn close(&mut self) {
        // Keep the request set: a redraw (including arming) must not undo ×.
        self.reset_arm();
        self.open = false;
        self.card_inside = false;
        self.hover_at = None;
        self.close_at = None;
        self.pinned_until = None;
        self.placement = None;
    }

    /// Records the resolved screen geometry (above/below + final rect).
    /// Returns `true` and re-arms whenever an already-positioned card shifts.
    pub fn set_placement(&mut self, placement: Placement) -> bool {
        if self.placement == Some(placement) {
            return false;
        }
        let changed = self.placement.is_some();
        self.placement = Some(placement);
        if changed {
            self.reset_arm();
        }
        changed
    }

    #[cfg(target_os = "macos")]
    pub fn hover_pending(&self) -> bool {
        self.hover_at.is_some()
    }

    pub fn pointer(&mut self, event: Pointer, now: Instant) {
        if !self.available {
            return;
        }
        match event {
            Pointer::PetEnter => {
                self.close_at = None;
                if !self.pet_inside && !self.open {
                    self.hover_at = Some(now + HOVER);
                }
                self.pet_inside = true;
            }
            Pointer::CardEnter if self.open => {
                self.card_inside = true;
                self.close_at = None;
            }
            Pointer::CardEnter => {}
            Pointer::PetLeave | Pointer::CardLeave => {
                if event == Pointer::PetLeave {
                    self.pet_inside = false;
                    self.hover_at = None;
                } else {
                    self.card_inside = false;
                }
                if self.open && !self.pet_inside && !self.card_inside && self.pinned_until.is_none()
                {
                    self.close_at = Some(now + BRIDGE);
                }
            }
            Pointer::Pin if self.pinned_until.is_none() => {
                self.open = true;
                self.hover_at = None;
                self.close_at = None;
                self.pinned_until = Some(now + PIN);
            }
            Pointer::Pin | Pointer::Close => self.close(),
        }
    }

    pub fn advance(&mut self, now: Instant) -> Option<Instant> {
        if self
            .close_at
            .or(self.pinned_until)
            .is_some_and(|at| at <= now)
        {
            self.close();
        }
        if self.hover_at.is_some_and(|at| at <= now) {
            self.hover_at = None;
            self.open = self.pet_inside;
        }
        if self.open && !self.busy && !self.requests.is_empty() {
            self.arm_at.get_or_insert(now + super::tasks::ARM);
        }
        self.deadline()
            .into_iter()
            .chain(self.arm_at.filter(|at| *at > now))
            .min()
    }

    pub fn armed(&self, now: Instant) -> bool {
        self.open && !self.busy && self.arm_at.is_some_and(|at| now >= at)
    }

    pub fn allows(&self, task: &str, request: &str, now: Instant) -> bool {
        self.armed(now)
            && self
                .requests
                .iter()
                .any(|(row, id, req)| *row < ROWS && id == task && req == request)
    }

    /// Guards card actions against concurrent re-entry and clears arming while
    /// an action runs (matching Mac `hud_busy`).
    #[cfg(any(not(target_os = "macos"), test))]
    pub fn try_begin_action(
        &mut self,
        allow_check: Option<(&str, &str)>,
        visible: bool,
        now: Instant,
    ) -> bool {
        if self.busy {
            return false;
        }
        if let Some((task, request)) = allow_check
            && (!visible || !self.allows(task, request, now))
        {
            return false;
        }
        self.busy = true;
        self.reset_arm();
        true
    }

    #[cfg(any(not(target_os = "macos"), test))]
    pub fn end_action(&mut self, now: Instant, visible: bool) {
        self.busy = false;
        self.reset_arm();
        if visible && self.open && !self.requests.is_empty() {
            self.advance(now);
        }
    }

    pub fn reset_arm(&mut self) {
        self.arm_at = None;
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.hover_at.or(self.close_at).or(self.pinned_until)
    }
}

/// Top-down coordinates relative to the work area's origin, plus whether the
/// card was placed above the pet (`true`) or flipped below (`false`).
pub(super) fn origin_with_side(
    pet: [f64; 4],
    area: [f64; 2],
    size: [f64; 2],
    gap: f64,
) -> (f64, f64, bool) {
    let [x, y, w, h] = pet;
    let [cw, ch] = size;
    let left = x + (w - cw) / 2.;
    let above = y >= ch + gap;
    let top = if above { y - ch - gap } else { y + h + gap };
    (
        left.clamp(0., (area[0] - cw).max(0.)),
        top.clamp(0., (area[1] - ch).max(0.)),
        above,
    )
}

#[cfg(test)]
pub(super) fn origin(pet: [f64; 4], area: [f64; 2], size: [f64; 2], gap: f64) -> (f64, f64) {
    let (x, y, _) = origin_with_side(pet, area, size, gap);
    (x, y)
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::tasks::{Channel, PublicApproval};
    use super::*;

    pub(in crate::pet) fn approval(id: &str) -> PublicLiveTask {
        PublicLiveTask {
            id: id.into(),
            channel: Channel::Hook,
            tool: "codex",
            tool_label: "Codex".into(),
            title: String::new(),
            project: Some("Project".into()),
            subagents: 0,
            phase: TaskPhase::WaitingApproval,
            elapsed_secs: 0,
            approval: Some(PublicApproval {
                request_id: id.into(),
                action_label: "Read".into(),
                can_inline_allow: true,
                can_inline_deny: true,
                high_risk: false,
                armed: false,
            }),
        }
    }

    fn live_counts(tasks: &[PublicLiveTask], total: u16) -> LiveCounts {
        let mut counts = LiveCounts {
            total,
            ..Default::default()
        };
        for task in tasks {
            match task.phase {
                TaskPhase::WaitingApproval | TaskPhase::WaitingInput => counts.waiting += 1,
                TaskPhase::Error => counts.error += 1,
                TaskPhase::Running => counts.running += 1,
                TaskPhase::Completed => {}
            }
        }
        counts
    }

    #[test]
    fn hover_bridges_both_directions_pin_expires_and_click_toggles() {
        use Pointer::*;
        let mut card = CardState::default();
        let now = Instant::now();
        let t = |ms| now + Duration::from_millis(ms);
        card.pointer(Pin, now);
        assert!(!card.open);
        let mut task = approval("a");
        task.approval = None;
        task.phase = TaskPhase::Running;
        let running = [task];
        card.sync(&running, live_counts(&running, 1), true);
        card.pointer(PetEnter, now);
        assert_eq!(card.advance(t(299)), Some(t(300)));
        assert!(!card.open);
        card.advance(t(300));
        assert!(card.open);
        card.pointer(PetLeave, t(301));
        assert_eq!(card.deadline(), Some(t(481)));
        card.pointer(CardEnter, t(480));
        assert_eq!(card.advance(t(600)), None);
        card.pointer(CardLeave, t(601));
        card.pointer(PetEnter, t(650));
        card.pointer(PetLeave, t(651));
        card.advance(t(830));
        assert!(card.open);
        card.advance(t(831));
        assert!(!card.open);
        card.pointer(Pin, t(900));
        card.pointer(CardEnter, t(901));
        assert_eq!(card.advance(t(15900)), None);
        assert!(!card.open);
        card.pointer(Pin, t(16000));
        card.pointer(Pin, t(16002));
        assert!(!card.open);
    }

    #[test]
    fn arming_is_not_a_new_approval_but_an_additional_request_is() {
        let mut card = CardState::default();
        let mut tasks = vec![approval("a")];
        card.sync(&tasks, live_counts(&tasks, 1), false);
        assert!(!card.open);
        card.sync(&tasks, live_counts(&tasks, 1), true);
        assert!(card.open);
        card.close();
        tasks[0].approval.as_mut().unwrap().armed = true;
        card.sync(&tasks, live_counts(&tasks, 1), true);
        assert!(!card.open);
        let mut b = approval("b");
        b.project = Some("Other".into());
        tasks.push(b);
        card.sync(&tasks, live_counts(&tasks, 2), true);
        assert!(card.open);
        card.sync(&[], LiveCounts::default(), true);
        assert!(!card.open && card.deadline().is_none());
        tasks.truncate(1);
        tasks[0].approval.as_mut().unwrap().high_risk = true;
        card.sync(&tasks, live_counts(&tasks, 1), true);
        assert!(!card.open);
    }

    #[test]
    fn allow_rearms_after_hide_request_replacement_and_in_flight_action() {
        let mut card = CardState::default();
        let now = Instant::now();
        let ms = |t| now + Duration::from_millis(t);
        let initial = [approval("a")];
        card.sync(&initial, live_counts(&initial, 1), true);
        assert_eq!(card.advance(now), Some(ms(400)));
        assert!(!card.armed(ms(399)) && card.armed(ms(400)));
        assert!(card.allows("a", "a", ms(400)));
        assert!(!card.allows("a", "wrong", ms(400)));
        card.close();
        card.pointer(Pointer::Pin, ms(800));
        card.advance(ms(800));
        assert!(!card.armed(ms(1199)) && card.armed(ms(1200)));
        let mut next = approval("a");
        next.approval.as_mut().unwrap().request_id = "new".into();
        let replaced = [next];
        card.sync(&replaced, live_counts(&replaced, 1), true);
        card.advance(ms(1300));
        assert!(!card.allows("a", "a", ms(1700)));
        assert!(card.allows("a", "new", ms(1700)));
        assert!(!card.armed(ms(1699)) && card.armed(ms(1700)));
        card.reset_arm();
        assert!(!card.armed(ms(4000)));
        card.advance(ms(4000));
        assert!(!card.armed(ms(4399)) && card.armed(ms(4400)));
    }

    #[test]
    fn pointer_is_bound_to_exact_source_and_label() {
        for (label, source) in [
            ("pet", "card"),
            ("pet-card", "pet"),
            ("main", "card"),
            ("pet", "other"),
        ] {
            assert!(Pointer::parse(label, source, "enter").is_none());
        }
        assert_eq!(
            Pointer::parse("pet", "pet", "enter"),
            Some(Pointer::PetEnter)
        );
        assert_eq!(
            Pointer::parse("pet-card", "card", "unpin"),
            Some(Pointer::Close)
        );
        assert!(Pointer::parse("pet", "pet", "allow").is_none());
    }

    #[test]
    fn edge_placement_prefers_above_and_flips_below() {
        let place = |x, y| origin([x, y, 100., 120.], [800., 600.], [268., 220.], 6.);
        assert_eq!(place(0., 230.), (0., 4.));
        assert_eq!(place(700., 0.), (532., 126.));
        assert_eq!(place(300., 350.), (216., 124.));
    }

    #[test]
    fn layout_changes_rearm_allow_even_when_inline_requests_are_unchanged() {
        let mut card = CardState::default();
        let now = Instant::now();
        let ms = |t| now + Duration::from_millis(t);
        let mut running = approval("run");
        running.phase = TaskPhase::Running;
        running.approval = None;
        let base_pos = Placement {
            above: true,
            x: 500,
            y: 300,
            width: 268,
            height: 206,
        };
        let two = [approval("a"), running.clone()];
        card.sync(&two, live_counts(&two, 2), true);
        assert!(!card.set_placement(base_pos));
        card.advance(now);
        assert!(card.allows("a", "a", ms(400)));

        // Pure elapsed-time updates and unchanged placement keep Allow armed.
        let mut ticked = approval("a");
        ticked.elapsed_secs = 42;
        let two_ticked = [ticked.clone(), running.clone()];
        card.sync(&two_ticked, live_counts(&two_ticked, 2), true);
        assert!(!card.set_placement(base_pos));
        assert!(card.allows("a", "a", ms(401)));

        // 1. Removing a sibling Running row changes visible row count and card height.
        let one = [ticked.clone()];
        card.sync(&one, live_counts(&one, 1), true);
        card.advance(ms(500));
        assert!(!card.allows("a", "a", ms(899)));
        assert!(card.allows("a", "a", ms(900)));

        // 2. Adding an overflow line (+N background tasks) changes card height.
        let rows4 = vec![
            ticked.clone(),
            running.clone(),
            running.clone(),
            running.clone(),
        ];
        card.sync(&rows4, live_counts(&rows4, 4), true);
        card.advance(ms(1000));
        assert!(card.allows("a", "a", ms(1400)));
        card.sync(&rows4, live_counts(&rows4, 5), true);
        card.advance(ms(1500));
        assert!(!card.allows("a", "a", ms(1899)));
        assert!(card.allows("a", "a", ms(1900)));

        // 3. Row 0 above Row 1 switching between compact WaitingInput and tall high-risk
        //    WaitingApproval keeps row indices (0, 1) identical but shifts Row 1 vertically.
        let mut top = approval("top");
        top.project = Some("Top".into());
        top.phase = TaskPhase::WaitingInput;
        top.approval = None;
        let pair = [top.clone(), ticked.clone()];
        card.sync(&pair, live_counts(&pair, 2), true);
        card.advance(ms(2000));
        assert!(card.allows("a", "a", ms(2400)));
        let mut top_tall = approval("top");
        top_tall.project = Some("Top".into());
        top_tall.approval.as_mut().unwrap().high_risk = true;
        top_tall.approval.as_mut().unwrap().can_inline_allow = false;
        let pair_tall = [top_tall, ticked.clone()];
        card.sync(&pair_tall, live_counts(&pair_tall, 2), true);
        card.advance(ms(2500));
        assert!(!card.allows("a", "a", ms(2899)));
        assert!(card.allows("a", "a", ms(2900)));

        // 4. Flipping above -> below the pet or shifting final screen position re-arms.
        let flipped = Placement {
            above: false,
            ..base_pos
        };
        assert!(card.set_placement(flipped));
        card.advance(ms(3000));
        assert!(!card.allows("a", "a", ms(3399)));
        assert!(card.allows("a", "a", ms(3400)));
        let moved = Placement {
            x: base_pos.x + 20,
            ..flipped
        };
        assert!(card.set_placement(moved));
        card.advance(ms(3500));
        assert!(!card.allows("a", "a", ms(3899)));
        assert!(card.allows("a", "a", ms(3900)));
    }

    #[test]
    fn card_blocks_ambiguous_allow_and_guards_concurrent_actions() {
        let mut card = CardState::default();
        let now = Instant::now();
        let ms = |t| now + Duration::from_millis(t);

        // Missing project is blocked by CardState::allows even if can_inline_allow is true.
        let mut no_proj = approval("np");
        no_proj.project = None;
        let tasks = [no_proj];
        card.sync(&tasks, live_counts(&tasks, 1), true);
        card.pointer(Pointer::Pin, now);
        card.advance(now);
        assert!(!card.allows("np", "np", ms(500)));

        // Duplicate across row 0 and row 4 (outside the 4-row display) blocks row 0.
        let mut u1 = approval("u1");
        u1.project = Some("One".into());
        let mut u2 = approval("u2");
        u2.project = Some("Two".into());
        let mut u3 = approval("u3");
        u3.project = Some("Three".into());
        let five = [approval("d1"), u1, u2, u3, approval("d2")];
        card.sync(&five, live_counts(&five, 5), true);
        card.advance(ms(600));
        assert!(!card.allows("d1", "d1", ms(1100)));
        assert!(card.allows("u1", "u1", ms(1100)));

        // Waiting count exceeding projected waiting blocks every inline allow.
        let single = [approval("ok")];
        let mut overflow = live_counts(&single, 9);
        overflow.waiting = 9;
        card.sync(&single, overflow, true);
        card.pointer(Pointer::Pin, ms(1200));
        card.advance(ms(1200));
        assert!(!card.allows("ok", "ok", ms(1700)));

        // Action guard: requires visible card for Allow, resets arming before and after
        // focus/dismiss/decide, and rejects concurrent re-entry while busy.
        card.sync(&single, live_counts(&single, 1), true);
        card.advance(ms(2000));
        assert!(card.allows("ok", "ok", ms(2400)));
        assert!(!card.try_begin_action(Some(("ok", "ok")), false, ms(2400)));
        assert!(card.try_begin_action(None, true, ms(2400)));
        assert!(!card.armed(ms(2400)));
        assert!(!card.try_begin_action(None, true, ms(2401)));
        assert!(!card.try_begin_action(Some(("ok", "ok")), true, ms(2900)));
        card.end_action(ms(2500), true);
        assert!(!card.allows("ok", "ok", ms(2899)));
        assert!(card.allows("ok", "ok", ms(2900)));
        assert!(card.try_begin_action(Some(("ok", "ok")), true, ms(2900)));
        assert!(!card.try_begin_action(Some(("ok", "ok")), true, ms(3400)));
        card.end_action(ms(3000), true);
        assert!(!card.allows("ok", "ok", ms(3399)));
        assert!(card.allows("ok", "ok", ms(3400)));
    }
}
