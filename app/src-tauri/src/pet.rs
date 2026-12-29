//! Optional desktop pet. The renderer receives only display data, never
//! dashboard responses, jump targets, account details or credentials.
mod card;
mod head;
mod history;
mod hooks;
use hooks::{
    Decision, HookClient,
    install::{Config as HookConfig, HookClientStatus, HooksStatus, Operation},
};
mod import;
mod life;
#[cfg(target_os = "macos")]
pub(crate) mod mac;
mod model;
mod notice;
mod notify;
mod sound;
mod t3;
mod tasks;
use collector_core::turns::{TurnGate, TurnObserver};
#[cfg(any(not(target_os = "macos"), test))]
mod native;
#[cfg(target_os = "macos")]
mod render;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, NaiveDate, Timelike, Utc};
use model::{
    Badges, CELEBRATE_FOR, Growth, OneShot, PetSnapshot, Prefs, Quota, RECENT, SLEEP_AFTER, Scope,
    Settings, Signals, Size, State, SystemNotificationMode, Today,
};
use serde::Deserialize;
#[cfg(not(target_os = "macos"))]
use tauri::WindowEvent;
#[cfg(not(any(windows, target_os = "macos")))]
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::Notify;

use crate::commands::{self, AppState, AppStatus};
use crate::remote::{CmdResult, CommandError};
use crate::{quota, tray, window};

pub const LABEL: &str = "pet";
#[cfg(not(target_os = "macos"))]
const SNAPSHOT: &str = "pet://snapshot";
#[cfg(all(target_os = "macos", debug_assertions))]
pub(crate) fn render_review(directory: Option<&std::path::Path>) -> std::io::Result<()> {
    render::review(
        directory.ok_or_else(|| {
            std::io::Error::other("--render-pet-review requires an output directory")
        })?,
    )
}

const SETTINGS: &str = "pet://settings";
const FALLBACK_CHARACTER: &str = "lensy";
const HISTORY_EVERY: Duration = Duration::from_secs(3600);
const QUOTA_EVERY: Duration = Duration::from_secs(300);
const QUOTA_GAP: Duration = Duration::from_secs(60);
const OFFLINE_AFTER: Duration = Duration::from_secs(600);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Debug, Deserialize)]
pub struct Character {
    id: String,
    name: String,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPatch {
    enabled: Option<bool>,
    character: Option<String>,
    size: Option<Size>,
    idle_life: Option<life::Temperament>,
    bubbles: Option<bool>,
    agent_done_reminder: Option<bool>,
    t3_live_enabled: Option<bool>,
    hook_claude_enabled: Option<bool>,
    hook_codex_enabled: Option<bool>,
    hook_qoder_enabled: Option<bool>,
    inline_approval_enabled: Option<bool>,
    done_min_duration_secs: Option<u64>,
    sound_enabled: Option<bool>,
    system_notification_mode: Option<SystemNotificationMode>,
    growth_decorations: Option<bool>,
    hover_card: Option<bool>,
    click_through: Option<bool>,
    mac_all_spaces: Option<bool>,
    #[serde(default)]
    reset_position: bool,
    catalog: Option<Vec<Character>>,
}

impl SettingsPatch {
    fn valid(&self) -> bool {
        matches!(self.done_min_duration_secs, None | Some(0 | 15 | 60))
            && self.character.as_deref().is_none_or(model::slug)
            && self.catalog.as_ref().is_none_or(|catalog| {
                let mut ids = std::collections::BTreeSet::new();
                catalog.len() <= 64
                    && catalog.iter().all(|item| {
                        model::slug(&item.id)
                            && !import::reserved(&item.id)
                            && ids.insert(&item.id)
                            && !item.name.trim().is_empty()
                            && item.name.chars().count() <= 64
                            && !item.name.chars().any(char::is_control)
                    })
            })
    }

    fn merge(&self, prefs: &mut Prefs) -> CmdResult<()> {
        let settings = &mut prefs.settings;
        // Only update_hook can commit a change in installed clients. A stale
        // settings patch must not recreate one to authorize inline decisions.
        if self
            .hook_claude_enabled
            .is_some_and(|v| v != settings.hook_claude_enabled)
            || self
                .hook_codex_enabled
                .is_some_and(|v| v != settings.hook_codex_enabled)
            || self
                .hook_qoder_enabled
                .is_some_and(|v| v != settings.hook_qoder_enabled)
            || (self.inline_approval_enabled == Some(true) && !settings.has_hooks())
        {
            return Err(CommandError::new("bad_request"));
        }
        if let Some(v) = self.enabled {
            settings.enabled = v;
        }
        if let Some(v) = &self.character {
            settings.character.clone_from(v);
        }
        if let Some(v) = self.size {
            settings.size = v;
        }
        if let Some(v) = self.agent_done_reminder {
            settings.agent_done_reminder = v;
        }
        if let Some(v) = self.t3_live_enabled {
            settings.t3_live_enabled = v;
        }
        if let Some(v) = self.inline_approval_enabled {
            settings.inline_approval_enabled = v;
        }
        if let Some(v) = self.done_min_duration_secs {
            settings.done_min_duration_secs = v;
        }
        if let Some(v) = self.sound_enabled {
            settings.sound_enabled = v;
        }
        if let Some(v) = self.system_notification_mode {
            settings.system_notification_mode = v;
        }
        if let Some(v) = self.idle_life {
            settings.idle_life = v;
        }
        if let Some(v) = self.bubbles {
            settings.bubbles = v;
        }
        if let Some(v) = self.growth_decorations {
            settings.growth_decorations = v;
        }
        if let Some(v) = self.hover_card {
            settings.hover_card = v;
        }
        if let Some(v) = self.click_through {
            settings.click_through = v;
        }
        if let Some(v) = self.mac_all_spaces {
            settings.mac_all_spaces = v;
        }
        if self.reset_position {
            prefs.positions.clear();
            prefs.last_monitor = None;
        }
        Ok(())
    }
}

struct Data {
    prefs: Prefs,
    catalog: Vec<Character>,
    imported: std::collections::BTreeMap<String, import::Pack>,
    appearance_revision: u64,
    revision: u64,
    lifetime: u64,
    growth_revision: u64,
    open: bool,
    suspended: bool,
    scope: Scope,
    today: Option<f64>,
    day: Option<NaiveDate>,
    growth: Option<history::History>,
    growth_attempt_at: Option<Instant>,
    growth_running: bool,
    refresh_growth: bool,
    first_refresh_day: Option<NaiveDate>,
    first_shown: bool,
    record_shown: bool,
    last_activity: Option<Instant>,
    began_at: Instant,
    celebration: Option<(Instant, OneShot)>,
    pending_shot: Option<OneShot>,
    notices: notice::Notices,
    hub: tasks::TaskHub,
    hooks: hooks::server::Runtime,
    screen_suspended: bool,
    notification_epoch: u64,
    t3_enabled: bool,
    t3_epoch: u64,
    t3_poll: Option<(Instant, t3::Monitor)>,
    life: life::Life,
    turn_gate: TurnGate,
    activity_pulse: bool,
    attention: bool,
    expired: bool,
    paused: bool,
    offline_since: Option<Instant>,
    quota: Vec<Quota>,
    quota_attempt_at: Option<Instant>,
    quota_running: bool,
    quota_dirty: bool,
}

impl Data {
    fn new(prefs: Prefs) -> Self {
        Self {
            prefs,
            catalog: vec![Character {
                id: "lensy".into(),
                name: crate::i18n::current().lensy().into(),
            }],
            imported: Default::default(),
            appearance_revision: 0,
            revision: 0,
            lifetime: 0,
            growth_revision: 0,
            open: false,
            suspended: false,
            scope: Scope::Local,
            today: None,
            day: None,
            growth: None,
            growth_attempt_at: None,
            growth_running: false,
            refresh_growth: false,
            first_refresh_day: None,
            first_shown: false,
            record_shown: false,
            last_activity: None,
            began_at: Instant::now(),
            celebration: None,
            pending_shot: None,
            notices: Default::default(),
            hub: Default::default(),
            hooks: Default::default(),
            screen_suspended: false,
            notification_epoch: 0,
            t3_enabled: false,
            t3_epoch: 0,
            t3_poll: None,
            life: Default::default(),
            turn_gate: Default::default(),
            activity_pulse: false,
            attention: false,
            expired: false,
            paused: false,
            offline_since: None,
            quota: Vec::new(),
            quota_attempt_at: None,
            quota_running: false,
            quota_dirty: false,
        }
    }

    fn notifications_enabled(&self) -> bool {
        self.prefs.settings.enabled
            && !self.suspended
            && !self.screen_suspended
            && self.prefs.settings.system_notification_mode != SystemNotificationMode::Off
    }

    fn sync_turn_gate(&mut self) {
        self.sync_hooks();
        if !self.notifications_enabled() {
            // Invalidate queued requests even across an immediate off/on.
            self.notification_epoch = self.notification_epoch.wrapping_add(1);
        }
        let enabled = self.open
            && !self.suspended
            && self.prefs.settings.enabled
            && self.prefs.settings.agent_done_reminder;
        self.turn_gate.set(enabled);
        if !enabled {
            self.notices = Default::default();
            self.hub.cancel_done();
        }
        let live = self.open
            && !self.suspended
            && !self.screen_suspended
            && self.prefs.settings.enabled
            && self.prefs.settings.t3_live_enabled;
        if live != self.t3_enabled {
            self.t3_enabled = live;
            // Fence even a quick off/on while the blocking query is in flight.
            self.t3_epoch = self.t3_epoch.wrapping_add(1);
            self.t3_poll = live.then(|| (Instant::now(), t3::Monitor::default()));
            if !live {
                self.hub.clear_t3();
                self.notices.clear_live();
            }
        }
    }

