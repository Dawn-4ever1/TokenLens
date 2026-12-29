//! Pure pet preferences, snapshot contract and state/XP rules.
use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, Days, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

pub(super) const RECENT: Duration = Duration::from_secs(90);
pub(super) const SLEEP_AFTER: Duration = Duration::from_secs(2 * 60 * 60);
pub(super) const CELEBRATE_FOR: Duration = Duration::from_millis(2200);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Size {
    Small,
    #[default]
    Medium,
    Large,
}

impl Size {
    pub(super) fn dimensions(self) -> (f64, f64) {
        let scale = match self {
            Self::Small => 0.75,
            Self::Medium => 1.0,
            Self::Large => 1.25,
        };
        (136.0 * scale, 168.0 * scale)
    }
}

pub(super) fn slug(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SystemNotificationMode {
    #[default]
    Off,
    WhenOccluded,
    Always,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub enabled: bool,
    pub character: String,
    pub size: Size,
    pub bubbles: bool,
    pub agent_done_reminder: bool,
    pub t3_live_enabled: bool,
    pub hook_claude_enabled: bool,
    pub hook_codex_enabled: bool,
    pub hook_qoder_enabled: bool,
    pub inline_approval_enabled: bool,
    pub done_min_duration_secs: u64,
    pub sound_enabled: bool,
    pub system_notification_mode: SystemNotificationMode,
    pub idle_life: super::life::Temperament,
    pub growth_decorations: bool,
    pub hover_card: bool,
    pub click_through: bool,
    pub mac_all_spaces: bool,
}

impl Settings {
    pub(super) fn has_hooks(&self) -> bool {
        self.hook_claude_enabled || self.hook_codex_enabled || self.hook_qoder_enabled
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            character: "clawd".to_owned(),
            size: Size::Medium,
            bubbles: true,
            agent_done_reminder: true,
            t3_live_enabled: false,
            hook_claude_enabled: false,
            hook_codex_enabled: false,
            hook_qoder_enabled: false,
            inline_approval_enabled: false,
            done_min_duration_secs: 60,
            sound_enabled: false,
            system_notification_mode: SystemNotificationMode::Off,
            idle_life: Default::default(),
            growth_decorations: true,
            hover_card: true,
            click_through: false,
            mac_all_spaces: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Position {
    pub monitor: String,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Prefs {
    #[serde(flatten)]
    pub settings: Settings,
    pub positions: BTreeMap<String, Position>,
    pub last_monitor: Option<String>,
    pub high_water_xp: u64,
    pub growth_reset_through: Option<NaiveDate>,
}

impl Prefs {
    pub(super) fn load(dir: &Path) -> Self {
        let mut prefs = std::fs::read(dir.join("pet.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .filter(|prefs| slug(&prefs.settings.character))
            .unwrap_or_default();
        // Older clients could persist consent after the last uninstall.
        prefs.settings.inline_approval_enabled &= prefs.settings.has_hooks();
        prefs
    }

    pub(super) fn save(&self, dir: &Path) -> std::io::Result<()> {
        use std::io::Write;
        std::fs::create_dir_all(dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.write_all(b"\n")?;
        temp.as_file().sync_all()?;
        temp.persist(dir.join("pet.json"))?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Account,
    Local,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Attention,
    Exhausted,
    Paused,
    Celebrating,
    Thinking,
    Working,
    Sleeping,
    Idle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OneShot {
    LevelUp,
    FirstToday,
    Record,
}

#[derive(Default)]
pub(super) struct Signals {
    pub attention: bool,
    pub exhausted: bool,
    pub paused: bool,
    pub celebrating: bool,
    pub today_active: Option<bool>,
    pub today_total: Option<f64>,
    pub prior_daily_mean: Option<f64>,
    pub inactive_for: Duration,
}

#[cfg(target_os = "macos")]
impl PetSnapshot {
    pub(super) fn decoration_level(&self) -> u8 {
        if self.growth_decorations {
            self.growth.level
        } else {
            1
        }
    }
}

impl Signals {
    pub(super) fn state(&self) -> State {
        if self.attention {
            State::Attention
        } else if self.exhausted {
            State::Exhausted
        } else if self.paused {
            State::Paused
        } else if self.celebrating {
            State::Celebrating
        } else if self.inactive_for <= RECENT {
            // No prior history (mean 0) means "busier than usual" is unknown.
            if self
                .today_total
                .zip(self.prior_daily_mean)
                .is_some_and(|(today, mean)| mean > 0.0 && today >= mean)
            {
                State::Thinking
            } else {
                State::Working
            }
        } else if self.today_active == Some(false) || self.inactive_for > SLEEP_AFTER {
            State::Sleeping
        } else {
            State::Idle
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    pub tool: &'static str,
    pub label: String,
    pub used_percent: f64,
    pub resets_at: Option<DateTime<Utc>>,
}

pub(super) fn quota_windows(quotas: crate::quota::Quotas) -> Vec<Quota> {
    quotas
        .subscriptions
        .into_iter()
        .flat_map(|subscription| {
            subscription.windows.into_iter().map(move |window| {
                let period = match window.minutes {
                    Some(300) => crate::i18n::current().five_hours().to_owned(),
                    Some(10080) => crate::i18n::current().weekly().to_owned(),
                    Some(1440) => crate::i18n::current().daily().to_owned(),
                    Some(n) if n % 1440 == 0 => crate::i18n::current().days(n / 1440),
                    Some(n) => crate::i18n::current().minutes(n),
                    None => crate::i18n::current().quota().to_owned(),
                };
                let label = window
                    .scope
                    .map_or_else(|| period.clone(), |scope| format!("{period} · {scope}"));
                Quota {
                    tool: subscription.client,
                    label,
                    used_percent: window.used_percent,
                    resets_at: window.resets_at.and_then(|at| at.parse().ok()),
                }
            })
        })
        .collect()
}

pub(super) fn highest_quota(windows: &[Quota], now: DateTime<Utc>) -> Option<&Quota> {
    windows
        .iter()
        .filter(|quota| quota.resets_at.is_none_or(|at| at > now))
        .max_by(|a, b| a.used_percent.total_cmp(&b.used_percent))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Growth {
    pub xp: u64,
    pub level: u8,
    pub stage: &'static str,
    pub level_start_xp: u64,
    pub next_level_xp: Option<u64>,
    pub active_days: u64,
    pub current_streak: u64,
    pub longest_streak: u64,
    pub today_xp: u64,
}

fn levels() -> [(u64, &'static str); 5] {
    let lang = crate::i18n::current();
    [
        (0, lang.sprout()),
        (400, lang.apprentice()),
        (1600, lang.partner()),
        (4800, lang.master()),
        (12000, lang.old_friend()),
    ]
}

impl Default for Growth {
    fn default() -> Self {
        Self::from_days(&BTreeMap::new(), NaiveDate::MIN, 0, 0)
    }
}

const ATTENDANCE_XP: u64 = 100;
const STREAK_STEP_XP: u64 = 10;
const STREAK_CAP_XP: u64 = 50;
const TOKEN_TIERS: [TokenTier; 3] = [
    TokenTier {
        threshold: 1,
        xp: 50,
    },
    TokenTier {
        threshold: 100_000,
        xp: 50,
    },
    TokenTier {
        threshold: 1_000_000,
        xp: 75,
    },
];
const SESSION_XP: u64 = 5;
const SESSION_CAP_PER_DAY_XP: u64 = 25;

#[derive(Serialize)]
struct TokenTier {
    threshold: u64,
    xp: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Rules {
    attendance_xp: u64,
    streak_step_xp: u64,
    streak_cap_xp: u64,
    token_tiers: [TokenTier; 3],
    session_xp: u64,
    session_cap_per_day_xp: u64,
}

#[derive(Serialize)]
pub struct GrowthPanel {
    #[serde(flatten)]
    growth: Growth,
    rules: Rules,
}

impl From<Growth> for GrowthPanel {
    fn from(growth: Growth) -> Self {
        Self {
            growth,
            rules: Rules {
                attendance_xp: ATTENDANCE_XP,
                streak_step_xp: STREAK_STEP_XP,
                streak_cap_xp: STREAK_CAP_XP,
                token_tiers: TOKEN_TIERS,
                session_xp: SESSION_XP,
                session_cap_per_day_xp: SESSION_CAP_PER_DAY_XP,
            },
        }
    }
}

pub(super) fn day_xp(tokens: u64, streak: u64) -> u64 {
    ATTENDANCE_XP
        + streak
            .saturating_sub(1)
            .saturating_mul(STREAK_STEP_XP)
            .min(STREAK_CAP_XP)
        + TOKEN_TIERS
            .into_iter()
            .filter(|tier| tokens >= tier.threshold)
            .map(|tier| tier.xp)
            .sum::<u64>()
}

impl Growth {
    /// Only event-bearing dates are in `days`; zero-token events count as attendance.
    pub(super) fn from_days(
        days: &BTreeMap<NaiveDate, u64>,
        today: NaiveDate,
        sessions: u64,
        active_days: u64,
    ) -> Self {
        let mut result = Self {
            xp: sessions
                .saturating_mul(SESSION_XP)
                .min(active_days.saturating_mul(SESSION_CAP_PER_DAY_XP)),
            level: 1,
            stage: levels()[0].1,
            level_start_xp: 0,
            next_level_xp: Some(400),
            active_days,
            current_streak: 0,
            longest_streak: 0,
            today_xp: 0,
        };
        let mut previous: Option<NaiveDate> = None;
        let mut streak = 0;
        for (&date, &tokens) in days {
            streak = if previous.and_then(|last| last.succ_opt()) == Some(date) {
                streak + 1
            } else {
                1
            };
            previous = Some(date);
            let xp = day_xp(tokens, streak);
            result.xp = result.xp.saturating_add(xp);
            result.longest_streak = result.longest_streak.max(streak);
            if date <= today && date >= today.checked_sub_days(Days::new(1)).unwrap_or(today) {
                result.current_streak = streak;
            }
            if date == today {
                result.today_xp = xp;
            }
        }
        result.with_floor(0)
    }

    pub(super) fn with_floor(mut self, floor: u64) -> Self {
        self.xp = self.xp.max(floor);
        let levels = levels();
        let i = levels.partition_point(|(xp, _)| *xp <= self.xp) - 1;
        self.level = (i + 1) as u8;
        (self.level_start_xp, self.stage) = levels[i];
        self.next_level_xp = levels.get(i + 1).map(|(xp, _)| *xp);
        self
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSnapshot {
    pub character: String,
    pub appearance_revision: u64,
    pub size: Size,
    pub click_through: bool,
    pub bubbles: bool,
    pub growth_decorations: bool,
    pub hover_card: bool,
    pub state: State,
    pub live_pose: Option<super::tasks::LivePose>,
    pub live_tasks: Vec<super::tasks::PublicLiveTask>,
    pub live_counts: super::tasks::LiveCounts,
    pub activity: Option<super::life::Activity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub activity_line: Option<&'static str>,
    pub one_shot: Option<OneShot>,
    pub notice: Option<super::notice::Notice>,
    pub badges: Badges,
    pub today: Today,
    pub quota: Option<Quota>,
    pub growth: Growth,
    pub generated_at: DateTime<Utc>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Badges {
    pub quota_warn: bool,
    pub offline: bool,
    pub paused: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Today {
    pub total_tokens: Option<f64>,
    pub scope: Scope,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 11, 1).unwrap()
    }

    #[test]
    fn prefs_default_corruption_and_atomic_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let mut prefs = Prefs::load(dir.path());
        assert!(!prefs.settings.enabled);
        assert_eq!(prefs.settings.character, "clawd");
        assert_eq!(prefs.settings.size, Size::Medium);
        assert!(!prefs.settings.click_through);
        assert!(
            prefs.settings.bubbles && prefs.settings.hover_card && prefs.settings.mac_all_spaces
        );

        std::fs::write(dir.path().join("pet.json"), b"not JSON").unwrap();
        assert_eq!(Prefs::load(dir.path()), prefs);
        std::fs::write(
            dir.path().join("pet.json"),
            br#"{"character":"lensy","bubbles":false}"#,
        )
        .unwrap();
        let legacy = Prefs::load(dir.path());
        assert_eq!(
            legacy.settings.idle_life,
            super::super::life::Temperament::Normal
        );
        assert!(legacy.settings.growth_decorations);
        prefs.settings.growth_decorations = false;
        assert_eq!(legacy.settings.character, "lensy");
        assert!(!legacy.settings.bubbles);
        prefs.settings.idle_life = super::super::life::Temperament::Quiet;
        prefs.settings.enabled = true;
        prefs.settings.character = "future-uninstalled-pet".into();
        prefs.settings.size = Size::Large;
        prefs.settings.click_through = true;
        prefs.high_water_xp = 1600;
        prefs.last_monitor = Some("primary".into());
        prefs.positions.insert(
            "primary".into(),
            Position {
                monitor: "primary".into(),
                x: 3.5,
                y: 14.0,
                scale: 2.0,
            },
        );
        prefs.growth_reset_through = Some(day());
        prefs.save(dir.path()).unwrap();
        assert_eq!(Prefs::load(dir.path()), prefs);
        prefs.high_water_xp = 4800;
        prefs.save(dir.path()).unwrap();
        assert_eq!(Prefs::load(dir.path()), prefs);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert!(!slug("../path"));
        assert!(!slug("a--b"));
        assert!(slug("clawd"));
    }

    #[test]
    fn state_table_priorities_and_age_cutoffs() {
        let mut flags = Signals {
            attention: true,
            exhausted: true,
            paused: true,
            celebrating: true,
            today_active: Some(true),
            today_total: Some(100.0),
            prior_daily_mean: Some(100.0),
            inactive_for: RECENT,
        };
        assert_eq!(flags.state(), State::Attention);
        flags.attention = false;
        assert_eq!(flags.state(), State::Exhausted);
        flags.exhausted = false;
        assert_eq!(flags.state(), State::Paused);
        flags.paused = false;
        assert_eq!(flags.state(), State::Celebrating);
        flags.celebrating = false;
        assert_eq!(flags.state(), State::Thinking);
        flags.today_total = Some(99.0);
        assert_eq!(flags.state(), State::Working);
        // A first-ever day has no average to beat.
        flags.prior_daily_mean = Some(0.0);
        assert_eq!(flags.state(), State::Working);
        flags.prior_daily_mean = Some(100.0);
        flags.inactive_for = RECENT + Duration::from_millis(1);
        assert_eq!(flags.state(), State::Idle);
        flags.today_active = Some(false);
        assert_eq!(flags.state(), State::Sleeping);
        flags.today_active = Some(true);
        flags.inactive_for = SLEEP_AFTER;
        assert_eq!(flags.state(), State::Idle);
        flags.inactive_for += Duration::from_millis(1);
        assert_eq!(flags.state(), State::Sleeping);
    }

    #[test]
    fn quota_labels_name_days_instead_of_counting_minutes() {
        let window = |minutes| crate::quota::Window {
            minutes: Some(minutes),
            scope: None,
            used_percent: 1.0,
            resets_at: None,
        };
        let quotas = crate::quota::Quotas {
            subscriptions: vec![crate::quota::Subscription {
                client: "jetbrains",
                plan: None,
                updated_at: None,
                status: crate::quota::Status::Ok,
                windows: [300, 1440, 10080, 43200, 90].map(window).into(),
            }],
        };
        let labels: Vec<_> = quota_windows(quotas).into_iter().map(|q| q.label).collect();
        assert_eq!(labels, ["5 小时", "今天", "本周", "30 天", "90 分钟"]);
    }

    #[test]
    fn expired_quota_is_neither_highest_nor_exhausted() {
        let now = Utc::now();
        let windows = [
            Quota {
                tool: "codex",
                label: "本周".into(),
                used_percent: 100.0,
                resets_at: Some(now),
            },
            Quota {
                tool: "claude",
                label: "5 小时".into(),
                used_percent: 80.0,
                resets_at: None,
            },
            Quota {
                tool: "codex",
                label: "5 小时".into(),
                used_percent: 50.0,
                resets_at: None,
            },
        ];
        assert_eq!(highest_quota(&windows, now), Some(&windows[1]));
        assert_eq!(highest_quota(&windows[..1], now), None);
    }

    #[test]
    fn attendance_token_session_streak_and_level_ceilings() {
        let day = day();
        let one = Growth::from_days(&BTreeMap::from([(day, 1_000_000)]), day, 1, 1);
        let billion = Growth::from_days(&BTreeMap::from([(day, 1_000_000_000)]), day, 1, 1);
        assert_eq!(one, billion);
        assert_eq!(one.xp, 280);
        assert_eq!(one.today_xp, 275); // global session points are not attributed to dates.
        let capped = Growth::from_days(&BTreeMap::from([(day, 1_000_000)]), day, 1000, 1);
        assert_eq!(capped.xp, 300);
        assert_eq!(
            [0, 1, 99_999, 100_000, 999_999, 1_000_000].map(|t| day_xp(t, 1)),
            [100, 150, 150, 200, 200, 275]
        );
        let non_token_cap = day_xp(0, 7) + SESSION_CAP_PER_DAY_XP;
        let token_cap = day_xp(u64::MAX, 7) - day_xp(0, 7);
        assert_eq!((non_token_cap, token_cap), (175, 175));
        assert_eq!(day_xp(u64::MAX, 7) + SESSION_CAP_PER_DAY_XP, 350);
        let panel = serde_json::to_value(GrowthPanel::from(one)).unwrap();
        assert_eq!(
            panel["rules"]["tokenTiers"],
            serde_json::json!([
                {"threshold": 1, "xp": 50},
                {"threshold": 100_000, "xp": 50},
                {"threshold": 1_000_000, "xp": 75}
            ])
        );
        let mut days: BTreeMap<_, _> = day.iter_days().take(7).map(|day| (day, 0)).collect();
        let before = Growth::from_days(&days, day + Days::new(6), 0, 7);
        assert_eq!(before.xp, 900);
        assert_eq!(before.today_xp, 150);
        assert_eq!(before.current_streak, 7);
        let day = day + Days::new(8);
        assert_eq!(Growth::from_days(&days, day, 0, 7).current_streak, 0);
        days.insert(day, 0);
        let after = Growth::from_days(&days, day, 0, 8);
        assert_eq!(after.xp, before.xp + 100);
        assert_eq!((after.current_streak, after.longest_streak), (1, 7));
        for (i, xp) in [400, 1600, 4800, 12000].into_iter().enumerate() {
            let lower = Growth::default().with_floor(xp - 1);
            let higher = Growth::default().with_floor(xp);
            assert_eq!(lower.level, (i + 1) as u8);
            assert_eq!(lower.next_level_xp, Some(xp));
            assert_eq!(higher.level, (i + 2) as u8);
            assert_eq!(higher.level_start_xp, xp);
        }
        assert_eq!(Growth::default().with_floor(20_000).next_level_xp, None);
    }
}
