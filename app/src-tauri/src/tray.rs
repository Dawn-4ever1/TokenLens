//! Menu bar (macOS) / tray (Windows) icon with the simple menu from D020.
//! On Mac, an explicit preference adds today's complete-space total beside
//! the icon. Windows deliberately remains icon-only.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use chrono::{DateTime, NaiveDate, Utc};
use chrono_tz::Tz;
use serde_json::Value;
use tauri::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

use crate::collector::now_ms;
use crate::commands::{self, AppState, AppStatus};
use crate::remote;
use crate::window;
use crate::{format, pet};

const TODAY: &str = "tray-today";
const STATUS: &str = "tray-status";
const OPEN: &str = "tray-open";
const SYNC: &str = "tray-sync";
const PAUSE: &str = "tray-pause";
const AUTOSTART: &str = "tray-autostart";
const QUIT: &str = "tray-quit";

const LABEL_EVERY: Duration = Duration::from_secs(60);
const TODAY_EVERY: Duration = Duration::from_secs(600);
/// Uploads can arrive every 30 s; the server is asked at most this often.
const TODAY_MIN_GAP: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Poke {
    Status,
    Uploaded,
    /// Credentials changed: today's number belongs to another account.
    Paired,
    Expired,
}

struct Items {
    open: MenuItem<Wry>,
    quit: MenuItem<Wry>,
    today: MenuItem<Wry>,
    status: MenuItem<Wry>,
    sync: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    show_pet: CheckMenuItem<Wry>,
    pet_passthrough: CheckMenuItem<Wry>,
}

pub struct Tray<R: tauri::Runtime> {
    items: Items,
    #[cfg(target_os = "macos")]
    icon: tauri::tray::TrayIcon<Wry>,
    sender: Mutex<Sender<Poke>>,
    marker: std::marker::PhantomData<fn() -> R>,
}

pub fn poke<R: tauri::Runtime>(app: &AppHandle<R>, poke: Poke) {
    if matches!(poke, Poke::Paired | Poke::Expired) {
        pet::source_changed(app, poke == Poke::Expired);
    }
    if let Some(tray) = app.try_state::<Tray<R>>() {
        let _ = tray
            .sender
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .send(poke);
    }
}

pub fn refresh_language(app: &AppHandle) -> tauri::Result<()> {
    let tray = app.state::<Tray<Wry>>();
    let items = &tray.items;
    let lang = crate::i18n::current();
    items.open.set_text(lang.open_dashboard())?;
    items.quit.set_text(lang.quit())?;
    items.sync.set_text(lang.sync())?;
    items.autostart.set_text(lang.autostart())?;
    items.show_pet.set_text(lang.show_pet())?;
    items.pet_passthrough.set_text(lang.pet_pass())?;
    poke(app, Poke::Status);
    Ok(())
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let none = None::<&str>;
    let pet = pet::tray_settings(app);
    let items = Items {
        open: MenuItem::with_id(
            app,
            OPEN,
            crate::i18n::current().open_dashboard(),
            true,
            none,
        )?,
        quit: MenuItem::with_id(app, QUIT, crate::i18n::current().quit(), true, none)?,
        today: MenuItem::with_id(
            app,
            TODAY,
            crate::i18n::current().today_empty(),
            false,
            none,
        )?,
        status: MenuItem::with_id(app, STATUS, crate::i18n::current().reading(), false, none)?,
        sync: MenuItem::with_id(app, SYNC, crate::i18n::current().sync(), true, none)?,
        pause: MenuItem::with_id(app, PAUSE, crate::i18n::current().pause(), true, none)?,
        autostart: CheckMenuItem::with_id(
            app,
            AUTOSTART,
            crate::i18n::current().autostart(),
            !cfg!(debug_assertions),
            false,
            none,
        )?,
        show_pet: CheckMenuItem::with_id(
            app,
            "pet-toggle",
            crate::i18n::current().show_pet(),
            true,
            pet.enabled,
            none,
        )?,
        pet_passthrough: CheckMenuItem::with_id(
            app,
            "pet-pass",
            crate::i18n::current().pet_pass(),
            pet.enabled,
            pet.click_through,
            none,
        )?,
    };
    let menu = Menu::with_items(
        app,
        &[
            &items.today,
            &items.status,
            &PredefinedMenuItem::separator(app)?,
            &items.open,
            &items.sync,
            &items.pause,
            &items.autostart,
            &PredefinedMenuItem::separator(app)?,
            &items.show_pet,
            &items.pet_passthrough,
            &PredefinedMenuItem::separator(app)?,
            &items.quit,
        ],
    )?;
    let builder = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip("TokenLens");
    #[cfg(target_os = "macos")]
    let builder = builder
        .icon(template_icon())
        .icon_as_template(true)
        .show_menu_on_left_click(true);
    #[cfg(not(target_os = "macos"))]
    let builder = {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        let builder = match app.default_window_icon() {
            Some(icon) => builder.icon(icon.clone()),
            None => builder,
        };
        builder
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    window::open(tray.app_handle());
                }
            })
    };
    #[cfg(target_os = "macos")]
    let icon = builder.build(app)?;
    #[cfg(not(target_os = "macos"))]
    builder.build(app)?;
    let (sender, receiver) = mpsc::channel();
    app.manage(Tray::<Wry> {
        items,
        #[cfg(target_os = "macos")]
        icon,
        sender: Mutex::new(sender),
        marker: std::marker::PhantomData,
    });
    let handle = app.clone();
    std::thread::Builder::new()
        .name("tray".to_owned())
        .spawn(move || refresh_loop(&handle, &receiver))?;
    Ok(())
}

