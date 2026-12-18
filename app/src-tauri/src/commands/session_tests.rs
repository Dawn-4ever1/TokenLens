//! Account state transitions use a per-test keychain, a temporary local
//! database and loopback routes. No platform credentials or real log roots.
use super::*;
use collector_core::credentials::{CredentialError, CredentialStore, MemoryStore};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;
use tauri::test::MockRuntime;

const OWNER: &str = "member@example.test";
const OLD: &str = "tls_old_fixture";
const NEW: &str = "tls_new_fixture";

fn login(session: &str) -> SignedIn {
    SignedIn {
        session: session.into(),
        email: OWNER.into(),
        space_name: "Test".into(),
        provider: None,
        display_name: None,
        avatar_url: None,
    }
}

fn device(server: &str) -> Credentials {
    Credentials {
        server_url: server.into(),
        device_id: "dev_original".into(),
        read_token: "tdr_original".into(),
        ingest_token: "tdi_original".into(),
    }
}

fn open(root: &Path, keys: &Arc<Keychain>) -> tauri::App<MockRuntime> {
    std::fs::write(root.join("app-paused"), b"").unwrap();
    let paths = Paths {
        state_dir: root.to_owned(),
        keychain_service: "unused".into(),
        home: Some(root.join("empty-home")),
    };
    tauri::test::mock_builder()
        .manage(AppState::load_with_keychain(paths, keys.clone()))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap()
}

fn fail_session_once(keys: &Keychain) {
    keys.entry
        .get_credential()
        .downcast_ref::<keyring::mock::MockCredential>()
        .unwrap()
        .set_error(keyring::Error::PlatformFailure(Box::new(
            std::io::Error::other("locked"),
        )));
}

#[test]
fn restart_and_keychain_retry_only_restore_a_matching_pair() {
    let root = tempfile::tempdir().unwrap();
    let keys = Arc::new(Keychain::new("unused"));
    let original = device("https://original.example");
    keys.save_session(&original, OLD).unwrap();
    assert_eq!(keys.restore().unwrap(), (None, None));
    for other in [
        device("https://other.example"),
        Credentials {
            device_id: "dev_other".into(),
            ..original.clone()
        },
    ] {
        keys.device.save(&other).unwrap();
        assert_eq!(keys.restore().unwrap(), (Some(other), None));
    }
    keys.device.save(&original).unwrap();
    fail_session_once(&keys);
    let app = open(root.path(), &keys);
    let state = app.state::<AppState>();
    assert_eq!(
        state.collector.live().last_error.as_deref(),
        Some(KEYCHAIN_ERROR)
    );
    assert!(!status(app.handle()).account_expired);
    assert!(state.account_connection().is_none());
    restart_collector(app.handle()).unwrap();
    assert_eq!(
        state.account_connection(),
        Some((OLD.into(), original.clone()))
    );
    assert!(state.collector.live().last_error.is_none());
    keys.entry.set_password("tls_unbound").unwrap();
    assert_eq!(keys.restore().unwrap(), (Some(original.clone()), None));
    keys.delete_session().unwrap();
    assert_eq!(keys.restore().unwrap(), (Some(original), None));
}

#[test]
fn a_bare_hosted_session_from_an_older_version_survives_the_upgrade_once_bound() {
    let hosted = device(crate::account::CLOUD_URL);
    // A later CLI pairing must not adopt an unbound legacy session.
    for server in [
        Some("https://self-hosted.example"),
        Some("https://tokenlens.online.example"),
        None,
    ] {
        let keys = Keychain::new("unused");
        keys.entry.set_password(OLD).unwrap();
        if let Some(server) = server {
            keys.device.save(&device(server)).unwrap();
        }
        assert!(keys.restore().unwrap().1.is_none());
        assert!(matches!(
            keys.entry.get_password(),
            Err(keyring::Error::NoEntry)
        ));
        keys.device.save(&hosted).unwrap();
        assert!(keys.restore().unwrap().1.is_none());
    }
    let keys = Keychain::new("unused");
    keys.entry.set_password(OLD).unwrap();
    keys.device.save(&hosted).unwrap();
    assert_eq!(
        keys.restore().unwrap(),
        (Some(hosted.clone()), Some(OLD.into()))
    );
    // Rewritten in the bound form, so it no longer depends on the device entry.
    assert!(keys.entry.get_password().unwrap().contains("\"server\""));
    keys.device
        .save(&device("https://self-hosted.example"))
        .unwrap();
    assert_eq!(keys.restore().unwrap().1, None);
    keys.device.save(&hosted).unwrap();
    assert_eq!(keys.restore().unwrap().1.as_deref(), Some(OLD));
    // Not a session at all: still ignored.
    keys.entry.set_password("garbage").unwrap();
    assert_eq!(keys.restore().unwrap(), (Some(hosted), None));
}