    fn advance_alerts(
        &mut self,
        now: Instant,
        utc: DateTime<Utc>,
    ) -> (Option<Instant>, Vec<(tasks::TaskPhase, usize)>) {
        let (next, events) = self.hub.advance(now);
        let mut alerts = Vec::new();
        for event in events {
            if !self.screen_suspended
                && !self.suspended
                && (self.prefs.settings.sound_enabled
                    || self.prefs.settings.system_notification_mode != SystemNotificationMode::Off)
            {
                alerts.push((event.phase, event.items.len()));
            }
            if event.phase == tasks::TaskPhase::Completed && self.prefs.settings.agent_done_reminder
            {
                self.notices.show_live(now, utc, event);
            }
        }
        (next, alerts)
    }

    fn change_source(&mut self, scope: Scope, expired: bool) {
        self.revision = self.revision.wrapping_add(1);
        self.turn_gate.set(false);
        self.life = Default::default();
        self.notices = Default::default();
        self.sync_turn_gate();
        self.scope = scope;
        self.today = None;
        self.day = None;
        self.growth = None;
        self.growth_attempt_at = None;
        self.refresh_growth = true;
        self.first_refresh_day = None;
        self.first_shown = false;
        self.record_shown = false;
        self.celebration = None;
        self.pending_shot = None;
        self.offline_since = None;
        self.attention = false;
        self.expired = expired;
    }

    fn set_day(&mut self, day: NaiveDate) {
        if self.day == Some(day) {
            return;
        }
        // Opening and changing source already make growth due. Learning a
        // first date from the tray must not repeat an in-flight initial load.
        self.refresh_growth |= self.day.is_some()
            || self
                .growth
                .as_ref()
                .is_some_and(|history| history.day != day);
        self.day = Some(day);
        self.today = None;
        self.first_shown = false;
        self.record_shown = false;
    }

    fn celebrate(&mut self, kind: OneShot, now: Instant) {
        if !self.open {
            return;
        }
        let priority = |kind| match kind {
            OneShot::LevelUp => 3,
            OneShot::FirstToday => 2,
            OneShot::Record => 1,
        };
        if self
            .celebration
            .is_none_or(|(end, previous)| end <= now || priority(kind) > priority(previous))
        {
            self.celebration = Some((now + CELEBRATE_FOR, kind));
            self.pending_shot = Some(kind);
        }
    }

    fn observe_today(&mut self, day: NaiveDate, total: Option<f64>, now: Instant) {
        self.set_day(day);
        let before = self.today;
        self.today = total;
        let had_activity = self
            .growth
            .as_ref()
            .is_some_and(|history| history.day == day && history.today_active);
        if !self.first_shown
            && !had_activity
            && before == Some(0.0)
            && total.is_some_and(|n| n > 0.0)
        {
            self.first_shown = true;
            self.celebrate(OneShot::FirstToday, now);
        }
        if !self.record_shown
            && let Some(max) = self.growth.as_ref().map(|h| h.previous_record as f64)
            && max > 0.0
            && before.is_some_and(|n| n <= max)
            && total.is_some_and(|n| n > max)
        {
            self.record_shown = true;
            self.celebrate(OneShot::Record, now);
        }
    }

    fn first_upload(&mut self) {
        // The scan notification is immediate; wait for the corresponding
        // upload before asking the *selected dashboard* for growth.
        if self.open
            && let Some(day) = self.day
            && self.first_refresh_day != Some(day)
            && self
                .growth
                .as_ref()
                .is_none_or(|history| history.day != day || !history.today_active)
        {
            self.first_refresh_day = Some(day);
            self.refresh_growth = true;
        }
    }

    fn growth(&self) -> Growth {
        self.growth
            .as_ref()
            .map_or_else(Growth::default, |h| h.growth.clone())
            .with_floor(self.prefs.high_water_xp)
    }

    fn inactive_for(&self, now: Instant) -> Duration {
        self.last_activity.map_or_else(
            || {
                now.saturating_duration_since(self.began_at)
                    .max(RECENT + Duration::from_millis(1))
            },
            |at| now.saturating_duration_since(at),
        )
    }

    fn snapshot(&self, now: Instant, utc: DateTime<Utc>) -> PetSnapshot {
        let settings = &self.prefs.settings;
        let quota = model::highest_quota(&self.quota, utc).cloned();
        let used = quota.as_ref().map_or(0.0, |quota| quota.used_percent);
        let (live_counts, live_tasks) = self.hub.project(now, settings.inline_approval_enabled);
        let live_pose = live_counts.pose();
        let state = Signals {
            attention: self.attention || self.expired || live_pose.is_some(),
            exhausted: used >= 100.0,
            paused: self.paused,
            celebrating: self.celebration.is_some_and(|(end, _)| end > now),
            today_active: if self.today.is_some_and(|n| n > 0.0) {
                Some(true)
            } else {
                self.growth
                    .as_ref()
                    .filter(|h| Some(h.day) == self.day)
                    .map(|h| h.today_active)
                    .or(self.today.map(|_| false))
            },
            today_total: self.today,
            prior_daily_mean: self
                .growth
                .as_ref()
                .filter(|h| Some(h.day) == self.day)
                .map(|h| h.mean),
            inactive_for: if live_counts.running > 0 {
                Duration::ZERO
            } else {
                self.inactive_for(now)
            },
        }
        .state();
        PetSnapshot {
            character: settings.character.clone(),
            appearance_revision: self.appearance_revision,
            size: settings.size,
            click_through: settings.click_through,
            bubbles: settings.bubbles,
            hover_card: settings.hover_card,
            growth_decorations: settings.growth_decorations,
            state,
            live_pose,
            live_counts,
            live_tasks,
            activity: self
                .life
                .visible(state, self.notices.current(now).is_some()),
            activity_line: None,
            one_shot: None,
            notice: self.notices.current(now),
            badges: Badges {
                quota_warn: used >= 80.0,
                offline: self
                    .offline_since
                    .is_some_and(|at| now.saturating_duration_since(at) >= OFFLINE_AFTER),
                paused: self.paused,
            },
            today: Today {
                total_tokens: self.today,
                scope: self.scope,
            },
            quota,
            growth: self.growth(),
            generated_at: utc,
        }
    }
}

pub struct PetState {
    data: Arc<Mutex<Data>>,
    hook_writes: Mutex<()>,
    dir: PathBuf,
    imports: Mutex<import::Store>,
    wake: Arc<Notify>,
    closed: Notify,
    #[cfg(not(target_os = "macos"))]
    native_wake: Notify,
    #[cfg(not(target_os = "macos"))]
    native: Mutex<native::NativeState>,
    history_gate: Mutex<()>,
}

impl PetState {
    pub fn load(dir: PathBuf) -> Self {
        let imports = import::Store::new(&dir);
        let mut data = Data::new(Prefs::load(&dir));
        data.imported = imports.catalog();
        Self {
            data: Arc::new(Mutex::new(data)),
            hook_writes: Mutex::default(),
            imports: Mutex::new(imports),
            dir,
            wake: Arc::new(Notify::new()),
            closed: Notify::new(),
            #[cfg(not(target_os = "macos"))]
            native_wake: Notify::new(),
            #[cfg(not(target_os = "macos"))]
            native: Mutex::default(),
            history_gate: Mutex::new(()),
        }
    }

    fn save(&self, data: &mut Data, next: Prefs) -> CmdResult<()> {
        if data.prefs != next {
            next.save(&self.dir)
                .map_err(|_| CommandError::new("server"))?;
            if next.settings.character != data.prefs.settings.character {
                data.appearance_revision = data.appearance_revision.wrapping_add(1);
            }
            data.prefs = next;
            data.sync_turn_gate();
        }
        Ok(())
    }

    fn save_patch(&self, patch: SettingsPatch) -> CmdResult<(Settings, bool, Option<u64>)> {
        if !patch.valid() {
            return Err(CommandError::new("bad_request"));
        }
        let mut data = lock(&self.data);
        let mut next = data.prefs.clone();
        if let Some(id) = patch.character.as_deref()
            && import::reserved(id)
            && !data.imported.contains_key(id)
        {
            return Err(CommandError::new("pet_pack_missing"));
        }
        patch.merge(&mut next)?;
        let changed = next != data.prefs;
        let was_active = data.prefs.settings.enabled
            && data.prefs.settings.system_notification_mode != SystemNotificationMode::Off;
        self.save(&mut data, next)?;
        if let Some(catalog) = patch.catalog {
            data.catalog = catalog;
        }
        let now_active = data.prefs.settings.enabled
            && data.prefs.settings.system_notification_mode != SystemNotificationMode::Off;
        let request = (!was_active && now_active && data.notifications_enabled())
            .then_some(data.notification_epoch);
        Ok((data.prefs.settings.clone(), changed, request))
    }

    fn commit_import(&self, key: &str, archive: &str) -> CmdResult<Settings> {
        let store = self
            .imports
            .try_lock()
            .map_err(|_| CommandError::new("pet_import_busy"))?;
        let catalog_size = {
            let data = lock(&self.data);
            data.imported.len() - usize::from(data.imported.contains_key(key))
        };
        let (pack, created) = store.commit(key, archive, catalog_size)?;
        let settings = {
            let mut data = lock(&self.data);
            let mut next = data.prefs.clone();
            let previously_selected = next.settings.character == key;
            next.settings.character = key.to_owned();
            if self.save(&mut data, next).is_err() {
                if created {
                    store.undo_create(key);
                }
                return Err(CommandError::new("pet_pack_save"));
            }
            data.imported.insert(key.to_owned(), pack);
            if previously_selected {
                data.appearance_revision = data.appearance_revision.wrapping_add(1);
            }
            data.prefs.settings.clone()
        };
        Ok(settings)
    }

