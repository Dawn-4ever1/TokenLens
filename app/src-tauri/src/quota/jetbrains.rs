//! JetBrains AI credits, as the IDEs keep them on this computer (T109).
//!
//! Each IDE saves its last known quota in
//! `options/AIAssistantQuotaManager2.xml`, but rarely: the file can stay weeks
//! behind the number the IDE shows. The IDE also logs every refresh to
//! `idea.log`, so the end of that log is read as well and the newer reading
//! wins. Only the quota lines of the log are looked at; licence ids, paths and
//! everything else in it are dropped here.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use chrono::{DateTime, Local, NaiveDateTime, TimeZone, Utc};
use serde_json::Value;

use super::{Status, Subscription, Window, iso, parse_time, percent, read_tail};

const CLIENT: &str = "jetbrains";
const QUOTA_FILE: &str = "options/AIAssistantQuotaManager2.xml";
const XML_MAX_BYTES: u64 = 1024 * 1024;
const LOG_TAIL_BYTES: u64 = 4 * 1024 * 1024;
/// One folder per product and version; old versions stay behind.
const MAX_IDES: usize = 64;
/// The logs written last; the quota is read every minute while it is shown.
const MAX_LOGS: usize = 8;
/// The plans grant credits for 30 days at a time.
const MONTH_MINUTES: u32 = 30 * 24 * 60;

const STATE: &str = "QuotaManager2Impl - New quota state is: ";
const REFILL: &str = "QuotaManager2Impl - New quota refill state is: ";
/// Once JetBrains Air takes over, only Junie's relayed updates keep coming.
const JUNIE: &str = "AiaActivationTransmitter - Received message from junie: quota_update:";
/// What the replaced AI Assistant keeps logging between those updates.
const REPLACED: &str = "Error(exception=com.intellij.ml.llm.core.AIAssistantForbiddenException";

/// Where the IDEs of one vendor folder keep their settings and logs.
#[derive(Debug, Clone)]
pub struct Root {
    /// Holds one folder per IDE, such as `PyCharm2026.2`.
    pub config: PathBuf,
    /// Holds a folder of the same name with the logs.
    pub logs: PathBuf,
    /// The log below that folder: `idea.log`, or `log/idea.log`.
    pub log_file: &'static str,
    /// Only folders that start with this belong to an IDE.
    pub prefix: &'static str,
}

#[derive(Debug, Clone, PartialEq)]
struct Reading {
    at: DateTime<Utc>,
    used_percent: f64,
    minutes: u32,
    resets_at: Option<DateTime<Utc>>,
}

enum Parsed {
    Found(Reading),
    Empty,
    Unreadable,
}

pub fn read(roots: &[Root]) -> Option<Subscription> {
    let mut best: Option<Reading> = None;
    let mut unreadable = false;
    let mut logs = Vec::new();
    for root in roots {
        for name in ide_folders(root) {
            match saved(&root.config.join(&name).join(QUOTA_FILE)) {
                Parsed::Found(reading) => keep_newer(&mut best, reading),
                Parsed::Unreadable => unreadable = true,
                Parsed::Empty => {}
            }
            let log = root.logs.join(&name).join(root.log_file);
            if let Some(modified) = modified(&log) {
                logs.push((modified, log));
            }
        }
    }
    logs.sort_by_key(|log| std::cmp::Reverse(log.0));
    for (modified, log) in logs.into_iter().take(MAX_LOGS) {
        // A log last written before the best reading cannot hold a newer one.
        if best
            .as_ref()
            .is_some_and(|found| DateTime::<Utc>::from(modified) < found.at)
        {
            break;
        }
        if let Some(reading) = logged(&log) {
            keep_newer(&mut best, reading);
        }
    }
    match best {
        Some(reading) => Some(Subscription {
            client: CLIENT,
            plan: None,
            updated_at: Some(iso(reading.at)),
            status: Status::Ok,
            windows: vec![Window {
                minutes: Some(reading.minutes),
                scope: None,
                used_percent: reading.used_percent,
                resets_at: reading.resets_at.map(iso),
            }],
        }),
        None if unreadable => Some(Subscription {
            client: CLIENT,
            plan: None,
            updated_at: None,
            status: Status::Unreadable,
            windows: Vec::new(),
        }),
        None => None,
    }
}

