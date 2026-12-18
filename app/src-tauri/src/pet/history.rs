//! Existing dashboard reads, with no pet-specific endpoint or token accounting.
use std::collections::BTreeMap;

use chrono::{Days, NaiveDate, Utc};
use chrono_tz::Tz;
use collector_core::credentials::Credentials;
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use super::model::Growth;
use crate::commands::{self, AppState};
use crate::remote::{self, CmdResult, CommandError};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Range {
    from: NaiveDate,
    to: NaiveDate,
    time_zone: Tz,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    range: Range,
    active_days: u64,
    session_count: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeatDay {
    date: NaiveDate,
    total_tokens: u64,
    message_count: u64,
}

#[derive(Deserialize)]
struct Heatmap {
    days: Vec<HeatDay>,
}

pub(super) struct History {
    pub day: NaiveDate,
    pub zone: Tz,
    pub growth: Growth,
    pub today_active: bool,
    pub mean: f64,
    pub previous_record: u64,
}

/// Upper bounds for one growth refresh (normally 2–3 reads in total).
const MAX_SPAN_DAYS: u64 = 20 * 366;
const MAX_READS: u32 = 48;

fn days_between(from: NaiveDate, to: NaiveDate) -> u64 {
    (to - from).num_days().max(0) as u64
}

fn dates(from: NaiveDate, to: NaiveDate) -> impl Iterator<Item = NaiveDate> {
    from.iter_days().take_while(move |&date| date <= to)
}

/// Calendar includes empty slots, and a counted event is allowed to have
/// zero tokens and zero messages. On that rare mismatch, use the
/// authoritative activeDays counts to locate only the ambiguous dates.
/// Subranges with no missing dates (or no gaps) need no extra read.
fn fill_silent_days(
    days: &mut BTreeMap<NaiveDate, u64>,
    from: NaiveDate,
    to: NaiveDate,
    count: u64,
    active_days: &mut impl FnMut(NaiveDate, NaiveDate) -> CmdResult<u64>,
) -> CmdResult<()> {
    let span = days_between(from, to) + 1;
    let known = days.range(from..=to).count() as u64;
    if count == known {
        return Ok(());
    }
    if count < known || count > span {
        // The data changed between the reads. Leave the last complete sample
        // in place rather than permanently crediting an inconsistent one.
        return Err(CommandError::new("server"));
    }
    if count == span {
        for date in dates(from, to) {
            days.entry(date).or_insert(0);
        }
        return Ok(());
    }
    let mid = from + Days::new(span / 2);
    let left_end = mid.pred_opt().expect("nontrivial range");
    let left_known = days.range(from..=left_end).count() as u64;
    let right_known = known - left_known;
    let left_count = if left_known == span / 2 {
        left_known
    } else if right_known == span - span / 2 {
        count - right_known
    } else {
        active_days(from, left_end)?
    };
    let right_count = count
        .checked_sub(left_count)
        .ok_or(CommandError::new("server"))?;
    fill_silent_days(days, from, left_end, left_count, active_days)?;
    fill_silent_days(days, mid, to, right_count, active_days)
}

fn read<T: serde::de::DeserializeOwned>(
    app: &AppHandle,
    credentials: &Credentials,
    endpoint: &str,
    query: BTreeMap<String, String>,
) -> CmdResult<T> {
    let path = remote::dashboard_path(endpoint, &query)?;
    let state = app.state::<AppState>();
    let revision = state.login_revision();
    // A connection can change while an all-time request is running. Don't
    // issue its next segment using the retired credentials.
    if state.credentials().as_ref() != Some(credentials) {
        return Err(CommandError::new("unauthorized"));
    }
    match state.remote.get_quick(credentials, &path) {
        Ok(reply) => serde_json::from_value(reply).map_err(|_| CommandError::new("server")),
        Err(err) => {
            if err.kind == "unauthorized" && !crate::local::is_local(credentials) {
                let _ = commands::handle_server_unauthorized(app, credentials.clone(), revision);
            }
            Err(err)
        }
    }
}

pub(super) fn load(
    app: &AppHandle,
    credentials: &Credentials,
    reset_through: Option<NaiveDate>,
) -> CmdResult<History> {
    let summary: Summary = read(app, credentials, "summary", BTreeMap::new())?;
    let Range {
        from,
        to,
        time_zone,
    } = summary.range;
    let today = Utc::now().with_timezone(&time_zone).date_naive();
    let (from, to) = (from, to.max(today));
    // A self-hosted server answers these reads. An absurd range must not turn
    // one refresh into hundreds of sequential requests under the history lock.
    if from > to || days_between(from, to) > MAX_SPAN_DAYS {
        return Err(CommandError::new("server"));
    }
    let budget = std::cell::Cell::new(MAX_READS);
    let spend = || -> CmdResult<()> {
        let left = budget
            .get()
            .checked_sub(1)
            .ok_or(CommandError::new("server"))?;
        budget.set(left);
        Ok(())
    };
    let mut days = BTreeMap::new();
    if summary.active_days > 0 {
        // Bucket::Day caps calendar responses at 5,000 days. In the normal
        // case, this is a single calendar call; there are no overlapping days.
        let mut start = from;
        while start <= to {
            let end = start
                .checked_add_days(Days::new(
                    tokenlens_server::dashboard::MAX_BUCKETS as u64 - 1,
                ))
                .unwrap_or(to)
                .min(to);
            let query = BTreeMap::from([
                ("from".into(), start.to_string()),
                ("to".into(), end.to_string()),
                ("kind".into(), "calendar".into()),
            ]);
            spend()?;
            let heatmap: Heatmap = read(app, credentials, "heatmap", query)?;
            days.extend(heatmap.days.into_iter().filter_map(|day| {
                (day.total_tokens > 0 || day.message_count > 0)
                    .then_some((day.date, day.total_tokens))
            }));
            if end == to {
                break;
            }
            start = end.succ_opt().ok_or(CommandError::new("server"))?;
        }
        fill_silent_days(&mut days, from, to, summary.active_days, &mut |from, to| {
            spend()?;
            let typed: Summary = read(
                app,
                credentials,
                "summary",
                BTreeMap::from([
                    ("from".into(), from.to_string()),
                    ("to".into(), to.to_string()),
                ]),
            )?;
            Ok(typed.active_days)
        })?;
    }
    let today_active = days.contains_key(&today);
    let previous_record = days
        .range(..today)
        .map(|(_, &tokens)| tokens)
        .max()
        .unwrap_or(0);
    let mean = days
        .range(today.checked_sub_days(Days::new(30)).unwrap_or(today)..today)
        .map(|(_, &tokens)| tokens as f64)
        .sum::<f64>()
        / 30.0;
    let (sessions, active_days) = if let Some(reset) = reset_through {
        days.retain(|&day, _| day > reset);
        if days.is_empty() {
            (0, 0)
        } else {
            let from = reset.succ_opt().ok_or(CommandError::new("server"))?;
            let after: Summary = read(
                app,
                credentials,
                "summary",
                BTreeMap::from([("from".into(), from.to_string())]),
            )?;
            (after.session_count, days.len() as u64)
        }
    } else {
        (summary.session_count, summary.active_days)
    };
    let growth = Growth::from_days(&days, today, sessions, active_days);
    Ok(History {
        day: today,
        zone: time_zone,
        growth,
        today_active,
        mean,
        previous_record,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indistinguishable_zero_days_are_resolved_with_summary_counts() {
        let first = NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
        let sixth = first + Days::new(5);
        let eighth = first + Days::new(7);
        let mut seen = BTreeMap::from([(first, 12), (eighth, 99)]);
        let mut queries = 0;
        fill_silent_days(&mut seen, first, eighth, 3, &mut |from, to| {
            queries += 1;
            Ok([first, sixth, eighth]
                .into_iter()
                .filter(|d| (from..=to).contains(d))
                .count() as u64)
        })
        .unwrap();
        assert_eq!(
            seen,
            BTreeMap::from([(first, 12), (sixth, 0), (eighth, 99)])
        );
        assert!(queries < 8);
    }
}