    fn delete_import(&self, key: &str) -> (CmdResult<Settings>, Option<Settings>) {
        let store = match self.imports.try_lock() {
            Ok(store) => store,
            Err(_) => return (Err(CommandError::new("pet_import_busy")), None),
        };
        if let Err(err) = store.verify_deletable(key) {
            return (Err(err), None);
        }
        let mut data = lock(&self.data);
        if !data.imported.contains_key(key) {
            return (Err(CommandError::new("pet_pack_missing")), None);
        }
        let previous = data.prefs.clone();
        let previous_revision = data.appearance_revision;
        let was_selected = previous.settings.character == key;
        if was_selected {
            let mut next = previous.clone();
            next.settings.character = FALLBACK_CHARACTER.to_owned();
            if self.save(&mut data, next).is_err() {
                return (Err(CommandError::new("pet_pack_delete")), None);
            }
        }
        if let Err(err) = store.delete(key) {
            let notify = if was_selected {
                if self.save(&mut data, previous).is_ok() {
                    data.appearance_revision = previous_revision;
                    None
                } else {
                    // pet.json and memory already moved to fallback; sync UI/pet even on error.
                    Some(data.prefs.settings.clone())
                }
            } else {
                None
            };
            return (Err(err), notify);
        }
        data.imported.remove(key);
        let settings = data.prefs.settings.clone();
        let notify = was_selected.then(|| settings.clone());
        (Ok(settings), notify)
    }

    fn prefs(&self) -> Prefs {
        lock(&self.data).prefs.clone()
    }
    fn session_is_open(&self, session: u64) -> bool {
        let data = lock(&self.data);
        data.open && data.lifetime == session
    }

    fn save_position(&self, position: model::Position) {
        let mut data = lock(&self.data);
        let mut prefs = data.prefs.clone();
        prefs.last_monitor = Some(position.monitor.clone());
        // Hot-plugged displays should not grow the local preference file forever.
        if prefs.positions.len() >= 32 && !prefs.positions.contains_key(&position.monitor) {
            prefs.positions.pop_first();
        }
        prefs.positions.insert(position.monitor.clone(), position);
        let _ = self.save(&mut data, prefs);
    }
}

// The AppKit window is thread-local, so querying it on the reporter would
// incorrectly classify every alert as occluded. Never enter OS code under
// the pet mutex. Recheck lifetime, screen and preferences after queueing.
fn deliver_alerts(app: &AppHandle, lifetime: u64, alerts: Vec<(tasks::TaskPhase, usize)>) {
    if alerts.is_empty() {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<PetState>();
        let (sound, mode) = {
            let data = lock(&state.data);
            if !data.open
                || data.lifetime != lifetime
                || data.screen_suspended
                || data.suspended
                || !data.prefs.settings.enabled
            {
                return;
            }
            (
                data.prefs.settings.sound_enabled,
                data.prefs.settings.system_notification_mode,
            )
        };
        if notify::system_suspended() {
            return;
        }
        #[cfg(target_os = "macos")]
        let covered = mac::is_occluded();
        #[cfg(not(target_os = "macos"))]
        let covered = native::occluded(&handle);
        for (phase, count) in alerts {
            if sound {
                sound::handle_event(phase);
            }
            if notify::enabled(mode, covered) {
                notify::enqueue(&handle, lifetime, phase, count);
            }
        }
    });
}

fn scope<R: tauri::Runtime>(app: &AppHandle<R>) -> Scope {
    if app
        .state::<AppState>()
        .credentials()
        .as_ref()
        .is_some_and(|c| !crate::local::is_local(c))
    {
        Scope::Account
    } else {
        Scope::Local
    }
}

pub(crate) fn turn_observer<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<TurnObserver> {
    let state = app.try_state::<PetState>()?;
    let gate = lock(&state.data).turn_gate.clone();
    let app = app.clone();
    Some(TurnObserver {
        gate,
        finished: std::sync::Arc::new(move |epoch, turn| {
            let state = app.state::<PetState>();
            let mut data = lock(&state.data);
            let now = Instant::now();
            if data.turn_gate.epoch() == Some(epoch)
                && !data
                    .hub
                    .should_suppress_t87(turn.client, turn.project.as_deref(), now)
            {
                data.notices.push(now, turn);
                state.wake.notify_one();
            }
        }),
    })
}

pub fn start(app: &AppHandle) {
    let state = app.state::<PetState>();
    lock(&state.data).scope = scope(app);
    let handle = app.clone();
    tauri::async_runtime::spawn(reporter(handle));
    let _ = reconcile(app, false);
}

pub fn refresh_language(app: &AppHandle) {
    let state = app.state::<PetState>();
    let mut data = lock(&state.data);
    data.quota_attempt_at = None;
    state.wake.notify_one();
}

pub fn tray_settings(app: &AppHandle) -> Settings {
    lock(&app.state::<PetState>().data).prefs.settings.clone()
}

pub fn source_changed<R: tauri::Runtime>(app: &AppHandle<R>, expired: bool) {
    if let Some(state) = app.try_state::<PetState>() {
        lock(&state.data).change_source(scope(app), expired);
        state.wake.notify_one();
    }
}

pub fn revision(app: &AppHandle) -> u64 {
    lock(&app.state::<PetState>().data).revision
}

pub fn tray_sample(
    app: &AppHandle,
    revision: u64,
    day: NaiveDate,
    total: Option<f64>,
    status: &AppStatus,
) {
    let state = app.state::<PetState>();
    let mut data = lock(&state.data);
    if data.revision != revision
        || (status.mode == Some("server")) != (data.scope == Scope::Account)
    {
        return;
    }
    let now = Instant::now();
    let upload = status.collector.upload_state.as_deref().unwrap_or("");
    let attention = status.app_outdated
        || matches!(upload, "pairing_required" | "upgrade_required")
        || upload.starts_with("blocked:");
    let offline = if data.scope == Scope::Account && upload.starts_with("backoff:") {
        data.offline_since.or(Some(now))
    } else {
        None
    };
    let paused = status.collector.paused;
    if (
        data.day,
        data.today,
        data.attention,
        data.offline_since,
        data.paused,
    ) != (Some(day), total, attention, offline, paused)
    {
        data.observe_today(day, total, now);
        data.attention = attention;
        data.offline_since = offline;
        data.paused = paused;
        drop(data);
        state.wake.notify_one();
    }
}

pub fn activity<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<PetState>() {
        let mut data = lock(&state.data);
        data.last_activity = Some(Instant::now());
        data.activity_pulse = data.open;
        drop(data);
        state.wake.notify_one();
    }
}

pub fn quota_activity<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<PetState>() {
        let mut data = lock(&state.data);
        if data.open {
            data.quota_dirty = true;
            state.wake.notify_one();
        }
    }
}

pub fn uploaded<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<PetState>() {
        lock(&state.data).first_upload();
        state.wake.notify_one();
    }
}

fn load_growth(app: &AppHandle, for_session: Option<u64>) -> CmdResult<Growth> {
    let state = app.state::<PetState>();
    // An open window and the dashboard may request the same sample.
    let _gate = lock(&state.history_gate);
    let (revision, growth_revision, reset, credentials) = {
        let mut data = lock(&state.data);
        if for_session.is_some_and(|id| !data.open || id != data.lifetime) {
            return Ok(data.growth());
        }
        let now = Instant::now();
        if !data.refresh_growth
            && data
                .growth_attempt_at
                .is_some_and(|at| now.saturating_duration_since(at) < HISTORY_EVERY)
        {
            return Ok(data.growth());
        }
        data.growth_attempt_at = Some(now);
        data.refresh_growth = false;
        (
            data.revision,
            data.growth_revision,
            data.prefs.growth_reset_through,
            app.state::<AppState>().credentials(),
        )
    };

    let Some(credentials) = credentials else {
        return Ok(lock(&state.data).growth());
    };
    let reading = history::load(app, &credentials, reset);
    let mut data = lock(&state.data);
    let current = app.state::<AppState>().credentials();
    if data.revision != revision
        || data.growth_revision != growth_revision
        || current.as_ref() != Some(&credentials)
    {
        return Ok(data.growth());
    }
    let Ok(history) = reading else {
        // Preserve the last complete same-source result; retry on the next
        // scheduled hour or explicit data/day/window trigger.
        return Ok(data.growth());
    };
    let now = Instant::now();
    let previous_level = data.growth().level;
    let initial = data.prefs.high_water_xp == 0 && data.growth.is_none();
    let next_xp = data.prefs.high_water_xp.max(history.growth.xp);
    if next_xp != data.prefs.high_water_xp {
        let mut prefs = data.prefs.clone();
        prefs.high_water_xp = next_xp;
        state.save(&mut data, prefs)?;
    }
    if Some(history.day) == data.day
        && history.today_active
        && !data.first_shown
        && data
            .growth
            .as_ref()
            .is_some_and(|old| old.day == history.day && !old.today_active)
    {
        data.first_shown = true;
        data.celebrate(OneShot::FirstToday, now);
    }
    data.growth = Some(history);
    if !initial && data.growth().level > previous_level {
        data.celebrate(OneShot::LevelUp, now);
    }
    state.wake.notify_one();
    Ok(data.growth())
}

