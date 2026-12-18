//! Account opt-in and space-wide rankings over synchronized, deduplicated usage.

use std::collections::BTreeMap;

use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, TimeZone};
use chrono_tz::{GapInfo, Tz};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Deserializer, Serialize, de};

use crate::{
    accounts::Account,
    http::{ApiError, MAX_SAFE_INTEGER},
    leaderboard_profile::{self as profiles, Profile, ProfileError},
    secrets::new_leaderboard_alias,
};

const TOP: usize = 50;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Period {
    Today,
    Week,
    Month,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Query {
    pub period: Period,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Membership {
    pub joined: bool,
    expected_alias: Option<String>,
    #[serde(default, deserialize_with = "deserialize_share_tools")]
    share_tools: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_profile_change")]
    profile: ProfileChange,
}

// Only omission preserves the previous choice. Null is not a boolean.
fn deserialize_share_tools<'de, D: Deserializer<'de>>(d: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(d).map(Some)
}

#[derive(Default)]
enum ProfileChange {
    #[default]
    Unspecified,
    Anonymous,
    Public(Profile),
}

fn deserialize_profile_change<'de, D>(deserializer: D) -> Result<ProfileChange, D::Error>
where
    D: Deserializer<'de>,
{
    struct ChangeVisitor;
    impl<'de> de::Visitor<'de> for ChangeVisitor {
        type Value = ProfileChange;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a profile object or null")
        }

        fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
            Ok(ProfileChange::Anonymous)
        }

        fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
            Profile::deserialize(de::value::MapAccessDeserializer::new(map))
                .map(ProfileChange::Public)
        }
    }
    deserializer.deserialize_any(ChangeVisitor)
}

pub(crate) struct Range {
    period: Period,
    from: NaiveDate,
    to: NaiveDate,
    time_zone: Tz,
    start: i64,
    end: i64,
}

impl Range {
    pub(crate) fn new(period: Period, time_zone: Tz, now: i64) -> Option<Self> {
        let to = DateTime::from_timestamp_millis(now)?
            .with_timezone(&time_zone)
            .date_naive();
        let from = match period {
            Period::Today => to,
            Period::Week => {
                to.checked_sub_days(Days::new(to.weekday().num_days_from_monday().into()))?
            }
            Period::Month => to.with_day(1)?,
        };
        Some(Self {
            period,
            from,
            to,
            time_zone,
            start: day_start_ms(time_zone, from)?,
            end: now,
        })
    }
}