#[test]
fn failed_session_delete_cannot_survive_expiry_then_pair_or_logout() {
    for logout in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let keys = Arc::new(Keychain::new("unused"));
        let original = device("https://original.example");
        keys.device.save(&original).unwrap();
        keys.save_session(&original, OLD).unwrap();
        {
            let app = open(root.path(), &keys);
            let state = app.state::<AppState>();
            fail_session_once(&keys);
            let _ =
                handle_server_unauthorized(app.handle(), original.clone(), state.login_revision());
            assert!(keys.entry.get_password().is_ok());
            assert!(state.account_connection().is_none());
            assert!(status(app.handle()).account_expired);
            state.remote.set_local(None);
        }
        // Even both entries surviving a failed cleanup must be inert.
        keys.device.save(&original).unwrap();
        let next = device("https://next.example");
        {
            let app = open(root.path(), &keys);
            let state = app.state::<AppState>();
            assert!(status(app.handle()).account_expired);
            assert!(state.server_credentials().is_none());
            assert!(state.account_session().is_none());
            fail_session_once(&keys);
            assert_eq!(
                adopt(app.handle(), next.clone()).unwrap_err().kind,
                "keychain"
            );
            assert!(status(app.handle()).account_expired);
            if logout {
                logout_account_with(app.handle(), |_, _| panic!("orphan must not be sent"))
                    .unwrap();
                assert!(keys.device.load().unwrap().is_none());
            } else {
                adopt(app.handle(), next.clone()).unwrap();
            }
            assert!(!status(app.handle()).account_expired);
            assert!(matches!(
                keys.entry.get_password(),
                Err(keyring::Error::NoEntry)
            ));
            state.remote.set_local(None);
        }
        let app = open(root.path(), &keys);
        let state = app.state::<AppState>();
        assert_eq!(state.server_credentials(), (!logout).then_some(next));
        assert!(state.account_session().is_none());
        assert!(!status(app.handle()).account_expired);
    }
}

#[test]
fn self_removal_supersedes_automatic_expiry_but_not_another_login() {
    for replace in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let keys = Arc::new(Keychain::new("unused"));
        let app = open(root.path(), &keys);
        let state = app.state::<AppState>();
        let old = device("https://original.example");
        adopt_locked(app.handle(), old.clone(), Adoption::Login(login(OLD))).unwrap();
        let revision = state.login_revision();
        let _ = handle_server_unauthorized(app.handle(), old.clone(), revision);
        assert!(status(app.handle()).account_expired);
        if replace {
            adopt_locked(app.handle(), old.clone(), Adoption::Login(login(NEW))).unwrap();
        }
        assert_eq!(
            finish_self_removal(app.handle(), revision, &old).unwrap(),
            !replace
        );
        assert!(!status(app.handle()).account_expired);
        assert_eq!(state.account_session().as_deref(), replace.then_some(NEW));
        assert_ne!(state.login_revision(), revision);
    }
}

/// The hook runs after the request arrived but before the response is sent.
/// This enforces the interleaving without sleeps, retries or network timing.
struct Cloud {
    url: String,
    requests: mpsc::Receiver<(String, String)>,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Cloud {
    fn start(hook: impl Fn(&str) -> u16 + Send + Sync + 'static) -> Self {
        use axum::http::{HeaderMap, StatusCode, Uri};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (send, requests) = mpsc::channel();
        let hook = Arc::new(hook);
        let router = axum::Router::new().fallback(move |uri: Uri, headers: HeaderMap| {
            let hook = hook.clone();
            let send = send.clone();
            async move {
                let path = uri.path();
                let auth = headers["authorization"].to_str().unwrap().to_owned();
                send.send((path.into(), auth)).unwrap();
                let code = hook(path);
                let body = match (code, path) {
                    (401, _) => json!({"error":"unauthorized"}),
                    (_, "/api/auth/me") => json!({"email":OWNER}),
                    (_, "/api/account/devices") => json!({
                        "deviceId":"dev_rebound","readToken":"tdr_new","ingestToken":"tdi_new"
                    }),
                    _ => json!({}),
                };
                (StatusCode::from_u16(code).unwrap(), axum::Json(body))
            }
        });
        let task = tauri::async_runtime::spawn(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            axum::serve(listener, router).await.unwrap();
        });
        Self {
            url,
            requests,
            task,
        }
    }