fn load_quota(app: &AppHandle, lifetime: u64) {
    let state = app.state::<PetState>();
    let quotas = state.session_is_open(lifetime).then(|| {
        quota::sources(app)
            .map(|sources| model::quota_windows(quota::read(&sources)))
            .unwrap_or_default()
    });
    let mut data = lock(&state.data);
    if data.open
        && data.lifetime == lifetime
        && let Some(quotas) = quotas
    {
        data.quota = quotas;
    }
    data.quota_running = false;
    state.wake.notify_one();
}

fn snapshot_changed(lifetime: u64, prior: Option<&(u64, PetSnapshot)>, next: &PetSnapshot) -> bool {
    prior.is_none_or(|(prior_lifetime, snapshot)| {
        let mut comparable = next.clone();
        comparable.generated_at = snapshot.generated_at;
        // Clock ticks alone must not restart the renderer's animation burst.
        // Keep task identity, ordering and all other fields in the comparison.
        for (task, previous) in comparable.live_tasks.iter_mut().zip(&snapshot.live_tasks) {
            task.elapsed_secs = previous.elapsed_secs;
        }
        comparable != *snapshot || *prior_lifetime != lifetime
    })
}

#[cfg(any(target_os = "macos", windows))]
fn screen_suspended(app: &AppHandle, suspended: bool) {
    let state = app.state::<PetState>();
    let mut data = lock(&state.data);
    if data.screen_suspended != suspended {
        data.screen_suspended = suspended;
        data.sync_turn_gate();
        state.wake.notify_one();
    }
}

// All I/O is off the UI thread and outside the pet mutex. Only the current
// generation may publish a frame or schedule another poll.
fn poll_t3(app: &AppHandle, epoch: u64, mut monitor: t3::Monitor) {
    let state = app.state::<PetState>();
    if lock(&state.data).t3_epoch != epoch {
        return;
    }
    let now = Instant::now();
    let frame = monitor.poll_home(
        app.state::<AppState>().paths.home.as_deref(),
        now,
        Utc::now(),
    );
    let mut data = lock(&state.data);
    if data.t3_epoch != epoch || !data.t3_enabled {
        return;
    }
    if let Ok(Some(frame)) = frame {
        let Data { hub, prefs, .. } = &mut *data;
        hub.replace_t3(frame.tasks, frame.native, &prefs.settings, now);
        data.prune_approvals();
    }
    data.t3_poll = Some((Instant::now() + monitor.interval(), monitor));
    state.wake.notify_one();
}

async fn reporter(app: AppHandle) {
    let state = app.state::<PetState>();
    let mut sent: Option<(u64, PetSnapshot)> = None;
    #[cfg(target_os = "macos")]
    let mut decoded_import = None;
    loop {
        state.ensure_hooks();
        let now = Instant::now();
        let utc = Utc::now();
        let (next, snapshot, growth_job, quota_job, t3_job, alerts) = {
            let mut data = lock(&state.data);
            if !data.open {
                sent = None;
                #[cfg(target_os = "macos")]
                {
                    decoded_import = None;
                }
                (None, None, None, None, None, None)
            } else {
                let mut next: Option<Instant> = None;
                let mut schedule = |at: Instant| {
                    if at > now {
                        next = Some(next.map_or(at, |old| at.min(old)));
                    }
                };
                let t3_job = match data.t3_poll.as_ref() {
                    Some((at, _)) if *at <= now => {
                        data.t3_poll.take().map(|(_, m)| (data.t3_epoch, m))
                    }
                    Some((at, _)) => {
                        schedule(*at);
                        None
                    }
                    None => None,
                };
                let (alert_at, alerts) = data.advance_alerts(now, utc);
                if let Some(at) = alert_at {
                    schedule(at);
                }
                if let Some(at) = data.notices.advance(now, utc) {
                    schedule(at);
                }
                if let Some((end, _)) = data.celebration {
                    if end <= now {
                        data.celebration = None;
                        data.pending_shot = None;
                    } else {
                        schedule(end);
                    }
                }
                if let Some(at) = data.last_activity {
                    schedule(at + RECENT + Duration::from_millis(1));
                }
                schedule(
                    data.last_activity.unwrap_or(data.began_at)
                        + SLEEP_AFTER
                        + Duration::from_millis(1),
                );
                if let Some(at) = data.offline_since {
                    schedule(at + OFFLINE_AFTER);
                }
                for quota in &data.quota {
                    if let Some(until) = quota.resets_at.and_then(|at| (at - utc).to_std().ok()) {
                        schedule(now + until);
                    }
                }
                let growth_at = if data.refresh_growth {
                    now
                } else {
                    data.growth_attempt_at.map_or(now, |at| at + HISTORY_EVERY)
                };
                let growth_job = if data.growth_running {
                    None
                } else if growth_at <= now {
                    data.growth_running = true;
                    Some(data.lifetime)
                } else {
                    schedule(growth_at);
                    None
                };
                let quota_at = data.quota_attempt_at.map_or(now, |at| {
                    at + if data.quota_dirty {
                        QUOTA_GAP
                    } else {
                        QUOTA_EVERY
                    }
                });
                let quota_job = if data.quota_running {
                    None
                } else if quota_at <= now {
                    data.quota_running = true;
                    data.quota_attempt_at = Some(now);
                    data.quota_dirty = false;
                    Some(data.lifetime)
                } else {
                    schedule(quota_at);
                    None
                };
                let mut snapshot = data.snapshot(now, utc);
                let local = utc.with_timezone(&Local);
                let inactive = data.inactive_for(now);
                let mode = data.prefs.settings.idle_life;
                let before = data.life.current;
                if let Some(at) = data.life.advance(
                    now,
                    snapshot.state,
                    inactive,
                    local.hour() * 60 + local.minute(),
                    mode,
                ) {
                    schedule(at);
                    // A day/night threshold may change during a long sit.
                    if local.hour() == 22 {
                        schedule(
                            now + Duration::from_secs(u64::from(
                                3600 - local.minute() * 60 - local.second(),
                            )),
                        );
                    }
                }
                snapshot.activity = data.life.visible(snapshot.state, snapshot.notice.is_some());
                if snapshot.bubbles
                    && snapshot.activity != before
                    && let Some(a) = snapshot.activity
                {
                    snapshot.activity_line = data.life.chatter(now, a);
                }
                if snapshot.state == State::Celebrating {
                    snapshot.one_shot = data.pending_shot.take();
                }
                let replay_state =
                    std::mem::take(&mut data.activity_pulse) && snapshot.activity.is_none();
                let needs_emit = replay_state
                    || snapshot.one_shot.is_some()
                    || snapshot_changed(data.lifetime, sent.as_ref(), &snapshot);
                (
                    next,
                    needs_emit.then_some((data.lifetime, snapshot)),
                    growth_job,
                    quota_job,
                    t3_job,
                    Some((data.lifetime, alerts)),
                )
            }
        };
        if let Some((lifetime, alerts)) = alerts {
            deliver_alerts(&app, lifetime, alerts);
        }
        if let Some((lifetime, mut snapshot)) = snapshot {
            #[cfg(not(target_os = "macos"))]
            native::publish_snapshot(&app, lifetime, &snapshot);
            #[cfg(target_os = "macos")]
            {
                let appearance = (lifetime, snapshot.appearance_revision);
                let imported = if !import::reserved(&snapshot.character) {
                    decoded_import = None;
                    None
                } else if decoded_import != Some(appearance) {
                    let handle = app.clone();
                    let id = snapshot.character.clone();
                    let sprite = tauri::async_runtime::spawn_blocking(move || {
                        lock(&handle.state::<PetState>().imports)
                            .native_sprite(&id)
                            .ok()
                    })
                    .await
                    .ok()
                    .flatten();
                    decoded_import = sprite.as_ref().map(|_| appearance);
                    sprite
                } else {
                    None
                };
                let handle = app.clone();
                let snapshot = snapshot.clone();
                let _ = app.run_on_main_thread(move || {
                    let state = handle.state::<PetState>();
                    let current = {
                        let data = lock(&state.data);
                        data.open
                            && data.lifetime == lifetime
                            && data.appearance_revision == snapshot.appearance_revision
                            && data.prefs.settings.character == snapshot.character
                    };
                    if current {
                        mac::snapshot(snapshot, imported);
                    }
                });
            }
            snapshot.one_shot = None;
            snapshot.activity_line = None;
            sent = Some((lifetime, snapshot));
        }
        if let Some((epoch, monitor)) = t3_job {
            let app = app.clone();
            drop(tauri::async_runtime::spawn_blocking(move || {
                poll_t3(&app, epoch, monitor)
            }));
        }
        if let Some(lifetime) = growth_job {
            let app = app.clone();
            drop(tauri::async_runtime::spawn_blocking(move || {
                let _ = load_growth(&app, Some(lifetime));
                let state = app.state::<PetState>();
                lock(&state.data).growth_running = false;
                state.wake.notify_one();
            }));
        }
        if let Some(lifetime) = quota_job {
            let app = app.clone();
            drop(tauri::async_runtime::spawn_blocking(move || {
                load_quota(&app, lifetime)
            }));
        }
        if let Some(at) = next {
            tokio::select! {
                _ = state.wake.notified() => {},
                _ = tokio::time::sleep_until(at.into()) => {},
            }
        } else {
            state.wake.notified().await;
        }
    }
}