fn day_start_ms(tz: Tz, date: NaiveDate) -> Option<i64> {
    let midnight = date.and_time(NaiveTime::MIN);
    tz.from_local_datetime(&midnight)
        .earliest()
        .or_else(|| GapInfo::new(&midnight, &tz)?.end)
        .map(|time| time.timestamp_millis())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    rank: usize,
    alias: String,
    total_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_tokens: Option<BTreeMap<&'static str, u64>>,
    is_me: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    profile: Option<Profile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Board {
    period: Period,
    from: NaiveDate,
    to: NaiveDate,
    time_zone: &'static str,
    joined: bool,
    alias: Option<String>,
    participant_count: usize,
    entries: Vec<Entry>,
    me: Option<Entry>,
    supports_profiles: bool,
    supports_tool_usage: bool,
    share_tools: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    profile: Option<Profile>,
}

pub(crate) fn set_membership(
    conn: &Connection,
    account: &Account,
    now: i64,
    request: Membership,
) -> Result<(), ProfileError> {
    let id = &account.id;
    // Check on the same writer as the subsequent update. Saving an old
    // settings dialog must never re-enroll somebody who already left.
    let current = conn
        .query_row(
            "SELECT alias, share_tools FROM leaderboard_memberships WHERE account_id = ?1",
            [id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
        )
        .optional()?;
    let alias = current.as_ref().map(|(alias, _)| alias);
    if (request.expected_alias.is_some() || (request.joined && request.share_tools.is_some()))
        && request.expected_alias.as_ref() != alias
    {
        return Err(ApiError::MembershipChanged.into());
    }
    if !request.joined {
        if request.share_tools.is_some() || matches!(request.profile, ProfileChange::Public(_)) {
            return Err(ApiError::BadRequest.into());
        }
        conn.execute(
            "DELETE FROM leaderboard_memberships WHERE account_id = ?1",
            [id],
        )?;
        profiles::discard_preview(conn, id)?;
        return Ok(());
    }
    if !profiles::personal_space(conn, account)? {
        return Err(ApiError::SharedSpace.into());
    }

    let previous_share = current.map(|(_, share)| share);
    let share = request.share_tools.or(previous_share).unwrap_or(false);
    if previous_share.is_none() {
        insert_membership(conn, id, share)?;
    }
    let mut visibility_changed = false;
    match request.profile {
        ProfileChange::Unspecified => {}
        ProfileChange::Anonymous => {
            visibility_changed = conn.execute(
                "DELETE FROM leaderboard_profiles WHERE account_id = ?1",
                [id],
            )? != 0;
            profiles::discard_preview(conn, id)?;
        }
        ProfileChange::Public(profile) => {
            if let Some(confirmed) = profiles::confirm(conn, account, now, profile)? {
                visibility_changed = !confirmed.was_public;
                profiles::publish(conn, id, &confirmed.profile)?;
            }
        }
    }
    // The alias doubles as the optimistic concurrency check. Invalidate other
    // open settings dialogs even when only tool visibility changed.
    if previous_share.is_some_and(|previous| visibility_changed || previous != share) {
        rotate_alias(conn, id, share)?;
    }
    Ok(())
}

fn insert_membership(conn: &Connection, id: &str, share: bool) -> rusqlite::Result<()> {
    loop {
        if conn.execute(
            "INSERT INTO leaderboard_memberships (account_id, alias, share_tools) VALUES (?1, ?2, ?3)
             ON CONFLICT(alias) DO NOTHING",
            params![id, new_leaderboard_alias(), share],
        )? == 1
        {
            return Ok(());
        }
    }
}

fn rotate_alias(conn: &Connection, id: &str, share: bool) -> rusqlite::Result<()> {
    loop {
        if conn.execute(
            "UPDATE OR IGNORE leaderboard_memberships SET alias = ?2, share_tools = ?3
             WHERE account_id = ?1 AND alias <> ?2",
            params![id, new_leaderboard_alias(), share],
        )? == 1
        {
            return Ok(());
        }
    }
}

// All counters are nonnegative. SQLite TOTAL avoids integer overflow for
// anomalous spaces and is exact within the WebView's safe integer range.
// cache_write_1h is already included in cache_write. The filtered totals
// share the ranking's single indexed join to counted events.
const SCORES_SQL: &str = "
    WITH usage AS (
        SELECT tenant_id, ts, client, input + output + cache_read + cache_write + reasoning AS tokens
        FROM counted_events
    )
    SELECT m.account_id, m.alias, m.account_id = ?1, m.share_tools, TOTAL(e.tokens),
           TOTAL(e.tokens) FILTER (WHERE e.client = 'claude') AS claude,
           TOTAL(e.tokens) FILTER (WHERE e.client = 'codex') AS codex,
           TOTAL(e.tokens) FILTER (WHERE e.client IN
               ('antigravity','antigravity-extension','antigravity-cli')) AS antigravity,
           TOTAL(e.tokens) FILTER (WHERE e.client = 'dsh') AS dsh,
           TOTAL(e.tokens) FILTER (WHERE e.client = 'zcode') AS zcode,
           TOTAL(e.tokens) FILTER (WHERE e.client IN
               ('qoder','qoder-intl','qoder-cn','qoder-cn-ide')) AS qoder,
           TOTAL(e.tokens) FILTER (WHERE e.client = 'opencode') AS opencode,
           TOTAL(e.tokens) FILTER (WHERE e.client = 'cursor') AS cursor
    FROM leaderboard_memberships m
    CROSS JOIN accounts a ON a.id = m.account_id
    JOIN tenants t ON t.id = a.tenant_id AND t.revoked_at IS NULL
    LEFT JOIN usage e ON e.tenant_id = a.tenant_id AND e.ts >= ?2 AND e.ts <= ?3
    WHERE NOT EXISTS (SELECT 1 FROM accounts other
                      WHERE other.tenant_id = a.tenant_id AND other.id <> a.id)
    GROUP BY m.account_id";

fn tool_tokens(
    row: &rusqlite::Row<'_>,
    total: u64,
) -> rusqlite::Result<BTreeMap<&'static str, u64>> {
    let mut tools = BTreeMap::new();
    let mut other = total;
    // Only fixed column names cross the account boundary. Unknown clients
    // contribute to the original score without disclosing their identifiers.
    for key in [
        "claude",
        "codex",
        "antigravity",
        "dsh",
        "zcode",
        "qoder",
        "opencode",
        "cursor",
    ] {
        let tokens = row.get::<_, f64>(key)? as u64;
        other = other
            .checked_sub(tokens)
            .ok_or(rusqlite::Error::InvalidQuery)?;
        tools.insert(key, tokens);
    }
    tools.insert("other", other);
    Ok(tools)
}

pub(crate) fn read(conn: &Connection, account: &Account, range: Range) -> rusqlite::Result<Board> {
    let mut statement = conn.prepare_cached(SCORES_SQL)?;
    let mut scores = statement.query(params![account.id, range.start, range.end])?;
    let mut ranked = Vec::new();
    let mut alias = None;
    let mut share_tools = false;
    while let Some(row) = scores.next()? {
        let id: String = row.get(0)?;
        let current_alias: String = row.get(1)?;
        let is_me: bool = row.get(2)?;
        let shared: bool = row.get(3)?;
        let total_tokens = row.get::<_, f64>(4)? as u64;
        if is_me {
            alias = Some(current_alias.clone());
            share_tools = shared;
        }
        if (1..=MAX_SAFE_INTEGER).contains(&total_tokens) {
            let tools = (is_me || shared)
                .then(|| tool_tokens(row, total_tokens))
                .transpose()?;
            ranked.push((total_tokens, current_alias, is_me, id, tools));
        }
    }
    ranked.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let profile = if alias.is_some() {
        profiles::published(conn, &account.id)?
    } else {
        None
    };
    let participant_count = ranked.len();
    let mut entries = Vec::with_capacity(participant_count.min(TOP));
    let mut me = None;
    let mut prev_score = 0;
    let mut rank = 0;
    // Load avatars only for displayed rows, never for the entire board.
    for (i, (total_tokens, alias, is_me, id, tool_tokens)) in ranked.into_iter().enumerate() {
        if total_tokens != prev_score {
            rank = i + 1;
            prev_score = total_tokens;
        }
        if i >= TOP && !is_me {
            continue;
        }
        let entry = Entry {
            rank,
            alias,
            total_tokens,
            tool_tokens,
            is_me,
            profile: if is_me {
                profile.clone()
            } else {
                profiles::published(conn, &id)?
            },
        };
        if is_me {
            me = Some(entry.clone());
        }
        if i < TOP {
            entries.push(entry);
        }
    }
    Ok(Board {
        period: range.period,
        from: range.from,
        to: range.to,
        time_zone: range.time_zone.name(),
        joined: alias.is_some(),
        alias,
        participant_count,
        entries,
        me,
        supports_profiles: true,
        supports_tool_usage: true,
        share_tools,
        profile,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_skipped_local_date_starts_at_the_offset_change() {
        let zone = chrono_tz::Pacific::Apia;
        let before_skip = DateTime::parse_from_rfc3339("2011-12-30T09:00:00Z")
            .unwrap()
            .timestamp_millis();
        let range = Range::new(Period::Today, zone, before_skip).unwrap();
        assert_eq!(range.to, NaiveDate::from_ymd_opt(2011, 12, 29).unwrap());
        assert_eq!(range.end, before_skip);
        assert_eq!(
            day_start_ms(zone, range.to.succ_opt().unwrap()),
            Some(before_skip + 3_600_000)
        );
    }
}
