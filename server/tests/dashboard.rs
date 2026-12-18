mod common;

use common::{Harness, envelope, heartbeat};
use reqwest::StatusCode;
use serde_json::{Value, json};
use tokenlens_server::secrets;

fn utc(text: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(text)
        .expect("timestamp")
        .timestamp_millis()
}

#[allow(clippy::too_many_arguments)]
fn event(
    seed: &str,
    client: &str,
    session: &str,
    parent: Option<&str>,
    model: &str,
    ts: &str,
    [input, output, cache_read]: [u64; 3],
    cost: Option<f64>,
    precision: &str,
    turn: bool,
) -> Value {
    let mut value = json!({
        "eventKey": secrets::sha256_hex(seed),
        "client": client,
        "sessionId": session,
        "modelId": model,
        "ts": utc(ts),
        "input": input,
        "output": output,
        "cacheRead": cache_read,
        "cacheWrite": 0,
        "cacheWrite1h": 0,
        "reasoning": 0,
        "costSource": "synthetic",
        "precision": precision,
        "messageCount": 1,
        "isTurnStart": turn,
        "durationMs": 1000
    });
    if let Some(parent) = parent {
        value["parentSessionId"] = json!(parent);
    }
    if let Some(cost) = cost {
        value["costUsd"] = json!(cost);
    }
    if precision == "estimated" {
        value["credits"] = json!(2.5);
        value["rateVersion"] = json!("synthetic-rates-v1");
    }
    value
}

struct World {
    h: Harness,
    a: common::Device,
    b: common::Device,
}

/// Shanghai days: e5 on the 13th, e1 at 23:59 on the 14th, the rest on the
/// 15th (`START_MS` is 2027-01-15 16:00 Shanghai, a Friday).
async fn world_in(zone: chrono_tz::Tz) -> World {
    let h = Harness::start_in(zone).await;
    let a = h.pair().await;
    let b = h.pair().await;
    let device_a = vec![
        event(
            "e1",
            "codex",
            "s1",
            None,
            "m1",
            "2027-01-14T15:59:00Z",
            [100, 10, 300],
            Some(0.5),
            "measured",
            true,
        ),
        event(
            "e2",
            "codex",
            "s1",
            None,
            "m2",
            "2027-01-14T16:01:00Z",
            [50, 5, 100],
            None,
            "measured",
            false,
        ),
        event(
            "e3",
            "codex",
            "s1-sub",
            Some("s1"),
            "m1",
            "2027-01-14T16:05:00Z",
            [10, 1, 0],
            Some(0.1),
            "measured",
            true,
        ),
        event(
            "e4",
            "qoder-intl",
            "q1",
            None,
            "auto",
            "2027-01-15T02:00:00Z",
            [400, 100, 0],
            None,
            "estimated",
            true,
        ),
        event(
            "e5",
            "zcode",
            "z1",
            None,
            "glm",
            "2027-01-13T03:00:00Z",
            [20, 2, 0],
            Some(0.01),
            "unknown",
            true,
        ),
    ];
    let (status, body) = h
        .ingest(&a.ingest, &envelope(&a.id, "batch-a", "g1", device_a))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["accepted"], 5);
    let device_b = vec![event(
        "b1",
        "codex",
        "s1",
        None,
        "m1",
        "2027-01-15T01:00:00Z",
        [1000, 0, 0],
        Some(1.0),
        "measured",
        true,
    )];
    let (status, _) = h
        .ingest(&b.ingest, &envelope(&b.id, "batch-b", "g1", device_b))
        .await;
    assert_eq!(status, StatusCode::OK);
    World { h, a, b }
}

async fn world() -> World {
    world_in(chrono_tz::Asia::Shanghai).await
}

fn totals(values: &Value) -> Vec<i64> {
    values
        .as_array()
        .expect("array")
        .iter()
        .map(|point| point["totalTokens"].as_i64().expect("total"))
        .collect()
}

#[tokio::test]
async fn only_read_tokens_open_the_dashboard() {
    let w = world().await;
    for path in [
        "/api/dashboard/summary",
        "/api/dashboard/timeseries",
        "/api/dashboard/heatmap",
        "/api/dashboard/sessions",
        "/api/dashboard/devices",
        "/api/dashboard/filters",
        "/api/dashboard/health",
    ] {
        assert_eq!(
            w.h.get(path, None).await.0,
            StatusCode::UNAUTHORIZED,
            "{path}"
        );
        assert_eq!(
            w.h.get(path, Some(&w.a.ingest)).await.0,
            StatusCode::UNAUTHORIZED,
            "{path}"
        );
        assert_eq!(
            w.h.get(path, Some(&w.a.read)).await.0,
            StatusCode::OK,
            "{path}"
        );
    }
    let (status, body) = w.h.get("/healthz", None).await;
    assert_eq!((status, body), (StatusCode::OK, json!({"status": "ok"})));
}

