//! D087. Only the reporter advances this clock. Snapshot reads, drawing and
//! taps never manufacture usage or affect today's XP.
use super::model::State;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Temperament {
    Lively,
    #[default]
    Normal,
    Quiet,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Activity {
    Work,
    Focus,
    Stretch,
    Look,
    Sit,
    Drink,
    Eat,
    Play,
    Lie,
    Sleep,
    Yawn,
}

pub(super) struct Life {
    pub current: Option<Activity>,
    end: Option<Instant>,
    tapped_at: Option<Instant>,
    mode: Temperament,
    random: u64,
    last_line: Option<Instant>,
}

impl Default for Life {
    fn default() -> Self {
        Self::new(getrandom::u64().unwrap_or(1))
    }
}

impl Life {
    fn new(seed: u64) -> Self {
        Self {
            current: None,
            end: None,
            tapped_at: None,
            mode: Temperament::Normal,
            random: seed,
            last_line: None,
        }
    }
    fn between(&mut self, low: u64, high: u64) -> u64 {
        self.random = self
            .random
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1);
        low + (self.random >> 32) % (high - low + 1)
    }
    fn choose(&mut self, minute: u32) -> Activity {
        use Activity::*;
        if self.mode == Temperament::Quiet {
            return Sit;
        }
        let meal = (690..810).contains(&minute) || (1050..1170).contains(&minute);
        let options = [
            (Sit, 9),
            (Look, 2),
            (Drink, if (480..600).contains(&minute) { 4 } else { 2 }),
            (Eat, if meal { 6 } else { 2 }),
            (
                Play,
                if self.mode == Temperament::Lively {
                    4
                } else {
                    2
                },
            ),
        ];
        let allowed = || {
            options
                .into_iter()
                .filter(|(a, _)| *a == Sit || Some(*a) != self.current)
        };
        let total = allowed().map(|(_, w)| w).sum();
        let mut ticket = self.between(1, total);
        for (a, w) in options {
            if a != Sit && Some(a) == self.current {
                continue;
            }
            if ticket <= w {
                return a;
            }
            ticket -= w;
        }
        unreachable!()
    }
    fn enter(&mut self, a: Activity, now: Instant) {
        use Activity::*;
        let (min, max) = match a {
            Stretch => (3, 4),
            Yawn => (2, 3),
            Lie | Sit => (120, 300),
            Look => (5, 15),
            Eat => (40, 90),
            Drink => (20, 40),
            Play => (5, 10),
            Work | Focus | Sleep => (0, 0),
        };
        let lively =
            self.mode == Temperament::Lively && matches!(a, Sit | Look | Eat | Drink | Play);
        self.current = Some(a);
        self.end = (max > 0).then(|| {
            now + Duration::from_millis(self.between(min, max) * if lively { 500 } else { 1000 })
        });
    }
    pub fn tap_sleep(&mut self, now: Instant) {
        if self.current == Some(Activity::Sleep) {
            self.tapped_at = Some(now);
            self.enter(Activity::Yawn, now);
        }
    }

    /// High priority states mask the existing schedule. On resumption, expired
    /// deadlines are evaluated once; missed activities are never replayed.
    pub fn advance(
        &mut self,
        now: Instant,
        state: State,
        inactive: Duration,
        minute: u32,
        mode: Temperament,
    ) -> Option<Instant> {
        use Activity::*;
        if !matches!(
            state,
            State::Working | State::Thinking | State::Idle | State::Sleeping
        ) {
            return None;
        }
        let busy = matches!(state, State::Working | State::Thinking);
        let mode_changed = self.mode != mode;
        self.mode = mode;
        if busy {
            self.tapped_at = None;
        }
        if self.current == Some(Yawn) && self.end.is_some_and(|end| end > now) {
            return self.end;
        }
        let inactive = self.tapped_at.map_or(inactive, |at| {
            now.saturating_duration_since(at).min(inactive)
        });
        let threshold = Duration::from_secs(if (360..1380).contains(&minute) {
            1800
        } else {
            900
        });
        let next = if busy {
            if self.current == Some(Sleep) {
                Yawn
            } else if state == State::Working {
                Work
            } else {
                Focus
            }
        } else if state == State::Sleeping && self.tapped_at.is_none()
            || self.current == Some(Sleep)
        {
            Sleep
        } else if inactive >= threshold || self.current == Some(Lie) {
            if self.current == Some(Lie) && self.end.is_none_or(|end| end <= now) {
                Sleep
            } else {
                Lie
            }
        } else if mode != Temperament::Quiet && matches!(self.current, Some(Work | Focus)) {
            Stretch
        } else if self.end.is_some_and(|end| end > now) && !mode_changed {
            self.current.expect("only a scheduled activity has an end")
        } else {
            self.choose(minute)
        };
        if self.current != Some(next)
            || self.end.is_some_and(|end| end <= now)
            || (mode_changed && next == Sit)
        {
            self.enter(next, now);
        }
        if !busy && !matches!(next, Sleep | Lie) {
            let lie_at = now + threshold.saturating_sub(inactive);
            Some(self.end.map_or(lie_at, |at| at.min(lie_at)))
        } else {
            self.end
        }
    }

    pub fn visible(&self, state: State, notice: bool) -> Option<Activity> {
        (!notice
            && matches!(
                state,
                State::Idle | State::Sleeping | State::Working | State::Thinking
            ))
        .then_some(self.current)
        .flatten()
    }
    pub fn chatter(&mut self, now: Instant, activity: Activity) -> Option<&'static str> {
        let line = activity.line()?;

        if self
            .last_line
            .is_some_and(|at| now.saturating_duration_since(at) < Duration::from_secs(600))
            || self.between(0, 2) != 0
        {
            return None;
        }
        self.last_line = Some(now);
        Some(line)
    }
}

