//! Local display state only. Wait for a fixed window (not a sliding debounce)
//! so simultaneous completions produce one wave and sustained activity cannot
//! postpone a reminder indefinitely.
use chrono::{DateTime, Utc};
use collector_core::turns::{Client, TurnFinished};
use serde::Serialize;
use std::time::{Duration, Instant};

const MERGE: Duration = Duration::from_secs(10);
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
    claude: usize,
    codex: usize,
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
        if self.claude > 0 && self.codex > 0 {
            return crate::i18n::current().all_done().into();
        }
        // Same display labels as the dashboard's clientLabel.
        let label = if self.claude > 0 {
            "Claude Code"
        } else {
            "Codex"
        };
        let count = self.claude + self.codex;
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
            claude: 0,
            codex: 0,
            project: turn.project,
        });
        match turn.client {
            Client::Claude => batch.claude += 1,
            Client::Codex => batch.codex += 1,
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
