//! Email-code accounts, one personal space per account, replaceable persistent
//! pairing codes, and the separation between login sessions and device tokens
//! (D049).

mod common;

use common::{Harness, envelope};
use reqwest::StatusCode;
use serde_json::{Value, json};
use tokenlens_server::accounts::SESSION_TTL_MS;
use tokenlens_server::secrets;

fn utc(text: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(text)
        .expect("timestamp")
        .timestamp_millis()
}

fn event(seed: &str, input: u64) -> Value {
    json!({
        "eventKey": secrets::sha256_hex(seed),
        "client": "codex",
        "sessionId": "account-synthetic-session",
        "modelId": "m1",
        "ts": utc("2026-11-01T10:00:00Z"),
        "input": input,
        "output": 0,
        "cacheRead": 0,
        "cacheWrite": 0,
        "cacheWrite1h": 0,
        "reasoning": 0,
        "costSource": "synthetic",
        "precision": "measured",
        "messageCount": 1,
        "isTurnStart": true,
        "durationMs": 1000
    })
}

fn summary_path() -> &'static str {
    "/api/dashboard/summary?from=2026-11-01&to=2026-11-30"
}

#[tokio::test]
async fn one_email_creates_one_space_and_signing_in_again_returns_to_it() {
    let h = Harness::start().await;
    let (session_a, status, body) = h.login("owner@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["email"], "owner@example.com");
    assert!(!session_a.is_empty(), "a session is issued");
    assert!(session_a.starts_with("tls_"));

    // Signing in again with the same address reuses the space.
    let (session_b, status, body) = h.login("OWNER@example.com ").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_ne!(session_a, session_b, "each sign-in gets its own session");

    assert_eq!(h.count("SELECT COUNT(*) FROM accounts"), 1);
    assert_eq!(
        h.count("SELECT COUNT(*) FROM tenants WHERE id <> 'tenant_personal'"),
        1,
        "one personal space per account"
    );
    assert_eq!(
        h.count("SELECT COUNT(*) FROM account_sessions WHERE revoked_at IS NULL"),
        2
    );
}

#[tokio::test]
async fn two_accounts_never_see_each_others_figures() {
    let h = Harness::start().await;
    let (alpha, status, body) = h.login("alpha@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let beta = h.login("beta@example.com").await.0;
    assert_eq!(h.count("SELECT COUNT(*) FROM accounts"), 2);

    let alpha_device = h.add_device_with_session(&alpha).await;
    let beta_device = h.add_device_with_session(&beta).await;
    let (status, body) = h
        .ingest(
            &alpha_device.ingest,
            &envelope(
                &alpha_device.id,
                "a1",
                "g1",
                vec![event("alpha-event", 500)],
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, alpha_summary) = h.get(summary_path(), Some(&alpha_device.read)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(alpha_summary["inputTokens"], 500);
    assert_eq!(alpha_summary["byDevice"].as_array().unwrap().len(), 1);

    let (status, beta_summary) = h.get(summary_path(), Some(&beta_device.read)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(beta_summary["inputTokens"], 0, "no other space's events");
    assert_eq!(beta_summary["byDevice"].as_array().unwrap().len(), 0);

    // The two devices also live in different tenants, not one shared space.
    assert_eq!(
        h.count("SELECT COUNT(DISTINCT tenant_id) FROM devices WHERE revoked_at IS NULL"),
        2
    );
}

#[tokio::test]
async fn a_wrong_expired_or_reused_code_never_signs_in() {
    let h = Harness::start().await;
    let code = h.stage_login_code("careful@example.com");

    let (status, body) = h
        .post(
            "/api/auth/login",
            None,
            serde_json::to_vec(&json!({"email": "careful@example.com", "code": "000000"})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");

    let (status, body) = h
        .post(
            "/api/auth/login",
            None,
            serde_json::to_vec(&json!({"email": "careful@example.com", "code": code})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(h.count("SELECT COUNT(*) FROM accounts"), 1);

    // The same code cannot be replayed.
    let (status, body) = h
        .post(
            "/api/auth/login",
            None,
            serde_json::to_vec(&json!({"email": "careful@example.com", "code": code})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");

    // An expired code is refused and invalidated while preserving send-rate counters.
    let expired = h.stage_login_code("late@example.com");
    h.clock.advance_ms(11 * 60 * 1000);
    let (status, body) = h
        .post(
            "/api/auth/login",
            None,
            serde_json::to_vec(&json!({"email": "late@example.com", "code": expired})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(
        h.count(
            "SELECT COUNT(*) FROM email_challenges WHERE email = 'late@example.com' AND consumed_at IS NULL"
        ),
        0
    );
    assert_eq!(
        h.count(
            "SELECT COUNT(*) FROM email_challenges WHERE email = 'late@example.com' AND consumed_at IS NOT NULL"
        ),
        1
    );
}

#[tokio::test]
async fn the_persistent_code_adds_devices_and_rotation_retires_the_old_one() {
    let h = Harness::start().await;
    let (session, status, body) = h.login("team@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, first) = h.account_pair_code(&session, false).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let code = first["code"].as_str().expect("code").to_owned();
    assert_eq!(first["persistent"], true);

    // Showing it again returns the same code.
    let (status, again) = h.account_pair_code(&session, false).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(again["code"], code.as_str());

    // Two more computers join the same space with that one code.
    let first_device = h.pair_with(&code).await;
    let second_device = h.pair_with(&code).await;
    assert_eq!(
        h.count("SELECT COUNT(DISTINCT tenant_id) FROM devices WHERE revoked_at IS NULL"),
        1
    );
    let (status, body) = h
        .ingest(
            &first_device.ingest,
            &envelope(&first_device.id, "b1", "g1", vec![event("team-1", 40)]),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (_, summary) = h.get(summary_path(), Some(&second_device.read)).await;
    assert_eq!(
        summary["inputTokens"], 40,
        "both computers share the space's figures"
    );

    // Rotating replaces it: the old code stops working at once.
    let (status, rotated) = h.account_pair_code(&session, true).await;
    assert_eq!(status, StatusCode::OK, "{rotated}");
    let new_code = rotated["code"].as_str().expect("new code").to_owned();
    assert_ne!(new_code, code);
    assert_eq!(
        h.claim(&code).await.status(),
        StatusCode::UNAUTHORIZED,
        "the retired code is refused"
    );
    h.pair_with(&new_code).await;
    assert_eq!(
        h.count("SELECT COUNT(DISTINCT tenant_id) FROM devices WHERE revoked_at IS NULL"),
        1,
        "the new code still joins the same space"
    );
}

#[tokio::test]
async fn retrying_a_login_device_binding_returns_the_same_device_not_a_duplicate() {
    let h = Harness::start().await;
    let (session, status, body) = h.login("retry-device@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let request = || {
        serde_json::to_vec(&json!({
            "platform": "macos",
            "formFactor": "desktop",
            "displayName": "Mac mini",
            "clientBindingId": "fixture-installation-request-0001"
        }))
        .unwrap()
    };
    let (first_status, first) = h
        .post("/api/account/devices", Some(&session), request(), None)
        .await;
    assert_eq!(first_status, StatusCode::OK, "{first}");
    let (second_status, second) = h
        .post("/api/account/devices", Some(&session), request(), None)
        .await;
    assert_eq!(second_status, StatusCode::OK, "{second}");
    assert_eq!(second["deviceId"], first["deviceId"]);
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 1);
    assert_eq!(h.count("SELECT COUNT(*) FROM account_device_bindings"), 1);
    assert_eq!(
        h.count("SELECT COUNT(*) FROM device_tokens WHERE revoked_at IS NULL"),
        2
    );

    // Tokens from the earlier response stop working when a retry replaces
    // them, so a lost first response can never leave two active credentials.
    let (status, _) = h
        .get(summary_path(), Some(first["readToken"].as_str().unwrap()))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = h
        .get(summary_path(), Some(second["readToken"].as_str().unwrap()))
        .await;
    assert_eq!(status, StatusCode::OK);

    // A new installation gets a different device, even with identical labels.
    let third = serde_json::to_vec(&json!({
        "platform": "macos", "formFactor": "desktop", "displayName": "Mac mini",
        "clientBindingId": "fixture-installation-request-0002"
    }))
    .unwrap();
    let (status, third) = h
        .post("/api/account/devices", Some(&session), third, None)
        .await;
    assert_eq!(status, StatusCode::OK, "{third}");
    assert_ne!(third["deviceId"], first["deviceId"]);
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 2);

    // The same opaque id in another account is a separate installation, never
    // a way to rotate or read the first account's device credentials.
    let (other, status, _) = h.login("other-space@example.com").await;
    assert_eq!(status, StatusCode::OK);
    let (status, other_device) = h
        .post("/api/account/devices", Some(&other), request(), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{other_device}");
    assert_ne!(other_device["deviceId"], first["deviceId"]);
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 3);
}

#[tokio::test]
async fn signing_out_and_back_in_reuses_the_same_account_device_binding() {
    let h = Harness::start().await;
    let (session, status, _) = h.login("relogin@example.com").await;
    assert_eq!(status, StatusCode::OK);
    let payload = || {
        serde_json::to_vec(&json!({
            "platform": "macos", "formFactor": "desktop", "displayName": "Mac mini",
            "clientBindingId": "stable-local-installation-0001"
        }))
        .unwrap()
    };
    let (_, first) = h
        .post("/api/account/devices", Some(&session), payload(), None)
        .await;
    h.add_device_with_session(&session).await;
    let another = h.add_device_with_session(&session).await;
    let (status, _) = h
        .post(
            &format!("/api/dashboard/devices/{}/revoke", another.id),
            first["readToken"].as_str(),
            serde_json::to_vec(&json!({})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, devices) = h
        .get("/api/dashboard/devices", first["readToken"].as_str())
        .await;
    assert_eq!(status, StatusCode::OK, "{devices}");
    assert_eq!(devices["devices"].as_array().unwrap().len(), 2);
    let (status, body) = h
        .ingest(
            first["ingestToken"].as_str().unwrap(),
            &envelope(
                first["deviceId"].as_str().unwrap(),
                "account-logout-event",
                "g1",
                vec![event("account-logout-session", 7)],
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, _) = h
        .post(
            "/api/auth/logout",
            Some(&session),
            serde_json::to_vec(&json!({})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    // Logging out revokes the account session only. The desktop app discards
    // its own cloud connection; neither cloud device nor its events disappear.
    let (status, devices) = h
        .get("/api/dashboard/devices", first["readToken"].as_str())
        .await;
    assert_eq!(status, StatusCode::OK, "{devices}");
    assert_eq!(devices["devices"].as_array().unwrap().len(), 2);
    let (status, summary) = h.get(summary_path(), first["readToken"].as_str()).await;
    assert_eq!(status, StatusCode::OK, "{summary}");
    assert_eq!(summary["inputTokens"], 7);
    assert_eq!(h.count("SELECT COUNT(*) FROM usage_events"), 1);
    let (next, status, _) = h.login("relogin@example.com").await;
    assert_eq!(status, StatusCode::OK);
    // Changes made from another computer while this one is signed out are
    // authoritative. Do not restore the old device list or its old name.
    let added = h.add_device_with_session(&next).await;
    let (status, _) = h
        .post(
            &format!("/api/dashboard/devices/{}/rename", added.id),
            Some(&added.read),
            serde_json::to_vec(&json!({"displayName": "Added and renamed elsewhere"})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, second) = h
        .post("/api/account/devices", Some(&next), payload(), None)
        .await;
    assert_eq!(second["deviceId"], first["deviceId"]);
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 4);
    assert_eq!(h.count("SELECT COUNT(*) FROM account_device_bindings"), 1);
    let (status, devices) = h
        .get("/api/dashboard/devices", second["readToken"].as_str())
        .await;
    assert_eq!(status, StatusCode::OK, "{devices}");
    let devices = devices["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 3);
    assert!(
        !devices
            .iter()
            .any(|device| device["deviceId"] == another.id)
    );
    assert!(devices.iter().any(|device| device["deviceId"] == added.id
        && device["displayName"] == "Added and renamed elsewhere"));
    let (status, summary) = h.get(summary_path(), second["readToken"].as_str()).await;
    assert_eq!(status, StatusCode::OK, "{summary}");
    assert_eq!(summary["inputTokens"], 7);
}

#[tokio::test]
async fn reconnecting_after_this_computer_was_removed_registers_a_current_device() {
    let h = Harness::start().await;
    let (session, status, _) = h.login("reconnect-current@example.com").await;
    assert_eq!(status, StatusCode::OK);
    let payload = || {
        serde_json::to_vec(&json!({
            "platform": "macos", "formFactor": "desktop", "displayName": "Mac mini",
            "clientBindingId": "stable-but-removed-computer-0001"
        }))
        .unwrap()
    };
    let (status, first) = h
        .post("/api/account/devices", Some(&session), payload(), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let other = h.add_device_with_session(&session).await;
    let (status, _) = h
        .post(
            "/api/auth/logout",
            Some(&session),
            serde_json::to_vec(&json!({})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // Another computer manages the shared space while this one is disconnected.
    let (status, _) = h
        .post(
            &format!(
                "/api/dashboard/devices/{}/revoke",
                first["deviceId"].as_str().unwrap()
            ),
            Some(&other.read),
            serde_json::to_vec(&json!({})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (next, status, _) = h.login("reconnect-current@example.com").await;
    assert_eq!(status, StatusCode::OK);
    let (status, second) = h
        .post("/api/account/devices", Some(&next), payload(), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{second}");
    assert_ne!(second["deviceId"], first["deviceId"]);
    let (status, devices) = h
        .get("/api/dashboard/devices", second["readToken"].as_str())
        .await;
    assert_eq!(status, StatusCode::OK, "{devices}");
    let devices = devices["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 2);
    assert!(
        !devices
            .iter()
            .any(|device| device["deviceId"] == first["deviceId"])
    );
    assert!(
        devices
            .iter()
            .any(|device| device["deviceId"] == second["deviceId"])
    );
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 3);
    let (status, third) = h
        .post("/api/account/devices", Some(&next), payload(), None)
        .await;
    assert_eq!(status, StatusCode::OK, "{third}");
    assert_eq!(third["deviceId"], second["deviceId"]);
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 3);
    assert_eq!(h.count("SELECT COUNT(*) FROM account_device_bindings"), 2);
    assert_eq!(
        h.count("SELECT COUNT(*) FROM devices WHERE revoked_at IS NULL"),
        2
    );
}

#[tokio::test]
async fn device_binding_ids_are_optional_for_legacy_apps_but_validated() {
    let h = Harness::start().await;
    let (session, status, _) = h.login("binding-validation@example.com").await;
    assert_eq!(status, StatusCode::OK);
    // The old request shape stays valid during a rolling upgrade.
    h.add_device_with_session(&session).await;
    for id in ["short", "contains spaces", "bad/slash"] {
        let body = serde_json::to_vec(&json!({
            "platform": "macos", "formFactor": "laptop", "displayName": "Test",
            "clientBindingId": id
        }))
        .unwrap();
        let (status, _) = h
            .post("/api/account/devices", Some(&session), body, None)
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{id}");
    }
    assert_eq!(h.count("SELECT COUNT(*) FROM devices"), 1);
}

#[tokio::test]
async fn a_login_session_cannot_upload_or_read_usage() {
    let h = Harness::start().await;
    let (session, status, body) = h.login("guard@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let device = h.add_device_with_session(&session).await;

    let (status, body) = h
        .ingest(
            &session,
            &envelope(&device.id, "c1", "g1", vec![event("x", 1)]),
        )
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");

    let (status, _) = h.get(summary_path(), Some(&session)).await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "a session is not a read token"
    );

    // Device tokens stay separate too: they cannot act as an account.
    let (status, _) = h.account_pair_code(&device.read, false).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn pairing_code_and_device_endpoints_need_a_login() {
    let h = Harness::start().await;
    for path in ["/api/account/pair-code", "/api/account/devices"] {
        let (status, _) = h
            .post(path, None, serde_json::to_vec(&json!({})).unwrap(), None)
            .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{path}");
    }
    let (status, _) = h.get("/api/auth/me", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Logging out revokes the session for every later request.
    let (session, status, body) = h.login("bye@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = h
        .post(
            "/api/auth/logout",
            Some(&session),
            serde_json::to_vec(&json!({})).unwrap(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, _) = h.get("/api/auth/me", Some(&session)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_avatar_endpoint_needs_a_login_and_an_identity() {
    let h = Harness::start().await;
    let (status, _) = h.get("/api/account/avatar", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // An email-only account has no provider identity to draw a picture from.
    let (session, status, body) = h.login("avatar@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, _) = h.get("/api/account/avatar", Some(&session)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn only_the_active_desktop_session_rolls_forward_until_exactly_30_idle_days() {
    let h = Harness::start().await;
    let (idle, _, _) = h.login("active@example.com").await;
    let (session, _, _) = h.login("active@example.com").await;
    let device = h.add_device_with_session(&session).await;
    let me = "/api/auth/me";
    let expiry = |token: &str| -> i64 {
        h.side_db()
            .query_row(
                "SELECT expires_at FROM account_sessions WHERE token_hash = ?1",
                [secrets::sha256_hex(token)],
                |row| row.get(0),
            )
            .unwrap()
    };
    let original = expiry(&session);
    let idle_deadline = expiry(&idle);
    h.clock.advance_ms(SESSION_TTL_MS / 2);
    assert_eq!(
        h.get(summary_path(), Some(&device.read)).await.0,
        StatusCode::OK
    );
    assert_eq!(
        h.ingest(
            &device.ingest,
            &envelope(&device.id, "b1", "g1", vec![event("active", 5)])
        )
        .await
        .0,
        StatusCode::OK
    );
    let heartbeat = serde_json::to_vec(&common::heartbeat(&device.id)).unwrap();
    assert_eq!(
        h.post(
            "/api/ingest/heartbeat",
            Some(&device.ingest),
            heartbeat,
            None
        )
        .await
        .0,
        StatusCode::OK
    );
    for token in [&device.read, &device.ingest] {
        assert_eq!(h.get(me, Some(token)).await.0, StatusCode::UNAUTHORIZED);
    }
    let uri = format!("{}{me}", h.base);
    assert!(
        h.http
            .head(&uri)
            .bearer_auth(&session)
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    assert!(
        h.http
            .get(&uri)
            .header("cookie", format!("tokenlens_session={session}"))
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    assert_eq!(expiry(&session), original);

    h.clock.advance_ms(SESSION_TTL_MS / 2 - 1);
    let (left, right) = tokio::join!(h.get(me, Some(&session)), h.get(me, Some(&session)));
    assert_eq!((left.0, right.0), (StatusCode::OK, StatusCode::OK));
    let renewed = original + SESSION_TTL_MS - 1;
    assert_eq!(expiry(&session), renewed);
    assert_eq!(expiry(&idle), idle_deadline);
    assert_eq!(h.get(me, Some(&idle)).await.0, StatusCode::UNAUTHORIZED);
    h.clock.advance_ms(-1000);
    assert_eq!(h.get(me, Some(&session)).await.0, StatusCode::OK);
    assert_eq!(expiry(&session), renewed);
    h.clock.advance_ms(1000 + SESSION_TTL_MS);
    assert_eq!(
        h.get(me, Some(&session)).await,
        (StatusCode::UNAUTHORIZED, json!({"error":"unauthorized"}))
    );
    assert_eq!(expiry(&session), renewed);
}

#[tokio::test]
async fn invalid_me_bearers_do_not_require_a_writer() {
    let h = Harness::start().await;
    let (expired, _, _) = h.login("expired@example.test").await;
    h.clock.advance_ms(SESSION_TTL_MS);
    let (revoked, _, _) = h.login("revoked@example.test").await;
    let (status, _) = h
        .post("/api/auth/logout", Some(&revoked), b"{}".to_vec(), None)
        .await;
    assert_eq!(status, StatusCode::OK);

    // Make any attempt to start a second write transaction fail immediately.
    // A WAL reader can still see the previously committed rows.
    h.state
        .db_handle()
        .unwrap()
        .lock()
        .unwrap()
        .busy_timeout(std::time::Duration::ZERO)
        .unwrap();
    let db = h.side_db();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    for token in ["tls_unknown", &expired, &revoked, &"tls_".repeat(40)] {
        assert_eq!(
            h.get("/api/auth/me", Some(token)).await,
            (StatusCode::UNAUTHORIZED, json!({"error":"unauthorized"}))
        );
    }
    db.execute_batch("ROLLBACK").unwrap();
}

#[tokio::test]
async fn a_refresh_racing_logout_cannot_reactivate_the_session() {
    let h = Harness::start().await;
    let (session, _, _) = h.login("retire@example.com").await;
    h.clock.advance_ms(SESSION_TTL_MS - 1);
    let (_, logout) = tokio::join!(
        h.get("/api/auth/me", Some(&session)),
        h.post("/api/auth/logout", Some(&session), b"{}".to_vec(), None)
    );
    assert_eq!(logout.0, StatusCode::OK);
    assert_eq!(
        h.get("/api/auth/me", Some(&session)).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.count("SELECT COUNT(*) FROM account_sessions WHERE revoked_at IS NOT NULL"),
        1
    );
}

#[tokio::test]
async fn a_retired_session_no_longer_opens_the_space() {
    let h = Harness::start().await;
    let (session, status, body) = h.login("expire@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, _) = h.get("/api/auth/me", Some(&session)).await;
    assert_eq!(status, StatusCode::OK);

    h.clock
        .advance_ms(tokenlens_server::accounts::SESSION_TTL_MS + 1);
    let (status, _) = h.get("/api/auth/me", Some(&session)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_database_never_stores_a_plain_login_or_pairing_secret() {
    let h = Harness::start().await;
    let (session, status, body) = h.login("private@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (_, issued) = h.account_pair_code(&session, false).await;
    let code = issued["code"].as_str().expect("code");

    let conn = h.side_db();
    let sessions: Vec<String> = conn
        .prepare("SELECT token_hash FROM account_sessions")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(sessions.iter().all(|hash| hash != &session));

    let stored: Vec<String> = conn
        .prepare("SELECT code_hash || '|' || encrypted_code FROM tenant_pair_secrets")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(!stored.is_empty());
    assert!(
        stored
            .iter()
            .all(|value| !value.contains(&code.replace('-', ""))),
        "neither the hash nor the ciphertext contains the code"
    );
}

#[test]
fn upgrading_binding_history_keeps_active_and_retired_identities_unchanged() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("server.sqlite");
    let v10 = tokenlens_server::db::open_with(&path, &tokenlens_server::db::MIGRATIONS[..10])
        .expect("v10");
    let mut conn = v10.conn;
    let login = tokenlens_server::accounts::stage_code(&conn, "upgrade-binding@example.com", 1)
        .expect("stage");
    let login = tokenlens_server::accounts::login(
        &mut conn,
        "upgrade-binding@example.com",
        login.expose(),
        2,
    )
    .expect("login");
    let device = tokenlens_server::db::NewDevice {
        platform: "macos",
        form_factor: "desktop",
        display_name: "Old identity",
    };
    let active = tokenlens_server::accounts::create_device_for_account(
        &mut conn,
        &login.account.id,
        &login.account.tenant_id,
        3,
        &device,
        Some("upgrade-active-binding-0001"),
    )
    .expect("active");
    let retired = tokenlens_server::accounts::create_device_for_account(
        &mut conn,
        &login.account.id,
        &login.account.tenant_id,
        4,
        &device,
        Some("upgrade-retired-binding-0001"),
    )
    .expect("retired");
    conn.execute(
        "UPDATE devices SET revoked_at = 5 WHERE id = ?1",
        [&retired.device_id],
    )
    .expect("retire");
    let binding_before: Vec<(String, String, String, i64)> = conn
        .prepare("SELECT account_id, client_binding_id, device_id, created_at FROM account_device_bindings ORDER BY client_binding_id")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    drop(conn);

    let upgraded = tokenlens_server::db::open(&path).expect("upgrade binding history");
    assert!(upgraded.backup.is_some());
    assert_eq!(
        tokenlens_server::db::schema_version(&upgraded.conn).unwrap(),
        tokenlens_server::db::MIGRATIONS
            .last()
            .expect("migrations")
            .version
    );
    let binding_after: Vec<(String, String, String, i64)> = upgraded
        .conn
        .prepare("SELECT account_id, client_binding_id, device_id, created_at FROM account_device_bindings ORDER BY client_binding_id")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(binding_after, binding_before);
    assert_eq!(
        upgraded.conn.query_row(
            "SELECT COUNT(*) FROM devices WHERE id = ?1 AND revoked_at IS NOT NULL",
            [&retired.device_id],
            |row| row.get::<_, i64>(0),
        ),
        Ok(1)
    );
    assert!(
        tokenlens_server::db::authenticate(
            &upgraded.conn,
            active.read_token.expose(),
            tokenlens_server::secrets::TokenKind::Read,
            6,
        )
        .is_ok()
    );
}

#[test]
fn upgrading_to_v7_keeps_existing_devices_and_usage_in_the_personal_space() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("server.sqlite");
    // A database exactly as the deployed v6 server leaves it.
    let v6 =
        tokenlens_server::db::open_with(&path, &tokenlens_server::db::MIGRATIONS[..6]).expect("v6");
    let code = tokenlens_server::db::create_pair_code(&v6.conn, 1, None).expect("code");
    let issued = tokenlens_server::secrets::format_pair_code(&code.code).into_inner();
    let mut conn = v6.conn;
    let claimed = tokenlens_server::db::claim_pair_code(
        &mut conn,
        &tokenlens_server::secrets::pair_code_hash(
            &tokenlens_server::secrets::normalize_pair_code(&issued).expect("normalize"),
        ),
        2,
        &tokenlens_server::db::NewDevice {
            platform: "macos",
            form_factor: "laptop",
            display_name: "Old Mac",
        },
    )
    .expect("claim")
    .expect("a valid code claims");
    conn.execute(
        "INSERT INTO usage_events
           (device_id, event_key, client, session_id, model_id, ts, input, output,
            cache_read, cache_write, cache_write_1h, reasoning, cost_source, precision,
            message_count, is_turn_start, collector_version, tokscale_rev,
            scan_generation, ingested_at, updated_at, tenant_id)
         VALUES (?1, 'old-event', 'codex', 's', 'm1', 10, 7, 0, 0, 0, 0, 0,
                 'synthetic', 'measured', 1, 1, '0.5.1', 'synthetic', 'g1', 10, 10,
                 'tenant_personal')",
        rusqlite::params![claimed.device_id],
    )
    .expect("old event");
    drop(conn);

    let upgraded = tokenlens_server::db::open(&path).expect("upgrade to v7");
    assert!(upgraded.backup.is_some(), "a migration backs up first");
    assert_eq!(
        tokenlens_server::db::schema_version(&upgraded.conn).expect("version"),
        tokenlens_server::db::MIGRATIONS.last().unwrap().version
    );
    let count = |sql: &str| -> i64 {
        upgraded
            .conn
            .query_row(sql, [], |row| row.get(0))
            .expect(sql)
    };
    assert_eq!(
        count("SELECT COUNT(*) FROM devices WHERE tenant_id = 'tenant_personal'"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM usage_events WHERE tenant_id = 'tenant_personal'"),
        1
    );
    assert_eq!(
        count("SELECT COUNT(*) FROM accounts"),
        0,
        "no account is invented"
    );
    assert_eq!(count("SELECT COUNT(*) FROM tenant_pair_secrets"), 0);
    // The old device tokens still authenticate after the upgrade.
    let auth = tokenlens_server::db::authenticate(
        &upgraded.conn,
        claimed.read_token.expose(),
        tokenlens_server::secrets::TokenKind::Read,
        3,
    )
    .expect("authenticate");
    assert_eq!(
        auth.map(|context| context.tenant_id).as_deref(),
        Some("tenant_personal")
    );
}

#[test]
fn normalize_email_strips_trailing_dot_and_rejects_multiple_at_signs() {
    use tokenlens_server::accounts::normalize_email;

    assert_eq!(
        normalize_email("  Alice@Example.COM. "),
        Some("alice@example.com".to_owned())
    );
    assert_eq!(normalize_email("a@b@c.com"), None);
    assert_eq!(normalize_email("user@example.com.."), None);
}

#[tokio::test]
async fn email_login_caps_active_sessions_with_deterministic_eviction() {
    let h = Harness::start().await;
    let mut sessions = Vec::new();
    for _ in 0..tokenlens_server::accounts::MAX_SESSIONS_PER_ACCOUNT + 2 {
        let (session, status, body) = h.login("many@example.com").await;
        assert_eq!(status, StatusCode::OK, "{body}");
        sessions.push(session);
        // Move past the hourly email send window while staying well within 30d TTL.
        h.clock
            .advance_ms(tokenlens_server::accounts::SEND_WINDOW_MS + 1);
    }
    assert_eq!(
        h.count("SELECT COUNT(*) FROM account_sessions"),
        tokenlens_server::accounts::MAX_SESSIONS_PER_ACCOUNT as i64
    );
    let (oldest_status, _) = h.get("/api/auth/me", Some(&sessions[0])).await;
    assert_eq!(oldest_status, StatusCode::UNAUTHORIZED);
    let (newest_status, _) = h
        .get(
            "/api/auth/me",
            Some(sessions.last().expect("newest session")),
        )
        .await;
    assert_eq!(newest_status, StatusCode::OK);

    // Tied `created_at` timestamps must only evict the exact overflow count (1).
    let db = h.side_db();
    let (account_id, tenant_id): (String, String) = db
        .query_row(
            "SELECT id, tenant_id FROM accounts WHERE email = 'many@example.com'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("account");
    db.execute("DELETE FROM account_sessions", [])
        .expect("clear");
    let now = tokenlens_server::clock::Clock::now_ms(&h.clock);
    let expires = now + tokenlens_server::accounts::SESSION_TTL_MS;
    for idx in 0..tokenlens_server::accounts::MAX_SESSIONS_PER_ACCOUNT {
        db.execute(
            "INSERT INTO account_sessions (token_hash, account_id, tenant_id, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![format!("{idx:064x}"), account_id, tenant_id, now, expires],
        )
        .expect("seed tied session");
    }
    drop(db);
    let (_new_session, status, body) = h.login("many@example.com").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        h.count("SELECT COUNT(*) FROM account_sessions"),
        tokenlens_server::accounts::MAX_SESSIONS_PER_ACCOUNT as i64,
        "tied timestamps must evict one session, not wipe all tied rows"
    );
}

#[tokio::test]
async fn pairing_code_without_cipher_returns_service_unavailable() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("server.sqlite");
    let opened = tokenlens_server::db::open(&db_path).expect("open");
    let clock = std::sync::Arc::new(tokenlens_server::clock::ManualClock::new(common::START_MS));
    let reader = tokenlens_server::db::open_reader(&db_path).expect("reader");
    let state =
        tokenlens_server::http::AppState::new(opened.conn, clock.clone()).with_reader(reader);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    tokio::spawn(tokenlens_server::serve(
        listener,
        state,
        std::future::pending(),
    ));

    let side = rusqlite::Connection::open(&db_path).expect("side");
    let code =
        tokenlens_server::accounts::stage_code(&side, "nocipher@example.com", common::START_MS)
            .expect("stage")
            .expose()
            .to_owned();
    let http = reqwest::Client::new();
    let login = http
        .post(format!("{base}/api/auth/login"))
        .json(&json!({"email": "nocipher@example.com", "code": code}))
        .send()
        .await
        .expect("login")
        .json::<serde_json::Value>()
        .await
        .expect("json");
    let session = login["session"].as_str().expect("session");
    let resp = http
        .get(format!("{base}/api/account/pair-code"))
        .bearer_auth(session)
        .send()
        .await
        .expect("pair-code");
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
}
