//! Local display state only. Wait for a fixed window (not a sliding debounce)
//! so simultaneous completions produce one wave and sustained activity cannot
//! postpone a reminder indefinitely.
use chrono::{DateTime, Utc};
use collector_core::turns::{Client, TurnFinished};
use serde::Serialize;
use std::time::{Duration, Instant};

pub(super) const MERGE: Duration = Duration::from_secs(10);
pub(super) const SHOW: Duration = Duration::from_secs(8);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Notice {
    AgentDone {
        text: String,
        shown_at: DateTime<Utc>,
    },
}

#[derive(Default)]
pub(super) struct Notices {
    pending: Option<Batch>,
    visible: Option<(Instant, DateTime<Utc>, Batch)>,
}
struct Batch {
    due: Instant,
    counts: std::collections::BTreeMap<String, usize>,
    live: bool,
    project: Option<String>,
}

fn shorten(name: &str) -> String {
    let width = |c: char| if c.is_ascii() { 1 } else { 2 };
    if name.chars().map(width).sum::<usize>() <= 24 {
        return name.to_owned();
    }
    let mut used = 0;
    let mut text: String = name
        .chars()
        .take_while(|&c| {
            used += width(c);
            used <= 22
        })
        .collect();
    text.push('…');
    text
}

impl Batch {
    fn text(&self) -> String {
        if self.counts.len() == 2
            && self.counts.contains_key("Claude Code")
            && self.counts.contains_key("Codex")
        {
            return crate::i18n::current().all_done().into();
        }
        let label = if self.counts.len() == 1 {
            self.counts.keys().next().map_or("AI", String::as_str)
        } else {
            "AI"
        };
        let count: usize = self.counts.values().sum();
        if count > 1 {
            return crate::i18n::current().tasks_done(label, count);
        }
        self.project.as_deref().map_or_else(
            || crate::i18n::current().tool_done(label),
            |p| crate::i18n::current().project_done(label, shorten(p)),
        )
    }
}

impl Notices {
    pub fn push(&mut self, now: Instant, turn: TurnFinished) {
        let batch = self.pending.get_or_insert(Batch {
            due: now + MERGE,
            counts: Default::default(),
            live: false,
            project: turn.project,
        });
        let label = match turn.client {
            Client::Claude => "Claude Code",
            Client::Codex => "Codex",
        };
        *batch.counts.entry(label.to_owned()).or_default() += 1;
    }

    /// Already coalesced by TaskHub. Don't add another 10 second delay.
    pub fn show_live(
        &mut self,
        now: Instant,
        utc: DateTime<Utc>,
        event: super::tasks::LiveAlertEvent,
    ) {
        let mut batch = Batch {
            due: now,
            counts: Default::default(),
            live: true,
            project: event.items.first().and_then(|item| item.project.clone()),
        };
        for item in event.items {
            *batch
                .counts
                .entry(item.tool.display_name().to_owned())
                .or_default() += 1;
        }
        self.visible = Some((now + SHOW, utc, batch));
    }

    pub fn clear_live(&mut self) {
        if self.visible.as_ref().is_some_and(|(_, _, b)| b.live) {
            self.visible = None;
        }
    }

    pub fn advance(&mut self, now: Instant, utc: DateTime<Utc>) -> Option<Instant> {
        if self
            .visible
            .as_ref()
            .is_some_and(|(until, ..)| *until <= now)
        {
            self.visible = None;
        }
        if self.pending.as_ref().is_some_and(|b| b.due <= now)
            && let Some(batch) = self.pending.take()
        {
            self.visible = Some((now + SHOW, utc, batch));
        }
        self.pending
            .as_ref()
            .map(|b| b.due)
            .into_iter()
            .chain(self.visible.as_ref().map(|(t, ..)| *t))
            .min()
    }
    pub fn current(&self, now: Instant) -> Option<Notice> {
        self.visible
            .as_ref()
            .filter(|(until, ..)| now < *until)
            .map(|(_, shown_at, batch)| Notice::AgentDone {
                text: batch.text(),
                shown_at: *shown_at,
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn turn(client: Client, project: Option<&str>) -> TurnFinished {
        let end = Utc::now();
        TurnFinished {
            client,
            project: project.map(str::to_owned),
            file_key: 19174,
            turn_key: Some(18291),
            started_at: end - chrono::TimeDelta::seconds(61),
            finished_at: end,
        }
    }

    #[test]
    fn fixed_merge_window_expiry_and_project_width() {
        use Client::{Claude, Codex};
        for (clients, project, expected) in [
            (vec![Claude], None, "Claude Code 做完了"),
            (vec![Codex], Some("合成项目"), "Codex 做完了 · 合成项目"),
            (
                vec![Codex],
                Some("甲乙丙丁戊己庚辛壬癸甲乙丙"),
                "Codex 做完了 · 甲乙丙丁戊己庚辛壬癸甲…",
            ),
            (vec![Codex, Codex], None, "Codex 做完了 2 个任务"),
            (vec![Codex, Claude], None, "Claude Code、Codex 都做完了"),
        ] {
            let now = Instant::now();
            let mut n = Notices::default();
            for (i, client) in clients.into_iter().enumerate() {
                n.push(
                    now + Duration::from_secs(i as u64 * 9),
                    turn(client, project),
                );
            }
            assert_eq!(n.advance(now, Utc::now()), Some(now + MERGE));
            assert!(n.current(now).is_none());
            n.advance(now + MERGE, Utc::now());
            let Some(Notice::AgentDone { text, .. }) = n.current(now + MERGE) else {
                panic!("missing notice")
            };
            assert_eq!(text, expected);
            n.push(now + MERGE, turn(Claude, None));
            assert_eq!(
                n.advance(now + MERGE + SHOW, Utc::now()),
                Some(now + MERGE * 2)
            );
            assert!(n.current(now + MERGE + SHOW).is_none());
        }
    }
}
