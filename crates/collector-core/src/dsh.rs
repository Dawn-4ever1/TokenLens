//! Read-only DSH session-stats sidecar for the pinned tokscale parser.
//! One pass with titles; no re-parsing per event and no separate disk cache.
//! Only attach measurements to an existing, uniquely identified settlement.

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;
use serde_json::value::RawValue;
use tokscale_core::UnifiedMessage;
use usage_event::{MAX_SAFE_TOKENS, MAX_TIMING_MS, UsageEvent};

use crate::titles::{metadata_text, visit_records_until};

#[derive(Default)]
pub(crate) struct Sample {
    decode: Option<(i64, u64)>,
    ttft: Option<i64>,
    tool: Option<i64>,
}

impl Sample {
    pub(crate) fn apply(self, event: &mut UsageEvent) {
        (event.decode_ms, event.decode_tokens) = self.decode.unzip();
        event.ttft_ms = self.ttft;
        event.tool_ms = self.tool;
    }
}

pub(crate) type Samples = HashMap<usize, Sample>;
type Settlements<'a> = HashMap<i64, Vec<(usize, &'a UnifiedMessage)>>;

#[derive(Default)]
pub(crate) struct Index<'a> {
    sessions: HashMap<&'a str, Settlements<'a>>,
    pub(crate) samples: Samples,
}

impl<'a> Index<'a> {
    pub(crate) fn new(messages: &'a [UnifiedMessage]) -> Self {
        let mut index = Self::default();
        for (i, message) in messages.iter().enumerate() {
            if message.client.as_str() != "dsh" {
                continue;
            }
            // The locked parser dates the event at its call anchor (which can
            // be a retry); for top-level usage its end is the raw row time.
            let end = message.duration_ms.map_or(Some(message.timestamp), |ms| {
                message.timestamp.checked_add(ms)
            });
            if let Some(end) = end {
                index
                    .sessions
                    .entry(message.session_id.as_str())
                    .or_default()
                    .entry(end)
                    .or_default()
                    .push((i, message));
            }
        }
        index
    }

    pub(crate) fn read_file(&mut self, path: &Path, directory: &str) -> Option<String> {
        let mut title = None;
        let mut settlements = self.sessions.get(directory);
        let mut projection = Projection::default();
        let mut seed = 0;
        visit_records_until(path, |bytes| {
            let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
            let Ok(row) = serde_json::from_slice::<Row>(bytes) else {
                return true;
            };
            if row.kind == "session/title" {
                if let Some(value) = metadata_text(row.data.title.as_deref()) {
                    title = Some(value);
                }
            } else if row.kind == "session" {
                seed = row.seed_length.unwrap_or_default();
                settlements = self.sessions.get(row.id.as_deref().unwrap_or(directory));
                projection = Projection::default();
            } else if let Some(candidates) = settlements
                && !row.seq.is_some_and(|seq| seq < seed)
            {
                projection.record(row, candidates, &mut self.samples);
            }
            true
        });
        title
    }
}

// Decode only structural metadata. In particular never deserialize the
// prompt, message content, tool payloads or result bodies into a Value tree.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row<'a> {
    #[serde(rename = "type", borrow)]
    kind: Cow<'a, str>,
    id: Option<String>,
    seq: Option<i64>,
    seed_length: Option<i64>,
    time: Option<i64>,
    #[serde(borrow, default)]
    data: Data<'a>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Data<'a> {
    title: Option<String>,
    turn: Option<u64>,
    step: Option<u64>,
    call_id: Option<String>,
    message: Option<Message>,
    usage: Option<Usage>,
    #[serde(borrow)]
    stream: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Message {
    id: Option<String>,
    source: Option<Source>,
}

#[derive(Deserialize)]
struct Source {
    #[serde(rename = "callId")]
    call_id: Option<String>,
}

#[derive(Deserialize)]
struct Usage {
    #[serde(rename = "outputTokens")]
    output: Option<u64>,
}

// Raw JSON strings are borrowed only for an emptiness check; even a long
// escaped fragment never needs a decoded copy.
fn nonempty(value: Option<&RawValue>) -> bool {
    value.is_some_and(|v| v.get().starts_with('"') && v.get().len() > 2)
}

#[derive(Deserialize)]
struct Record<'a> {
    #[serde(rename = "type", borrow)]
    kind: Cow<'a, str>,
    time: Option<i64>,
    time0: Option<i64>,
    dt: Option<Vec<i64>>,
    #[serde(borrow)]
    texts: Option<Vec<&'a RawValue>>,
    #[serde(borrow)]
    args: Option<Vec<&'a RawValue>>,
    #[serde(borrow)]
    name: Option<&'a RawValue>,
    #[serde(borrow)]
    chunk: Option<Chunk<'a>>,
}

