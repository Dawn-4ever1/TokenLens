//! End-to-end participation: tool totals are private without separate consent.
mod common;
use common::{Harness, START_MS, envelope};
use reqwest::StatusCode;
use serde_json::{Value, json};
use tokenlens_server::secrets;

const PATH: &str = "/api/account/leaderboard";
async fn set_joined(h: &Harness, session: &str, joined: bool) {
    let value = json!({ "joined": joined });
    let result = h
        .post(PATH, Some(session), value.to_string().into_bytes(), None)
        .await;
    assert_eq!(result, (StatusCode::OK, value));
}
async fn board(h: &Harness, session: &str) -> Value {
    let (status, body) = h.get(&format!("{PATH}?period=week"), Some(session)).await;
    assert_eq!(status, StatusCode::OK);
    body
}

#[tokio::test]
async fn leaderboard_consent_is_per_account_and_does_not_expose_identity() {
    let h = Harness::start().await;
    let alice = h.login("alice@example.com").await.0;
    let bob = h.login("bob@example.com").await.0;
    let device = h.add_device_with_session(&alice).await;
    let event = json!({
        "eventKey": secrets::sha256_hex("board synthetic"), "client":"codex",
        "sessionId":"synthetic-private-session", "modelId":"synthetic-private-model", "ts": START_MS,
        "input":100, "output":11, "cacheRead":50, "cacheWrite":35, "cacheWrite1h":0,
        "reasoning":4, "costSource":"synthetic", "precision":"measured",
        "messageCount":1, "isTurnStart":true, "durationMs":1000
    });
    let batch = envelope(&device.id, "t102-contract", "g1", vec![event]);
    assert_eq!(h.ingest(&device.ingest, &batch).await.0, StatusCode::OK);

    let before = board(&h, &alice).await;
    assert_eq!(before["joined"], false);
    assert_eq!(before["participantCount"], 0);
    assert_eq!(board(&h, &bob).await["entries"], json!([]));
    set_joined(&h, &alice, true).await;
    let own = board(&h, &alice).await;
    let alias = own["alias"].as_str().unwrap();
    assert!(!alias.is_empty() && !alias.contains("alice"));
    assert_eq!(
        own["me"],
        json!({"rank":1,"alias":alias,"totalTokens":200,"isMe":true,
            "toolTokens":{"claude":0,"codex":200,"antigravity":0,"dsh":0,"zcode":0,
                          "qoder":0,"opencode":0,"cursor":0,"other":0}})
    );
    set_joined(&h, &alice, true).await;
    let other = board(&h, &bob).await;
    assert_eq!(
        other["entries"],
        json!([{"rank":1,"alias":alias,"totalTokens":200,"isMe":false}])
    );
    assert_eq!(other["joined"], false);
    assert_eq!(other["me"], Value::Null);
    assert_eq!(other["alias"], Value::Null);
    assert_eq!(other["participantCount"], 1);
    assert_eq!(other["supportsProfiles"], true);
    assert_eq!(other["supportsToolUsage"], true);
    assert_eq!(other["shareTools"], false);
    assert_eq!(other.as_object().unwrap().len(), 12);
    set_joined(&h, &alice, false).await;
    assert_eq!(board(&h, &bob).await["entries"], json!([]));
    set_joined(&h, &alice, true).await;
    assert_ne!(board(&h, &alice).await["alias"], alias);
}