    fn expect(&self, path: &str, token: &str) {
        assert_eq!(
            self.requests.recv_timeout(Duration::from_secs(5)).unwrap(),
            (path.into(), format!("Bearer {token}"))
        );
    }

    fn finish(&self, app: &AppHandle<MockRuntime>) -> CmdResult<AppStatus> {
        let attempt = LoginAttempt::begin(app)?;
        complete_account_sign_in(
            app,
            attempt,
            &self.url,
            login(NEW),
            FormFactor::Desktop,
            "Fixture",
            false,
        )
    }
}

impl Drop for Cloud {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn invalidate(app: &AppHandle<MockRuntime>) {
    let state = app.state::<AppState>();
    let old = state.require_server().unwrap();
    let _ = handle_server_unauthorized(app, old, state.login_revision());
}

#[test]
fn expiry_during_reuse_and_rejected_offline_session_both_rebind() {
    for during_health in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let keys = Arc::new(Keychain::new("unused"));
        let app = open(root.path(), &keys);
        let handle = app.handle().clone();
        let cloud = Cloud::start(move |path| {
            if during_health && path == "/api/dashboard/health" {
                invalidate(&handle);
            }
            if path == "/api/auth/me" { 401 } else { 200 }
        });
        let state = app.state::<AppState>();
        let old = device(&cloud.url);
        adopt_locked(app.handle(), old.clone(), Adoption::Login(login(OLD))).unwrap();
        // As after offline startup, the old email is not cached yet.
        lock(&state.account_email).take();
        let revision = state.login_revision();
        let result = cloud.finish(app.handle()).unwrap();
        cloud.expect("/api/dashboard/health", &old.read_token);
        if !during_health {
            cloud.expect("/api/auth/me", OLD);
        }
        cloud.expect("/api/account/devices", NEW);
        cloud.expect("/api/auth/logout", OLD);
        assert_eq!(result.account_email.as_deref(), Some(OWNER));
        assert_eq!(result.device_id.as_deref(), Some("dev_rebound"));
        assert!(!result.account_expired);
        assert_ne!(revision, state.login_revision());
        let _ = handle_server_unauthorized(app.handle(), old, revision);
        assert_eq!(state.account_session().as_deref(), Some(NEW));
        assert_eq!(
            keys.restore().unwrap(),
            (state.server_credentials(), Some(NEW.into()))
        );
    }
}

#[test]
fn expiry_during_creation_on_a_new_server_preserves_the_new_login() {
    let root = tempfile::tempdir().unwrap();
    let keys = Arc::new(Keychain::new("unused"));
    let app = open(root.path(), &keys);
    let original = Cloud::start(|_| 200);
    let handle = app.handle().clone();
    let new = Cloud::start(move |path| {
        if path == "/api/account/devices" {
            invalidate(&handle);
        }
        200
    });
    adopt_locked(
        app.handle(),
        device(&original.url),
        Adoption::Login(login(OLD)),
    )
    .unwrap();
    let result = new.finish(app.handle()).unwrap();
    new.expect("/api/account/devices", NEW);
    original.expect("/api/auth/logout", OLD);
    assert!(new.requests.try_recv().is_err());
    assert_eq!(result.server, Some(new.url.clone()));
    assert!(!result.account_expired);
    assert_eq!(keys.restore().unwrap().1.as_deref(), Some(NEW));
}