#[tokio::test]
async fn summary_adds_up_the_five_buckets() {
    let w = world().await;
    let (status, s) = w.h.get("/api/dashboard/summary", Some(&w.a.read)).await;
    assert_eq!(status, StatusCode::OK, "{s}");
    assert_eq!(s["inputTokens"], 1580);
    assert_eq!(s["outputTokens"], 118);
    assert_eq!(s["cacheReadTokens"], 400);
    assert_eq!(s["totalTokens"], 2098);
    assert_eq!(s["costUsd"], 1.61);
    // Qoder's 500 tokens carry credits, so they are not "unpriced" (D042).
    assert_eq!(s["unpricedTokens"], 155);
    assert_eq!(s["credits"], 2.5);
    assert_eq!(s["messageCount"], 6);
    // Two devices' "s1" stay apart; the subagent folds into its parent.
    assert_eq!(s["sessionCount"], 4);
    assert_eq!(s["turnCount"], 4);
    assert_eq!(s["activeDays"], 3);
    assert_eq!(s["cacheHitRate"], 0.202020);
    assert_eq!(s["precision"], "mixed");
    assert_eq!(
        s["range"],
        json!({"from": "2027-01-13", "to": "2027-01-15", "timeZone": "Asia/Shanghai"})
    );
    let clients = s["byClient"].as_array().expect("clients");
    assert_eq!(
        clients
            .iter()
            .map(|c| c["key"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["codex", "qoder-intl", "zcode"]
    );
    assert_eq!(totals(&s["byClient"]), [1576, 500, 22]);
    assert_eq!(clients[1]["precision"], "estimated");
    assert_eq!(clients[1]["costUsd"], Value::Null, "unpriced is not $0");
    assert_eq!(s["byDevice"].as_array().unwrap().len(), 2);
    assert_eq!(s["byProject"], json!([]));
    let codes = s["caveats"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["code"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    for code in [
        "estimated_qoder",
        "unknown_precision",
        "estimated_cost",
        "unpriced_tokens",
    ] {
        assert!(codes.contains(&code.to_owned()), "{code} in {codes:?}");
    }
    assert!(
        !codes.contains(&"backfill_incomplete".to_owned()),
        "a device that never reported has nothing to backfill yet"
    );
}

#[tokio::test]
async fn days_follow_the_dashboard_time_zone() {
    let w = world().await;
    let (_, s) =
        w.h.get(
            "/api/dashboard/summary?from=2027-01-15&to=2027-01-15",
            Some(&w.a.read),
        )
        .await;
    assert_eq!(
        s["totalTokens"],
        155 + 11 + 500 + 1000,
        "e1 at 23:59 is the 14th"
    );

    let utc = world_in(chrono_tz::UTC).await;
    let (_, s) = utc
        .h
        .get(
            "/api/dashboard/summary?from=2027-01-15&to=2027-01-15",
            Some(&utc.a.read),
        )
        .await;
    assert_eq!(
        s["totalTokens"],
        500 + 1000,
        "16:01Z is still the 14th in UTC"
    );
    assert_eq!(s["range"]["timeZone"], "UTC");

    // UTC+5:30: 15:59Z, 16:01Z and 16:05Z all land in 21:00–22:00 local.
    let india = world_in(chrono_tz::Asia::Kolkata).await;
    let (_, ts) = india
        .h
        .get("/api/dashboard/timeseries", Some(&india.a.read))
        .await;
    assert_eq!(
        ts["buckets"],
        json!(["2027-01-13", "2027-01-14", "2027-01-15"])
    );
    assert_eq!(totals(&ts["series"][0]["points"]), [22, 576, 1500]);
    let (_, hm) = india
        .h
        .get(
            "/api/dashboard/heatmap?kind=hour_weekday",
            Some(&india.a.read),
        )
        .await;
    let cell = |weekday: i64, hour: i64| {
        hm["cells"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["weekday"] == weekday && c["hour"] == hour)
            .map(|c| c["totalTokens"].as_i64().unwrap())
    };
    assert_eq!(cell(3, 21), Some(576));
    assert_eq!(cell(4, 6), Some(1000));
    assert_eq!(cell(4, 7), Some(500));
}

#[tokio::test]
async fn filters_narrow_every_figure() {
    let w = world().await;
    let (_, s) =
        w.h.get("/api/dashboard/summary?clients=qoder-intl", Some(&w.a.read))
            .await;
    assert_eq!(s["totalTokens"], 500);
    assert_eq!(s["precision"], "estimated");
    assert!(s["byModel"][0].get("decodeTps").is_none());
    assert_eq!(s["costUsd"], Value::Null);
    let path = format!("/api/dashboard/summary?devices={}", w.b.id);
    let (_, s) = w.h.get(&path, Some(&w.a.read)).await;
    assert_eq!(s["totalTokens"], 1000);
    assert_eq!(s["precision"], "measured");
    assert!(model(&s, "m1").get("decodeTps").is_none());
    let (_, s) =
        w.h.get("/api/dashboard/summary?deviceScope=other", Some(&w.b.read))
            .await;
    assert!(model(&s, "m1").get("decodeTps").is_none());
    let (_, s) =
        w.h.get(
            "/api/dashboard/summary?models=m1,m2&clients=codex",
            Some(&w.a.read),
        )
        .await;
    assert_eq!(s["totalTokens"], 1576);

    for bad in [
        "/api/dashboard/summary?form=2027-01-01",
        "/api/dashboard/summary?from=2027-01-02&to=2027-01-01",
        "/api/dashboard/summary?from=yesterday",
        "/api/dashboard/summary?clients=a&clients=b",
        "/api/dashboard/timeseries?bucket=minute",
        "/api/dashboard/timeseries?groupBy=user",
        "/api/dashboard/timeseries?limit=0",
        "/api/dashboard/timeseries?bucket=hour&from=2026-01-01&to=2026-12-31",
        "/api/dashboard/heatmap?kind=pie",
        "/api/dashboard/sessions?sort=name",
        "/api/dashboard/sessions?cursor=-1",
        "/api/dashboard/sessions?limit=1000",
    ] {
        assert_eq!(
            w.h.get(bad, Some(&w.a.read)).await.0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
}

#[tokio::test]
async fn device_scope_filters_every_dashboard_and_composes_with_explicit_devices() {
    let w = world().await;
    for (scope, total) in [("current", 1098), ("other", 1000)] {
        let (_, summary) =
            w.h.get(
                &format!("/api/dashboard/summary?deviceScope={scope}"),
                Some(&w.a.read),
            )
            .await;
        assert_eq!(summary["totalTokens"], total, "{scope}");
        let (_, sessions) =
            w.h.get(
                &format!("/api/dashboard/sessions?deviceScope={scope}"),
                Some(&w.a.read),
            )
            .await;
        assert!(
            sessions["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .all(|session| (session["deviceId"] == w.a.id) == (scope == "current")),
            "{scope}: {sessions}"
        );
        let (_, devices) =
            w.h.get(
                &format!("/api/dashboard/devices?deviceScope={scope}"),
                Some(&w.a.read),
            )
            .await;
        let listed = devices["devices"].as_array().unwrap();
        assert_eq!(listed.len(), 1, "{scope}: {devices}");
        assert_eq!((listed[0]["deviceId"] == w.a.id), scope == "current");
        assert_eq!(devices["usage"][0]["totalTokens"], total);
        let (_, series) =
            w.h.get(
                &format!("/api/dashboard/timeseries?deviceScope={scope}"),
                Some(&w.a.read),
            )
            .await;
        assert_eq!(
            series["series"][0]["points"]
                .as_array()
                .unwrap()
                .iter()
                .map(|point| point["totalTokens"].as_i64().unwrap())
                .sum::<i64>(),
            total
        );
        let (_, heat) =
            w.h.get(
                &format!("/api/dashboard/heatmap?deviceScope={scope}"),
                Some(&w.a.read),
            )
            .await;
        assert_eq!(
            heat["days"]
                .as_array()
                .unwrap()
                .iter()
                .map(|day| day["totalTokens"].as_i64().unwrap())
                .sum::<i64>(),
            total
        );
    }
    let (_, summary) =
        w.h.get("/api/dashboard/summary?deviceScope=all", Some(&w.a.read))
            .await;
    assert_eq!(summary["totalTokens"], 2098);
    let path = format!(
        "/api/dashboard/summary?deviceScope=other&devices={}",
        w.b.id
    );
    let (_, other) = w.h.get(&path, Some(&w.a.read)).await;
    assert_eq!(other["totalTokens"], 1000);
    let path = format!(
        "/api/dashboard/summary?deviceScope=current&devices={}",
        w.b.id
    );
    let (_, impossible) = w.h.get(&path, Some(&w.a.read)).await;
    assert_eq!(impossible["totalTokens"], 0);
}

#[tokio::test]
async fn timeseries_buckets_are_dense_and_ranked() {
    let w = world().await;
    let (status, t) =
        w.h.get(
            "/api/dashboard/timeseries?from=2027-01-13&to=2027-01-15&groupBy=client",
            Some(&w.a.read),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{t}");
    assert_eq!(
        t["buckets"],
        json!(["2027-01-13", "2027-01-14", "2027-01-15"])
    );
    let series = t["series"].as_array().unwrap();
    assert_eq!(series[0]["key"], "codex");
    assert_eq!(totals(&series[0]["points"]), [0, 410, 1166]);
    assert_eq!(totals(&series[1]["points"]), [0, 0, 500]);
    assert_eq!(totals(&series[2]["points"]), [22, 0, 0]);

    let (_, t) =
        w.h.get(
            "/api/dashboard/timeseries?from=2027-01-13&to=2027-01-15&groupBy=client&limit=1",
            Some(&w.a.read),
        )
        .await;
    let series = t["series"].as_array().unwrap();
    assert_eq!(series.len(), 2);
    assert_eq!(series[1]["key"], "__other__");
    assert_eq!(totals(&series[1]["points"]), [22, 0, 500]);

    let (_, t) =
        w.h.get(
            "/api/dashboard/timeseries?bucket=hour&from=2027-01-15&to=2027-01-15",
            Some(&w.a.read),
        )
        .await;
    assert_eq!(t["buckets"].as_array().unwrap().len(), 24);
    assert_eq!(t["buckets"][0], "2027-01-15T00:00");
    let points = totals(&t["series"][0]["points"]);
    assert_eq!((points[0], points[9], points[10]), (166, 1000, 500));

    let (_, t) =
        w.h.get("/api/dashboard/timeseries?bucket=week", Some(&w.a.read))
            .await;
    assert_eq!(t["buckets"], json!(["2027-01-11"]), "weeks start on Monday");
    let (_, t) =
        w.h.get("/api/dashboard/timeseries?bucket=month", Some(&w.a.read))
            .await;
    assert_eq!(t["buckets"], json!(["2027-01"]));
    assert_eq!(totals(&t["series"][0]["points"]), [2098]);
}

#[tokio::test]
async fn heatmaps_use_local_days_and_hours() {
    let w = world().await;
    let (_, m) =
        w.h.get("/api/dashboard/heatmap?kind=calendar", Some(&w.a.read))
            .await;
    assert_eq!(totals(&m["days"]), [22, 410, 1666]);
    assert_eq!(m["maxTotalTokens"], 1666);
    let (_, m) =
        w.h.get("/api/dashboard/heatmap?kind=hour_weekday", Some(&w.a.read))
            .await;
    let cells = m["cells"].as_array().unwrap();
    assert_eq!(cells.len(), 7 * 24);
    let at =
        |weekday: usize, hour: usize| cells[weekday * 24 + hour]["totalTokens"].as_i64().unwrap();
    assert_eq!(at(3, 23), 410, "Thursday 23:59");
    assert_eq!(at(4, 0), 166);
    assert_eq!(at(4, 9), 1000);
    assert_eq!(at(4, 10), 500);
    assert_eq!(at(2, 11), 22);
    assert_eq!(
        cells
            .iter()
            .map(|c| c["totalTokens"].as_i64().unwrap())
            .sum::<i64>(),
        2098
    );
}

#[tokio::test]
async fn sessions_group_subagents_sort_and_page() {
    let w = world().await;
    let (status, page) =
        w.h.get(
            "/api/dashboard/sessions?sort=tokens&limit=2",
            Some(&w.a.read),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["total"], 4);
    assert_eq!(page["nextCursor"], "2");
    let first = &page["sessions"][0];
    assert!(first.get("decodeTps").is_none());
    assert_eq!(
        (first["deviceId"].as_str(), first["totalTokens"].as_i64()),
        (Some(w.b.id.as_str()), Some(1000))
    );
    let parent = &page["sessions"][1];
    assert_eq!(parent["sessionId"], "s1");
    assert!(parent.get("decodeTps").is_none());
    assert_eq!(parent["totalTokens"], 576);
    assert_eq!(parent["subagentCount"], 1);
    assert_eq!(parent["turnCount"], 1);
    assert_eq!(parent["models"], json!(["m1", "m2"]));
    assert_eq!(parent["startedAt"], "2027-01-14T15:59:00.000Z");

    let (_, rest) =
        w.h.get(
            "/api/dashboard/sessions?sort=tokens&limit=2&cursor=2",
            Some(&w.a.read),
        )
        .await;
    assert_eq!(totals(&rest["sessions"]), [500, 22]);
    assert!(
        rest["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s.get("decodeTps").is_none())
    );
    assert_eq!(rest["nextCursor"], Value::Null);

    let (_, recent) = w.h.get("/api/dashboard/sessions", Some(&w.a.read)).await;
    assert_eq!(recent["sessions"][0]["client"], "qoder-intl");
    assert_eq!(recent["sessions"][0]["credits"], 2.5);

    let search = |q: &'static str| {
        let h = &w.h;
        let token = w.a.read.clone();
        async move {
            let (_, page) = h
                .get(&format!("/api/dashboard/sessions?q={q}"), Some(&token))
                .await;
            page["total"].as_i64().unwrap()
        }
    };
    assert_eq!(search("SUB").await, 1, "child session ids are searchable");
    assert_eq!(search("auto").await, 1, "so are models");
    assert_eq!(search("%25").await, 0, "wildcards are literal");
    assert_eq!(search("s1").await, 2);
}

#[tokio::test]
async fn sessions_expose_titles_and_projects_and_filter_them() {
    let w = world().await;
    let mut named = event(
        "named-session",
        "codex",
        "named",
        None,
        "m1",
        "2027-01-15T03:00:00Z",
        [10, 2, 3],
        Some(0.01),
        "measured",
        true,
    );
    named["sessionTitle"] = json!("整理本地日记");
    named["projectHash"] = json!("a".repeat(64));
    named["projectLabel"] = json!("TokenLens");
    let (status, _) =
        w.h.ingest(
            &w.a.ingest,
            &envelope(&w.a.id, "metadata", "g1", vec![named]),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    let (_, page) =
        w.h.get("/api/dashboard/sessions?q=日记", Some(&w.a.read))
            .await;
    assert_eq!(page["total"], 1);
    assert_eq!(page["sessions"][0]["title"], "整理本地日记");
    assert_eq!(page["sessions"][0]["projectLabel"], "TokenLens");

    let (_, filtered) =
        w.h.get(
            &format!("/api/dashboard/sessions?projects={}", "a".repeat(64)),
            Some(&w.a.read),
        )
        .await;
    assert_eq!(filtered["total"], 1);
    let (_, options) = w.h.get("/api/dashboard/filters", Some(&w.a.read)).await;
    assert!(
        options["projects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|project| project["label"] == "TokenLens")
    );
}

#[tokio::test]
async fn session_list_uses_latest_event_title_not_lexicographic_maximum() {
    let w = world().await;
    let mut older = event(
        "rename",
        "codex",
        "rename-root",
        None,
        "m1",
        "2027-01-15T03:00:00Z",
        [10, 2, 3],
        Some(0.01),
        "measured",
        true,
    );
    older["sessionTitle"] = json!("Z older title");
    let mut latest = event(
        "rename-latest",
        "codex",
        "rename-root",
        None,
        "m1",
        "2027-01-15T04:00:00Z",
        [20, 4, 6],
        Some(0.01),
        "measured",
        true,
    );
    latest["sessionTitle"] = json!("A latest title");
    let (status, _) =
        w.h.ingest(
            &w.a.ingest,
            &envelope(&w.a.id, "rename", "g1", vec![older, latest]),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, page) =
        w.h.get("/api/dashboard/sessions?q=rename-root", Some(&w.a.read))
            .await;
    assert_eq!(page["total"], 1);
    assert_eq!(page["sessions"][0]["title"], "A latest title");
    assert_eq!(page["sessions"][0]["totalTokens"], 45);
    let key = page["sessions"][0]["sessionKey"].as_str().unwrap();
    let (_, detail) =
        w.h.get(&format!("/api/dashboard/sessions/{key}"), Some(&w.a.read))
            .await;
    assert_eq!(detail["session"]["title"], "A latest title");
    assert_eq!(detail["session"]["totalTokens"], 45);
    assert!(detail.get("subagentCostShare").is_none());
}
#[tokio::test]
async fn session_detail_lists_turns_without_content() {
    let w = world().await;
    let (_, page) =
        w.h.get("/api/dashboard/sessions?q=sub", Some(&w.a.read))
            .await;
    let key = page["sessions"][0]["sessionKey"]
        .as_str()
        .unwrap()
        .to_owned();
    // Detail ignores range filters: it is always the whole session.
    let (status, d) =
        w.h.get(&format!("/api/dashboard/sessions/{key}"), Some(&w.a.read))
            .await;
    assert_eq!(status, StatusCode::OK, "{d}");
    assert_eq!(d["session"]["totalTokens"], 576);
    assert_eq!(d["session"]["turnCount"], 1);
    let turns = d["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2);
    assert_eq!(
        (turns[0]["index"].as_i64(), turns[0]["totalTokens"].as_i64()),
        (Some(1), Some(565))
    );
    assert_eq!(turns[0]["models"], json!(["m1", "m2"]));
    assert_eq!(turns[0]["durationMs"], 2000);
    assert_eq!(turns[0]["durationComplete"], true);
    assert_eq!(turns[0]["isSubagent"], false);
    assert_eq!(turns[1]["isSubagent"], true);
    assert_eq!(turns[1]["subagentSessionId"], "s1-sub");
    assert_eq!(d["subagents"][0]["sessionId"], "s1-sub");
    assert_eq!(d["truncated"], false);
    assert!(d.get("subagentCostShare").is_none()); // Unpriced root event.
    let text = d.to_string();
    for forbidden in ["prompt", "content", "title", "path"] {
        assert!(!text.contains(forbidden), "{forbidden}");
    }
    for missing in ["nope", "ZGV2X3gfY29kZXgfczE"] {
        let (status, _) =
            w.h.get(
                &format!("/api/dashboard/sessions/{missing}"),
                Some(&w.a.read),
            )
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
    }
    let (status, _) =
        w.h.get(
            &format!("/api/dashboard/sessions/{key}?from=2027-01-01"),
            Some(&w.a.read),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn session_detail_tracks_duration_completeness_per_turn_and_stream() {
    let h = Harness::start().await;
    let device = h.pair().await;
    let samples = [
        ("root", true, Some(900)),
        ("complete-child", true, Some(100)),
        ("incomplete-child", true, None),
        ("root", false, None),
        ("complete-child", false, Some(200)),
        ("incomplete-child", false, Some(400)),
        ("root", true, Some(0)),
        ("root", true, None),
        ("root", false, None),
        ("root", true, Some(300)),
        ("root", false, Some(100)), // Replaced with a negative duration below.
        ("root", true, Some(100)),  // Replaced to force overflow below.
        ("root", false, Some(1)),
        ("root", true, Some(500)),
    ];
    let events = samples
        .into_iter()
        .enumerate()
        .map(|(i, (session, turn, duration))| {
            let mut sample = event(
                &format!("duration-{i}"),
                "codex",
                session,
                (session != "root").then_some("root"),
                "m1",
                &format!("2027-01-15T03:{i:02}:00Z"),
                [10, 2, 0],
                None,
                "measured",
                turn,
            );
            if let Some(duration) = duration {
                sample["durationMs"] = json!(duration);
            } else {
                sample.as_object_mut().unwrap().remove("durationMs");
            }
            sample
        })
        .collect();
    let (status, body) = h
        .ingest(
            &device.ingest,
            &envelope(&device.id, "durations", "g1", events),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // Seed values outside the ingest limits into the fixture's temporary database.
    let conn = h.side_db();
    for (seed, duration) in [("duration-10", -1), ("duration-11", i64::MAX)] {
        assert_eq!(
            conn.execute(
                "UPDATE usage_events SET duration_ms = ?1 WHERE event_key = ?2",
                rusqlite::params![duration, secrets::sha256_hex(seed)],
            )
            .unwrap(),
            1
        );
    }

    let key = tokenlens_server::dashboard::session_key(&device.id, "codex", "root");
    let (status, detail) = h
        .get(
            &format!("/api/dashboard/sessions/{key}"),
            Some(&device.read),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{detail}");
    let (status, summary) = h.get("/api/dashboard/summary", Some(&device.read)).await;
    assert_eq!(status, StatusCode::OK);
    // Child: 4 / 0.3s plus root: 2 / 0.5s. Overflow and negative durations excluded.
    assert!(model(&summary, "m1").get("decodeTps").is_none());
    let (_, page) = h.get("/api/dashboard/sessions", Some(&device.read)).await;
    assert!(page["sessions"][0].get("decodeTps").is_none());
    assert!(detail["session"].get("decodeTps").is_none());
    let turns = detail["turns"].as_array().unwrap();
    let expected = [
        (None, Some(900), false),
        (Some("complete-child"), Some(300), true),
        (Some("incomplete-child"), Some(400), false),
        (None, Some(0), false),
        (None, None, false),
        (None, Some(299), false),
        (None, Some(i64::MAX), false),
        (None, Some(500), true),
    ];
    assert_eq!(turns.len(), expected.len());
    for (turn, (subagent, duration, complete)) in turns.iter().zip(expected) {
        assert_eq!(turn["subagentSessionId"].as_str(), subagent, "{turn}");
        assert_eq!(
            turn.get("durationMs"),
            duration.map(|ms| json!(ms)).as_ref(),
            "{turn}"
        );
        assert_eq!(turn["durationComplete"], complete, "{turn}");
    }
}

fn model<'a>(summary: &'a Value, key: &str) -> &'a Value {
    summary["byModel"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["key"] == key)
        .unwrap()
}

#[tokio::test]
async fn model_decode_speed_uses_measured_calls_and_selected_filters() {
    let h = Harness::start().await;
    let a = h.pair().await;
    let project = "a".repeat(64);
    // (session, is_turn_start, model, output, reasoning, decode_ms, ttft_ms, precision)
    let samples = [
        ("root", true, "m1", 100, 20, 1000, 300, "measured"),
        ("root", false, "m2", 80, 20, 2000, 100, "measured"),
        ("root", true, "m1", 200, 20, 2000, 700, "measured"),
        ("child", true, "m1", 120, 20, 1000, 200, "measured"),
        ("root", false, "m2", 20, 20, 800, 0, "measured"),
        ("root", true, "m1", 200, 20, 2000, 500, "measured"),
        ("root", true, "m1", 700, 20, 1100, 100, "measured"),
        ("root", false, "m2", 50, 0, 500, 0, "unknown"),
        ("root", true, "zero", 0, 0, 100, 50, "measured"),
        ("root", true, "unknown", 120, 0, 100, 50, "unknown"),
    ];
    let events = samples
        .into_iter()
        .enumerate()
        .map(
            |(i, (sid, start, id, output, reasoning, ms, ttft, precision))| {
                let mut e = event(
                    &format!("speed-{i}"),
                    "dsh",
                    sid,
                    (sid == "child").then_some("root"),
                    id,
                    "2027-01-14T15:59:00Z",
                    [1000, output, 10_000],
                    Some(0.25),
                    precision,
                    start,
                );
                e["ts"] = json!(utc("2027-01-14T15:59:00Z") + i as i64 * 60_000);
                e["reasoning"] = json!(reasoning);
                if precision == "measured" {
                    e["decodeMs"] = json!(ms);
                    e["decodeTokens"] = json!(output + reasoning);
                    e["ttftMs"] = json!(ttft);
                }
                if i == 6 {
                    e["toolMs"] = json!(250);
                }
                if id == "m1" && sid == "root" {
                    e["projectHash"] = json!(project);
                    e["projectLabel"] = json!("Example");
                }
                e
            },
        )
        .collect();
    let (status, body) = h
        .ingest(&a.ingest, &envelope(&a.id, "speed", "g1", events))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let close = |actual: &Value, expected: f64| {
        let value = actual.as_f64().expect("number");
        assert!((value - expected).abs() < 1e-9, "{value} != {expected}");
    };
    let (_, s) = h.get("/api/dashboard/summary", Some(&a.read)).await;
    // m1: (120 + 220 + 140 + 220 + 720) / 7.1 s; m2: (100 + 40) / 2.8 s.
    close(&model(&s, "m1")["decodeTps"], 200.0);
    close(&model(&s, "m2")["decodeTps"], 50.0);
    assert!(s["byClient"][0].get("decodeTps").is_none());
    assert_eq!(model(&s, "zero")["decodeTps"], 0.0);
    assert!(model(&s, "unknown").get("decodeTps").is_none());

    // Filters change both the numerator and denominator with the selected events.
    let (_, s) = h
        .get(
            "/api/dashboard/summary?from=2027-01-15&models=m1",
            Some(&a.read),
        )
        .await;
    close(&model(&s, "m1")["decodeTps"], 1300.0 * 1000.0 / 6100.0);
    let (_, s) = h
        .get("/api/dashboard/summary?to=2027-01-14", Some(&a.read))
        .await;
    assert_eq!(model(&s, "m1")["outputTokens"], 100);
    close(&model(&s, "m1")["decodeTps"], 120.0);
    let (_, s) = h
        .get(
            &format!("/api/dashboard/summary?projects={project}&models=m1&from=2027-01-15"),
            Some(&a.read),
        )
        .await;
    close(&model(&s, "m1")["decodeTps"], 1160.0 * 1000.0 / 5100.0);
    let (_, s) = h
        .get(
            "/api/dashboard/summary?projects=__none__&models=m2",
            Some(&a.read),
        )
        .await;
    close(&model(&s, "m2")["decodeTps"], 50.0);

    // The list and drawer use the main session only: (120 + 100 + 220 + 40 + 220 + 720 + 0) / 9 s.
    let key = tokenlens_server::dashboard::session_key(&a.id, "dsh", "root");
    let (_, detail) = h
        .get(&format!("/api/dashboard/sessions/{key}"), Some(&a.read))
        .await;
    let main_tps = 1420.0 * 1000.0 / 9000.0;
    close(&detail["session"]["decodeTps"], main_tps);
    for query in ["", "?to=2027-01-14&models=m1", "?q=child&models=m1"] {
        let (status, page) = h
            .get(&format!("/api/dashboard/sessions{query}"), Some(&a.read))
            .await;
        assert_eq!(status, StatusCode::OK);
        close(&page["sessions"][0]["decodeTps"], main_tps);
    }
    let turns = detail["turns"].as_array().unwrap();
    let turn = turns
        .iter()
        .find(|t| t["decodeTokens"] == json!(720))
        .expect("720-token turn");
    assert_eq!(turn["decodeMs"], 1100);
    assert_eq!(turn["ttftMs"], 100);
    assert_eq!(turn["ttftSteps"], 1);
    assert_eq!(turn["toolMs"], 250);
    let zero_turn = turns
        .iter()
        .find(|t| t["decodeTokens"] == json!(0))
        .expect("zero-token turn");
    assert_eq!(zero_turn["decodeMs"], 100);
    assert!(
        turns
            .iter()
            .any(|t| t.get("decodeTokens").is_none() && t["models"] == json!(["unknown"]))
    );
}

#[tokio::test]
async fn subagent_share_needs_a_positive_fully_priced_session_before_rounding() {
    let h = Harness::start().await;
    let a = h.pair().await;
    let events = ["root", "child-a", "child-b"]
        .into_iter()
        .map(|sid| {
            event(
                sid,
                "codex",
                sid,
                (sid != "root").then_some("root"),
                "m1",
                "2027-01-15T03:00:00Z",
                [10, 2, 0],
                Some(0.0000004),
                "measured",
                true,
            )
        })
        .collect();
    let (status, body) = h
        .ingest(&a.ingest, &envelope(&a.id, "share", "g1", events))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let key = tokenlens_server::dashboard::session_key(&a.id, "codex", "root");
    let path = format!("/api/dashboard/sessions/{key}");
    let (status, d) = h.get(&path, Some(&a.read)).await;
    assert_eq!(status, StatusCode::OK, "{d}");
    assert_eq!(d["subagents"][0]["costUsd"], 0.0);
    assert!((d["subagentCostShare"].as_f64().unwrap() - 2.0 / 3.0).abs() < 1e-9);
    let db = h.side_db();
    for (sql, expected) in [
        (
            "UPDATE usage_events SET price_status='partial' WHERE session_id='root'",
            None,
        ),
        (
            "UPDATE usage_events SET price_status='reported',cost_usd=0",
            None,
        ),
        (
            "UPDATE usage_events SET cost_usd=1 WHERE session_id='root'",
            Some(0.0),
        ),
        (
            "UPDATE usage_events SET credits=1 WHERE session_id='child-a'",
            None,
        ),
        (
            "UPDATE usage_events SET credits=NULL, cost_usd=NULL WHERE session_id='child-a'",
            None,
        ),
    ] {
        db.execute(sql, []).unwrap();
        let (status, d) = h.get(&path, Some(&a.read)).await;
        assert_eq!(status, StatusCode::OK, "{d}");
        assert_eq!(
            d.get("subagentCostShare"),
            expected.map(|fraction| json!(fraction)).as_ref(),
            "{sql}"
        );
    }

    // Make every event priced again, then exceed the turn limit.
    db.execute("UPDATE usage_events SET cost_usd=1", [])
        .unwrap();
    db.execute(
        "WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i < ?1)
         INSERT INTO usage_events (tenant_id,device_id,event_key,client,session_id,model_id,ts,
             input,output,cache_read,cache_write,reasoning,cost_usd,cost_source,precision,
             collector_version,tokscale_rev,scan_generation,ingested_at,updated_at,is_turn_start,duration_ms)
         SELECT tenant_id,device_id,printf('%064x',i),client,session_id,model_id,ts+i,
                input,output,cache_read,cache_write,reasoning,cost_usd,cost_source,precision,
                collector_version,tokscale_rev,scan_generation,ingested_at,updated_at,1,100
         FROM usage_events, ids WHERE session_id='root'",
        [tokenlens_server::dashboard::MAX_TURNS],
    ).unwrap();
    let (status, d) = h.get(&path, Some(&a.read)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(d["truncated"], true);
    assert!(d.get("subagentCostShare").is_none());
    assert!(d["session"].get("decodeTps").is_none());
    let (_, page) = h.get("/api/dashboard/sessions", Some(&a.read)).await;
    assert!(page["sessions"][0].get("decodeTps").is_none());
}

#[tokio::test]
async fn session_speed_counts_implicit_turns_and_child_events_toward_detail_limits() {
    use tokenlens_server::dashboard::{MAX_SESSION_EVENTS, MAX_TURNS};
    let h = Harness::start().await;
    let device = h.pair().await;
    let db = h.side_db();
    // No explicit first turn in either stream. The main event alone yields 8 tok/s.
    db.execute(
        "WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i < ?1)
         INSERT INTO usage_events (tenant_id, device_id, event_key, client, session_id, parent_session_id,
           model_id, ts, input, output, cache_read, cache_write, reasoning, cost_source, precision,
           collector_version, tokscale_rev, scan_generation, ingested_at, updated_at, is_turn_start, duration_ms,
           decode_ms, decode_tokens)
         SELECT 'tenant_personal', ?2, printf('%064x',i), 'dsh',
           CASE WHEN i=1 THEN 'root' ELSE 'child' END, CASE WHEN i>1 THEN 'root' END,
           'm', ?3+i, 10, CASE WHEN i=1 THEN 8 ELSE 40 END, 0, 0, 0, 'synthetic', 'measured',
           '1', 'rev', 'g1', ?3, ?3, i>2 AND i<=?4, 1000,
           1000, CASE WHEN i=1 THEN 8 ELSE 40 END FROM ids",
        rusqlite::params![MAX_SESSION_EVENTS + 1, device.id, utc("2027-01-14T12:00:00Z"), MAX_TURNS],
    ).unwrap();
    for (count, turns, expected) in [
        (MAX_SESSION_EVENTS, MAX_TURNS, Some(8.0)),
        (MAX_SESSION_EVENTS, MAX_TURNS + 1, None),
        (MAX_SESSION_EVENTS + 1, MAX_TURNS, None),
    ] {
        db.execute(
            "UPDATE usage_events SET counted = event_key <= printf('%064x', ?1),
             is_turn_start = event_key > printf('%064x', 2) AND event_key <= printf('%064x', ?2)",
            rusqlite::params![count, turns],
        )
        .unwrap();
        let (status, page) = h.get("/api/dashboard/sessions", Some(&device.read)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(page["total"], 1);
        assert_eq!(
            page["sessions"][0]
                .get("decodeTps")
                .map(|v| v.as_f64().unwrap()),
            expected
        );
    }
}

#[tokio::test]
async fn devices_report_coverage_and_connection() {
    let w = world().await;
    let (status, _) =
        w.h.post(
            "/api/ingest/heartbeat",
            Some(&w.a.ingest),
            serde_json::to_vec(&heartbeat(&w.a.id)).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let mut still_uploading = heartbeat(&w.b.id);
    still_uploading["backfillComplete"] = json!(false);
    let (status, _) =
        w.h.post(
            "/api/ingest/heartbeat",
            Some(&w.b.ingest),
            serde_json::to_vec(&still_uploading).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let silent = w.h.pair().await;
    let (_, d) = w.h.get("/api/dashboard/devices", Some(&w.a.read)).await;
    let devices = d["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 3);
    let a = &devices[0];
    let find = |id: &str| devices.iter().find(|d| d["deviceId"] == id).unwrap();
    assert_eq!(a["deviceId"], w.a.id.as_str());
    assert_eq!(
        (
            a["isCurrent"].as_bool(),
            find(&w.b.id)["isCurrent"].as_bool()
        ),
        (Some(true), Some(false))
    );
    assert_eq!(a["connection"], "online");
    assert_eq!(a["backfillComplete"], true);
    assert_eq!(a["outdated"], false);
    assert_eq!(a["osName"], "macOS");
    assert_eq!(a["clients"].as_array().unwrap().len(), 3);
    assert_eq!(
        find(&w.b.id)["connection"],
        "online",
        "an upload counts as contact"
    );
    assert_eq!(
        find(&silent.id)["connection"],
        "offline",
        "never seen is waiting, not lost"
    );
    assert_eq!(d["usage"][0]["totalTokens"], 1098);
    assert_eq!(totals(&d["usage"][0]["byClient"]), [576, 500, 22]);
    assert_eq!(
        d["clients"],
        json!(["claude", "codex", "qoder-intl", "zcode"])
    );
    let codes = |d: &Value| {
        d["caveats"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["code"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert!(codes(&d).contains(&"client_error".to_owned()));
    let backfill = d["caveats"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["code"] == "backfill_incomplete")
        .map(|c| c["deviceId"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(backfill, [w.b.id.as_str()]);
    assert!(!codes(&d).contains(&"device_long_offline".to_owned()));

    w.h.clock
        .advance_ms(tokenlens_server::dashboard::ONLINE_WINDOW_MS + 1);
    let (_, d) = w.h.get("/api/dashboard/devices", Some(&w.a.read)).await;
    assert_eq!(d["devices"][0]["connection"], "offline");
    w.h.clock
        .advance_ms(tokenlens_server::dashboard::LONG_OFFLINE_MS);
    let (_, d) = w.h.get("/api/dashboard/devices", Some(&w.a.read)).await;
    assert_eq!(d["devices"][0]["connection"], "long_offline");
    assert!(codes(&d).contains(&"device_long_offline".to_owned()));
}

async fn act(h: &Harness, id: &str, verb: &str, token: &str) -> StatusCode {
    let path = format!("/api/dashboard/devices/{id}/{verb}");
    h.post(&path, Some(token), Vec::new(), None).await.0
}

#[tokio::test]
async fn devices_can_be_renamed_rotated_and_revoked() {
    let w = world().await;
    let rename = |id: String, name: &'static str| {
        let h = &w.h;
        let token = w.a.read.clone();
        async move {
            h.post(
                &format!("/api/dashboard/devices/{id}/rename"),
                Some(&token),
                serde_json::to_vec(&json!({"displayName": name})).unwrap(),
                None,
            )
            .await
            .0
        }
    };
    assert_eq!(rename(w.b.id.clone(), "  Office PC ").await, StatusCode::OK);
    assert_eq!(rename(w.b.id.clone(), "   ").await, StatusCode::BAD_REQUEST);
    assert_eq!(
        rename("dev_missing".to_owned(), "X").await,
        StatusCode::NOT_FOUND
    );
    let (_, s) =
        w.h.get(
            &format!("/api/dashboard/summary?devices={}", w.b.id),
            Some(&w.a.read),
        )
        .await;
    assert_eq!(s["byDevice"][0]["label"], "Office PC");

    let form_factor = |form_factor: &'static str| {
        serde_json::to_vec(&json!({"formFactor": form_factor})).unwrap()
    };
    let edit_form_factor = |token: String, body: Vec<u8>| {
        let h = &w.h;
        let path = format!("/api/dashboard/devices/{}/form-factor", w.b.id);
        Box::pin(async move { h.post(&path, Some(&token), body, None).await })
    };
    for invalid in [
        form_factor("desktop "),
        form_factor("unknown"),
        serde_json::to_vec(&json!({"formFactor": "laptop", "platform": "windows"})).unwrap(),
        Vec::new(),
    ] {
        let (status, _) = edit_form_factor(w.a.read.clone(), invalid).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    let (status, body) = edit_form_factor(w.a.read.clone(), form_factor("desktop")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["deviceId"], w.b.id);
    assert_eq!(body["formFactor"], "desktop");
    let (_, devices) = w.h.get("/api/dashboard/devices", Some(&w.a.read)).await;
    let edited = devices["devices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|device| device["deviceId"] == w.b.id)
        .unwrap();
    assert_eq!(edited["formFactor"], "desktop");
    assert_eq!(edited["displayName"], "Office PC");
    assert_eq!(
        w.h.count("SELECT COUNT(*) FROM usage_events"),
        6,
        "changing the form factor does not touch usage history"
    );
    assert_eq!(
        w.h.count("SELECT COUNT(*) FROM device_tokens WHERE revoked_at IS NULL"),
        4,
        "both devices retain their existing credentials"
    );
    let (_, summary) = w.h.get("/api/dashboard/summary", Some(&w.a.read)).await;
    assert_eq!(summary["totalTokens"], 2098);
    let (status, _) = edit_form_factor(w.a.ingest.clone(), form_factor("laptop")).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) =
        w.h.post(
            "/api/dashboard/devices/dev_missing/form-factor",
            Some(&w.a.read),
            form_factor("laptop"),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    assert_eq!(
        act(&w.h, &w.b.id, "rotate", &w.a.read).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        act(&w.h, &w.a.id, "rotate", &w.a.ingest).await,
        StatusCode::UNAUTHORIZED
    );
    let response =
        w.h.http
            .post(format!(
                "{}/api/dashboard/devices/{}/rotate",
                w.h.base, w.a.id
            ))
            .bearer_auth(&w.a.read)
            .send()
            .await
            .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let fresh = response.json::<Value>().await.unwrap();
    let (new_read, new_ingest) = (
        fresh["readToken"].as_str().unwrap(),
        fresh["ingestToken"].as_str().unwrap(),
    );
    assert_eq!(
        w.h.get("/api/dashboard/health", Some(&w.a.read)).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        w.h.get("/api/dashboard/health", Some(new_read)).await.0,
        StatusCode::OK
    );
    let beat = serde_json::to_vec(&heartbeat(&w.a.id)).unwrap();
    assert_eq!(
        w.h.post(
            "/api/ingest/heartbeat",
            Some(&w.a.ingest),
            beat.clone(),
            None
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        w.h.post("/api/ingest/heartbeat", Some(new_ingest), beat, None)
            .await
            .0,
        StatusCode::OK
    );

    assert_eq!(act(&w.h, &w.b.id, "revoke", new_read).await, StatusCode::OK);
    assert_eq!(
        act(&w.h, &w.b.id, "revoke", new_read).await,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        w.h.get("/api/dashboard/health", Some(&w.b.read)).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (_, d) = w.h.get("/api/dashboard/devices", Some(new_read)).await;
    assert_eq!(d["devices"].as_array().unwrap().len(), 1);
    let (_, s) = w.h.get("/api/dashboard/summary", Some(new_read)).await;
    assert_eq!(s["totalTokens"], 2098, "a revoked device's history stays");
}

#[tokio::test]
async fn a_re_paired_computer_counts_each_event_once() {
    let w = world().await;
    assert_eq!(
        act(&w.h, &w.b.id, "revoke", &w.a.read).await,
        StatusCode::OK
    );
    w.h.clock.advance_ms(60_000);
    let c = w.h.pair().await;
    let again = |seed: &str, input: u64| {
        event(
            seed,
            "codex",
            "s1",
            None,
            "m1",
            "2027-01-15T01:00:00Z",
            [input, 0, 0],
            Some(1.0),
            "measured",
            true,
        )
    };
    let (status, body) =
        w.h.ingest(
            &c.ingest,
            &envelope(
                &c.id,
                "batch-c",
                "g1",
                vec![again("b1", 1000), again("c1", 7)],
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["accepted"], 2, "stored per device as before");
    let by_device = |s: &Value| {
        s["byDevice"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| {
                (
                    d["key"].as_str().unwrap().to_owned(),
                    d["totalTokens"].as_i64().unwrap(),
                )
            })
            .collect::<Vec<_>>()
    };
    let (_, s) = w.h.get("/api/dashboard/summary", Some(&w.a.read)).await;
    assert_eq!(s["totalTokens"], 2098 + 7);
    // Two root models, an m1 child, and two zero-output m1 turns. The old
    // device's re-uploaded m1 turn contributes no additional time.
    assert!(model(&s, "m1").get("decodeTps").is_none());
    assert_eq!(s["messageCount"], 7);
    assert_eq!(
        by_device(&s),
        [(w.a.id.clone(), 1098), (c.id.clone(), 1007)],
        "the active replacement owns the shared event"
    );

    // Two active devices with the same event: the older one owns it.
    let (status, _) =
        w.h.ingest(
            &w.a.ingest,
            &envelope(&w.a.id, "batch-a2", "g1", vec![again("c1", 7)]),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, s) = w.h.get("/api/dashboard/summary", Some(&w.a.read)).await;
    assert_eq!(s["totalTokens"], 2098 + 7);
    // Two root models, an m1 child, and two zero-output m1 turns. The old
    // device's re-uploaded m1 turn contributes no additional time.
    assert!(model(&s, "m1").get("decodeTps").is_none());
    assert_eq!(
        by_device(&s),
        [(w.a.id.clone(), 1105), (c.id.clone(), 1000)]
    );
    let (_, d) = w.h.get("/api/dashboard/sessions", Some(&w.a.read)).await;
    let session_total = d["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|session| session["totalTokens"].as_i64().unwrap())
        .sum::<i64>();
    assert_eq!(session_total, 2098 + 7);
}

#[tokio::test]
async fn health_and_filter_options() {
    let w = world().await;
    let (_, health) = w.h.get("/api/dashboard/health", Some(&w.a.read)).await;
    assert_eq!(health["eventCount"], 6);
    assert_eq!(health["deviceCount"], 2);
    assert_eq!(
        health["schemaVersion"],
        tokenlens_server::db::MIGRATIONS.last().unwrap().version
    );
    assert_eq!(health["timeZone"], "Asia/Shanghai");
    assert!(
        health.get("databaseBytes").is_none(),
        "the file size would reveal other tenants"
    );
    assert!(health["lastIngestAt"].is_string());
    let (_, options) = w.h.get("/api/dashboard/filters", Some(&w.a.read)).await;
    assert_eq!(
        options["clients"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["key"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["codex", "qoder-intl", "zcode"]
    );
    assert_eq!(options["devices"].as_array().unwrap().len(), 2);
    assert_eq!(options["firstEventDate"], "2027-01-13");
}

#[tokio::test]
async fn none_project_filter_comma_models_long_buckets_and_revoked_clients() {
    let h = Harness::start().await;
    let a = h.pair().await;
    let revoked = h.pair().await;

    let mut no_project = event(
        "np-1",
        "codex",
        "sess-comma",
        None,
        "provider/model,v1",
        "2027-01-15T01:00:00Z",
        [100, 0, 0],
        Some(0.5),
        "measured",
        true,
    );
    no_project["sessionTitle"] = json!("Comma model session");

    let proj_a = "a".repeat(64);
    let mut named_project = event(
        "wp-1",
        "codex",
        "sess-named",
        None,
        "gpt-5",
        "2027-01-15T02:00:00Z",
        [250, 0, 0],
        Some(1.0),
        "measured",
        true,
    );
    named_project["projectHash"] = json!(proj_a);
    named_project["projectLabel"] = json!("Project A");

    let revoked_event = event(
        "rev-1",
        "legacy-only-client",
        "sess-revoked",
        None,
        "legacy-model",
        "2027-01-15T03:00:00Z",
        [50, 0, 0],
        Some(0.2),
        "measured",
        true,
    );

    let (status, ingested) = h
        .ingest(
            &a.ingest,
            &envelope(&a.id, "b-a", "g1", vec![no_project, named_project]),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ingested["accepted"], 2);
    let (status, _) = h
        .ingest(
            &revoked.ingest,
            &envelope(&revoked.id, "b-rev", "g1", vec![revoked_event]),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = h
        .post(
            &format!("/api/dashboard/devices/{}/revoke", revoked.id),
            Some(&a.read),
            b"{}".to_vec(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    let (status, none_summary) = h
        .get("/api/dashboard/summary?projects=__none__", Some(&a.read))
        .await;
    assert_eq!(status, StatusCode::OK, "{none_summary}");
    assert_eq!(none_summary["totalTokens"], 150);

    let (status, both_summary) = h
        .get(
            &format!("/api/dashboard/summary?projects=__none__,{proj_a}"),
            Some(&a.read),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{both_summary}");
    assert_eq!(both_summary["totalTokens"], 400);

    let (status, long_month) = h
        .get(
            "/api/dashboard/timeseries?bucket=month&from=2005-01-01&to=2030-12-31",
            Some(&a.read),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{long_month}");
    assert_eq!(long_month["buckets"].as_array().unwrap().len(), 26 * 12);

    let (status, long_week) = h
        .get(
            "/api/dashboard/timeseries?bucket=week&from=2005-01-01&to=2030-12-31",
            Some(&a.read),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{long_week}");

    let (status, sessions) = h.get("/api/dashboard/sessions", Some(&a.read)).await;
    assert_eq!(status, StatusCode::OK, "{sessions}");
    let comma_session = sessions["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["sessionId"] == "sess-comma")
        .expect("comma session");
    assert_eq!(comma_session["models"], json!(["provider/model,v1"]));
    assert_eq!(comma_session["title"], "Comma model session");

    let (status, devices) = h.get("/api/dashboard/devices", Some(&a.read)).await;
    assert_eq!(status, StatusCode::OK, "{devices}");
    let listed_clients: Vec<&str> = devices["clients"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c.as_str().unwrap())
        .collect();
    assert!(!listed_clients.contains(&"legacy-only-client"));
}