fn reconcile(app: &AppHandle, reset_position: bool) -> tauri::Result<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let state = handle.state::<PetState>();
        let (prefs, enabled) = {
            let data = lock(&state.data);
            (
                data.prefs.clone(),
                !data.suspended && data.prefs.settings.enabled,
            )
        };
        #[cfg(target_os = "macos")]
        let opened = if !enabled {
            if mac::close() {
                on_destroyed(&handle);
            }
            false
        } else if mac::is_open() {
            mac::reconcile(&prefs, reset_position);
            false
        } else {
            let snapshot = lock(&state.data).snapshot(Instant::now(), Utc::now());
            mac::open(&handle, &prefs, snapshot)
        };
        #[cfg(not(target_os = "macos"))]
        let opened = if let Some(window) = handle.get_webview_window(LABEL) {
            if enabled {
                let _ = native::reconcile(&window, &prefs.settings, reset_position);
            } else {
                let _ = window.close();
            }
            false
        } else {
            enabled && native::open(&handle, &prefs).is_ok()
        };
        #[cfg(not(target_os = "macos"))]
        if !enabled {
            native::destroy_card(&handle);
        } else {
            native::sync_card(&handle, &prefs.settings);
        }
        if opened {
            let lifetime = {
                let mut data = lock(&state.data);
                data.open = true;
                data.sync_turn_gate();
                data.lifetime = data.lifetime.wrapping_add(1);
                data.refresh_growth = true;
                data.quota_attempt_at = None;
                data.lifetime
            };
            state.wake.notify_one();
            #[cfg(not(target_os = "macos"))]
            tauri::async_runtime::spawn(native::run(handle.clone(), lifetime));
            #[cfg(target_os = "macos")]
            let _ = lifetime;
        }
    })
}

#[cfg(not(target_os = "macos"))]
pub fn on_native_event(app: &AppHandle, event: &WindowEvent) {
    #[cfg(not(target_os = "macos"))]
    native::event(app, event);
    if matches!(event, WindowEvent::CloseRequested { .. }) {
        let state = app.state::<PetState>();
        let data = lock(&state.data);
        if (data.suspended || !data.prefs.settings.enabled)
            && let Some(window) = app.get_webview_window(LABEL)
        {
            // A JS close-requested listener must not veto the trusted tray
            // or installer. Close normally, then force it if vetoed.
            let _ = window.destroy();
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn card_destroyed(app: &AppHandle) {
    if native::card_destroyed(app) {
        let _ = reconcile(app, false);
    }
}

pub fn on_destroyed(app: &AppHandle) {
    let state = app.state::<PetState>();
    let reopen = {
        let mut data = lock(&state.data);
        let was_open = data.open;
        data.open = false;
        data.notification_epoch = data.notification_epoch.wrapping_add(1);
        data.screen_suspended = false;
        data.life = Default::default();
        data.sync_turn_gate();
        data.quota.clear();
        data.quota_dirty = false;
        data.celebration = None;
        data.pending_shot = None;
        was_open && data.prefs.settings.enabled && !data.suspended
    };
    state.wake.notify_one();
    #[cfg(not(target_os = "macos"))]
    {
        state.native_wake.notify_waiters();
        native::destroy_card(app);
    }
    state.closed.notify_one();
    if reopen {
        let _ = reconcile(app, false);
    }
}

/// Close before handing control to the installer; retain the user's preference.
pub async fn suspend(app: &AppHandle) -> CmdResult<()> {
    let state = app.state::<PetState>();
    {
        let mut data = lock(&state.data);
        data.suspended = true;
        data.sync_turn_gate();
    }
    reconcile(app, false).map_err(|_| CommandError::new("server"))?;
    tokio::time::timeout(Duration::from_secs(5), async {
        // Wait behind reconcile on the UI queue even if a panel is mid-creation.
        let (done, queued) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = done.send(());
        })
        .map_err(|_| CommandError::new("server"))?;
        queued.await.map_err(|_| CommandError::new("server"))?;
        while lock(&state.data).open {
            state.closed.notified().await;
        }
        Ok(())
    })
    .await
    .map_err(|_| CommandError::new("server"))?
}

pub fn resume(app: &AppHandle) {
    let state = app.state::<PetState>();
    {
        let mut data = lock(&state.data);
        data.suspended = false;
        data.sync_turn_gate();
    }
    state.wake.notify_one();
    let _ = reconcile(app, false);
}

fn apply_settings(app: &AppHandle, patch: SettingsPatch) -> CmdResult<Settings> {
    let state = app.state::<PetState>();
    let reset = patch.reset_position;
    let (settings, changed, request) = state.save_patch(patch)?;
    if changed || reset {
        reconcile(app, reset).map_err(|_| CommandError::new("server"))?;
        let _ = app.emit_to(window::MAIN, SETTINGS, &settings);
        tray::poke(app, tray::Poke::Status);
        state.wake.notify_one();
    }
    if let Some(epoch) = request {
        // Queue behind reconcile when enabling the pet and banners together.
        // Neither the UI nor this command waits for the OS permission dialog.
        let data = Arc::clone(&state.data);
        let _ = app.run_on_main_thread(move || {
            drop(notify::request_access(
                data,
                epoch,
                notify::status,
                notify::enable,
            ));
        });
    }
    Ok(settings)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetLiveStatus {
    t3: t3::T3Status,
    hooks: HooksStatus,
    live_counts: tasks::LiveCounts,
    live_tasks: Vec<tasks::PublicLiveTask>,
}

pub(crate) fn run_hook(args: &[std::ffi::OsString]) -> Option<&'static str> {
    hooks::run(args)
}

impl PetState {
    pub(crate) fn shutdown_hooks(&self) {
        let mut data = lock(&self.data);
        data.suspended = true;
        data.sync_hooks();
    }

    fn hooks_status(&self, home: Option<&std::path::Path>) -> HooksStatus {
        let (connected, inline_approval_enabled) = {
            let data = lock(&self.data);
            (
                data.hooks.connected.clone(),
                data.prefs.settings.inline_approval_enabled,
            )
        };
        let status = |client| {
            HookConfig::resolve(client, home)
                .and_then(|c| c.status(connected.contains(&client)))
                .unwrap_or(HookClientStatus::InvalidConfig)
        };
        HooksStatus {
            claude: status(HookClient::Claude),
            codex: status(HookClient::Codex),
            qoder: status(HookClient::Qoder),
            inline_approval_enabled,
        }
    }

    fn update_hook(
        &self,
        home: Option<&std::path::Path>,
        client: HookClient,
        op: Operation,
    ) -> CmdResult<Settings> {
        let _serial = lock(&self.hook_writes);
        let config = HookConfig::resolve(client, home)?;
        let change = config.apply(&self.dir, op)?;
        let mut data = lock(&self.data);
        let mut next = data.prefs.clone();
        let enabled = op != Operation::Uninstall;
        match client {
            HookClient::Claude => next.settings.hook_claude_enabled = enabled,
            HookClient::Codex => next.settings.hook_codex_enabled = enabled,
            HookClient::Qoder => next.settings.hook_qoder_enabled = enabled,
        }
        // Consent cannot cross a zero-hook boundary, even on repair. Persist
        // the two fields together or roll the client configuration back.
        if !data.prefs.settings.has_hooks() || !next.settings.has_hooks() {
            next.settings.inline_approval_enabled = false;
        }
        if let Err(err) = self.save(&mut data, next) {
            drop(data);
            if let Some(change) = change {
                change.undo()?;
            }
            return Err(err);
        }
        if change.is_some() || !enabled {
            data.hooks.connected.remove(&client);
        }
        Ok(data.prefs.settings.clone())
    }

    fn focus_task(&self, task_id: &str) -> bool {
        let jump = {
            let mut data = lock(&self.data);
            let jump = data.hub.focus(task_id);
            if let Some(task) = data.hub.by_id(task_id)
                && task.channel == tasks::Channel::Hook
                && task.approval.is_some()
            {
                let key = task.dedup_key.clone();
                data.hub.remove(&key);
                data.prune_approvals();
            }
            jump
        };
        self.wake.notify_one();
        match jump {
            Some(tasks::JumpTarget::T3Thread { thread_id }) => {
                t3::focus_t3_window(Some(&thread_id))
            }
            Some(tasks::JumpTarget::T3App) => t3::focus_t3_window(None),
            Some(target) => hooks::host::focus_terminal_host(&target),
            None => false,
        }
    }

    fn dismiss_task(&self, task_id: &str) -> bool {
        let dismissed = lock(&self.data).hub.dismiss(task_id);
        if dismissed {
            self.wake.notify_one();
        }
        dismissed
    }
}

#[tauri::command]
pub async fn pet_live_status(caller: WebviewWindow) -> CmdResult<PetLiveStatus> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), |app| {
        let paths = app.state::<AppState>();
        let home = paths.paths.home.as_deref();
        let t3 = t3::t3_status(t3::db_path(home).as_deref());
        let state = app.state::<PetState>();
        let hooks = state.hooks_status(home);
        let data = lock(&state.data);
        let (live_counts, live_tasks) = data
            .hub
            .project(Instant::now(), data.prefs.settings.inline_approval_enabled);
        Ok(PetLiveStatus {
            t3,
            hooks,
            live_counts,
            live_tasks,
        })
    })
    .await
}

async fn change_hook(caller: WebviewWindow, client: String, op: Operation) -> CmdResult<Settings> {
    commands::require_main(&caller)?;
    let client = HookClient::parse(&client).ok_or(CommandError::new("bad_request"))?;
    commands::blocking(caller.app_handle().clone(), move |app| {
        let state = app.state::<PetState>();
        let settings =
            state.update_hook(app.state::<AppState>().paths.home.as_deref(), client, op)?;
        #[cfg(not(target_os = "macos"))]
        reconcile(app, false).map_err(|_| CommandError::new("server"))?;
        state.wake.notify_one();
        let _ = app.emit_to(window::MAIN, SETTINGS, &settings);
        Ok(settings)
    })
    .await
}