#[derive(Deserialize)]
struct Chunk<'a> {
    #[serde(rename = "type", borrow)]
    kind: Cow<'a, str>,
    #[serde(borrow)]
    text: Option<&'a RawValue>,
    #[serde(borrow)]
    name: Option<&'a RawValue>,
    #[serde(borrow, rename = "argumentsDelta")]
    args: Option<&'a RawValue>,
}

impl Record<'_> {
    fn first(&self) -> Option<i64> {
        let parts = match self.kind.as_ref() {
            "chunk" => {
                let chunk = self.chunk.as_ref()?;
                let token = match chunk.kind.as_ref() {
                    "text-delta" | "reasoning-delta" => nonempty(chunk.text),
                    "tool-call-delta" => nonempty(chunk.name) || nonempty(chunk.args),
                    _ => false,
                };
                return token.then_some(self.time?).filter(|t| *t > 0);
            }
            "text-chunks" | "reasoning-chunks" => self.texts.as_ref()?,
            "tool-call-chunks" if nonempty(self.name) => return self.time0.filter(|t| *t > 0),
            "tool-call-chunks" => self.args.as_ref()?,
            _ => return None,
        };
        let mut time = self.time0?;
        for (i, part) in parts.iter().enumerate() {
            if i > 0 {
                time = time.checked_add(*self.dt.as_ref()?.get(i - 1)?)?;
            }
            if nonempty(Some(part)) {
                return (time > 0).then_some(time);
            }
        }
        None
    }
}

fn first_token(stream: Option<&RawValue>) -> Option<i64> {
    let records = serde_json::from_str::<Vec<Record>>(stream?.get()).ok()?;
    records.iter().find_map(Record::first)
}

type Slot = (u64, u64);
struct Open {
    slot: Slot,
    start: i64,
    first: Option<i64>,
}

#[derive(Default)]
struct Projection {
    open: Option<Open>,
    assembled: Option<(Slot, usize)>,
    pending: HashMap<String, (usize, i64)>,
}

fn elapsed(start: i64, end: i64) -> Option<i64> {
    end.checked_sub(start)
        .filter(|ms| (0..=MAX_TIMING_MS).contains(ms))
}

impl Projection {
    fn record(&mut self, row: Row<'_>, candidates: &Settlements<'_>, samples: &mut Samples) {
        let slot = row.data.turn.zip(row.data.step);
        let time = row.time.filter(|ms| *ms > 0);
        match row.kind.as_ref() {
            "step/start" => {
                self.assembled = None;
                self.open = slot.zip(time).map(|(slot, start)| Open {
                    slot,
                    start,
                    first: None,
                });
            }
            "assistant/attempt" | "assistant/message" => {
                let Some(open) = self.open.as_mut().filter(|s| Some(s.slot) == slot) else {
                    return;
                };
                // llm/retry-started re-anchors tokscale duration_ms but does
                // not restart DSH's first-token clock.
                if open.first.is_none() {
                    open.first = first_token(row.data.stream);
                }
                if row.kind == "assistant/attempt" {
                    return;
                }
                let open = self.open.take().expect("matching step");
                let (Some(end), Some(usage)) = (time, row.data.usage.as_ref()) else {
                    return;
                };
                let Some(index) = settlement(candidates, &row, end) else {
                    return;
                };
                self.assembled = Some((open.slot, index));
                let mut sample = Sample::default();
                if let Some(first) = open
                    .first
                    .filter(|first| open.start <= *first && *first <= end)
                {
                    sample.ttft = elapsed(open.start, first);
                    sample.decode = elapsed(first, end)
                        .filter(|ms| *ms > 0)
                        .zip(usage.output.filter(|tokens| *tokens <= MAX_SAFE_TOKENS));
                }
                // Older + newer transcript versions can contain the same
                // settlement. Replace its measurement; never add it twice.
                samples.insert(index, sample);
            }
            "step/end" => self.open = None,
            "tool/call" => {
                if let Some((owner, index)) = self.assembled
                    && slot.is_none_or(|s| s == owner)
                    && let Some(id) = row.data.call_id.filter(|id| !id.is_empty())
                    && let Some(start) = time
                {
                    self.pending.insert(id, (index, start));
                }
            }
            "tool/result" => {
                if let Some(id) = row
                    .data
                    .message
                    .and_then(|m| m.source)
                    .and_then(|s| s.call_id)
                    && let Some((index, start)) = self.pending.remove(&id)
                    && let Some(ms) = time.and_then(|end| elapsed(start, end))
                    && let Some(sample) = samples.get_mut(&index)
                {
                    let sum = sample.tool.unwrap_or(0) + ms;
                    if sum <= MAX_TIMING_MS {
                        sample.tool = Some(sum);
                    }
                }
            }
            "turn/start" | "turn/end" => *self = Self::default(),
            _ => {}
        }
    }
}