fn keep_newer(best: &mut Option<Reading>, reading: Reading) {
    if best.as_ref().is_none_or(|found| reading.at > found.at) {
        *best = Some(reading);
    }
}

fn ide_folders(root: &Root) -> Vec<std::ffi::OsString> {
    let Ok(entries) = std::fs::read_dir(&root.config) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.file_name())
        .filter(|name| name.to_string_lossy().starts_with(root.prefix))
        .take(MAX_IDES)
        .collect()
}

fn modified(path: &Path) -> Option<SystemTime> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    meta.is_file().then(|| meta.modified().ok()).flatten()
}

// ---- The saved quota ------------------------------------------------------

fn saved(path: &Path) -> Parsed {
    let Some(at) = modified(path) else {
        return Parsed::Empty;
    };
    if std::fs::metadata(path).map_or(u64::MAX, |meta| meta.len()) > XML_MAX_BYTES {
        return Parsed::Unreadable;
    }
    match std::fs::read_to_string(path) {
        Ok(xml) => parse_saved(&xml, at.into()),
        Err(_) => Parsed::Unreadable,
    }
}

fn parse_saved(xml: &str, at: DateTime<Utc>) -> Parsed {
    // Written before the assistant was first used, or after signing out.
    let Some(quota) = option(xml, "quotaInfo").filter(|text| !text.trim().is_empty()) else {
        return Parsed::Empty;
    };
    let Ok(quota) = serde_json::from_str::<Value>(&quota) else {
        return Parsed::Unreadable;
    };
    let amounts = |value: Option<&Value>| {
        let value = value?;
        Some((amount(value.get("current"))?, amount(value.get("maximum"))?))
    };
    // The monthly credits, without bought top-ups, which is what the IDE shows.
    // The totals mix in top-ups, so they are only used as a pair.
    let Some((used, maximum)) = amounts(quota.get("tariffQuota")).or_else(|| amounts(Some(&quota)))
    else {
        // Known states without numbers, such as signed out, have a type only.
        return if quota.get("type").is_some() {
            Parsed::Empty
        } else {
            Parsed::Unreadable
        };
    };
    let refill =
        option(xml, "nextRefill").and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
    let next = refill.as_ref().and_then(|refill| text(refill.get("next")));
    let duration = refill.as_ref().and_then(|refill| {
        text(refill.get("duration"))
            .or_else(|| text(refill.get("tariff").and_then(|t| t.get("duration"))))
    });
    reading(at, used, maximum, next.as_deref(), duration.as_deref())
        .map_or(Parsed::Empty, Parsed::Found)
}

/// The decoded `value` of `<option name="…" value="…" />`.
fn option(xml: &str, name: &str) -> Option<String> {
    xml.split("<option").skip(1).find_map(|rest| {
        (attribute(rest, "name")? == name)
            .then(|| attribute(rest, "value").map(decode_entities))
            .flatten()
    })
}

/// An attribute of the tag that `rest` continues, still encoded.
fn attribute<'a>(rest: &'a str, name: &str) -> Option<&'a str> {
    let mut rest = rest;
    loop {
        rest = rest.trim_start();
        if rest.starts_with(['/', '>']) {
            return None;
        }
        let (key, after) = rest.split_once('=')?;
        let after = after.trim_start();
        let quote = after.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        let (value, next) = after[1..].split_once(quote)?;
        if key.trim() == name {
            return Some(value);
        }
        rest = next;
    }
}