#[tauri::command]
pub async fn pet_hook_install(caller: WebviewWindow, client: String) -> CmdResult<Settings> {
    change_hook(caller, client, Operation::Install).await
}

#[tauri::command]
pub async fn pet_hook_uninstall(caller: WebviewWindow, client: String) -> CmdResult<Settings> {
    change_hook(caller, client, Operation::Uninstall).await
}

#[tauri::command]
pub async fn pet_hook_repair(caller: WebviewWindow, client: String) -> CmdResult<Settings> {
    change_hook(caller, client, Operation::Repair).await
}

#[tauri::command]
pub async fn pet_sound_test(caller: WebviewWindow, kind: String) -> CmdResult<bool> {
    commands::require_main(&caller)?;
    Ok(sound::test(caller.app_handle(), &kind).await)
}

#[tauri::command]
pub async fn pet_notification_status(
    caller: WebviewWindow,
) -> CmdResult<notify::NotificationStatus> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), |_| Ok(notify::status())).await
}

#[tauri::command]
pub async fn pet_notification_test(
    caller: WebviewWindow,
) -> CmdResult<notify::NotificationTestResult> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), |app| Ok(notify::test(app))).await
}

#[tauri::command]
pub fn pet_open_notification_settings(caller: WebviewWindow) -> CmdResult<bool> {
    commands::require_main(&caller)?;
    Ok(notify::open_settings())
}

#[tauri::command]
pub fn pet_card_pointer(caller: WebviewWindow, source: String, state: String) -> CmdResult<()> {
    let _event = card::Pointer::parse(caller.label(), &source, &state)
        .ok_or_else(|| CommandError::new("forbidden"))?;
    #[cfg(not(target_os = "macos"))]
    native::pointer_async(caller.app_handle(), _event);
    Ok(())
}

#[tauri::command]
pub fn pet_card_focus(caller: WebviewWindow, task_id: String) -> CmdResult<bool> {
    if caller.label() != "pet-card" {
        return Err(CommandError::new("forbidden"));
    }
    let state = caller.state::<PetState>();
    #[cfg(not(target_os = "macos"))]
    let Some(_guard) = native::begin_card_action(&state, None) else {
        return Ok(false);
    };
    Ok(state.focus_task(&task_id))
}

fn parse_decision(decision: &str) -> CmdResult<Decision> {
    match decision {
        "allow" | "Allow" => Ok(Decision::Allow),
        "deny" | "Deny" => Ok(Decision::Deny),
        "terminal" | "Terminal" => Ok(Decision::Terminal),
        _ => Err(CommandError::new("bad_request")),
    }
}

#[tauri::command]
pub fn pet_card_decide(
    caller: WebviewWindow,
    task_id: String,
    request_id: String,
    decision: String,
) -> CmdResult<bool> {
    if caller.label() != "pet-card" {
        return Err(CommandError::new("forbidden"));
    }
    let decision = parse_decision(&decision)?;
    let state = caller.state::<PetState>();
    #[cfg(not(target_os = "macos"))]
    let Some(_guard) = native::begin_card_action(
        &state,
        (decision == Decision::Allow).then_some((&task_id, &request_id)),
    ) else {
        return Ok(false);
    };
    Ok(state.decide_task(&task_id, &request_id, decision))
}

#[tauri::command]
pub fn pet_card_dismiss(caller: WebviewWindow, task_id: String) -> CmdResult<bool> {
    if caller.label() != "pet-card" {
        return Err(CommandError::new("forbidden"));
    }
    let state = caller.state::<PetState>();
    #[cfg(not(target_os = "macos"))]
    let Some(_guard) = native::begin_card_action(&state, None) else {
        return Ok(false);
    };
    Ok(state.dismiss_task(&task_id))
}

#[tauri::command]
pub fn pet_task_decide(
    caller: WebviewWindow,
    task_id: String,
    request_id: String,
    decision: String,
) -> CmdResult<bool> {
    commands::require_main(&caller)?;
    let decision = parse_decision(&decision)?;
    Ok(caller
        .state::<PetState>()
        .decide_task(&task_id, &request_id, decision))
}

#[tauri::command]
pub fn pet_task_focus(caller: WebviewWindow, task_id: String) -> CmdResult<bool> {
    commands::require_main(&caller)?;
    Ok(caller.state::<PetState>().focus_task(&task_id))
}

#[tauri::command]
pub fn pet_task_dismiss(caller: WebviewWindow, task_id: String) -> CmdResult<bool> {
    commands::require_main(&caller)?;
    Ok(caller.state::<PetState>().dismiss_task(&task_id))
}

#[tauri::command]
pub fn pet_settings(caller: WebviewWindow) -> CmdResult<Settings> {
    commands::require_main(&caller)?;
    Ok(tray_settings(caller.app_handle()))
}

#[tauri::command]
pub async fn set_pet_settings(
    app: AppHandle,
    caller: WebviewWindow,
    settings: SettingsPatch,
) -> CmdResult<Settings> {
    commands::require_main(&caller)?;
    commands::blocking(app, move |app| apply_settings(app, settings)).await
}

#[tauri::command]
pub fn pet_import_catalog(caller: WebviewWindow) -> CmdResult<Vec<import::Pack>> {
    commands::require_main(&caller)?;
    let state = caller.state::<PetState>();
    Ok(lock(&state.data).imported.values().cloned().collect())
}

#[tauri::command]
pub async fn pet_import_archive_preview(
    caller: WebviewWindow,
    archive: String,
) -> CmdResult<import::Preview> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), move |app| {
        let state = app.state::<PetState>();
        state
            .imports
            .try_lock()
            .map_err(|_| CommandError::new("pet_import_busy"))?
            .preview(&archive)
    })
    .await
}

#[tauri::command]
pub async fn pet_import_archive_commit(
    caller: WebviewWindow,
    key: String,
    archive: String,
) -> CmdResult<Settings> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), move |app| {
        let state = app.state::<PetState>();
        let settings = state.commit_import(&key, &archive)?;
        // The preference write is the commit point. Reconciliation is an
        // asynchronous UI update and cannot undo that successful import.
        let _ = reconcile(app, false);
        let _ = app.emit_to(window::MAIN, SETTINGS, &settings);
        tray::poke(app, tray::Poke::Status);
        state.wake.notify_one();
        Ok(settings)
    })
    .await
}

#[tauri::command]
pub async fn pet_import_sprite(caller: WebviewWindow, key: String) -> CmdResult<import::WebSprite> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), move |app| {
        let state = app.state::<PetState>();
        if !lock(&state.data).imported.contains_key(&key) {
            return Err(CommandError::new("pet_pack_missing"));
        }
        lock(&state.imports).web_sprite(&key)
    })
    .await
}