/// Every menu (tray and app menu) reports here.
pub fn on_menu_event(app: &AppHandle, event: &MenuEvent) {
    let id = event.id().as_ref();
    if pet::menu_event(app, id) {
        return;
    }
    match id {
        OPEN => window::open(app),
        crate::menu::CLOSE_WINDOW => window::close(app),
        SYNC | PAUSE | AUTOSTART => {
            let app = app.clone();
            let id = id.to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                let current = commands::status(&app);
                let _ = match id.as_str() {
                    SYNC => commands::restart_collector(&app),
                    PAUSE => commands::apply_paused(&app, !current.collector.paused),
                    _ => commands::apply_autostart(&app, current.autostart != Some(true)),
                };
                // A refused toggle must not leave the check mark flipped.
                poke(&app, Poke::Status);
            });
        }
        QUIT => {
            static QUITTING: AtomicBool = AtomicBool::new(false);
            if QUITTING.swap(true, Ordering::SeqCst) {
                return;
            }
            let app = app.clone();
            if std::thread::Builder::new()
                .name("quit".to_owned())
                .spawn(move || {
                    let _ = tauri::async_runtime::block_on(pet::suspend(&app));
                    window::close(&app);
                    app.state::<AppState>().collector.stop();
                    app.exit(0);
                })
                .is_err()
            {
                QUITTING.store(false, Ordering::SeqCst);
            }
        }
        _ => {}
    }
}

/// Mirrors `collectorState` in `app/src/components/Shell.tsx`.
pub fn state_label(status: &AppStatus) -> &'static str {
    let c = &status.collector;
    if !status.paired {
        return crate::i18n::current().unpaired();
    }
    if c.paused {
        return crate::i18n::current().paused();
    }
    if c.last_error.is_some() {
        return crate::i18n::current().scan_error();
    }
    if !c.running {
        return crate::i18n::current().stopped();
    }
    let upload = c.upload_state.as_deref().unwrap_or("ok");
    if upload == "queue_error" {
        crate::i18n::current().sync_error()
    } else if upload == "pairing_required" {
        crate::i18n::current().revoked()
    } else if upload == "upgrade_required" || status.app_outdated {
        crate::i18n::current().upgrade()
    } else if upload.starts_with("blocked:") {
        crate::i18n::current().rejected()
    } else if upload.starts_with("backoff:") {
        crate::i18n::current().retry_upload()
    } else {
        crate::i18n::current().tracking()
    }
}