fn decode_entities(text: &str) -> String {
    text.replace("&#10;", "\n")
        .replace("&#13;", "\r")
        .replace("&#9;", "\t")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

// ---- The log --------------------------------------------------------------

fn logged(path: &Path) -> Option<Reading> {
    let text = read_tail(path, LOG_TAIL_BYTES).ok()?;
    // The last line may still be being written.
    parse_log(&text[..=text.rfind('\n')?])
}

/// The state after the last quota line, if it is one with numbers. Any other
/// last state (signed out, failed) makes the log no source at all, rather than
/// bringing back a number from before it.
fn parse_log(text: &str) -> Option<Reading> {
    let mut state: Option<(DateTime<Utc>, f64, f64)> = None;
    let mut refill: Option<&str> = None;
    for line in text.lines().rev() {
        if refill.is_none()
            && let Some((_, value)) = line.split_once(REFILL)
        {
            refill = Some(value);
        } else if state.is_none()
            && let Some((head, value)) = line.split_once(STATE)
        {
            if value.starts_with(REPLACED) {
                continue;
            }
            state = Some(logged_state(log_time(head)?, value)?);
        } else if state.is_none()
            && let Some((head, value)) = line.split_once(JUNIE)
        {
            state = Some(junie_state(log_time(head)?, value)?);
        }
        if state.is_some() && refill.is_some() {
            break;
        }
    }
    let (at, used, maximum) = state?;
    let known = refill.filter(|value| value.starts_with("Known("));
    let next = known.and_then(|value| field(value, "next"));
    let duration =
        known.and_then(|value| field(value, "duration").or_else(|| field(value, "period")));
    reading(at, used, maximum, next, duration)
}

/// `Available(… tariffQuota=QuotaDetails(current=…, maximum=…, available=…) …)`,
/// also with the fields wrapped in `quota=JbaiQuota(…)`.
fn logged_state(at: DateTime<Utc>, value: &str) -> Option<(DateTime<Utc>, f64, f64)> {
    let available = value.strip_prefix("Available(")?;
    let (_, details) = available.split_once("tariffQuota=")?;
    let (details, _) = details.split_once(')')?;
    let number = |name| field(details, name).and_then(finite);
    Some((at, number("current")?, number("maximum")?))
}

fn junie_state(at: DateTime<Utc>, value: &str) -> Option<(DateTime<Utc>, f64, f64)> {
    let update: Value = serde_json::from_str(value).ok()?;
    let tariff = update.get("tariffQuota")?;
    let number = |name| amount(tariff.get(name)?.get("amount"));
    Some((at, number("current")?, number("maximum")?))
}

/// The value of `name=` in Kotlin's `Type(name=value, …)` text.
fn field<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    text.split(['(', ')', ',', ' '])
        .find_map(|part| part.strip_prefix(name)?.strip_prefix('='))
}

/// `2026-10-05 15:27:49,811`, in this computer's time zone.
fn log_time(head: &str) -> Option<DateTime<Utc>> {
    let time = NaiveDateTime::parse_from_str(head.get(..23)?, "%Y-%m-%d %H:%M:%S,%3f").ok()?;
    Some(
        Local
            .from_local_datetime(&time)
            .earliest()?
            .with_timezone(&Utc),
    )
}

// ---- Shared ---------------------------------------------------------------

fn reading(
    at: DateTime<Utc>,
    used: f64,
    maximum: f64,
    next: Option<&str>,
    duration: Option<&str>,
) -> Option<Reading> {
    (maximum > 0.0).then(|| Reading {
        at,
        used_percent: percent(used / maximum * 100.0),
        minutes: duration.and_then(duration_minutes).unwrap_or(MONTH_MINUTES),
        // A refill from before this reading belongs to the month before it.
        resets_at: next.and_then(parse_time).filter(|next| *next > at),
    })
}

/// Numbers are saved as text: `"7478.3"`.
fn amount(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::String(text) => finite(text),
        value => value
            .as_f64()
            .filter(|number| number.is_finite() && *number >= 0.0),
    }
}

fn finite(text: &str) -> Option<f64> {
    text.trim()
        .parse::<f64>()
        .ok()
        .filter(|number| number.is_finite() && *number >= 0.0)
}