#[tauri::command]
pub async fn pet_import_delete(caller: WebviewWindow, key: String) -> CmdResult<Settings> {
    commands::require_main(&caller)?;
    commands::blocking(caller.app_handle().clone(), move |app| {
        let state = app.state::<PetState>();
        let (result, notify) = state.delete_import(&key);
        if let Some(settings) = notify {
            let _ = reconcile(app, false);
            let _ = app.emit_to(window::MAIN, SETTINGS, &settings);
            tray::poke(app, tray::Poke::Status);
            state.wake.notify_one();
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn pet_selected_imported_sprite(caller: WebviewWindow) -> CmdResult<import::WebSprite> {
    require_pet(&caller)?;
    commands::blocking(caller.app_handle().clone(), |app| {
        let state = app.state::<PetState>();
        let (id, lifetime, revision) = {
            let data = lock(&state.data);
            let id = &data.prefs.settings.character;
            if !data.open || !data.imported.contains_key(id) {
                return Err(CommandError::new("pet_pack_missing"));
            }
            (id.clone(), data.lifetime, data.appearance_revision)
        };
        let sprite = lock(&state.imports).web_sprite(&id)?;
        let data = lock(&state.data);
        if !data.open || data.lifetime != lifetime || data.appearance_revision != revision {
            return Err(CommandError::new("pet_pack_missing"));
        }
        Ok(sprite)
    })
    .await
}

#[tauri::command]
pub async fn pet_growth(caller: WebviewWindow) -> CmdResult<model::GrowthPanel> {
    commands::require_main(&caller)?;
    let app = caller.app_handle().clone();
    commands::blocking(app, |app| load_growth(app, None).map(Into::into)).await
}

#[tauri::command]
pub async fn reset_pet_growth(
    app: AppHandle,
    caller: WebviewWindow,
) -> CmdResult<model::GrowthPanel> {
    commands::require_main(&caller)?;
    commands::blocking(app, |app| {
        let state = app.state::<PetState>();
        let mut data = lock(&state.data);
        let mut prefs = data.prefs.clone();
        prefs.high_water_xp = 0;
        prefs.growth_reset_through = Some(
            data.growth
                .as_ref()
                .map(|h| Utc::now().with_timezone(&h.zone).date_naive())
                .or(data.day)
                .unwrap_or_else(|| Utc::now().with_timezone(&chrono::Local).date_naive()),
        );
        state.save(&mut data, prefs)?;
        data.growth_revision = data.growth_revision.wrapping_add(1);
        data.growth = None;
        data.growth_attempt_at = None;
        data.refresh_growth = true;
        data.celebration = None;
        data.pending_shot = None;
        state.wake.notify_one();
        Ok(data.growth().into())
    })
    .await
}

pub(crate) fn require_pet_or_card<R: tauri::Runtime>(caller: &WebviewWindow<R>) -> CmdResult<()> {
    if matches!(caller.label(), LABEL | "pet-card") {
        Ok(())
    } else {
        Err(CommandError::new("forbidden"))
    }
}

pub(crate) fn require_pet<R: tauri::Runtime>(caller: &WebviewWindow<R>) -> CmdResult<()> {
    if caller.label() == LABEL {
        Ok(())
    } else {
        Err(CommandError::new("forbidden"))
    }
}

#[tauri::command]
pub fn pet_snapshot(app: AppHandle, caller: WebviewWindow) -> CmdResult<PetSnapshot> {
    // The pet window draws it; the dashboard's pet page previews it.
    if caller.label() != window::MAIN {
        require_pet_or_card(&caller)?;
    }
    Ok(lock(&app.state::<PetState>().data).snapshot(Instant::now(), Utc::now()))
}

#[tauri::command]
// Async on purpose: a synchronous command runs inside the WebView's IPC
// callback on the UI thread, and creating the dashboard's WebView2 there
// deadlocks on Windows. From an async command, window creation is queued.
pub async fn pet_open_dashboard(app: AppHandle, caller: WebviewWindow) -> CmdResult<()> {
    require_pet(&caller)?;
    window::open(&app);
    Ok(())
}

fn wake_sleeping(app: &AppHandle) {
    let state = app.state::<PetState>();
    let mut data = lock(&state.data);
    let now = Instant::now();
    if data.open && data.snapshot(now, Utc::now()).activity == Some(life::Activity::Sleep) {
        data.life.tap_sleep(now);
        state.wake.notify_one();
    }
}

#[tauri::command]
pub fn pet_wake(app: AppHandle, caller: WebviewWindow) -> CmdResult<()> {
    require_pet(&caller)?;
    wake_sleeping(&app);
    Ok(())
}

#[tauri::command]
pub fn pet_start_drag(caller: WebviewWindow) -> CmdResult<()> {
    require_pet(&caller)?;
    #[cfg(not(target_os = "macos"))]
    native::pointer_async(caller.app_handle(), card::Pointer::Close);
    caller
        .start_dragging()
        .map_err(|_| CommandError::new("server"))
}

/// The WebView knows the bundled characters even if the dashboard never opened.
#[tauri::command]
// Async for the same reason as `pet_open_dashboard`: the menu (and a
// dashboard it may open) must run from the UI queue, not the IPC callback.
pub async fn pet_context_menu(
    app: AppHandle,
    caller: WebviewWindow,
    catalog: Option<Vec<Character>>,
) -> CmdResult<()> {
    require_pet(&caller)?;
    if let Some(catalog) = catalog {
        let patch = SettingsPatch {
            catalog: Some(catalog),
            ..SettingsPatch::default()
        };
        if !patch.valid() {
            return Err(CommandError::new("bad_request"));
        }
        lock(&app.state::<PetState>().data).catalog = patch.catalog.unwrap_or_default();
    }
    #[cfg(target_os = "macos")]
    return Err(CommandError::new("forbidden"));
    #[cfg(windows)]
    {
        // Pin the pet session now, before the request waits in the UI queue:
        // the pet may be hidden, suspended or recreated (same label) while it
        // waits or while the menu is open; only that session may be acted on.
        let lifetime = {
            let state = app.state::<PetState>();
            let data = lock(&state.data);
            if !data.open {
                return Ok(());
            }
            data.lifetime
        };
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let current = |h: &AppHandle| {
                h.state::<PetState>().session_is_open(lifetime)
                    && h.get_webview_window(LABEL).is_some()
            };
            if !current(&handle) {
                return;
            }
            let chosen = native::popup_without_pet_activation(&context_menu(&handle), |id| {
                if current(&handle) {
                    // Synchronous: the menu's helper window still owns focus.
                    window::open_now(&handle, id == "pet-settings");
                }
            });
            let Some(id) = chosen else {
                return;
            };
            if !matches!(id.as_str(), "pet-dashboard" | "pet-settings") && current(&handle) {
                menu_event(&handle, &id);
            }
        })
        .map_err(|_| CommandError::new("server"))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let popup = || -> tauri::Result<()> {
            let menu = Menu::new(&app)?;
            for entry in context_menu(&app) {
                menu.append(&entry.tauri_item(&app)?)?;
            }
            caller.popup_menu(&menu)
        };
        popup().map_err(|_| CommandError::new("server"))
    }
}

enum PetMenuItem {
    Separator,
    Item {
        id: String,
        title: String,
        enabled: bool,
        checked: Option<bool>,
    },
    Submenu {
        title: &'static str,
        items: Vec<PetMenuItem>,
    },
}

#[cfg(not(any(windows, target_os = "macos")))]
impl PetMenuItem {
    fn tauri_item(self, app: &AppHandle) -> tauri::Result<tauri::menu::MenuItemKind<tauri::Wry>> {
        use tauri::menu::MenuItemKind;
        let none = None::<&str>;
        Ok(match self {
            Self::Separator => MenuItemKind::Predefined(PredefinedMenuItem::separator(app)?),
            Self::Item {
                id,
                title,
                enabled,
                checked: Some(checked),
            } => MenuItemKind::Check(CheckMenuItem::with_id(
                app,
                id,
                title.replace('&', "&&"),
                enabled,
                checked,
                none,
            )?),
            Self::Item {
                id,
                title,
                enabled,
                checked: None,
            } => MenuItemKind::MenuItem(MenuItem::with_id(app, id, title, enabled, none)?),
            Self::Submenu { title, items } => {
                let menu = Submenu::new(app, title, !items.is_empty())?;
                for item in items {
                    menu.append(&item.tauri_item(app)?)?;
                }
                MenuItemKind::Submenu(menu)
            }
        })
    }
}

fn imported_menu_label(name: &str) -> String {
    const MAX_TITLE: usize = 40;
    let label = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if label.is_empty() {
        return crate::i18n::current().unnamed().into();
    }
    if label.chars().count() <= MAX_TITLE {
        return label;
    }
    let short: String = label.chars().take(MAX_TITLE - 1).collect();
    format!("{}…", short.trim_end())
}

fn context_menu(app: &AppHandle) -> Vec<PetMenuItem> {
    use PetMenuItem::{Item, Separator, Submenu};
    let state = app.state::<PetState>();
    let data = lock(&state.data);
    let settings = &data.prefs.settings;
    let snapshot = data.snapshot(Instant::now(), Utc::now());
    #[cfg(target_os = "macos")]
    let catalog = render::catalog().iter().map(|c| {
        (
            c.id,
            match crate::i18n::current() {
                crate::i18n::Lang::ZhCn => c.name,
                crate::i18n::Lang::En => c.name_en,
            },
        )
    });
    #[cfg(not(target_os = "macos"))]
    let catalog = data
        .catalog
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()));
    let catalog = catalog.map(|(id, name)| (id, name.to_owned())).chain(
        data.imported
            .values()
            .map(|pack| (pack.key.as_str(), imported_menu_label(pack.name()))),
    );
    let current = settings.character.as_str();
    #[cfg(target_os = "macos")]
    let current = if data.imported.contains_key(current) {
        current
    } else {
        render::character(current).id
    };
    let item = |id: &str, title: &str, enabled| Item {
        id: id.to_owned(),
        title: title.to_owned(),
        enabled,
        checked: None,
    };
    let check = |id: &str, title: &str, active| Item {
        id: id.to_owned(),
        title: title.to_owned(),
        enabled: true,
        checked: Some(active),
    };
    let level = format!("Lv.{} {}", snapshot.growth.level, snapshot.growth.stage);
    let total = snapshot
        .today
        .total_tokens
        .map_or_else(|| "—".to_owned(), crate::format::compact);
    vec![
        item("pet-info-level", &level, false),
        item(
            "pet-info-today",
            &crate::i18n::current().today_tokens(total),
            false,
        ),
        Separator,
        Submenu {
            title: crate::i18n::current().choose_character(),
            items: catalog
                .map(|(id, name)| check(&format!("pet-character:{id}"), &name, current == id))
                .collect(),
        },
        Submenu {
            title: crate::i18n::current().size(),
            items: [
                (
                    "pet-size-small",
                    crate::i18n::current().small(),
                    Size::Small,
                ),
                (
                    "pet-size-medium",
                    crate::i18n::current().medium(),
                    Size::Medium,
                ),
                (
                    "pet-size-large",
                    crate::i18n::current().large(),
                    Size::Large,
                ),
            ]
            .into_iter()
            .map(|(id, title, size)| check(id, title, settings.size == size))
            .collect(),
        },
        check(
            "pet-pass",
            crate::i18n::current().pass_through(),
            settings.click_through,
        ),
        #[cfg(target_os = "macos")]
        check(
            "pet-spaces",
            crate::i18n::current().all_desktops(),
            settings.mac_all_spaces,
        ),
        item(
            "pet-reset-position",
            crate::i18n::current().reset_position(),
            true,
        ),
        Separator,
        item(
            "pet-dashboard",
            crate::i18n::current().open_dashboard(),
            true,
        ),
        item("pet-settings", crate::i18n::current().pet_settings(), true),
        item("pet-hide", crate::i18n::current().hide_pet(), true),
    ]
}