fn status_line(status: &AppStatus, now: i64) -> String {
    let label = state_label(status);
    if !status.paired {
        return label.to_owned();
    }
    let last = status
        .collector
        .last_upload_at
        .or(status.collector.last_heartbeat_at);
    crate::i18n::current().last_sync(label, format::relative(now, last))
}

fn today_line(total: Option<f64>) -> String {
    match total {
        Some(total) => crate::i18n::current().today_tokens(format::compact(total)),
        None => crate::i18n::current().today_empty().to_owned(),
    }
}

/// The small title is intentionally only the number; the full date/scope
/// explanation lives in the menu and Settings, not in an additional popup.
#[cfg(any(target_os = "macos", test))]
fn menu_bar_title(total: Option<f64>, enabled: bool) -> Option<String> {
    (enabled && total.is_some()).then(|| format::compact(total.unwrap_or_default()))
}

#[cfg(any(target_os = "macos", test))]
fn menu_bar_tooltip(status: &AppStatus) -> String {
    if status.server.is_some() {
        crate::i18n::current().all_today().to_owned()
    } else {
        crate::i18n::current().local_today().to_owned()
    }
}

/// Today's date where the server draws its day lines. The server names its
/// zone in every reply (`range.timeZone`); until one arrives, guess this
/// computer's. The two differ whenever the computer travels: asking a
/// Shanghai server for the Los Angeles date froze the number from 08:00.
fn server_today(zone: Option<Tz>, now: DateTime<Utc>) -> NaiveDate {
    match zone {
        Some(zone) => now.with_timezone(&zone).date_naive(),
        None => now.with_timezone(&chrono::Local).date_naive(),
    }
}

/// The day's total and the zone the server drew that day in.
fn read_summary(reply: &Value) -> (Option<f64>, Option<Tz>) {
    let total = reply.get("totalTokens").and_then(Value::as_f64);
    let zone = reply
        .pointer("/range/timeZone")
        .and_then(Value::as_str)
        .and_then(|name| name.parse().ok());
    (total, zone)
}

/// Asks for today's total. When the reply's zone puts today on another
/// date than the one asked for, asks once more for that date.
fn today_from(
    zone: &mut Option<Tz>,
    now: impl Fn() -> DateTime<Utc>,
    mut ask: impl FnMut(NaiveDate) -> Option<Value>,
) -> Option<(NaiveDate, f64)> {
    let mut day = server_today(*zone, now());
    for _ in 0..2 {
        let reply = ask(day)?;
        let (total, reported) = read_summary(&reply);
        if reported.is_some() {
            *zone = reported;
            let actual = server_today(reported, now());
            if actual != day {
                day = actual;
                continue;
            }
        }
        return total.map(|total| (day, total));
    }
    None
}

fn fetch_today(app: &AppHandle, zone: &mut Option<Tz>) -> Option<(NaiveDate, f64)> {
    today_from(zone, Utc::now, |day| fetch_summary(app, day))
}

fn fetch_summary(app: &AppHandle, day: NaiveDate) -> Option<Value> {
    let state = app.state::<AppState>();
    let revision = state.login_revision();
    let credentials = state.credentials()?;
    let day = day.to_string();
    let query = [("from", &day), ("to", &day)]
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value.clone()))
        .collect();
    let path = remote::dashboard_path("summary", &query).ok()?;
    match state.remote.get_quick(&credentials, &path) {
        Ok(reply) => Some(reply),
        Err(error) if !crate::local::is_local(&credentials) && error.kind == "unauthorized" => {
            let app = app.clone();
            drop(tauri::async_runtime::spawn_blocking(move || {
                let _ = commands::handle_server_unauthorized(&app, credentials, revision);
            }));
            None
        }
        Err(_) => None,
    }
}

