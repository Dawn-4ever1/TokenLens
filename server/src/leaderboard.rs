//! Account opt-in and space-wide rankings over synchronized, deduplicated usage.

use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, TimeZone};
use chrono_tz::{GapInfo, Tz};
use rusqlite::{Connection, params};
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
#[serde(deny_unknown_fields)]
pub(crate) struct Membership {
    pub joined: bool,
    #[serde(rename = "expectedAlias")]
    expected_alias: Option<String>,
    #[serde(default, deserialize_with = "deserialize_profile_change")]
    profile: ProfileChange,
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
    if let Some(alias) = &request.expected_alias {
        let current = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM leaderboard_memberships WHERE account_id = ?1 AND alias = ?2)",
            params![id,alias],
            |row| row.get::<_,bool>(0),
        )?;
        if !current {
            return Err(ApiError::MembershipChanged.into());
        }
    }
    if !request.joined {
        if matches!(request.profile, ProfileChange::Public(_)) {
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

    match request.profile {
        ProfileChange::Unspecified => {
            ensure_joined(conn, id)?;
        }
        ProfileChange::Anonymous => {
            ensure_joined(conn, id)?;
            if conn.execute(
                "DELETE FROM leaderboard_profiles WHERE account_id = ?1",
                [id],
            )? != 0
            {
                rotate_alias(conn, id)?;
            }
            profiles::discard_preview(conn, id)?;
        }
        ProfileChange::Public(profile) => {
            if let Some(confirmed) = profiles::confirm(conn, account, now, profile)? {
                let is_new = ensure_joined(conn, id)?;
                if !is_new && !confirmed.was_public {
                    rotate_alias(conn, id)?;
                }
                profiles::publish(conn, id, &confirmed.profile)?;
            }
        }
    }
    Ok(())
}

// Returns whether this request created the membership.
fn ensure_joined(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    if conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM leaderboard_memberships WHERE account_id = ?1)",
        [id],
        |row| row.get::<_, bool>(0),
    )? {
        return Ok(false);
    }
    loop {
        if conn.execute(
            "INSERT INTO leaderboard_memberships (account_id, alias) VALUES (?1, ?2)
             ON CONFLICT(alias) DO NOTHING",
            params![id, new_leaderboard_alias()],
        )? == 1
        {
            return Ok(true);
        }
    }
}

fn rotate_alias(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    loop {
        if conn.execute(
            "UPDATE OR IGNORE leaderboard_memberships SET alias = ?2
             WHERE account_id = ?1 AND alias <> ?2",
            params![id, new_leaderboard_alias()],
        )? == 1
        {
            return Ok(());
        }
    }
}

// All counters are nonnegative. SQLite TOTAL avoids integer overflow for
// anomalous spaces and is exact within the WebView's safe integer range.
// cache_write_1h is already included in cache_write.
const SCORES_SQL: &str = "
    SELECT m.account_id, m.alias, m.account_id = ?1,
           TOTAL(e.input + e.output + e.cache_read + e.cache_write + e.reasoning)
    FROM leaderboard_memberships m
    CROSS JOIN accounts a ON a.id = m.account_id
    JOIN tenants t ON t.id = a.tenant_id AND t.revoked_at IS NULL
    LEFT JOIN counted_events e ON e.tenant_id = a.tenant_id AND e.ts >= ?2 AND e.ts <= ?3
    WHERE NOT EXISTS (SELECT 1 FROM accounts other
                      WHERE other.tenant_id = a.tenant_id AND other.id <> a.id)
    GROUP BY m.account_id";

pub(crate) fn read(conn: &Connection, account: &Account, range: Range) -> rusqlite::Result<Board> {
    let mut statement = conn.prepare_cached(SCORES_SQL)?;
    let mut scores = statement.query(params![account.id, range.start, range.end])?;
    let mut ranked = Vec::new();
    let mut alias = None;
    while let Some(row) = scores.next()? {
        let id: String = row.get(0)?;
        let current_alias: String = row.get(1)?;
        let is_me: bool = row.get(2)?;
        let total_tokens = row.get::<_, f64>(3)? as u64;
        if is_me {
            alias = Some(current_alias.clone());
        }
        if (1..=MAX_SAFE_INTEGER).contains(&total_tokens) {
            ranked.push((total_tokens, current_alias, is_me, id));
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
    for (i, (total_tokens, alias, is_me, id)) in ranked.into_iter().enumerate() {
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
