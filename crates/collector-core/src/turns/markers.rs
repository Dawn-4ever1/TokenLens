//! Borrow raw JSON spans. In particular, the string form of user content is
//! classified by its opening quote and is never decoded into a message string.
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::value::RawValue;

use super::{Client, Completion, FileState, hash};

#[derive(Deserialize)]
struct Line<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    timestamp: Option<DateTime<Utc>>,
    #[serde(rename = "isSidechain", default)]
    sidechain: bool,
    #[serde(borrow)]
    cwd: Option<&'a RawValue>,
    message: Option<&'a RawValue>,
    payload: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Item<'a> {
    #[serde(rename = "type")]
    kind: Option<&'a str>,
}

#[derive(Deserialize)]
struct User<'a> {
    #[serde(borrow)]
    content: &'a RawValue,
}

fn real_question(message: &RawValue) -> bool {
    let Ok(user) = serde_json::from_str::<User>(message.get()) else {
        return false;
    };
    let raw = user.content.get();
    if raw.starts_with('"') {
        return true;
    }
    // A streaming array visitor skips all item values except the type tag.
    struct Items;
    impl<'de> serde::de::Visitor<'de> for Items {
        type Value = bool;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("content items")
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<bool, A::Error> {
            let mut question = true;
            while let Some(item) = seq.next_element::<Item>()? {
                question &= item.kind != Some("tool_result");
            }
            Ok(question)
        }
    }
    serde::Deserializer::deserialize_seq(&mut serde_json::Deserializer::from_str(raw), Items)
        .unwrap_or(false)
}

#[derive(Deserialize)]
struct Assistant<'a> {
    stop_reason: Option<&'a str>,
}

#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    turn_id: Option<&'a str>,
}

#[derive(Deserialize)]
struct Meta<'a> {
    #[serde(borrow)]
    cwd: Option<&'a RawValue>,
    source: Option<&'a RawValue>,
    parent_thread_id: Option<serde::de::IgnoredAny>,
}

fn is_child(meta: &Meta) -> bool {
    #[derive(Deserialize)]
    struct Source {
        subagent: Option<serde::de::IgnoredAny>,
    }
    meta.parent_thread_id.is_some()
        || meta.source.is_some_and(|raw| {
            raw.get() == "\"subagent\""
                || serde_json::from_str::<Source>(raw.get()).is_ok_and(|s| s.subagent.is_some())
        })
}

// Strip both platform separators before the basename crosses the boundary.
fn project(raw: &RawValue) -> Option<String> {
    let cwd: String = serde_json::from_str(raw.get()).ok()?;
    let name = cwd
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()?;
    if name.is_empty()
        || matches!(name, "." | "..")
        || name.ends_with(':')
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    Some(name.chars().take(255).collect())
}

impl FileState {
    pub(super) fn line(
        &mut self,
        client: Client,
        bytes: &[u8],
        new: bool,
        batch: &mut Vec<Completion>,
    ) {
        let Ok(line) = serde_json::from_slice::<Line>(bytes) else {
            return;
        };
        if client == Client::Codex && line.kind == "session_meta" {
            if let Some(meta) = line
                .payload
                .and_then(|v| serde_json::from_str::<Meta>(v.get()).ok())
            {
                self.child |= is_child(&meta);
                self.project = meta.cwd.and_then(project);
            }
            return;
        }
        let Some(at) = line.timestamp else { return };
        if self.child || line.sidechain {
            return;
        }
        match client {
            Client::Codex if line.kind == "event_msg" => {
                let Some(e) = line
                    .payload
                    .and_then(|v| serde_json::from_str::<Event>(v.get()).ok())
                else {
                    return;
                };
                let key = e.turn_id.map(hash);
                match e.kind {
                    "task_started" => self.start = Some((at, key)),
                    "turn_aborted" | "task_aborted" => self.start = None,
                    "task_complete"
                        if self
                            .start
                            .is_some_and(|(_, id)| id.is_none() || key.is_none() || id == key) =>
                    {
                        self.end(at, new);
                        self.flush(client, batch);
                    }
                    _ => {}
                }
            }
            Client::Claude if matches!(line.kind, "user" | "assistant") => {
                if let Some(name) = line.cwd.and_then(project) {
                    self.project = Some(name);
                }
                let Some(message) = line.message else { return };
                if line.kind == "user" {
                    if real_question(message) {
                        self.flush(client, batch);
                        self.start = Some((at, None));
                    }
                } else {
                    self.candidate = None;
                    if serde_json::from_str::<Assistant>(message.get())
                        .is_ok_and(|a| matches!(a.stop_reason, Some("end_turn" | "stop_sequence")))
                    {
                        self.end(at, new);
                    }
                }
            }
            _ => {}
        }
    }
}