// Do not synthesize event keys or match by timestamp alone. The locked DSH
// parser namespaces assistant/attempt and compaction/summary separately;
// only the successful message's own ID (or its exact fallback) can match.
fn settlement(candidates: &Settlements<'_>, row: &Row<'_>, end: i64) -> Option<usize> {
    let possible = candidates.get(&end)?;
    let id = row
        .data
        .message
        .as_ref()
        .and_then(|m| m.id.as_deref())
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let identity = if let Some(id) = id {
        format!("msg:{id}")
    } else if let Some(seq) = row.seq {
        format!("seq:{seq}")
    } else {
        format!("sid:{}", possible.first()?.1.session_id)
    };
    let prefix = format!("dsh:{identity}:{end}:");
    let output = row.data.usage.as_ref()?.output;
    let mut matches = possible.iter().filter(|(_, m)| {
        m.dedup_key
            .as_deref()
            .is_some_and(|key| key.starts_with(&prefix))
            && output.is_none_or(|tokens| {
                m.tokens
                    .output
                    .checked_add(m.tokens.reasoning)
                    .and_then(|n| u64::try_from(n).ok())
                    == Some(tokens)
            })
    });
    let (i, _) = matches.next()?;
    matches.next().is_none().then_some(*i)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Config, DateRange, ScanOptions, scan_with};
    use serde_json::{Value, json};

    const TRANSCRIPT: &str = include_str!("../../../fixtures/dsh-decode.jsonl");

    fn scan(home: &Path) -> Vec<UsageEvent> {
        scan_with(
            &Config::default(),
            &ScanOptions {
                home: home.to_owned(),
                use_env_roots: false,
                clients: Some(["dsh".to_owned()].into()),
                range: DateRange::all_history(),
                upstream_cache: false,
                project_salt: None,
            },
        )
        .unwrap()
        .events
    }

    #[test]
    fn plain_and_multiframe_zstd_preserve_usage_keys_and_measure_success_only() {
        for compressed in [false, true] {
            let home = tempfile::tempdir().unwrap();
            let dir = home.path().join(".dsh/sessions/project/dsh-synthetic");
            std::fs::create_dir_all(&dir).unwrap();
            let path = dir.join(if compressed {
                "session.v12.jsonl.zstd"
            } else {
                "session.jsonl"
            });
            let bytes = if compressed {
                TRANSCRIPT
                    .split_inclusive('\n')
                    .flat_map(|line| zstd::encode_all(line.as_bytes(), 1).unwrap())
                    .collect::<Vec<u8>>()
            } else {
                TRANSCRIPT.as_bytes().to_vec()
            };
            std::fs::write(&path, &bytes).unwrap();
            let events = scan(home.path());
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
            assert_eq!(events.len(), 3, "inherited rows are not counted");
            let success = events.iter().find(|e| e.output == 20).unwrap();
            assert_eq!((success.reasoning, success.decode_tokens), (4, Some(24)));
            assert_eq!(
                (success.ttft_ms, success.decode_ms, success.tool_ms),
                (Some(250), Some(2000), Some(3200))
            );
            assert_eq!(
                (success.ts, success.duration_ms),
                (1_700_000_000_500, Some(1750))
            );
            assert_eq!(
                success.session_title.as_deref(),
                Some("Synthetic timing test")
            );
            let original =
                crate::map_messages(&tokscale_core::sessions::dsh::parse_dsh_file(&path)).unwrap();
            for e in &events {
                let mut copy = e.clone();
                Sample::default().apply(&mut copy);
                copy.session_title = None;
                assert!(
                    original.contains(&copy),
                    "unchanged event and price identity"
                );
                if e.output != 20 {
                    assert_eq!(
                        (e.decode_ms, e.decode_tokens, e.ttft_ms, e.tool_ms),
                        (None, None, None, None)
                    );
                }
                let v = e.to_json_value().unwrap();
                assert!(
                    v.as_object()
                        .unwrap()
                        .keys()
                        .all(|k| usage_event::UPLOAD_FIELDS.contains(&k.as_str()))
                );
                assert!(!v.to_string().contains("private-"));
            }
        }
    }

    #[test]
    fn first_delta_counts_nonempty_fragments_not_usage_block_or_finish() {
        for (record, first) in [
            (
                json!({"type":"text-chunks","time0":10,"dt":[2,4],"texts":["",""," "]}),
                Some(16),
            ),
            (
                json!({"type":"reasoning-chunks","time0":10,"dt":[],"texts":[""]}),
                None,
            ),
            (
                json!({"type":"tool-call-chunks","time0":10,"dt":[7],"args":["","{"]}),
                Some(17),
            ),
            (
                json!({"type":"tool-call-chunks","time0":10,"dt":[],"args":[""],"name":"fn"}),
                Some(10),
            ),
            (
                json!({"type":"text-chunks","time0":10,"dt":[],"texts":["","x"]}),
                None,
            ),
            (
                json!({"type":"text-chunks","time0":i64::MAX,"dt":[1],"texts":["","x"]}),
                None,
            ),
            (
                json!({"type":"chunk","time":5,"chunk":{"type":"text-delta","text":"x"}}),
                Some(5),
            ),
            (
                json!({"type":"chunk","time":6,"chunk":{"type":"reasoning-delta","text":"x"}}),
                Some(6),
            ),
            (
                json!({"type":"chunk","time":7,"chunk":{"type":"tool-call-delta","argumentsDelta":"{"}}),
                Some(7),
            ),
            (
                json!({"type":"chunk","time":8,"chunk":{"type":"tool-call-delta","name":"a","argumentsDelta":""}}),
                Some(8),
            ),
            (
                json!({"type":"chunk","time":9,"chunk":{"type":"tool-call-delta","argumentsDelta":""}}),
                None,
            ),
            (
                json!({"type":"chunk","time":9,"chunk":{"type":"finish"}}),
                None,
            ),
        ] {
            let stream = json!([
                {"type":"chunk","time":1,"chunk":{"type":"block-start"}},
                {"type":"chunk","time":2,"chunk":{"type":"usage","usage":{"outputTokens":2}}},
                record
            ]);
            let raw = RawValue::from_string(stream.to_string()).unwrap();
            assert_eq!(first_token(Some(&raw)), first, "{stream}");
        }
    }

    #[test]
    fn no_borrowing_across_step_turn_failure_or_missing_usage() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".dsh/sessions/project/dsh-synthetic");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("session.v1.jsonl");
        let mut lines: Vec<Value> = TRANSCRIPT
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        lines[6]["data"]["step"] = json!(99);
        lines[8]["data"]["stream"] = json!([{"type":"chunk","time":1700000001200_i64,"chunk":{"type":"usage","usage":{"inputTokens":6,"outputTokens":24,"reasoningTokens":4}}}]);
        lines[8]["data"].as_object_mut().unwrap().remove("usage");
        lines[16]["data"]["step"] = json!(1);
        lines[16]["data"]["stream"][0]["chunk"]["text"] = json!("private-ignored");
        std::fs::write(
            path,
            lines
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let events = scan(home.path());
        assert!(!events.is_empty());
        assert!(
            events
                .iter()
                .all(|e| e.decode_ms.is_none() && e.ttft_ms.is_none() && e.tool_ms.is_none())
        );
    }
}