#[test]
fn logout_pair_or_competing_account_during_creation_wins_and_discards_issuance() {
    for action in ["logout", "pair", "login"] {
        let root = tempfile::tempdir().unwrap();
        let keys = Arc::new(Keychain::new("unused"));
        let app = open(root.path(), &keys);
        let handle = app.handle().clone();
        let winner = device("https://winner.example");
        let other = winner.clone();
        let new = Cloud::start(move |path| {
            if path == "/api/account/devices" {
                match action {
                    "logout" => {
                        logout_account_with(&handle, |_, _| unreachable!()).unwrap();
                    }
                    "pair" => adopt(&handle, other.clone()).unwrap(),
                    _ => {
                        let state = handle.state::<AppState>();
                        let _guard = lock(&state.connection);
                        let mut signed = login("tls_winner");
                        signed.email = "winner@example.test".into();
                        adopt_locked(&handle, other.clone(), Adoption::Login(signed)).unwrap();
                    }
                }
            }
            200
        });
        assert_eq!(
            new.finish(app.handle()).err().unwrap().kind,
            "account_mismatch"
        );
        new.expect("/api/account/devices", NEW);
        new.expect("/api/auth/logout", NEW);
        let state = app.state::<AppState>();
        assert_eq!(
            state.server_credentials(),
            (action != "logout").then_some(winner)
        );
        assert_eq!(
            state.account_session().as_deref(),
            (action == "login").then_some("tls_winner")
        );
        assert_eq!(
            keys.restore().unwrap(),
            (state.server_credentials(), state.account_session())
        );
    }
}

#[derive(Default)]
struct LockableDevice {
    store: MemoryStore,
    locked: Arc<AtomicBool>,
}

impl LockableDevice {
    fn available(&self) -> Result<(), CredentialError> {
        if self.locked.load(Ordering::Acquire) {
            Err(CredentialError::Store)
        } else {
            Ok(())
        }
    }
}

impl CredentialStore for LockableDevice {
    fn load(&self) -> Result<Option<Credentials>, CredentialError> {
        self.available()?;
        self.store.load()
    }
    fn save(&self, credentials: &Credentials) -> Result<(), CredentialError> {
        self.available()?;
        self.store.save(credentials)
    }
    fn delete(&self) -> Result<bool, CredentialError> {
        self.available()?;
        self.store.delete()
    }
}

#[test]
fn a_locked_device_store_does_not_infer_expiry_or_restore_an_orphan() {
    let root = tempfile::tempdir().unwrap();
    let store = LockableDevice::default();
    let blocked = store.locked.clone();
    let keys = Arc::new(Keychain {
        device: Box::new(store),
        ..Keychain::new("unused")
    });
    let old = device("https://old.example");
    keys.device.save(&old).unwrap();
    keys.save_session(&old, OLD).unwrap();
    blocked.store(true, Ordering::Release);
    let app = open(root.path(), &keys);
    let state = app.state::<AppState>();
    assert!(state.account_session().is_none());
    assert_eq!(
        state.collector.live().last_error.as_deref(),
        Some(KEYCHAIN_ERROR)
    );
    assert!(!status(app.handle()).account_expired);
    assert_eq!(
        LoginAttempt::begin(app.handle()).err().unwrap().kind,
        "keychain"
    );
    blocked.store(false, Ordering::Release);
    let other = device("https://other.example");
    keys.device.save(&other).unwrap();
    restart_collector(app.handle()).unwrap();
    assert_eq!(state.server_credentials(), Some(other));
    assert!(state.account_session().is_none());
}

#[test]
fn failed_persistence_after_expiry_cannot_roll_back_to_the_retired_session() {
    let root = tempfile::tempdir().unwrap();
    let store = LockableDevice::default();
    let blocked = store.locked.clone();
    let keys = Arc::new(Keychain {
        device: Box::new(store),
        ..Keychain::new("unused")
    });
    let app = open(root.path(), &keys);
    let original = device("https://original.example");
    adopt_locked(app.handle(), original.clone(), Adoption::Login(login(OLD))).unwrap();
    let handle = app.handle().clone();
    let fault = blocked.clone();
    let new = Cloud::start(move |path| {
        if path == "/api/account/devices" {
            fault.store(true, Ordering::Release);
            invalidate(&handle);
        }
        200
    });
    assert_eq!(new.finish(app.handle()).err().unwrap().kind, "keychain");
    new.expect("/api/account/devices", NEW);
    new.expect("/api/auth/logout", NEW);
    blocked.store(false, Ordering::Release);
    assert_eq!(keys.restore().unwrap(), (Some(original), None));
    assert!(status(app.handle()).account_expired);
    let state = app.state::<AppState>();
    assert!(state.account_connection().is_none());
    state.remote.set_local(None);
    let reopened = open(root.path(), &keys);
    assert!(status(reopened.handle()).account_expired);
    assert!(reopened.state::<AppState>().server_credentials().is_none());
}