pub fn menu_event(app: &AppHandle, id: &str) -> bool {
    match id {
        "pet-dashboard" => window::open(app),
        "pet-settings" => window::open_pet_settings(app),
        "pet-toggle" | "pet-hide" | "pet-pass" | "pet-spaces" | "pet-reset-position"
        | "pet-size-small" | "pet-size-medium" | "pet-size-large" => {
            let app = app.clone();
            let id = id.to_owned();
            drop(tauri::async_runtime::spawn_blocking(move || {
                let settings = tray_settings(&app);
                let mut patch = SettingsPatch::default();
                match id.as_str() {
                    "pet-toggle" => patch.enabled = Some(!settings.enabled),
                    "pet-hide" => patch.enabled = Some(false),
                    "pet-pass" => patch.click_through = Some(!settings.click_through),
                    "pet-spaces" => patch.mac_all_spaces = Some(!settings.mac_all_spaces),
                    "pet-reset-position" => patch.reset_position = true,
                    "pet-size-small" => patch.size = Some(Size::Small),
                    "pet-size-medium" => patch.size = Some(Size::Medium),
                    _ => patch.size = Some(Size::Large),
                }
                let _ = apply_settings(&app, patch);
                tray::poke(&app, tray::Poke::Status);
            }));
        }
        _ => {
            let Some(character) = id.strip_prefix("pet-character:") else {
                return false;
            };
            #[cfg(target_os = "macos")]
            let known = render::catalog().iter().any(|item| item.id == character);
            #[cfg(not(target_os = "macos"))]
            let known = lock(&app.state::<PetState>().data)
                .catalog
                .iter()
                .any(|item| item.id == character);
            if !known
                && !lock(&app.state::<PetState>().data)
                    .imported
                    .contains_key(character)
            {
                return true;
            }
            let app = app.clone();
            let character = character.to_owned();
            drop(tauri::async_runtime::spawn_blocking(move || {
                let _ = apply_settings(
                    &app,
                    SettingsPatch {
                        character: Some(character),
                        ..Default::default()
                    },
                );
            }));
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_consent_never_survives_zero_hooks_or_reinstallation() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let home = dir.join("sandbox");
        let path = dir.join("pet.json");
        std::fs::write(
            &path,
            r#"{"t3LiveEnabled":true,"inlineApprovalEnabled":true}"#,
        )
        .unwrap();
        let pet = PetState::load(dir);
        let consent = || SettingsPatch {
            inline_approval_enabled: Some(true),
            ..Default::default()
        };
        let change = |client, op| {
            let settings = pet.update_hook(Some(&home), client, op).unwrap();
            // Read the raw commit, not Prefs::load which normalizes legacy files.
            let disk: Prefs = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            assert_eq!(disk.settings, settings);
            assert_eq!(pet.prefs().settings, settings);
            settings
        };
        assert!(!pet.prefs().settings.inline_approval_enabled);
        assert!(pet.save_patch(consent()).is_err());
        assert!(
            pet.save_patch(SettingsPatch {
                hook_claude_enabled: Some(true),
                ..consent()
            })
            .is_err()
        );
        assert!(!change(HookClient::Claude, Operation::Install).inline_approval_enabled);
        assert!(pet.save_patch(consent()).unwrap().0.inline_approval_enabled);
        assert!(change(HookClient::Codex, Operation::Install).inline_approval_enabled);
        assert!(change(HookClient::Claude, Operation::Uninstall).inline_approval_enabled);
        let last = change(HookClient::Codex, Operation::Uninstall);
        assert!(!last.has_hooks() && !last.inline_approval_enabled && last.t3_live_enabled);
        assert!(pet.save_patch(consent()).is_err());
        // Defense in depth for an already-loaded legacy client as well.
        lock(&pet.data).prefs.settings.inline_approval_enabled = true;
        assert!(!change(HookClient::Qoder, Operation::Install).inline_approval_enabled);
    }

    #[test]
    fn reminder_gate_follows_open_window_and_legacy_preferences() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("pet.json"),
            r#"{"enabled":true,"bubbles":false}"#,
        )
        .unwrap();
        let pet = PetState::load(dir.path().to_owned());
        let mut data = lock(&pet.data);
        assert!(data.prefs.settings.agent_done_reminder);
        data.sync_turn_gate();
        assert!(data.turn_gate.epoch().is_none());
        data.open = true;
        data.sync_turn_gate();
        let epoch = data.turn_gate.epoch().unwrap();
        let now = Instant::now();
        let utc = Utc::now();
        data.notices.push(
            now,
            collector_core::turns::TurnFinished {
                client: collector_core::turns::Client::Claude,
                file_key: 198178283,
                turn_key: Some(89277632),
                started_at: utc - chrono::TimeDelta::minutes(2),
                finished_at: utc,
                project: Some("Fixture".into()),
            },
        );
        let show = now + Duration::from_secs(10);
        data.notices.advance(show, utc);
        let json = serde_json::to_value(data.snapshot(show, utc)).unwrap();
        assert_eq!(json["notice"]["kind"], "agentDone");
        assert_eq!(json["notice"]["text"], "Claude Code 做完了 · Fixture");
        assert!(json["notice"]["shownAt"].is_string());
        assert!(!json.to_string().contains("198178283"));
        assert!(!json.to_string().contains("89277632"));
        let mut prefs = data.prefs.clone();
        SettingsPatch {
            agent_done_reminder: Some(false),
            ..Default::default()
        }
        .merge(&mut prefs)
        .unwrap();
        pet.save(&mut data, prefs).unwrap();
        assert!(data.turn_gate.epoch().is_none());
        assert!(data.snapshot(show, utc).notice.is_none());
        assert!(!Prefs::load(dir.path()).settings.agent_done_reminder);
        data.prefs.settings.agent_done_reminder = true;
        data.sync_turn_gate();
        assert_ne!(data.turn_gate.epoch(), Some(epoch));
        data.prefs.settings.enabled = false;
        data.sync_turn_gate();
        assert!(data.turn_gate.epoch().is_none());
    }

    #[test]
    fn imported_menu_labels_are_single_line_and_bounded() {
        assert_eq!(
            imported_menu_label(" \t猫\r\n  &朋友 \u{2028} 月亮 "),
            "猫 &朋友 月亮"
        );
        assert_eq!(imported_menu_label(" \n\t "), "未命名的自定义形象");
        assert_eq!(imported_menu_label(&"猫".repeat(40)), "猫".repeat(40));
        assert_eq!(
            imported_menu_label(&"猫".repeat(41)),
            format!("{}…", "猫".repeat(39))
        );
    }

    #[test]
    fn logout_switches_today_without_losing_the_high_water_mark() {
        let dir = tempfile::tempdir().unwrap();
        let prefs = Prefs {
            high_water_xp: 4_800,
            ..Default::default()
        };
        prefs.save(dir.path()).unwrap();
        let mut data = Data::new(Prefs::load(dir.path()));
        let day = NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        let now = Instant::now();
        data.change_source(Scope::Account, false);
        data.observe_today(day, Some(123_456_789.0), now);
        assert_eq!(data.snapshot(now, Utc::now()).today.scope, Scope::Account);
        assert_eq!(data.growth().level, 4);

        data.change_source(Scope::Local, false);
        assert_eq!(
            data.snapshot(now, Utc::now()).today,
            Today {
                scope: Scope::Local,
                total_tokens: None
            }
        );
        data.observe_today(day, Some(10.0), now);
        data.growth = Some(history::History {
            day,
            zone: chrono_tz::UTC,
            today_active: true,
            mean: 0.0,
            previous_record: 0,
            growth: Growth::from_days(&std::collections::BTreeMap::from([(day, 10)]), day, 1, 1),
        });
        let local = data.snapshot(now, Utc::now());
        assert_eq!(
            local.today,
            Today {
                scope: Scope::Local,
                total_tokens: Some(10.0)
            }
        );
        assert_eq!(
            (
                local.growth.xp,
                local.growth.level,
                local.growth.active_days
            ),
            (4800, 4, 1)
        );
    }

    #[test]
    fn snapshot_camel_case_and_celebration_window() {
        let mut data = Data::new(Prefs::default());
        data.open = true;
        let now = Instant::now();
        let day = NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        data.observe_today(day, Some(0.0), now);
        data.observe_today(day, Some(120.0), now);
        assert_eq!(data.pending_shot.take(), Some(OneShot::FirstToday));
        let utc = Utc::now();
        assert_eq!(data.snapshot(now, utc).state, State::Celebrating);
        assert_ne!(
            data.snapshot(now + CELEBRATE_FOR, utc).state,
            State::Celebrating
        );
        let mut snapshot = data.snapshot(now, utc);
        snapshot.one_shot = Some(OneShot::LevelUp);
        let value = serde_json::to_value(snapshot).unwrap();
        assert_eq!(value["oneShot"], "levelUp");
        assert_eq!(value["clickThrough"], false);
        assert_eq!(value["state"], "celebrating");
        assert_eq!(value["today"]["totalTokens"], 120.0);
        assert_eq!(value["growth"]["nextLevelXp"], 400);
        assert_eq!(value["badges"]["quotaWarn"], false);
        assert!(value["generatedAt"].as_str().unwrap().ends_with('Z'));
    }

    #[test]
    fn first_upload_requests_growth_only_once_per_day() {
        let mut data = Data::new(Prefs::default());
        data.open = true;
        let day = NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        data.set_day(day);
        data.refresh_growth = false;
        data.first_upload();
        assert!(data.refresh_growth);
        data.refresh_growth = false;
        data.first_upload();
        assert!(!data.refresh_growth);
        data.set_day(day.succ_opt().unwrap());
        data.refresh_growth = false;
        data.first_upload();
        assert!(data.refresh_growth);
    }
}
