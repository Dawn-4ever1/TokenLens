mod common;

use chrono::DateTime;
use common::{Device, Harness, START_MS, envelope, fixture_events};
use reqwest::{StatusCode, header};
use rusqlite::params;
use serde_json::{Value, json};
use tokenlens_server::{accounts, clock::Clock, db, secrets};

const PATH: &str = "/api/account/leaderboard";
const TODAY: &str = "/api/account/leaderboard?period=today";

async fn login(h: &Harness, email: &str) -> String {
    let (token, status, body) = h.login(email).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    token
}

async fn board(h: &Harness, session: &str, path: &str) -> Value {
    let response = h
        .http
        .get(format!("{}{path}", h.base))
        .bearer_auth(session)
        .send()
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let status = response.status();
    let body: Value = response.json().await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn join(h: &Harness, session: &str, joined: bool) {
    let response = h
        .http
        .post(format!("{}{PATH}", h.base))
        .bearer_auth(session)
        .json(&json!({"joined": joined}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let status = response.status();
    let body: Value = response.json().await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, json!({"joined": joined}));
}

fn event(key: u64, ts: i64, tokens: u64) -> Value {
    // T106's measured fixture is a timed DSH event. Generic leaderboard
    // samples belong to "other" and must be safe to relabel as any client.
    let mut event = fixture_events().remove(0);
    event["client"] = json!("synthetic-client");
    for name in ["decodeMs", "decodeTokens", "ttftMs", "toolMs"] {
        event.as_object_mut().unwrap().remove(name);
    }
    event["eventKey"] = json!(format!("{key:064x}"));
    event["ts"] = json!(ts);
    event["input"] = json!(tokens);
    for name in [
        "output",
        "cacheRead",
        "cacheWrite",
        "cacheWrite1h",
        "reasoning",
    ] {
        event[name] = json!(0);
    }
    event
}

async fn upload(h: &Harness, dev: &Device, name: &str, events: Vec<Value>) {
    let (status, reply) = h
        .ingest(&dev.ingest, &envelope(&dev.id, name, "g1", events))
        .await;
    assert_eq!(status, StatusCode::OK, "{reply}");
    assert_eq!(reply["rejected"], json!([]), "{reply}");
}

fn ms(time: &str) -> i64 {
    DateTime::parse_from_rfc3339(time)
        .unwrap()
        .timestamp_millis()
}

#[tokio::test]
async fn access_is_account_only_and_the_contract_rejects_extras() {
    let h = Harness::start().await;
    let session = login(&h, "rank-private@example.com").await;
    let device = h.add_device_with_session(&session).await;
    for token in [None, Some(&device.read), Some(&device.ingest)] {
        let mut read = h.http.get(format!("{}{TODAY}", h.base));
        let mut write = h.http.post(format!("{}{PATH}", h.base));
        if let Some(token) = token {
            read = read.bearer_auth(token);
            write = write.bearer_auth(token);
        }
        for response in [
            read.send().await.unwrap(),
            write.json(&json!({"joined": true})).send().await.unwrap(),
        ] {
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
    }
    for suffix in [
        "",
        "?period=all",
        "?period=today&period=week",
        "?period=today&deviceId=mac",
    ] {
        let response = h
            .http
            .get(format!("{}{PATH}{suffix}", h.base))
            .bearer_auth(&session)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{suffix}");
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    }
    for body in [
        r#"{"joined":true,"totalTokens":1}"#,
        r#"{"joined":true,"alias":"name"}"#,
        r#"{"joined":"true"}"#,
        r#"{"joined":false,"joined":true}"#,
        r#"{"joined":true,"shareTools":null}"#,
        r#"{"joined":true,"shareTools":1}"#,
        r#"{"joined":true,"shareTools":"true"}"#,
        r#"{"joined":true,"toolTokens":{"codex":1}}"#,
        r#"{"joined":false,"shareTools":true}"#,
        "[true]",
        "{}",
    ] {
        let (status, _) = h
            .post(PATH, Some(&session), body.as_bytes().to_vec(), None)
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    }
    let (status, _) = h
        .post(
            &format!("{PATH}?period=today"),
            Some(&session),
            br#"{"joined":true}"#.to_vec(),
            None,
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let cookie = format!("tokenlens_session={session}");
    let response = h
        .http
        .get(format!("{}{TODAY}", h.base))
        .header(header::COOKIE, &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response = h
        .http
        .post(format!("{}{PATH}", h.base))
        .header(header::COOKIE, &cookie)
        .header(header::CONTENT_TYPE, "text/plain")
        .body(r#"{"joined":true}"#)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_memberships"), 0);

    // Existing session retirement and expiration both deny reads and writes.
    let (status, _) = h
        .post("/api/auth/logout", Some(&session), b"{}".to_vec(), None)
        .await;
    assert_eq!(status, StatusCode::OK);
    let expired = login(&h, "rank-expired@example.com").await;
    h.clock.advance_ms(accounts::SESSION_TTL_MS);
    for token in [session, expired] {
        assert_eq!(h.get(TODAY, Some(&token)).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(
            h.post(PATH, Some(&token), br#"{"joined":true}"#.to_vec(), None)
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );
    }
}

#[tokio::test]
async fn consent_is_idempotent_and_a_space_counts_deduplicated_prejoin_usage() {
    let h = Harness::start().await;
    let owner = login(&h, "rank-owner@example.com").await;
    let viewer = login(&h, "rank-viewer@example.com").await;
    let a = h.add_device_with_session(&owner).await;
    let b = h.add_device_with_session(&owner).await;
    let private = h.add_device_with_session(&viewer).await;
    let mut shared = event(10, START_MS, 100);
    shared["output"] = json!(20);
    shared["cacheRead"] = json!(80);
    shared["cacheWrite"] = json!(10);
    shared["cacheWrite1h"] = json!(5);
    shared["reasoning"] = json!(4);
    upload(&h, &a, "a", vec![shared.clone()]).await;
    upload(&h, &b, "b", vec![shared, event(11, START_MS, 7)]).await;
    upload(&h, &private, "private", vec![event(10, START_MS, 1_000)]).await;
    assert_eq!(
        h.count("SELECT COUNT(*) FROM usage_events WHERE counted = 0"),
        1
    );

    let unjoined = board(&h, &viewer, TODAY).await;
    assert_eq!(
        unjoined,
        json!({"period":"today","from":"2027-01-15","to":"2027-01-15","timeZone":"Asia/Shanghai",
            "joined":false,"alias":null,"participantCount":0,"entries":[],"me":null,
            "supportsProfiles":true,"supportsToolUsage":true,"shareTools":false})
    );
    join(&h, &owner, true).await;
    let own = board(&h, &owner, TODAY).await;
    let alias = own["alias"].clone();
    assert!(alias.as_str().unwrap().starts_with("TL-"));
    let row = json!({"rank":1,"alias":alias,"totalTokens":221,"isMe":true,
        "toolTokens":{"claude":0,"codex":0,"antigravity":0,"dsh":0,"zcode":0,
                      "qoder":0,"opencode":0,"cursor":0,"other":221}});
    assert_eq!(own["shareTools"], false);
    assert_eq!(own["me"], row);
    assert_eq!(own["entries"], json!([row]));
    join(&h, &owner, true).await;
    assert_eq!(board(&h, &owner, TODAY).await, own);

    let public = board(&h, &viewer, TODAY).await;
    assert_eq!(public["participantCount"], 1);
    assert_eq!(public["joined"], false);
    assert_eq!(public["alias"], Value::Null);
    assert_eq!(public["me"], Value::Null);
    assert_eq!(
        public["entries"],
        json!([{"rank":1,"alias":alias,"totalTokens":221,"isMe":false}])
    );

    join(&h, &owner, false).await;
    assert_eq!(board(&h, &viewer, TODAY).await, unjoined);
    join(&h, &owner, false).await;
    join(&h, &owner, true).await;
    let rejoined = board(&h, &owner, TODAY).await;
    assert_ne!(rejoined["alias"], alias);
    assert_eq!(rejoined["me"]["totalTokens"], 221);
    upload(&h, &b, "b-next", vec![event(12, START_MS, 3)]).await;
    assert_eq!(board(&h, &owner, TODAY).await["me"]["totalTokens"], 224);
    let conn = h.side_db();
    conn.execute(
        "UPDATE tenants SET revoked_at = ?1 WHERE id =
         (SELECT tenant_id FROM accounts WHERE email = 'rank-owner@example.com')",
        [START_MS],
    )
    .unwrap();
    assert_eq!(h.get(TODAY, Some(&owner)).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(board(&h, &viewer, TODAY).await, unjoined);
}

#[tokio::test]
async fn ranges_use_local_days_mondays_months_and_dst() {
    let h = Harness::start_in(chrono_tz::America::Los_Angeles).await;
    // Harness::login advances the clock before issuing the session.
    h.clock
        .advance_ms(ms("2027-03-16T07:30:00Z") - START_MS - accounts::SEND_INTERVAL_MS - 1);
    let token = login(&h, "rank-range@example.com").await;
    let dev = h.add_device_with_session(&token).await;
    join(&h, &token, true).await;
    let empty = board(&h, &token, TODAY).await;
    assert_eq!(empty["joined"], true);
    assert!(empty["alias"].is_string());
    assert_eq!(empty["participantCount"], 0);
    assert_eq!(empty["me"], Value::Null);

    let samples = [
        ("2027-03-01T07:59:59.999Z", 64),
        ("2027-03-01T08:00:00Z", 32),
        ("2027-03-14T08:00:00Z", 16),
        ("2027-03-15T06:59:59.999Z", 8),
        ("2027-03-15T07:00:00Z", 4),
        ("2027-03-16T07:00:00Z", 2),
        ("2027-03-16T07:30:00Z", 1),
        ("2027-03-16T07:30:00.001Z", 256),
        ("2027-03-17T07:00:00Z", 128),
    ];
    let events = samples
        .iter()
        .enumerate()
        .map(|(i, (ts, amount))| event(i as u64, ms(ts), *amount))
        .collect();
    upload(&h, &dev, "ranges", events).await;
    for (period, from, total) in [
        ("today", "2027-03-16", 3),
        ("week", "2027-03-15", 7),
        ("month", "2027-03-01", 63),
    ] {
        let response = board(&h, &token, &format!("{PATH}?period={period}")).await;
        assert_eq!(response["period"], period);
        assert_eq!(response["from"], from);
        assert_eq!(response["to"], "2027-03-16");
        assert_eq!(response["timeZone"], "America/Los_Angeles");
        assert_eq!(response["me"]["totalTokens"], total);
        assert_eq!(response["me"]["toolTokens"]["other"], total);
    }
}

#[tokio::test]
async fn ties_keep_the_same_rank_and_the_viewer_sees_self_beyond_the_top_fifty() {
    let h = Harness::start().await;
    let own = login(&h, "rank-low@example.com").await;
    let observer = login(&h, "rank-observer@example.com").await;
    let dev = h.add_device_with_session(&own).await;
    upload(&h, &dev, "own", vec![event(1, START_MS, 1)]).await;
    join(&h, &own, true).await;
    for i in 0..52 {
        let conn = h.side_db();
        let account = format!("fixture-account-{i}");
        let tenant =
            db::create_tenant(&conn, &format!("rank-fixture-{i}"), "Fixture", START_MS).unwrap();
        conn.execute(
            "INSERT INTO accounts (id, email, tenant_id, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![
                account,
                format!("rank-fixture-{i}@example.com"),
                tenant,
                START_MS
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO leaderboard_memberships (account_id, alias) VALUES (?1, ?2)",
            params![account, format!("Fixture-{i:02}")],
        )
        .unwrap();
        let device = h.pair_in(&tenant).await;
        // The same event key in different spaces is counted separately.
        upload(
            &h,
            &device,
            &format!("rank-{i}"),
            vec![event(1, START_MS, if i < 2 { 9 } else { 2 })],
        )
        .await;
    }
    let own_board = board(&h, &own, TODAY).await;
    assert_eq!(own_board["participantCount"], 53);
    let rows = own_board["entries"].as_array().unwrap();
    assert_eq!(rows.len(), 50);
    assert_eq!(
        rows[0],
        json!({"rank":1,"alias":"Fixture-00","totalTokens":9,"isMe":false})
    );
    assert_eq!(
        rows[1],
        json!({"rank":1,"alias":"Fixture-01","totalTokens":9,"isMe":false})
    );
    assert_eq!(
        rows[2],
        json!({"rank":3,"alias":"Fixture-02","totalTokens":2,"isMe":false})
    );
    assert_eq!(rows[49]["alias"], "Fixture-49");
    assert_eq!(own_board["me"]["rank"], 53);
    assert_eq!(own_board["me"]["isMe"], true);
    assert_eq!(own_board["me"]["toolTokens"]["other"], 1);
    let public = board(&h, &observer, TODAY).await;
    assert_eq!(public["entries"].as_array().unwrap(), rows);
    assert_eq!(public["me"], Value::Null);
    assert_eq!(board(&h, &own, TODAY).await, own_board);

    // Test the wire budget at the storage limit, regardless of how small
    // the encoder makes ordinary photos. The caller is outside the top 50.
    let max_avatar = format!("data:image/jpeg;base64,{}", "A".repeat(12_264));
    let conn = h.side_db();
    conn.execute(
        "INSERT INTO leaderboard_public_ids (account_id, public_id)
         SELECT account_id, printf('TLID-%012d', row_number() OVER (ORDER BY account_id))
         FROM leaderboard_memberships",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO leaderboard_profiles (account_id, provider, display_name, avatar)
         SELECT account_id, 'custom', '装饰', ?1 FROM leaderboard_memberships",
        [&max_avatar],
    )
    .unwrap();
    let response = h
        .http
        .get(format!("{}{TODAY}", h.base))
        .bearer_auth(&own)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = response.bytes().await.unwrap();
    assert!(bytes.len() < 1024 * 1024, "{}", bytes.len());
    let public: Value = serde_json::from_slice(&bytes).unwrap();
    let rows = public["entries"].as_array().unwrap();
    assert_eq!(rows.len(), 50);
    assert!(
        rows.iter()
            .all(|row| row["profile"]["avatar"] == max_avatar)
    );
    assert_eq!(public["me"]["rank"], 53);
    assert_eq!(public["me"]["profile"], public["profile"]);
    assert_eq!(public["profile"]["avatar"], max_avatar);
}

#[tokio::test]
async fn out_of_range_usage_does_not_break_other_scores() {
    let h = Harness::start().await;
    let first = login(&h, "rank-first@example.com").await;
    let dev = h.add_device_with_session(&first).await;
    // A batch of valid counters can exceed SQLite's signed-integer sum range.
    let max_counter = (1_u64 << 53) - 1;
    let events = (0..205)
        .map(|key| {
            let mut large = event(key, START_MS, max_counter);
            for name in ["output", "cacheRead", "cacheWrite", "reasoning"] {
                large[name] = json!(max_counter);
            }
            large
        })
        .collect();
    upload(&h, &dev, "huge", events).await;
    join(&h, &first, true).await;
    let second = login(&h, "rank-ok@example.com").await;
    let other = h.add_device_with_session(&second).await;
    upload(&h, &other, "other", vec![event(1, START_MS, max_counter)]).await;
    join(&h, &second, true).await;
    let results = board(&h, &second, TODAY).await;
    assert_eq!(results["participantCount"], 1);
    assert_eq!(results["me"]["totalTokens"], max_counter);
    assert_eq!(results["me"]["toolTokens"]["other"], max_counter);
    assert!(board(&h, &first, TODAY).await["me"].is_null());
}

#[tokio::test]
async fn a_shared_space_cannot_be_published_by_one_account() {
    let h = Harness::start().await;
    let first = login(&h, "rank-first@example.com").await;
    let dev = h.add_device_with_session(&first).await;
    upload(&h, &dev, "initial", vec![event(1, START_MS, 7)]).await;
    let consent = json!({"joined":true, "profile":null, "shareTools":true});
    assert_eq!(
        post_profile(&h, &first, consent.clone()).await.0,
        StatusCode::OK
    );
    assert_eq!(board(&h, &first, TODAY).await["shareTools"], true);
    let conn = h.side_db();
    let second = secrets::new_session();
    conn.execute(
        "INSERT INTO accounts (id, email, tenant_id, created_at)
         SELECT 'second', 'rank-second@example.com', tenant_id, ?1
         FROM accounts WHERE email = 'rank-first@example.com'",
        [START_MS],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO account_sessions (token_hash, account_id, tenant_id, created_at, expires_at)
         SELECT ?1, id, tenant_id, ?2, ?3 FROM accounts WHERE id = 'second'",
        params![
            secrets::sha256_hex(second.expose()),
            START_MS,
            START_MS + accounts::SESSION_TTL_MS
        ],
    )
    .unwrap();
    for session in [first.as_str(), second.expose()] {
        let hidden = board(&h, session, TODAY).await;
        assert_eq!(hidden["participantCount"], 0);
        assert_eq!(hidden["joined"], false);
        assert_eq!(hidden["shareTools"], false);
        assert!(hidden["alias"].is_null());
        assert_eq!(
            post_profile(&h, session, consent.clone()).await.0,
            StatusCode::FORBIDDEN
        );
        let (status, _) = h
            .post(PATH, Some(session), br#"{"joined":true}"#.to_vec(), None)
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        join(&h, session, false).await;
    }
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_memberships"), 0);
}

const PREVIEW: &str = "/api/account/leaderboard/preview";

async fn post_profile(h: &Harness, session: &str, payload: Value) -> (StatusCode, Value) {
    let response = h
        .http
        .post(format!("{}{PATH}", h.base))
        .bearer_auth(session)
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    (response.status(), response.json().await.unwrap())
}

async fn preview(h: &Harness, session: &str) -> Value {
    board(h, session, PREVIEW).await
}

async fn publish(h: &Harness, session: &str, profile: Value) {
    assert_eq!(
        post_profile(h, session, json!({"joined":true,"profile":profile})).await,
        (StatusCode::OK, json!({"joined":true}))
    );
}

#[tokio::test]
async fn tools_are_fixed_deduplicated_buckets_shared_only_by_their_owner() {
    let h = Harness::start().await;
    let owner = login(&h, "tool-owner@example.test").await;
    let viewer = login(&h, "tool-viewer@example.test").await;
    let a = h.add_device_with_session(&owner).await;
    let b = h.add_device_with_session(&owner).await;
    let private = h.add_device_with_session(&viewer).await;
    let clients = [
        "claude",
        "codex",
        "antigravity",
        "antigravity-extension",
        "antigravity-cli",
        "dsh",
        "zcode",
        "qoder",
        "qoder-intl",
        "qoder-cn",
        "qoder-cn-ide",
        "opencode",
        "cursor",
        "private-fixture-client",
        "openclaw",
    ];
    let events: Vec<_> = clients
        .iter()
        .enumerate()
        .map(|(i, client)| {
            let n = i as u64 + 1;
            let mut usage = event(n, START_MS, n);
            usage["client"] = json!(client);
            if *client == "dsh" {
                // Decode tokens describe the output; they are not extra usage.
                usage["input"] = json!(0);
                usage["output"] = json!(n);
                usage["decodeMs"] = json!(1000);
                usage["decodeTokens"] = json!(n);
            }
            usage
        })
        .collect();
    upload(&h, &a, "first", events[..9].to_vec()).await;
    upload(&h, &b, "overlap", events[8..].to_vec()).await;
    upload(&h, &private, "separate", vec![event(1, START_MS, 999)]).await;
    join(&h, &viewer, true).await;
    let consent = json!({"joined":true, "profile":null, "shareTools":true});
    assert_eq!(post_profile(&h, &owner, consent).await.0, StatusCode::OK);
    let tools = json!({"claude":1,"codex":2,"antigravity":12,"dsh":6,"zcode":7,
                       "qoder":38,"opencode":12,"cursor":13,"other":29});
    for period in ["today", "week", "month"] {
        let path = format!("{PATH}?period={period}");
        let own = board(&h, &owner, &path).await;
        assert_eq!(own["shareTools"], true);
        assert_eq!(own["me"], own["entries"][1]);
        assert_eq!(own["me"]["totalTokens"], 120);
        assert_eq!(own["me"]["toolTokens"], tools);
        assert!(own["entries"][0].get("toolTokens").is_none());
        let other = board(&h, &viewer, &path).await;
        assert_eq!(other["shareTools"], false);
        assert_eq!(other["me"]["toolTokens"]["other"], 999);
        assert_eq!(
            other["entries"][1],
            json!({
                "rank":2,"alias":own["alias"],"totalTokens":120,"isMe":false,"toolTokens":tools
            })
        );
        assert!(!other.to_string().contains("private-fixture-client"));
    }
}

#[tokio::test]
async fn sharing_and_profile_changes_commit_together_and_invalidate_stale_edits() {
    let h = Harness::start().await;
    let owner = login(&h, "choice-owner@example.test").await;
    let viewer = login(&h, "choice-viewer@example.test").await;
    let device = h.add_device_with_session(&owner).await;
    upload(&h, &device, "initial", vec![event(1, START_MS, 13)]).await;
    join(&h, &owner, true).await;
    let initial = board(&h, &owner, TODAY).await;
    let mut profile = preview(&h, &owner).await;
    profile["displayName"] = json!("Pine");
    let confirm = json!({"joined":true, "profile":profile,
                         "expectedAlias":initial["alias"], "shareTools":true});
    h.clock.advance_ms(15 * 60 * 1000);
    assert_eq!(
        post_profile(&h, &owner, confirm.clone()).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(board(&h, &owner, TODAY).await, initial);
    assert!(
        board(&h, &viewer, TODAY).await["entries"][0]
            .get("toolTokens")
            .is_none()
    );
    preview(&h, &owner).await;
    assert_eq!(
        post_profile(&h, &owner, confirm.clone()).await.0,
        StatusCode::OK
    );
    let public = board(&h, &owner, TODAY).await;
    assert_eq!(public["profile"], profile);
    assert_eq!(public["shareTools"], true);
    let visible = board(&h, &viewer, TODAY).await;
    assert_eq!(visible["entries"][0]["profile"], profile);
    assert_eq!(visible["entries"][0]["toolTokens"]["other"], 13);
    assert_eq!(
        post_profile(&h, &viewer, confirm).await.0,
        StatusCode::PRECONDITION_FAILED
    );

    // A join dialog opened before publication must not override either choice.
    let late_join = json!({"joined":true, "profile":null, "shareTools":false});
    assert_eq!(
        post_profile(&h, &owner, late_join).await.0,
        StatusCode::PRECONDITION_FAILED
    );
    join(&h, &owner, true).await;
    assert_eq!(board(&h, &owner, TODAY).await, public);
    // A new sign-in provider cannot preview a valid name. The owner can
    // still withdraw consent without losing the previously published profile.
    let changed = add_identity(
        &h,
        "google",
        "choice-google",
        "choice-owner@example.test",
        "contains@example.test",
    );
    assert_eq!(
        h.get(PREVIEW, Some(&changed)).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let revoke = json!({"joined":true, "expectedAlias":public["alias"], "shareTools":false});
    assert_eq!(post_profile(&h, &changed, revoke).await.0, StatusCode::OK);
    let hidden = board(&h, &owner, TODAY).await;
    assert_ne!(hidden["alias"], public["alias"]);
    assert_eq!(hidden["shareTools"], false);
    assert_eq!(hidden["me"]["toolTokens"]["other"], 13);
    let observed = board(&h, &viewer, TODAY).await;
    assert_eq!(observed["entries"][0]["profile"], profile);
    assert!(observed["entries"][0].get("toolTokens").is_none());
    let stale = json!({"joined":true, "profile":null,
                       "expectedAlias":public["alias"], "shareTools":true});
    assert_eq!(
        post_profile(&h, &owner, stale).await.0,
        StatusCode::PRECONDITION_FAILED
    );
    assert_eq!(board(&h, &owner, TODAY).await, hidden);

    let enable = json!({"joined":true, "expectedAlias":hidden["alias"], "shareTools":true});
    assert_eq!(post_profile(&h, &changed, enable).await.0, StatusCode::OK);
    assert_eq!(board(&h, &changed, TODAY).await["profile"], profile);
    publish(&h, &owner, Value::Null).await; // Legacy edit omits the sharing field.
    let anonymous = board(&h, &owner, TODAY).await;
    assert_eq!(anonymous["shareTools"], true);
    let observed = board(&h, &viewer, TODAY).await;
    assert!(observed["entries"][0].get("profile").is_none());
    assert_eq!(observed["entries"][0]["toolTokens"]["other"], 13);
    let stale = json!({"joined":true,"profile":null,
                       "expectedAlias":anonymous["alias"],"shareTools":true});
    join(&h, &owner, false).await;
    assert_eq!(
        post_profile(&h, &owner, stale.clone()).await.0,
        StatusCode::PRECONDITION_FAILED
    );
    assert_eq!(board(&h, &owner, TODAY).await["shareTools"], false);
    assert_eq!(board(&h, &viewer, TODAY).await["entries"], json!([]));
    join(&h, &owner, true).await;
    assert_eq!(
        post_profile(&h, &owner, stale).await.0,
        StatusCode::PRECONDITION_FAILED
    );
    assert_eq!(board(&h, &owner, TODAY).await["shareTools"], false);
    assert!(
        board(&h, &viewer, TODAY).await["entries"][0]
            .get("toolTokens")
            .is_none()
    );
}

fn add_identity(h: &Harness, provider: &str, subject: &str, email: &str, name: &str) -> String {
    accounts::login_with_identity(
        &mut h.side_db(),
        provider,
        subject,
        email,
        Some(name),
        // Rejected by the existing avatar proxy before any network request.
        Some("https://invalid.example/avatar"),
        h.clock.now_ms(),
    )
    .unwrap()
    .session
    .into_inner()
}

#[tokio::test]
async fn preview_is_private_and_membership_transitions_do_not_reuse_aliases() {
    let h = Harness::start().await;
    let owner = login(&h, "profiles-owner@example.com").await;
    let viewer = login(&h, "profiles-observer@example.com").await;
    let device = h.add_device_with_session(&owner).await;
    upload(&h, &device, "profile", vec![event(1, START_MS, 3)]).await;
    let before = board(&h, &owner, TODAY).await;
    assert_eq!(before["supportsProfiles"], true);
    assert_eq!(before["joined"], false);
    assert!(before.get("profile").is_none());
    for (path, token) in [
        (PREVIEW, None),
        (PREVIEW, Some(device.read.as_str())),
        (PREVIEW, Some(device.ingest.as_str())),
    ] {
        let response = h
            .http
            .get(format!("{}{path}", h.base))
            .header(
                header::AUTHORIZATION,
                token.map_or(String::new(), |t| format!("Bearer {t}")),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    }
    assert_eq!(
        h.get(&format!("{PREVIEW}?accountId=other"), Some(&owner))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );

    let mut profile = preview(&h, &owner).await;
    let id = profile["publicId"].as_str().unwrap().to_owned();
    assert_eq!(id.len(), 17);
    assert!(
        id.strip_prefix("TLID-")
            .unwrap()
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_uppercase())
    );
    assert_eq!(
        profile,
        json!({"publicId":id,"provider":"custom","displayName":"","avatar":null})
    );
    assert_ne!(preview(&h, &viewer).await["publicId"], id);
    assert_eq!(board(&h, &owner, TODAY).await, before);
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_memberships"), 0);
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_profiles"), 0);
    profile["displayName"] = json!("  离线测试  ");
    let other_id = post_profile(&h, &viewer, json!({"joined":true,"profile":profile})).await;
    assert_eq!(
        other_id,
        (StatusCode::CONFLICT, json!({"error":"preview_required"}))
    );

    join(&h, &owner, true).await;
    let first_alias = board(&h, &owner, TODAY).await["alias"].clone();
    publish(&h, &owner, profile.clone()).await;
    profile["displayName"] = json!("离线测试");
    let visible = board(&h, &owner, TODAY).await;
    let public_alias = visible["alias"].clone();
    assert_ne!(public_alias, first_alias);
    assert!(!visible.to_string().contains(first_alias.as_str().unwrap()));
    assert_eq!(visible["profile"], profile);
    assert_eq!(visible["entries"][0]["profile"], profile);
    assert_eq!(visible["me"]["profile"], profile);
    assert_eq!(preview(&h, &owner).await, profile);
    let observed = board(&h, &viewer, TODAY).await;
    assert!(observed.get("profile").is_none());
    assert_eq!(observed["entries"][0]["profile"], profile);
    join(&h, &owner, true).await;
    assert_eq!(board(&h, &owner, TODAY).await, visible);

    publish(&h, &owner, Value::Null).await;
    let anonymous = board(&h, &owner, TODAY).await;
    assert_ne!(anonymous["alias"], public_alias);
    assert_ne!(anonymous["alias"], first_alias);
    assert!(anonymous.get("profile").is_none());
    assert!(anonymous["me"].get("profile").is_none());
    let observed = board(&h, &viewer, TODAY).await;
    assert_eq!(
        observed["entries"],
        json!([{"rank":1,"alias":anonymous["alias"],"totalTokens":3,"isMe":false}])
    );
    assert!(!observed.to_string().contains(&id));
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_profiles"), 0);
    // An explicit withdrawal revokes even the pending edit preview.
    assert_eq!(
        post_profile(&h, &owner, json!({"joined":true,"profile":profile}))
            .await
            .0,
        StatusCode::CONFLICT
    );
    let fresh = preview(&h, &owner).await;
    assert_eq!(fresh["publicId"], id);
    assert_eq!(fresh["displayName"], "");
    publish(&h, &owner, profile).await;
    let before_leave = board(&h, &owner, TODAY).await;
    join(&h, &owner, false).await;
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_profiles"), 0);
    assert_eq!(board(&h, &viewer, TODAY).await["entries"], json!([]));
    join(&h, &owner, true).await;
    let rejoined = board(&h, &owner, TODAY).await;
    assert_ne!(rejoined["alias"], before_leave["alias"]);
    assert_ne!(rejoined["alias"], anonymous["alias"]);
    assert!(rejoined.get("profile").is_none());
}

#[tokio::test]
async fn a_stale_settings_dialog_cannot_rejoin_or_modify_a_new_membership() {
    let h = Harness::start().await;
    let owner = login(&h, "stale-settings@example.com").await;
    join(&h, &owner, true).await;
    let old = board(&h, &owner, TODAY).await["alias"].clone();
    join(&h, &owner, false).await;
    let mut profile = preview(&h, &owner).await;
    profile["displayName"] = json!("Pine");
    let stale = json!({"joined":true,"expectedAlias":old,"profile":profile});
    let rejected = (
        StatusCode::PRECONDITION_FAILED,
        json!({"error":"membership_changed"}),
    );
    assert_eq!(post_profile(&h, &owner, stale.clone()).await, rejected);
    assert_eq!(board(&h, &owner, TODAY).await["joined"], false);
    join(&h, &owner, true).await;
    let rejoined = board(&h, &owner, TODAY).await;
    assert_ne!(old, rejoined["alias"]);
    assert_eq!(post_profile(&h, &owner, stale).await, rejected);
    assert_eq!(board(&h, &owner, TODAY).await, rejoined);
    let valid = json!({"joined":true,"expectedAlias":rejoined["alias"],"profile":profile});
    assert_eq!(post_profile(&h, &owner, valid).await.0, StatusCode::OK);
    assert_eq!(board(&h, &owner, TODAY).await["profile"], profile);
}

#[tokio::test]
async fn oauth_publication_requires_exact_bound_identity_and_login_never_mutates_snapshot() {
    let h = Harness::start().await;
    let email = "github-fixture@example.com";
    let github = add_identity(&h, "github", "fixture-gh", email, "verified-fixture");
    let first = preview(&h, &github).await;
    assert_eq!(first["provider"], "github");
    assert_eq!(first["displayName"], "verified-fixture");
    assert!(first["avatar"].is_null());
    let id = first["publicId"].clone();
    for (key, other) in [
        ("publicId", json!("TLID-AAAAAAAAAAAA")),
        ("provider", json!("google")),
        ("provider", json!("custom")),
        ("displayName", json!("someone-else")),
        ("avatar", json!("data:image/jpeg;base64,bm90LWpzdmc=")),
    ] {
        let mut forged = first.clone();
        forged[key] = other;
        assert_eq!(
            post_profile(&h, &github, json!({"joined":true,"profile":forged}))
                .await
                .0,
            StatusCode::CONFLICT,
            "{key}"
        );
    }
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_memberships"), 0);
    add_identity(&h, "github", "fixture-gh", email, "renamed-fixture");
    assert_eq!(
        post_profile(&h, &github, json!({"joined":true,"profile":first}))
            .await
            .0,
        StatusCode::CONFLICT
    );
    let renamed = preview(&h, &github).await;
    assert_eq!(renamed["displayName"], "renamed-fixture");
    assert_eq!(renamed["publicId"], id);
    publish(&h, &github, renamed.clone()).await;
    let no_usage = board(&h, &github, TODAY).await;
    assert_eq!(no_usage["profile"], renamed);
    assert_eq!(no_usage["entries"], json!([]));
    assert!(no_usage["me"].is_null());
    publish(&h, &github, renamed.clone()).await;

    h.clock.advance_ms(1);
    let google = add_identity(&h, "google", "fixture-go", email, "谷歌测试名");
    let changed_provider = preview(&h, &google).await;
    assert_eq!(changed_provider["provider"], "google");
    assert_eq!(changed_provider["displayName"], "谷歌测试名");
    assert_eq!(changed_provider["publicId"], id);
    assert_eq!(board(&h, &google, TODAY).await["profile"], renamed);
    // Switching away and back invalidates a draft even if all labels are identical.
    h.clock.advance_ms(1);
    add_identity(&h, "github", "fixture-gh", email, "renamed-fixture");
    h.clock.advance_ms(1);
    add_identity(&h, "google", "fixture-go", email, "谷歌测试名");
    assert_eq!(
        post_profile(
            &h,
            &google,
            json!({"joined":true,"profile":changed_provider})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(preview(&h, &google).await, changed_provider);
    publish(&h, &google, changed_provider.clone()).await;
    add_identity(&h, "google", "fixture-go", email, "contains@example.com");
    let (status, body) = h.get(PREVIEW, Some(&google)).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body, json!({"error":"profile_unavailable"}));
    assert_eq!(board(&h, &google, TODAY).await["profile"], changed_provider);

    for unsafe_name in [
        "clean\u{202e}look",
        "line\nbreak",
        "a\u{ff20}b",
        "a\u{fe6b}b",
        "a\u{2028}b",
        "",
    ] {
        let session = add_identity(&h, "google", "fixture-go", email, unsafe_name);
        assert_eq!(
            h.get(PREVIEW, Some(&session)).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}

#[tokio::test]
async fn custom_avatar_validation_and_shared_space_revoke_publication_and_drafts() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::{ExtendedColorType, ImageFormat, codecs::jpeg::JpegEncoder};

    fn sample_jpeg(side: u32, meta: &[u8]) -> String {
        let pixels = vec![0x95; (side * side * 3) as usize];
        let mut jpeg = Vec::new();
        JpegEncoder::new(&mut jpeg)
            .encode(&pixels, side, side, ExtendedColorType::Rgb8)
            .unwrap();
        // Add a JPEG comment with a synthetic metadata marker.
        jpeg.splice(
            2..2,
            [0xff, 0xfe, 0, (meta.len() + 2) as u8]
                .into_iter()
                .chain(meta.iter().copied()),
        );
        format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg))
    }

    let h = Harness::start().await;
    let owner = login(&h, "custom-avatar@example.com").await;
    let mut profile = preview(&h, &owner).await;
    for bad in [
        "",
        " ",
        "example@example.com",
        "newline\n",
        "dir\u{2067}ection",
        "一二三四五六七八九十一二三四五六七八九十一二三四五",
    ] {
        profile["displayName"] = json!(bad);
        assert_eq!(
            post_profile(&h, &owner, json!({"joined":true,"profile":profile}))
                .await
                .0,
            StatusCode::BAD_REQUEST,
            "{bad:?}"
        );
    }
    profile["displayName"] = json!("照片");
    for bad in [
        "https://invalid.example/avatar".to_owned(),
        "data:image/png;base64,AAAA".to_owned(),
        "data:image/jpeg;base64,invalid===".to_owned(),
        format!("data:image/jpeg;base64,{}", "A".repeat(12_288)),
        sample_jpeg(32, b"wrong size"),
        sample_jpeg(65, b"too big"),
    ] {
        profile["avatar"] = json!(bad);
        assert_eq!(
            post_profile(&h, &owner, json!({"joined":true,"profile":profile}))
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_memberships"), 0);
    let marker = b"fixture private metadata";
    profile["avatar"] = json!(sample_jpeg(64, marker));
    publish(&h, &owner, profile.clone()).await;
    let own = board(&h, &owner, TODAY).await;
    let avatar = own["profile"]["avatar"].as_str().unwrap();
    // Replay the original JPEG after an interrupted response, without another preview.
    assert_ne!(profile["avatar"], avatar);
    publish(&h, &owner, profile.clone()).await;
    assert_eq!(board(&h, &owner, TODAY).await, own);
    let bytes = STANDARD
        .decode(avatar.strip_prefix("data:image/jpeg;base64,").unwrap())
        .unwrap();
    assert!(avatar.len() <= 12_288);
    assert!(!bytes.windows(marker.len()).any(|part| part == marker));
    let decoded = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg).unwrap();
    assert_eq!((decoded.width(), decoded.height()), (64, 64));
    assert_eq!(preview(&h, &owner).await, own["profile"]);
    profile["avatar"] = Value::Null;
    publish(&h, &owner, profile.clone()).await;
    assert_eq!(board(&h, &owner, TODAY).await["profile"], profile);

    assert_eq!(preview(&h, &owner).await, profile);
    h.side_db()
        .execute(
            "INSERT INTO accounts (id, email, tenant_id, created_at)
         SELECT 'shared-avatar', 'shared-avatar@example.com', tenant_id, ?1
         FROM accounts WHERE email = 'custom-avatar@example.com'",
            [START_MS],
        )
        .unwrap();
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_profiles"), 0);
    assert_eq!(
        h.count("SELECT COUNT(*) FROM leaderboard_profile_previews"),
        0
    );
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_memberships"), 0);
    assert_eq!(h.count("SELECT COUNT(*) FROM leaderboard_public_ids"), 1);
    assert_eq!(h.get(PREVIEW, Some(&owner)).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        post_profile(&h, &owner, json!({"joined":true,"profile":profile}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let after = board(&h, &owner, TODAY).await;
    assert_eq!(after["joined"], false);
    assert!(after.get("profile").is_none());
}

#[tokio::test]
async fn preview_limit_is_per_account_and_never_prevents_leaving() {
    let h = Harness::start().await;
    let owner = login(&h, "preview-limit@example.com").await;
    let other = login(&h, "other-preview@example.com").await;
    join(&h, &owner, true).await;
    for _ in 0..30 {
        preview(&h, &owner).await;
    }
    assert_eq!(
        h.get(PREVIEW, Some(&owner)).await.0,
        StatusCode::TOO_MANY_REQUESTS
    );
    preview(&h, &other).await;
    join(&h, &owner, false).await;
    assert_eq!(board(&h, &owner, TODAY).await["joined"], false);
    h.clock.advance_ms(60_000);
    preview(&h, &owner).await;
}

#[tokio::test]
async fn expired_previews_and_non_object_profiles_cannot_publish() {
    let h = Harness::start().await;
    let owner = login(&h, "profile-expiration@example.com").await;
    let mut draft = preview(&h, &owner).await;
    draft["displayName"] = json!("Test");
    h.clock.advance_ms(15 * 60 * 1000);
    let confirmation = json!({"joined":true,"profile":draft});
    assert_eq!(
        post_profile(&h, &owner, confirmation.clone()).await,
        (StatusCode::CONFLICT, json!({"error":"preview_required"}))
    );
    assert_eq!(board(&h, &owner, TODAY).await["joined"], false);
    db::prune_expired_records(&h.side_db(), h.clock.now_ms()).unwrap();
    assert_eq!(
        h.count("SELECT COUNT(*) FROM leaderboard_profile_previews"),
        0
    );
    assert_eq!(preview(&h, &owner).await["publicId"], draft["publicId"]);
    for malformed in [
        json!([draft["publicId"], "custom", "Test", null]),
        json!({"publicId":draft["publicId"],"provider":"custom","displayName":"Test"}),
        json!({"publicId":draft["publicId"],"provider":"custom","displayName":"Test","avatar":null,"alias":"a"}),
    ] {
        assert_eq!(
            post_profile(&h, &owner, json!({"joined":true,"profile":malformed}))
                .await
                .0,
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(board(&h, &owner, TODAY).await["joined"], false);
    assert_eq!(
        post_profile(&h, &owner, confirmation).await.0,
        StatusCode::OK
    );
}