#[test]
fn deliberate_actions_during_health_check_prevent_rebinding() {
    for logout in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let keys = Arc::new(Keychain::new("unused"));
        let app = open(root.path(), &keys);
        let handle = app.handle().clone();
        let cloud = Cloud::start(move |path| {
            if path == "/api/dashboard/health" {
                if logout {
                    invalidate(&handle);
                    logout_account_with(&handle, |_, _| unreachable!()).unwrap();
                } else {
                    let state = handle.state::<AppState>();
                    let _guard = lock(&state.connection);
                    let signed = login("tls_other");
                    state
                        .keychain
                        .save_session(&state.require_server().unwrap(), &signed.session)
                        .unwrap();
                    set_signed_in_account(&state, signed);
                }
            }
            200
        });
        let old = device(&cloud.url);
        adopt_locked(app.handle(), old.clone(), Adoption::Login(login(OLD))).unwrap();
        assert_eq!(
            cloud.finish(app.handle()).err().unwrap().kind,
            "account_mismatch"
        );
        cloud.expect("/api/dashboard/health", &old.read_token);
        cloud.expect("/api/auth/logout", NEW);
        assert!(!status(app.handle()).account_expired);
        assert_eq!(
            keys.restore().unwrap().1.as_deref(),
            (!logout).then_some("tls_other")
        );
    }
}

#[test]
fn a_failed_expiry_marker_write_is_retried_for_the_same_expiry() {
    let root = tempfile::tempdir().unwrap();
    let keys = Arc::new(Keychain::new("unused"));
    let app = open(root.path(), &keys);
    let state = app.state::<AppState>();
    let marker = root.path().join("account-expired");
    std::fs::create_dir(&marker).unwrap();
    state.set_account_expired(true);
    assert!(!marker.is_file());
    std::fs::remove_dir(&marker).unwrap();
    state.set_account_expired(true);
    assert!(marker.is_file());
    assert!(status(app.handle()).account_expired);
    state.set_account_expired(false);
    assert!(!marker.exists());
    assert!(!status(app.handle()).account_expired);
}

#[test]
fn an_expiry_marker_can_precede_local_database_initialization() {
    let root = tempfile::tempdir().unwrap();
    let mut state = AppState::load(Paths {
        state_dir: root.path().to_owned(),
        keychain_service: "unused".into(),
        home: Some(root.path().join("empty-home")),
    });
    state.paths.state_dir = root.path().join("not-created").join("nested");
    state.set_account_expired(true);
    assert_eq!(
        std::fs::read(state.paths.state_dir.join("account-expired")).unwrap(),
        b""
    );
}

#[test]
fn matching_login_reuses_its_device_but_an_unconfirmed_profile_cannot_replace_it() {
    for code in [200, 503] {
        let root = tempfile::tempdir().unwrap();
        let keys = Arc::new(Keychain::new("unused"));
        let cloud = Cloud::start(move |path| if path == "/api/auth/me" { code } else { 200 });
        let old = device(&cloud.url);
        keys.device.save(&old).unwrap();
        keys.save_session(&old, OLD).unwrap();
        let app = open(root.path(), &keys);
        let result = cloud.finish(app.handle());
        cloud.expect("/api/dashboard/health", &old.read_token);
        cloud.expect("/api/auth/me", OLD);
        if code == 200 {
            assert_eq!(result.unwrap().account_email.as_deref(), Some(OWNER));
            cloud.expect("/api/auth/logout", OLD);
        } else {
            assert_eq!(result.err().unwrap().kind, "unavailable");
            cloud.expect("/api/auth/logout", NEW);
        }
        assert_eq!(
            keys.restore().unwrap(),
            (Some(old), Some(if code == 200 { NEW } else { OLD }.into()))
        );
        assert!(!status(app.handle()).account_expired);
    }
}