/// Whole hours or days, as `PT720H`, `P30D` or `30d`.
fn duration_minutes(text: &str) -> Option<u32> {
    let text = text.trim().to_ascii_uppercase();
    let (number, unit) = if let Some(hours) = text.strip_prefix("PT") {
        (hours.strip_suffix('H')?, 60)
    } else {
        let days = text.strip_prefix('P').unwrap_or(&text);
        (days.strip_suffix('D')?, 24 * 60)
    };
    number
        .parse::<u32>()
        .ok()?
        .checked_mul(unit)
        .filter(|minutes| *minutes > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const DAY: u64 = 24 * 60 * 60;

    struct Home(tempfile::TempDir);

    impl Home {
        fn new() -> Self {
            Self(tempfile::tempdir().unwrap())
        }

        fn roots(&self) -> Vec<Root> {
            vec![
                Root {
                    config: self.0.path().join("config/JetBrains"),
                    logs: self.0.path().join("logs/JetBrains"),
                    log_file: "idea.log",
                    prefix: "",
                },
                Root {
                    config: self.0.path().join("config/Google"),
                    logs: self.0.path().join("logs/Google"),
                    log_file: "idea.log",
                    prefix: "AndroidStudio",
                },
            ]
        }

        fn write(&self, path: &str, text: &str, modified: DateTime<Utc>) {
            let path = self.0.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(modified.into())
                .unwrap();
        }

        fn xml(&self, ide: &str, used: &str, modified: DateTime<Utc>) {
            self.write(
                &format!("config/{ide}/{QUOTA_FILE}"),
                &saved_xml(used),
                modified,
            );
        }

        /// The IDE's settings folder is there even when no quota was saved.
        fn log(&self, ide: &str, lines: &[String]) {
            fs::create_dir_all(self.0.path().join("config").join(ide)).unwrap();
            let text = lines
                .iter()
                .map(|line| format!("{line}\n"))
                .collect::<String>();
            self.write(&format!("logs/{ide}/idea.log"), &text, Utc::now());
        }

        fn read(&self) -> Option<Subscription> {
            read(&self.roots())
        }
    }

    /// As the IDE writes it: JSON with line breaks inside an XML attribute.
    fn saved_xml(used: &str) -> String {
        let quota = format!(
            "{{&#10;  &quot;type&quot;: &quot;Available&quot;,&#10;  &quot;current&quot;: &quot;{used}&quot;,\
             &#10;  &quot;maximum&quot;: &quot;6489986.397&quot;,\
             &#10;  &quot;tariffQuota&quot;: {{&#10;    &quot;current&quot;: &quot;{used}&quot;,\
             &#10;    &quot;maximum&quot;: &quot;1000000&quot;,&#10;    &quot;available&quot;: &quot;1&quot;&#10;  }},\
             &#10;  &quot;topUpQuota&quot;: {{&quot;current&quot;: &quot;0&quot;, &quot;maximum&quot;: &quot;5489986.397&quot;}}&#10;}}"
        );
        let refill = "{&#10;  &quot;type&quot;: &quot;Known&quot;,&#10;  &quot;next&quot;: &quot;2027-01-16T14:00:54.939Z&quot;,\
                      &#10;  &quot;tariff&quot;: {&quot;amount&quot;: &quot;1000000&quot;, &quot;duration&quot;: &quot;PT720H&quot;}&#10;}";
        format!(
            "<application>\n  <component name=\"AIAssistantQuotaManager2\">\n    \
             <option name=\"nextRefill\" value=\"{refill}\" />\n    \
             <option name=\"quotaInfo\" value=\"{quota}\" />\n  </component>\n</application>\n"
        )
    }

    fn stamp(at: DateTime<Utc>) -> String {
        at.with_timezone(&Local)
            .format("%Y-%m-%d %H:%M:%S,%3f")
            .to_string()
    }

    fn state_line(at: DateTime<Utc>, used: &str) -> String {
        format!(
            "{} [2]   INFO - #c.i.m.l.c.q.{STATE}Available(current={used}, maximum=6489986.397, \
             until=2028-09-22T21:00:00Z, tariffQuota=QuotaDetails(current={used}, maximum=1000000, available=1), \
             topUpQuota=QuotaDetails(current=0, maximum=5489986.397, available=5489986.397))",
            stamp(at)
        )
    }

    fn refill_line(at: DateTime<Utc>, next: &str) -> String {
        format!(
            "{} [1]   INFO - #c.i.m.l.c.q.{REFILL}Known(next={next}, \
             tariff=QuotaRefillInfoTariff(amount=1000000, duration=30d))",
            stamp(at)
        )
    }

    fn whole_seconds(at: DateTime<Utc>) -> DateTime<Utc> {
        Utc.timestamp_opt(at.timestamp(), 0).unwrap()
    }

    fn ago(seconds: u64) -> DateTime<Utc> {
        whole_seconds(Utc::now()) - chrono::Duration::seconds(seconds as i64)
    }

    #[test]
    fn the_saved_file_gives_monthly_credits_without_top_ups() {
        let home = Home::new();
        home.xml("JetBrains/PyCharm2026.2", "346000", ago(DAY));
        assert_eq!(
            home.read(),
            Some(Subscription {
                client: "jetbrains",
                plan: None,
                updated_at: Some(iso(ago(DAY))),
                status: Status::Ok,
                windows: vec![Window {
                    minutes: Some(43_200),
                    scope: None,
                    used_percent: 346_000.0 / 1_000_000.0 * 100.0,
                    resets_at: Some("2027-01-16T14:00:54Z".to_owned()),
                }],
            })
        );
    }

    #[test]
    fn a_newer_log_line_replaces_the_saved_file_and_its_reset_time() {
        let home = Home::new();
        home.xml("JetBrains/PyCharm2026.2", "100000", ago(20 * DAY));
        home.log(
            "JetBrains/PyCharm2026.2",
            &[
                refill_line(ago(700), "2027-01-20T17:00:30.231Z"),
                state_line(ago(600), "500000"),
                format!(
                    "{} [3]   INFO - #c.i.o.p.Other - /Users/me/secret",
                    stamp(ago(500))
                ),
            ],
        );
        let found = home.read().unwrap();
        assert_eq!(found.updated_at, Some(iso(ago(600))));
        assert_eq!(found.windows[0].used_percent, 50.0);
        assert_eq!(
            found.windows[0].resets_at.as_deref(),
            Some("2027-01-20T17:00:30Z")
        );
    }

    #[test]
    fn a_refill_that_is_already_over_does_not_reset_a_later_reading() {
        let home = Home::new();
        home.log(
            "JetBrains/PyCharm2026.2",
            &[
                refill_line(ago(5 * DAY), &iso(ago(DAY))),
                state_line(ago(600), "500000"),
            ],
        );
        let window = &home.read().unwrap().windows[0];
        assert_eq!((window.used_percent, &window.resets_at), (50.0, &None));
    }

    #[test]
    fn an_older_log_line_does_not_replace_the_saved_file() {
        let home = Home::new();
        home.xml("JetBrains/PyCharm2026.2", "100000", ago(DAY));
        home.log(
            "JetBrains/PyCharm2026.2",
            &[state_line(ago(9 * DAY), "500000")],
        );
        assert_eq!(home.read().unwrap().windows[0].used_percent, 10.0);
    }

    #[test]
    fn the_ide_used_last_wins_and_other_folders_are_left_alone() {
        let home = Home::new();
        home.xml("JetBrains/PyCharm2026.2", "100000", ago(9 * DAY));
        home.xml("Google/AndroidStudio2026.1", "700000", ago(2 * DAY));
        home.xml("Google/Chrome", "990000", ago(60));
        assert_eq!(home.read().unwrap().windows[0].used_percent, 70.0);
    }

    #[test]
    fn a_later_state_without_numbers_does_not_bring_back_a_logged_one() {
        let home = Home::new();
        let failed = format!(
            "{} [4]   INFO - #c.i.m.l.c.q.{STATE}Error(exception=java.io.IOException)",
            stamp(ago(60))
        );
        home.log(
            "JetBrains/GoLand2026.2",
            &[state_line(ago(600), "500000"), failed],
        );
        assert_eq!(home.read(), None);
    }

    #[test]
    fn junie_updates_count_and_the_replaced_assistant_is_skipped() {
        let home = Home::new();
        let junie = format!(
            "{} [5]   INFO - #c.i.m.l.a.{JUNIE}{{\"license\":\"SECRET\",\"until\":1790000000000,\
             \"tariffQuota\":{{\"current\":{{\"amount\":\"250000\"}},\"maximum\":{{\"amount\":1000000}},\
             \"available\":{{\"amount\":\"750000\"}}}}}}",
            stamp(ago(600))
        );
        let replaced = format!(
            "{} [6]   INFO - #c.i.m.l.c.q.{STATE}{REPLACED}: (AirMigration))",
            stamp(ago(60))
        );
        home.log("JetBrains/PhpStorm2026.2", &[junie, replaced]);
        let found = home.read().unwrap();
        assert_eq!(found.windows[0].used_percent, 25.0);
        assert_eq!(found.windows[0].resets_at, None);
        assert!(!format!("{found:?}").contains("SECRET"));
    }

    #[test]
    fn the_wrapped_log_layout_is_read_too() {
        let home = Home::new();
        let state = format!(
            "{} [2]   INFO - #c.i.m.l.c.q.{STATE}Available(quota=JbaiQuota(license=ABC, current=5, maximum=9, \
             quotaID=JbaiQuotaId(id=1), until=2028-09-22T21:00:00Z, \
             tariffQuota=JbaiQuotaDetails(current=120000.5, maximum=1000000, available=879999.5)))",
            stamp(ago(600))
        );
        let refill = format!(
            "{} [2]   INFO - #c.i.m.l.c.q.{REFILL}Known(refill=JbaiQuotaRefill(\
             tariff=JbaiQuotaTariff(amount=1000000, period=PT720H), next=2027-01-11T17:00:30Z, last=2026-12-12T17:00:30Z))",
            stamp(ago(599))
        );
        home.log("JetBrains/WebStorm2026.2", &[state, refill]);
        let window = &home.read().unwrap().windows[0];
        assert!((window.used_percent - 12.000_05).abs() < 1e-9);
        assert_eq!(window.minutes, Some(43_200));
        assert_eq!(window.resets_at.as_deref(), Some("2027-01-11T17:00:30Z"));
    }

    #[test]
    fn unknown_formats_are_reported_and_unused_assistants_are_not() {
        let home = Home::new();
        let path = format!("config/JetBrains/CLion2026.2/{QUOTA_FILE}");
        let xml = |value: &str| {
            format!(
                "<application><component name=\"AIAssistantQuotaManager2\"><option name=\"quotaInfo\" value=\"{value}\" /></component></application>"
            )
        };
        for (text, expected) in [
            ("<application />".to_owned(), None),
            (xml(""), None),
            (xml("{&quot;type&quot;:&quot;Unavailable&quot;}"), None),
            // No credits granted: nothing to show a share of.
            (
                xml("{&quot;current&quot;:&quot;0&quot;,&quot;maximum&quot;:&quot;0&quot;}"),
                None,
            ),
            (xml("{&quot;left&quot;:3}"), Some(Status::Unreadable)),
            (xml("not json"), Some(Status::Unreadable)),
        ] {
            home.write(&path, &text, ago(60));
            assert_eq!(home.read().map(|found| found.status), expected, "{text}");
        }
    }

    #[test]
    fn durations_cover_the_forms_the_ides_write() {
        assert_eq!(duration_minutes("PT720H"), Some(43_200));
        assert_eq!(duration_minutes("30d"), Some(43_200));
        assert_eq!(duration_minutes("P7D"), Some(10_080));
        assert_eq!(duration_minutes("P1M"), None);
        assert_eq!(duration_minutes("PT0H"), None);
    }
}