impl Activity {
    pub(super) fn line(self) -> Option<&'static str> {
        Some(match self {
            Activity::Drink => crate::i18n::current().drink(),
            Activity::Eat => crate::i18n::current().eat(),
            Activity::Sleep => crate::i18n::current().sleepy(),
            _ => return None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::model::{RECENT, Signals};
    use super::*;
    use Activity::*;
    const NORMAL: Temperament = Temperament::Normal;

    #[test]
    fn active_to_idle_to_bed_and_back_preserves_the_state_contract() {
        let t = Instant::now();
        let mut life = Life::new(123);
        let mut tick = |s: u64, age: Duration, minute, mode| {
            let state = Signals {
                inactive_for: age,
                today_active: Some(true),
                ..Default::default()
            }
            .state();
            let next = life.advance(t + Duration::from_secs(s), state, age, minute, mode);
            (state, life.visible(state, false).unwrap(), next)
        };
        assert_eq!(tick(0, RECENT, 720, NORMAL).1, Work);
        let (state, a, end) = tick(1, RECENT + Duration::from_millis(1), 720, NORMAL);
        assert_eq!((state, a), (State::Idle, Stretch));
        assert!((3..=4).contains(&(end.unwrap() - t - Duration::from_secs(1)).as_secs()));
        assert_eq!(
            tick(10, Duration::from_secs(100), 720, Temperament::Quiet).1,
            Sit
        );
        assert_eq!(
            tick(1709, Duration::from_secs(1799), 720, Temperament::Quiet).1,
            Sit
        );
        assert_eq!(tick(1710, Duration::from_secs(1800), 720, NORMAL).1, Lie);
        assert_eq!(tick(2011, Duration::from_secs(2101), 720, NORMAL).1, Sleep);
        assert_eq!(tick(2100, Duration::ZERO, 720, NORMAL).1, Yawn);
        assert_eq!(tick(2104, Duration::from_secs(4), 720, NORMAL).1, Work);
    }

    #[test]
    fn night_lie_click_wake_and_interruptions() {
        let mut life = Life::new(7);
        let t = Instant::now();
        let d = Duration::from_secs;
        life.advance(t, State::Idle, d(899), 0, Temperament::Quiet);
        assert_eq!(life.current, Some(Sit));
        let end = life
            .advance(t + d(1), State::Idle, d(900), 0, Temperament::Quiet)
            .unwrap();
        assert_eq!(life.current, Some(Lie));
        assert!((120..=300).contains(&(end - t - d(1)).as_secs()));
        for high in [
            State::Attention,
            State::Exhausted,
            State::Paused,
            State::Celebrating,
        ] {
            assert_eq!(life.advance(t + d(10), high, d(910), 0, NORMAL), None);
            assert_eq!(life.visible(high, false), None);
        }
        assert_eq!(life.visible(State::Idle, true), None);
        assert_eq!(life.visible(State::Idle, false), Some(Lie));
        life.advance(end, State::Idle, d(1210), 0, NORMAL);
        assert_eq!(life.current, Some(Sleep));
        // No use today still means sleeping in the state layer. A tap only resets this idle schedule.
        life.tap_sleep(end);
        life.advance(end, State::Sleeping, d(8000), 0, Temperament::Quiet);
        assert_eq!(life.current, Some(Yawn));
        life.advance(end + d(4), State::Sleeping, d(8004), 0, Temperament::Quiet);
        assert_eq!(life.current, Some(Sit));
        life.advance(
            end + d(900),
            State::Sleeping,
            d(8900),
            0,
            Temperament::Quiet,
        );
        assert_eq!(life.current, Some(Lie));
    }

    #[test]
    fn meals_mornings_and_lively_change_the_draw_and_quiet_only_sits() {
        let sample = |minute, mode| {
            let mut life = Life::new(42);
            life.mode = mode;
            let mut counts = [0; 3];
            for _ in 0..20_000 {
                let a = life.choose(minute);
                assert!(a == Sit || Some(a) != life.current);
                life.current = Some(a);
                for (i, act) in [Eat, Drink, Play].into_iter().enumerate() {
                    counts[i] += u32::from(a == act);
                }
            }
            counts
        };
        let base = sample(840, NORMAL);
        for meal in [690, 809, 1050, 1169] {
            assert!(sample(meal, NORMAL)[0] > base[0] * 18 / 10);
        }
        assert_eq!(sample(810, NORMAL), base);
        assert!(sample(540, NORMAL)[1] > base[1] * 14 / 10);
        assert!(sample(840, Temperament::Lively)[2] > base[2] * 14 / 10);
        assert_eq!(sample(720, Temperament::Quiet), [0, 0, 0]);
        let t = Instant::now();
        for a in [Sit, Look, Drink, Eat, Play] {
            let mut normal = Life::new(42);
            let mut lively = Life::new(42);
            lively.mode = Temperament::Lively;
            normal.enter(a, t);
            lively.enter(a, t);
            assert_eq!((lively.end.unwrap() - t) * 2, normal.end.unwrap() - t);
        }
    }
    #[test]
    fn chatter_has_a_ten_minute_cooldown() {
        let mut life = Life::new(42);
        let t = Instant::now();
        assert!((0..100).any(|_| life.chatter(t, Drink).is_some()));
        assert!((0..100).all(|_| life.chatter(t + Duration::from_secs(599), Sleep).is_none()));
        assert!((0..100).any(|_| life.chatter(t + Duration::from_secs(600), Eat).is_some()));
    }
}