fn refresh_loop(app: &AppHandle, receiver: &Receiver<Poke>) {
    let tray = app.state::<Tray<Wry>>();
    let mut today: Option<f64> = None;
    let mut today_day: Option<NaiveDate> = None;
    let mut zone: Option<Tz> = None;
    let mut fetched_at: Option<Instant> = None;
    let mut fetch_at = Instant::now();
    let mut source = pet::revision(app);
    loop {
        let revision = pet::revision(app);
        let status = commands::status(app);
        let now = Instant::now();
        if source != revision {
            source = revision;
            today = None;
            today_day = None;
            zone = None;
            fetched_at = None;
            // A new server may need the first upload; local already has its
            // complete database and should switch immediately on logout.
            fetch_at = if status.mode == Some("server") {
                now + TODAY_MIN_GAP
            } else {
                now
            };
        }
        let current_day = server_today(zone, Utc::now());
        if today_day.is_some_and(|day| day != current_day) {
            today = None;
            today_day = Some(current_day);
            fetch_at = now;
        }
        if now >= fetch_at {
            if status.paired {
                match fetch_today(app, &mut zone) {
                    Some((day, value)) => {
                        today = Some(value);
                        today_day = Some(day);
                    }
                    None => {
                        if today_day != Some(server_today(zone, Utc::now())) {
                            today = None;
                        }
                    }
                }
            } else {
                today = None;
                today_day = None;
                zone = None;
            }
            fetched_at = Some(now);
            fetch_at = now + TODAY_EVERY;
        }
        if source != pet::revision(app) {
            // Never publish an in-flight old account's reply after logout.
            continue;
        }
        pet::tray_sample(app, source, server_today(zone, Utc::now()), today, &status);
        let items = &tray.items;
        let _ = items.today.set_text(today_line(today));
        #[cfg(target_os = "macos")]
        {
            let enabled = app.state::<AppState>().menu_bar_total();
            let _ = tray.icon.set_title(menu_bar_title(today, enabled));
            let _ = tray.icon.set_tooltip(Some(menu_bar_tooltip(&status)));
        }
        let _ = items.status.set_text(status_line(&status, now_ms()));
        let _ = items
            .sync
            .set_enabled(status.paired && !status.collector.paused);
        let _ = items.pause.set_text(if status.collector.paused {
            crate::i18n::current().resume()
        } else {
            crate::i18n::current().pause()
        });
        let _ = items.pause.set_enabled(status.paired);
        let _ = items.autostart.set_checked(status.autostart == Some(true));
        let settings = pet::tray_settings(app);
        let _ = items.show_pet.set_checked(settings.enabled);
        let _ = items.pet_passthrough.set_checked(settings.click_through);
        let _ = items.pet_passthrough.set_enabled(settings.enabled);

        let wait = LABEL_EVERY.min(fetch_at.saturating_duration_since(Instant::now()));
        let first = match receiver.recv_timeout(wait) {
            Ok(poke) => poke,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        // Coalesce bursts (one scan sends several lines).
        for poke in std::iter::once(first).chain(receiver.try_iter()) {
            if poke == Poke::Uploaded {
                let earliest = fetched_at.map_or(now, |at| at + TODAY_MIN_GAP);
                fetch_at = fetch_at.min(earliest.max(Instant::now()));
            }
        }
    }
}

/// 18 pt @2x monochrome version of the app icon (a lens that is also a
/// three-part breakdown ring, see `icons/source.svg`); macOS tints template
/// images for the menu bar.
#[cfg(any(target_os = "macos", test))]
fn template_icon() -> tauri::image::Image<'static> {
    const SIZE: u32 = 36;
    const CENTER: f32 = 18.0;
    const RING_IN: f32 = 10.5;
    const RING_OUT: f32 = 15.5;
    const DOT: f32 = 4.5;
    const HALF_GAP: f32 = 1.1;
    // Segment boundaries in turns, clockwise from 12 o'clock (same split as the app icon).
    const CUTS: [f32; 3] = [0.0, 0.74, 0.88];
    let inside = |x: f32, y: f32| {
        let (dx, dy) = (x - CENTER, y - CENTER);
        let distance = dx.hypot(dy);
        if distance <= DOT {
            return true;
        }
        if !(RING_IN..=RING_OUT).contains(&distance) {
            return false;
        }
        // Parallel-edged cuts along each boundary ray.
        !CUTS.iter().any(|&turn| {
            let (sin, cos) = (turn * std::f32::consts::TAU).sin_cos();
            let along = dx * sin - dy * cos;
            let across = (dx * cos + dy * sin).abs();
            along > 0.0 && across < HALF_GAP
        })
    };
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for py in 0..SIZE {
        for px in 0..SIZE {
            let mut hits = 0_u32;
            for sy in 0..4 {
                for sx in 0..4 {
                    let x = px as f32 + (sx as f32 + 0.5) / 4.0;
                    let y = py as f32 + (sy as f32 + 0.5) / 4.0;
                    hits += u32::from(inside(x, y));
                }
            }
            let alpha = (hits * 255 / 16) as u8;
            rgba.extend_from_slice(&[0, 0, 0, alpha]);
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::CollectorStatus;

    fn sample() -> AppStatus {
        AppStatus {
            paired: true,
            mode: Some("server"),
            device_id: Some("dev_x".into()),
            server: Some("http://127.0.0.1:8787".into()),
            app_version: "0.1.0".into(),
            collector: CollectorStatus {
                running: true,
                paused: false,
                last_scan_at: None,
                last_upload_at: Some(1_000),
                last_heartbeat_at: Some(5_000),
                backlog: Some(0),
                upload_state: Some("ok".into()),
                backfill_complete: Some(true),
                last_error: None,
            },
            autostart: None,
            menu_bar_total: Some(true),
            platform: "macos",
            form_factor: usage_event::envelope::FormFactor::Laptop,
            cloud_server: crate::account::CLOUD_URL,
            account_email: None,
            account_expired: false,
            account_provider: None,
            account_display_name: None,
            account_avatar_url: None,
            account_space: None,
            min_app_version: None,
            app_outdated: false,
        }
    }

    #[test]
    fn labels_follow_the_window_rules() {
        let mut status = sample();
        assert_eq!(state_label(&status), "后台采集中");
        assert_eq!(
            status_line(&status, 1_000 + 5 * 60_000),
            "后台采集中 · 最后同步 5 分钟前"
        );
        status.app_outdated = true;
        assert_eq!(state_label(&status), "需要升级应用");
        status.app_outdated = false;
        status.collector.upload_state = Some("backoff:network".into());
        assert_eq!(state_label(&status), "等待重试上传");
        status.collector.upload_state = Some("pairing_required".into());
        assert_eq!(state_label(&status), "凭据失效，需重新配对");
        status.collector.last_error = Some("x".into());
        assert_eq!(state_label(&status), "采集出错");
        status.collector.paused = true;
        assert_eq!(state_label(&status), "采集已暂停");
        status.paired = false;
        assert_eq!(status_line(&status, 0), "未配对");
    }

    #[test]
    fn today_uses_compact_numbers() {
        assert_eq!(today_line(None), "今日 —");
        assert_eq!(today_line(Some(1_234_567.0)), "今日 1.23M tokens");
    }

    #[test]
    fn menu_bar_title_respects_the_opt_in_and_never_fakes_a_total() {
        assert_eq!(
            menu_bar_title(Some(109_300_000.0), true).as_deref(),
            Some("109M")
        );
        assert_eq!(menu_bar_title(Some(1.0), true).as_deref(), Some("1"));
        assert_eq!(menu_bar_title(Some(109_300_000.0), false), None);
        assert_eq!(menu_bar_title(None, true), None);
        assert_eq!(menu_bar_title(None, false), None);
        assert!(menu_bar_tooltip(&sample()).contains("全部设备"));
        let mut local = sample();
        local.server = None;
        assert!(menu_bar_tooltip(&local).contains("本机"));
    }

    fn reply(zone: &str, total: f64) -> Value {
        serde_json::json!({
            "range": { "from": "2026-11-27", "to": "2026-11-27", "timeZone": zone },
            "totalTokens": total,
        })
    }

    /// 22:34 on 26 Nov in Los Angeles is already 14:34 on 27 Nov in Shanghai.
    fn evening_in_los_angeles() -> DateTime<Utc> {
        "2026-11-27T06:34:00Z".parse().unwrap()
    }

    #[test]
    fn today_is_the_servers_date_not_the_computers() {
        let now = evening_in_los_angeles();
        let day = |text: &str| text.parse::<NaiveDate>().unwrap();
        assert_eq!(
            server_today(Some(chrono_tz::Asia::Shanghai), now),
            day("2026-11-27")
        );
        assert_eq!(
            server_today(Some(chrono_tz::America::Los_Angeles), now),
            day("2026-11-26")
        );
    }

    #[test]
    fn summary_replies_name_their_zone() {
        assert_eq!(
            read_summary(&reply("Asia/Shanghai", 5.0)),
            (Some(5.0), Some(chrono_tz::Asia::Shanghai))
        );
        assert_eq!(
            read_summary(&serde_json::json!({ "totalTokens": 5.0 })),
            (Some(5.0), None)
        );
        assert_eq!(read_summary(&reply("Not/AZone", 5.0)), (Some(5.0), None));
    }

    #[test]
    fn a_travelling_computer_asks_again_for_the_servers_today() {
        // The computer guessed Los Angeles; the server draws days in Shanghai.
        let mut zone = Some(chrono_tz::America::Los_Angeles);
        let mut asked = Vec::new();
        let result = today_from(&mut zone, evening_in_los_angeles, |day| {
            asked.push(day.to_string());
            Some(reply(
                "Asia/Shanghai",
                if asked.len() == 1 { 13.0 } else { 186.0 },
            ))
        });
        assert_eq!(asked, ["2026-11-26", "2026-11-27"]);
        assert_eq!(
            result,
            Some(("2026-11-27".parse().unwrap(), 186.0)),
            "the stale day's total must not be shown"
        );
        assert_eq!(zone, Some(chrono_tz::Asia::Shanghai));

        // Once the zone is known, one request is enough.
        asked.clear();
        let again = today_from(&mut zone, evening_in_los_angeles, |day| {
            asked.push(day.to_string());
            Some(reply("Asia/Shanghai", 190.0))
        });
        assert_eq!(asked, ["2026-11-27"]);
        assert_eq!(again.map(|(_, total)| total), Some(190.0));
    }

    #[test]
    fn a_failed_or_zone_less_reply_keeps_the_old_behaviour() {
        let mut zone = Some(chrono_tz::Asia::Shanghai);
        assert_eq!(
            today_from(&mut zone, evening_in_los_angeles, |_| None),
            None
        );
        assert_eq!(zone, Some(chrono_tz::Asia::Shanghai));

        let mut asked = 0;
        let result = today_from(&mut zone, evening_in_los_angeles, |_| {
            asked += 1;
            Some(serde_json::json!({ "totalTokens": 7.0 }))
        });
        assert_eq!(asked, 1);
        assert_eq!(result, Some(("2026-11-27".parse().unwrap(), 7.0)));
    }

    #[test]
    fn the_template_icon_is_a_monochrome_lens_ring() {
        let icon = template_icon();
        assert_eq!((icon.width(), icon.height()), (36, 36));
        let rgba = icon.rgba();
        let alpha = |x: usize, y: usize| rgba[(y * 36 + x) * 4 + 3];
        assert_eq!(alpha(0, 0), 0, "corner is empty");
        assert_eq!(alpha(17, 17), 255, "centre dot");
        assert_eq!(alpha(25, 18), 0, "space between dot and ring");
        assert_eq!(alpha(31, 18), 255, "ring on the right");
        assert_eq!(alpha(18, 4), 0, "cut at 12 o'clock");
        assert!(rgba.chunks(4).all(|px| px[..3] == [0, 0, 0]));
    }
}
