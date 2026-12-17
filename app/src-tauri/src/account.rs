//! Account sign-in for the desktop app (D049). The session lives in the
//! system keychain under its own account name; the WebView only ever calls
//! Tauri commands and never sees the session or any device token.

use std::sync::OnceLock;
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use collector_core::credentials::Credentials;
use collector_core::transport::{self, Transport, UreqTransport};
use serde_json::{Value, json};
use usage_event::envelope::FormFactor;

use crate::remote::{CmdResult, CommandError};

/// The hosted service selected by default; a user may point at their own.
pub const CLOUD_URL: &str = "https://tokenlens.online";

const SESSION_ACCOUNT: &str = "account";
const MAX_EMAIL_CHARS: usize = 254;
const MAX_AVATAR_BYTES: u64 = 256 * 1024;

fn account_transport() -> &'static UreqTransport {
    static TRANSPORT: OnceLock<UreqTransport> = OnceLock::new();
    TRANSPORT.get_or_init(UreqTransport::new)
}

fn avatar_agent() -> &'static ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT.get_or_init(|| ureq::Agent::new_with_config(avatar_config(true)))
}

fn remote_avatar_agent() -> &'static ureq::Agent {
    static AGENT: OnceLock<ureq::Agent> = OnceLock::new();
    AGENT.get_or_init(|| ureq::Agent::new_with_config(avatar_config(false)))
}

/// The WebView only receives a bounded raster data URL. Fetch public provider
/// avatars here, with a separate anonymous client, never the session transport.
fn avatar_data_url(value: &Value, provider: Option<&str>) -> Option<String> {
    let input = value.as_str()?;
    let avatar = if provider == Some("google") {
        google_avatar_url(input)?
    } else {
        github_avatar_url(input)?
    };
    download_avatar(avatar_agent(), &avatar)
}

fn github_avatar_url(input: &str) -> Option<String> {
    if input.len() > 2048
        || input
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\')
    {
        return None;
    }
    let url = url::Url::parse(input).ok()?;
    let id = url.path().strip_prefix("/u/")?;
    if url.scheme() != "https"
        || url.host_str() != Some("avatars.githubusercontent.com")
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || id.is_empty()
        || id.len() > 20
        || !id.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    // Keep the provider's numeric avatar id only; do not forward an arbitrary
    // server-provided query string or allow it to request an oversized image.
    Some(format!("https://avatars.githubusercontent.com/u/{id}?s=64"))
}

/// Google profile pictures live on `lhN.googleusercontent.com` with the size
/// encoded in the last path segment (`=s96-c`). Keep the picture id only and
/// ask for the same fixed small size as GitHub (D051).
fn google_avatar_url(input: &str) -> Option<String> {
    if input.len() > 2048
        || input
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || ch == '\\')
    {
        return None;
    }
    let url = url::Url::parse(input).ok()?;
    let host = url.host_str()?;
    let digits = host
        .strip_suffix(".googleusercontent.com")?
        .strip_prefix("lh")?;
    let path = url.path();
    let id = path
        .strip_prefix("/a/")
        .or_else(|| path.strip_prefix("/a-/"))?;
    if url.scheme() != "https"
        || digits.is_empty()
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || id.is_empty()
        || id.len() > 512
    {
        return None;
    }
    let base = id.split('=').next()?;
    let prefix = if path.starts_with("/a-/") {
        "/a-/"
    } else {
        "/a/"
    };
    Some(format!("https://{host}{prefix}{base}=s64"))
}

fn avatar_config(https_only: bool) -> ureq::config::Config {
    ureq::Agent::config_builder()
        .https_only(https_only)
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_connect(Some(Duration::from_secs(2)))
        .timeout_global(Some(Duration::from_secs(3)))
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .provider(if cfg!(any(target_os = "windows", target_os = "macos")) {
                    ureq::tls::TlsProvider::NativeTls
                } else {
                    ureq::tls::TlsProvider::Rustls
                })
                .build(),
        )
        .build()
}

/// Turns validated image bytes into the inline data URL the WebView may show.
fn avatar_body_data_url(body: &[u8]) -> Option<String> {
    if body.len() > MAX_AVATAR_BYTES as usize {
        return None;
    }
    let mime = if body.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if body.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if body.starts_with(b"GIF87a") || body.starts_with(b"GIF89a") {
        "image/gif"
    } else if body.starts_with(b"RIFF") && body.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(body)))
}

fn download_avatar(agent: &ureq::Agent, url: &str) -> Option<String> {
    let mut response = agent
        .get(url)
        .header("Accept", "image/png,image/jpeg,image/gif,image/webp")
        .call()
        .ok()?;
    if response.status().as_u16() != 200 {
        return None;
    }
    let mime = response
        .headers()
        .get("content-type")?
        .to_str()
        .ok()?
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        mime.as_str(),
        "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    ) {
        return None;
    }
    let body = response
        .body_mut()
        .with_config()
        .limit(MAX_AVATAR_BYTES)
        .read_to_vec()
        .ok()?;
    avatar_body_data_url(&body)
}

/// Downloads the signed-in account's avatar from our own server, which can
/// reach the provider even when this computer cannot (T31 follow-up: Google's
/// picture hosts are unreachable on some networks while the browser can use a
/// proxy). Older servers answer 404 and the caller falls back to a direct
/// download.
fn remote_avatar_data_url(server: &str, session: &str) -> Option<String> {
    let response = remote_avatar_agent()
        .get(&format!("{server}/api/account/avatar"))
        .header("Authorization", format!("Bearer {session}"))
        .header("Accept", "image/png,image/jpeg,image/gif,image/webp")
        .call()
        .ok()?;
    if response.status().as_u16() != 200 {
        return None;
    }
    let body = response
        .into_body()
        .with_config()
        .limit(MAX_AVATAR_BYTES)
        .read_to_vec()
        .ok()?;
    avatar_body_data_url(&body)
}

fn keyring_entry(service: &str) -> Result<keyring::Entry, CommandError> {
    keyring::Entry::new(service, SESSION_ACCOUNT).map_err(|_| CommandError::new("keychain"))
}

#[cfg_attr(test, allow(dead_code))]
pub fn load_session(service: &str) -> Option<String> {
    let entry = keyring_entry(service).ok()?;
    match entry.get_password() {
        Ok(value) if value.starts_with("tls_") => Some(value),
        _ => None,
    }
}

pub fn save_session(service: &str, session: &str) -> CmdResult<()> {
    keyring_entry(service)?
        .set_password(session)
        .map_err(|_| CommandError::new("keychain"))
}

fn map_delete_result(result: Result<(), keyring::Error>) -> CmdResult<()> {
    match result {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(CommandError::new("keychain")),
    }
}

pub fn delete_session(service: &str) -> CmdResult<()> {
    map_delete_result(keyring_entry(service)?.delete_credential())
}

pub fn clean_email(email: &str) -> Option<String> {
    let email = email.trim().to_ascii_lowercase();
    let ok = !email.is_empty()
        && email.chars().count() <= MAX_EMAIL_CHARS
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && domain.contains('.') && !domain.ends_with('.')
        })
        && !email
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control());
    ok.then_some(email)
}

fn clean_code(code: &str) -> Option<String> {
    let code = code.trim().replace(['-', ' '], "");
    (code.len() == 6 && code.bytes().all(|byte| byte.is_ascii_digit())).then_some(code)
}

fn body_json(response: &collector_core::transport::HttpResponse) -> CmdResult<Value> {
    serde_json::from_slice(&response.body).map_err(|_| CommandError::new("server"))
}

fn status_error(status: u16, body: &[u8]) -> CommandError {
    let code = transport::error_code(body);
    match (status, code.as_deref()) {
        (401, Some("invalid_login_code" | "expired_login_code")) => CommandError::new("bad_code"),
        (429, _) => CommandError::new("rate_limited"),
        (503, _) => CommandError::new("unavailable"),
        (400, Some("bad_email")) => CommandError::new("bad_email"),
        _ => CommandError::from_status(status),
    }
}

fn server_url(server: &str) -> CmdResult<String> {
    transport::validate_server_url(server).map_err(|_| CommandError::new("bad_request"))
}

/// Asks the server to email a short-lived sign-in code.
pub fn request_code(server: &str, email: &str) -> CmdResult<()> {
    let server = server_url(server)?;
    let email = clean_email(email).ok_or(CommandError::new("bad_email"))?;
    let payload = serde_json::to_vec(&json!({ "email": email }))
        .map_err(|_| CommandError::new("bad_request"))?;
    let response = account_transport()
        .post(&format!("{server}/api/auth/code"), None, false, &payload)
        .map_err(|_| CommandError::new("network"))?;
    if response.status == 200 {
        return Ok(());
    }
    Err(status_error(response.status, &response.body))
}

pub struct SignedIn {
    pub session: String,
    pub email: String,
    pub space_name: String,
    /// Which sign-in method produced this session ("github"/"google"), when
    /// the server reports one; older servers and email sign-ins report none.
    pub provider: Option<String>,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

/// Exchanges an emailed code for a session. A first sign-in creates the space.
pub fn login(server: &str, email: &str, code: &str) -> CmdResult<SignedIn> {
    let server = server_url(server)?;
    let email = clean_email(email).ok_or(CommandError::new("bad_email"))?;
    let code = clean_code(code).ok_or(CommandError::new("bad_code"))?;
    let payload = serde_json::to_vec(&json!({ "email": email, "code": code }))
        .map_err(|_| CommandError::new("bad_request"))?;
    let response = account_transport()
        .post(&format!("{server}/api/auth/login"), None, false, &payload)
        .map_err(|_| CommandError::new("network"))?;
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    let body = body_json(&response)?;
    let session = body["session"]
        .as_str()
        .filter(|value| value.starts_with("tls_"))
        .ok_or(CommandError::new("server"))?
        .to_owned();
    let provider = body["provider"].as_str().map(str::to_owned);
    let avatar_url = preferred_avatar(&server, &session, &body, provider.as_deref());
    Ok(SignedIn {
        session,
        email: body["email"].as_str().unwrap_or(&email).to_owned(),
        space_name: body["spaceName"]
            .as_str()
            .unwrap_or(crate::i18n::Lang::ZhCn.my_space())
            .to_owned(),
        avatar_url,
        provider,
        display_name: body["displayName"].as_str().map(str::to_owned),
    })
}

/// Avatar preference: our own server first (reachable even when the provider
/// is not), then a direct provider download for servers without the endpoint.
fn preferred_avatar(
    server: &str,
    session: &str,
    body: &Value,
    provider: Option<&str>,
) -> Option<String> {
    body["avatarUrl"].as_str()?;
    remote_avatar_data_url(server, session)
        .or_else(|| avatar_data_url(&body["avatarUrl"], provider))
}

fn session_get(server: &str, session: &str, path: &str) -> CmdResult<Value> {
    let response = account_transport()
        .get(&format!("{server}{path}"), Some(session))
        .map_err(|_| CommandError::new("network"))?;
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    body_json(&response)
}

fn session_post(server: &str, session: &str, path: &str, body: &Value) -> CmdResult<Value> {
    session_post_allow_legacy(server, session, path, body, false)
}

fn session_post_allow_legacy(
    server: &str,
    session: &str,
    path: &str,
    body: &Value,
    allow_unknown_binding: bool,
) -> CmdResult<Value> {
    let payload = serde_json::to_vec(body).map_err(|_| CommandError::new("bad_request"))?;
    let response = account_transport()
        .post(&format!("{server}{path}"), Some(session), false, &payload)
        .map_err(|_| CommandError::new("network"))?;
    if response.status == 400
        && allow_unknown_binding
        && response
            .body
            .windows(b"unknown field `clientBindingId`".len())
            .any(|w| w == b"unknown field `clientBindingId`")
    {
        let legacy = body.as_object().cloned().map(|mut fields| {
            fields.remove("clientBindingId");
            Value::Object(fields)
        });
        let Some(legacy) = legacy else {
            return Err(CommandError::new("server"));
        };
        let payload = serde_json::to_vec(&legacy).map_err(|_| CommandError::new("bad_request"))?;
        let response = account_transport()
            .post(&format!("{server}{path}"), Some(session), false, &payload)
            .map_err(|_| CommandError::new("network"))?;
        if response.status != 200 {
            return Err(status_error(response.status, &response.body));
        }
        return body_json(&response);
    }
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    body_json(&response)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountProfile {
    pub email: String,
    pub provider: Option<String>,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    pub space_name: Option<String>,
}

pub fn account_info(server: &str, session: &str) -> CmdResult<AccountProfile> {
    let server = server_url(server)?;
    let body = session_get(&server, session, "/api/auth/me")?;
    let email = body["email"]
        .as_str()
        .map(str::to_owned)
        .ok_or(CommandError::new("server"))?;
    let provider = body["provider"].as_str().map(str::to_owned);
    let avatar_url = preferred_avatar(&server, session, &body, provider.as_deref());
    Ok(AccountProfile {
        email,
        provider,
        display_name: body["displayName"].as_str().map(str::to_owned),
        avatar_url,
        space_name: body["spaceName"].as_str().map(str::to_owned),
    })
}

/// Creates this computer's device inside the signed-in space and returns the
/// usual device credentials, which still go to the keychain.
pub fn create_device(
    server: &str,
    session: &str,
    form_factor: FormFactor,
    name: &str,
    client_binding_id: &str,
) -> CmdResult<Credentials> {
    let server = server_url(server)?;
    let fields = json!({
        "platform": collector_core::credentials::this_platform().as_str(),
        "formFactor": form_factor.as_str(),
        "displayName": name.trim(),
        "clientBindingId": client_binding_id,
    });
    let body =
        match session_post_allow_legacy(&server, session, "/api/account/devices", &fields, true) {
            Ok(body) => body,
            Err(error) if error.kind == "bad_request" => {
                // A pre-v10 server rejects the additional binding field. Keep the
                // old flow during rolling upgrades; normal re-login still reuses
                // the existing device before reaching this compatibility path.
                session_post(
                    &server,
                    session,
                    "/api/account/devices",
                    &json!({
                        "platform": collector_core::credentials::this_platform().as_str(),
                        "formFactor": form_factor.as_str(),
                        "displayName": name.trim(),
                    }),
                )?
            }
            Err(error) => return Err(error),
        };
    let text = |name: &str| body[name].as_str().map(str::to_owned);
    let credential = Credentials {
        server_url: server,
        device_id: text("deviceId").ok_or(CommandError::new("server"))?,
        ingest_token: text("ingestToken").ok_or(CommandError::new("server"))?,
        read_token: text("readToken").ok_or(CommandError::new("server"))?,
    };
    let valid = |token: &str, prefix: &str| {
        token.starts_with(prefix)
            && token.len() <= 256
            && token.bytes().all(|b| b.is_ascii_graphic())
    };
    if !valid(&credential.ingest_token, "tdi_") || !valid(&credential.read_token, "tdr_") {
        return Err(CommandError::new("server"));
    }
    Ok(credential)
}

#[derive(serde::Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ProfileProvider {
    Github,
    Google,
    Custom,
}

/// Only labels and inline thumbnails cross this boundary. In particular, do
/// not forward provider subjects, account emails, or arbitrary image URLs.
#[derive(serde::Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LeaderboardProfile {
    public_id: String,
    provider: ProfileProvider,
    display_name: String,
    avatar: Option<String>,
}

pub fn github_profile_url(login: &str) -> Option<String> {
    tokenlens_server::github::valid_profile_login(login)
        .then(|| format!("https://github.com/{login}"))
}

impl LeaderboardProfile {
    fn valid(&self, preview: bool) -> bool {
        let name = self.display_name.as_str();
        let id_ok = self.public_id.strip_prefix("TLID-").is_some_and(|id| {
            id.len() == 12
                && id
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        });
        let name_ok = name.trim() == name && !name.chars().any(|ch| {
            ch.is_control()
                || matches!(ch, '@' | '\u{ff20}' | '\u{fe6b}' | '\u{061c}' | '\u{200e}' | '\u{200f}'
                    | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{206f}')
        }) && match self.provider {
            ProfileProvider::Github => tokenlens_server::github::valid_profile_login(name),
            ProfileProvider::Google => (1..=64).contains(&name.chars().count()),
            ProfileProvider::Custom => (preview || !name.is_empty()) && name.chars().count() <= 24,
        };
        id_ok
            && name_ok
            && self.avatar.as_deref().is_none_or(|url| {
                url.len() <= 12_288
                    && url
                        .strip_prefix("data:image/jpeg;base64,")
                        .and_then(|data| STANDARD.decode(data).ok())
                        .is_some_and(|bytes| {
                            bytes.starts_with(b"\xff\xd8\xff") && bytes.ends_with(b"\xff\xd9")
                        })
            })
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LeaderboardEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    profile: Option<LeaderboardProfile>,
    rank: u64,
    alias: String,
    total_tokens: u64,
    is_me: bool,
}

// Deserialize before crossing the WebView boundary. Only public totals and the
// caller's own participation state belong in this view.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leaderboard {
    #[serde(skip_serializing_if = "Option::is_none")]
    supports_profiles: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    profile: Option<LeaderboardProfile>,
    period: String,
    from: String,
    to: String,
    time_zone: String,
    joined: bool,
    alias: Option<String>,
    participant_count: u64,
    entries: Vec<LeaderboardEntry>,
    me: Option<LeaderboardEntry>,
}

pub fn leaderboard(server: &str, session: &str, period: &str) -> CmdResult<Leaderboard> {
    if !matches!(period, "today" | "week" | "month") {
        return Err(CommandError::new("bad_request"));
    }
    let path = format!("/api/account/leaderboard?period={period}");
    let body = session_get(&server_url(server)?, session, &path)?;
    parse_leaderboard(body, period)
}

fn parse_leaderboard(body: Value, period: &str) -> CmdResult<Leaderboard> {
    let board: Leaderboard =
        serde_json::from_value(body).map_err(|_| CommandError::new("server"))?;
    let valid_profile =
        |p: &LeaderboardProfile| board.supports_profiles == Some(true) && p.valid(false);
    if board.period != period
        || board.entries.len() > 50
        || !board.profile.as_ref().is_none_or(valid_profile)
        || (!board.joined && (board.profile.is_some() || board.me.is_some()))
        || board.entries.iter().chain(&board.me).any(|entry| {
            !entry.profile.as_ref().is_none_or(valid_profile)
                || (entry.is_me && (!board.joined || entry.profile != board.profile))
        })
    {
        return Err(CommandError::new("server"));
    }
    Ok(board)
}

pub fn leaderboard_preview(server: &str, session: &str) -> CmdResult<LeaderboardProfile> {
    let body = session_get(
        &server_url(server)?,
        session,
        "/api/account/leaderboard/preview",
    )?;
    let preview: LeaderboardProfile =
        serde_json::from_value(body).map_err(|_| CommandError::new("server"))?;
    if !preview.valid(true) {
        return Err(CommandError::new("server"));
    }
    Ok(preview)
}

// Preserve three states over IPC: no identity change, anonymous, or public.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdentityChange {
    #[serde(deserialize_with = "serde::Deserialize::deserialize")]
    profile: Option<LeaderboardProfile>,
    expected_alias: Option<String>,
}

fn membership_body(joined: bool, identity: Option<IdentityChange>) -> CmdResult<Value> {
    let mut request = json!({ "joined": joined });
    if let Some(change) = identity {
        if !joined || change.profile.as_ref().is_some_and(|p| !p.valid(false)) {
            return Err(CommandError::new("bad_request"));
        }
        request["profile"] = json!(change.profile);
        if let Some(alias) = change.expected_alias {
            request["expectedAlias"] = json!(alias);
        }
    }
    Ok(request)
}

pub fn set_leaderboard_joined(
    server: &str,
    session: &str,
    joined: bool,
    identity: Option<IdentityChange>,
) -> CmdResult<Value> {
    let body = session_post(
        &server_url(server)?,
        session,
        "/api/account/leaderboard",
        &membership_body(joined, identity)?,
    )?;
    confirm_leaderboard_membership(body, joined)
}

fn confirm_leaderboard_membership(body: Value, joined: bool) -> CmdResult<Value> {
    if body["joined"].as_bool() != Some(joined) {
        return Err(CommandError::new("server"));
    }
    Ok(json!({ "joined": joined }))
}

/// The space's replaceable pairing code, shown only after signing in.
pub fn pair_code(server: &str, session: &str, rotate: bool) -> CmdResult<String> {
    let server = server_url(server)?;
    let body = session_post(
        &server,
        session,
        "/api/account/pair-code",
        &json!({ "rotate": rotate }),
    )?;
    body["code"]
        .as_str()
        .map(str::to_owned)
        .ok_or(CommandError::new("server"))
}

/// Starts GitHub's device flow. The device code stays in Rust; the WebView
/// only receives the short human code and the page to open.
pub struct GitHubStart {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub interval_seconds: u64,
    pub expires_in_seconds: u64,
}

pub enum GitHubPoll {
    Pending,
    SlowDown(u64),
    Expired,
    Denied,
    Failed(Option<String>),
    SignedIn(SignedIn),
}

pub fn github_start(server: &str) -> CmdResult<GitHubStart> {
    let server = server_url(server)?;
    let response = account_transport()
        .post(
            &format!("{server}/api/auth/github/start"),
            None,
            false,
            b"{}",
        )
        .map_err(|_| CommandError::new("network"))?;
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    let body = body_json(&response)?;
    let text = |name: &str| body[name].as_str().map(str::to_owned);
    Ok(GitHubStart {
        device_code: text("deviceCode").ok_or(CommandError::new("server"))?,
        user_code: text("userCode").ok_or(CommandError::new("server"))?,
        verification_uri: text("verificationUri").ok_or(CommandError::new("server"))?,
        interval_seconds: body["intervalSeconds"].as_u64().unwrap_or(5).max(1),
        expires_in_seconds: body["expiresInSeconds"].as_u64().unwrap_or(900).max(1),
    })
}

pub fn github_poll(server: &str, device_code: &str) -> CmdResult<GitHubPoll> {
    let server = server_url(server)?;
    let payload = serde_json::to_vec(&json!({ "deviceCode": device_code }))
        .map_err(|_| CommandError::new("bad_request"))?;
    let response = account_transport()
        .post(
            &format!("{server}/api/auth/github/poll"),
            None,
            false,
            &payload,
        )
        .map_err(|_| CommandError::new("network"))?;
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    let body = body_json(&response)?;
    Ok(match body["status"].as_str().unwrap_or("failed") {
        "pending" => GitHubPoll::Pending,
        "slow_down" => GitHubPoll::SlowDown(body["retryAfterSeconds"].as_u64().unwrap_or(5)),
        "expired" => GitHubPoll::Expired,
        "denied" => GitHubPoll::Denied,
        "ok" => GitHubPoll::SignedIn(signed_in_from(&server, &body)?),
        "failed" => GitHubPoll::Failed(body["failureCode"].as_str().map(str::to_owned)),
        _ => GitHubPoll::Failed(None),
    })
}

/// Parses a successful provider sign-in reply (GitHub or Google).
fn signed_in_from(server: &str, body: &Value) -> CmdResult<SignedIn> {
    let session = body["session"]
        .as_str()
        .filter(|value| value.starts_with("tls_"))
        .ok_or(CommandError::new("server"))?
        .to_owned();
    let provider = body["provider"].as_str().map(str::to_owned);
    let avatar_url = preferred_avatar(server, &session, body, provider.as_deref());
    Ok(SignedIn {
        session,
        email: body["email"].as_str().unwrap_or_default().to_owned(),
        space_name: body["spaceName"]
            .as_str()
            .unwrap_or(crate::i18n::Lang::ZhCn.my_space())
            .to_owned(),
        avatar_url,
        provider,
        display_name: body["displayName"].as_str().map(str::to_owned),
    })
}

/// Starts Google's authorization-code flow (D051). The flow id stays in Rust;
/// the WebView only receives the consent page to open.
pub struct GoogleStart {
    pub flow_id: String,
    pub auth_url: String,
}

pub enum GooglePoll {
    Pending,
    Expired,
    Denied,
    Failed,
    SignedIn(SignedIn),
}

pub fn google_start(server: &str) -> CmdResult<GoogleStart> {
    let server = server_url(server)?;
    let response = account_transport()
        .post(
            &format!("{server}/api/auth/google/start"),
            None,
            false,
            b"{}",
        )
        .map_err(|_| CommandError::new("network"))?;
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    let body = body_json(&response)?;
    let text = |name: &str| body[name].as_str().map(str::to_owned);
    Ok(GoogleStart {
        flow_id: text("flowId").ok_or(CommandError::new("server"))?,
        auth_url: text("authUrl").ok_or(CommandError::new("server"))?,
    })
}

pub fn google_poll(server: &str, flow_id: &str) -> CmdResult<GooglePoll> {
    let server = server_url(server)?;
    let payload = serde_json::to_vec(&json!({ "flowId": flow_id }))
        .map_err(|_| CommandError::new("bad_request"))?;
    let response = account_transport()
        .post(
            &format!("{server}/api/auth/google/poll"),
            None,
            false,
            &payload,
        )
        .map_err(|_| CommandError::new("network"))?;
    if response.status != 200 {
        return Err(status_error(response.status, &response.body));
    }
    let body = body_json(&response)?;
    Ok(match body["status"].as_str().unwrap_or("failed") {
        "pending" => GooglePoll::Pending,
        "expired" => GooglePoll::Expired,
        "denied" => GooglePoll::Denied,
        "ok" => GooglePoll::SignedIn(signed_in_from(&server, &body)?),
        _ => GooglePoll::Failed,
    })
}

pub fn logout(server: &str, session: &str) {
    let Ok(server) = server_url(server) else {
        return;
    };
    let _ = session_post(&server, session, "/api/auth/logout", &json!({}));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn leaderboard_public_profile_is_scoped_and_bounded() {
        let profile = json!({"publicId":"TLID-A1B2C3D4E5F6", "provider":"github", "displayName":"dev-123", "avatar":null});
        let mut response = json!({
            "period":"week","from":"2026-12-14","to":"2026-12-16","timeZone":"UTC",
            "supportsProfiles":true,"joined":false,"alias":null, "participantCount":1, "me":null,
            "entries":[{"rank":1,"alias":"TL-73DG2AFX93","totalTokens":1234,"isMe":false,"profile":profile}]
        });
        response["entries"][0]["profile"]["email"] = json!("private@example.test");
        let board = parse_leaderboard(response.clone(), "week").unwrap();
        assert_eq!(
            serde_json::to_value(board).unwrap()["entries"][0]["profile"],
            profile
        );
        for (field, invalid) in [
            ("publicId", json!("internal_id")),
            ("avatar", json!("https://example.test/avatar")),
            ("avatar", json!("data:image/jpeg;base64,AAAA")),
            (
                "avatar",
                json!("data:image/jpeg;base64,".to_owned() + &"A".repeat(12_288)),
            ),
            ("displayName", json!("dev@example.test")),
            ("displayName", json!("dev/other")),
            ("provider", json!("unknown")),
        ] {
            let mut bad = response.clone();
            bad["entries"][0]["profile"][field] = invalid;
            assert!(parse_leaderboard(bad, "week").is_err(), "{field}");
        }
        response["profile"] = profile;
        assert!(parse_leaderboard(response, "week").is_err());
    }

    #[test]
    fn leaderboard_distinguishes_membership_anonymous_and_public() {
        let change = |p: Value| Some(serde_json::from_value(json!({"profile":p})).unwrap());
        let mut p = json!({"publicId":"TLID-A1B2C3D4E5F6","provider":"custom","displayName":"","avatar":null});
        assert_eq!(membership_body(true, None).unwrap(), json!({"joined":true}));
        assert_eq!(
            membership_body(false, None).unwrap(),
            json!({"joined":false})
        );
        assert_eq!(
            membership_body(true, change(Value::Null)).unwrap(),
            json!({"joined":true,"profile":null})
        );
        assert!(
            serde_json::from_value::<LeaderboardProfile>(p.clone())
                .unwrap()
                .valid(true)
        );
        assert!(membership_body(true, change(p.clone())).is_err());
        for name in [
            "  ",
            "name@example.test",
            "bad\u{202e}name",
            &"X".repeat(25),
        ] {
            p["displayName"] = json!(name);
            assert!(membership_body(true, change(p.clone())).is_err());
        }
        p["displayName"] = json!("Pine");
        assert_eq!(
            membership_body(true, change(p.clone())).unwrap(),
            json!({"joined":true,"profile":p})
        );
        assert!(membership_body(false, change(p)).is_err());
    }

    #[test]
    fn github_profile_is_a_single_login_on_a_fixed_origin() {
        assert_eq!(
            github_profile_url("dev-123").as_deref(),
            Some("https://github.com/dev-123")
        );
        for value in [
            "",
            "a/b",
            "a?x",
            "../login",
            "a%2Fb",
            "a--b",
            "-a",
            "a-",
            "a@b",
            "a\n",
            &"z".repeat(40),
        ] {
            assert!(github_profile_url(value).is_none());
        }
    }

    #[test]
    fn leaderboard_only_forwards_rank_fields_and_accepts_known_periods() {
        let row = json!({"rank": 1, "alias": "A3746D", "totalTokens": 90, "isMe": true});
        let mut response = json!({
            "period": "week", "from": "2026-11-23", "to": "2026-11-24", "timeZone": "UTC",
            "joined": true, "alias": "A3746D", "participantCount": 1, "entries": [row], "me": row
        });
        let expected = response.clone();
        response["email"] = json!("omitted");
        response["entries"][0]["deviceId"] = json!("omitted");
        response["me"]["accountId"] = json!("omitted");
        assert!(parse_leaderboard(response.clone(), "today").is_err());
        let board = parse_leaderboard(response.clone(), "week").unwrap();
        response["entries"] = json!(vec![row; 51]);
        assert!(parse_leaderboard(response, "week").is_err());
        assert!(confirm_leaderboard_membership(json!({"joined":false}), true).is_err());
        assert_eq!(
            confirm_leaderboard_membership(json!({"joined":true, "extra":"omitted"}), true)
                .unwrap(),
            json!({"joined":true})
        );
        assert_eq!(serde_json::to_value(board).unwrap(), expected);
        assert_eq!(
            leaderboard("", "", "other").err().unwrap().kind,
            "bad_request"
        );
    }

    // Use the production HTTP router and the desktop transport, independently
    // of the JS mock. An account with zero events must still control visibility.
    #[tokio::test]
    async fn leaderboard_desktop_and_server_round_trip_visibility_without_usage() {
        use std::sync::Arc;
        use tokenlens_server::{accounts, clock::ManualClock, db, http::AppState};
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.sqlite");
        let mut conn = db::open(&db_path).unwrap().conn;
        let now = 1_800_000_000_000;
        let email = "test@example.test";
        let code = accounts::stage_code(&conn, email, now).unwrap();
        accounts::mark_sent(&conn, email).unwrap();
        let login = accounts::login(&mut conn, email, code.expose(), now).unwrap();
        let state = AppState::new(conn, Arc::new(ManualClock::new(now)))
            .with_reader(db::open_reader(&db_path).unwrap());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(tokenlens_server::serve(
            listener,
            state,
            std::future::pending(),
        ));
        tokio::task::spawn_blocking(move || {
            let session = login.session.expose();
            let read = || leaderboard(&server, session, "week").unwrap();
            let mut preview = leaderboard_preview(&server, session).unwrap();
            assert!(!read().joined);
            assert!(preview.provider == ProfileProvider::Custom);
            let id = preview.public_id.clone();
            preview.display_name = "Pine".into();
            let publish = IdentityChange {
                profile: Some(preview),
                expected_alias: None,
            };
            set_leaderboard_joined(&server, session, true, Some(publish)).unwrap();
            let published = read();
            assert!(published.me.is_none() && published.joined);
            assert_eq!(published.profile.unwrap().display_name, "Pine");
            set_leaderboard_joined(&server, session, true, None).unwrap();
            assert_eq!(read().profile.unwrap().public_id, id);
            set_leaderboard_joined(
                &server,
                session,
                true,
                Some(IdentityChange {
                    profile: None,
                    expected_alias: published.alias.clone(),
                }),
            )
            .unwrap();
            let anonymous = read();
            assert_ne!(anonymous.alias, published.alias);
            assert!(anonymous.profile.is_none() && anonymous.joined);
            set_leaderboard_joined(&server, session, false, None).unwrap();
            assert!(!read().joined);
            assert_eq!(leaderboard_preview(&server, session).unwrap().public_id, id);
        })
        .await
        .unwrap();
        task.abort();
    }

    fn avatar_fixture(status: &str, mime: &str, body: &[u8]) -> (Option<String>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind fixture");
        let url = format!("http://{}/avatar", listener.local_addr().expect("address"));
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nLocation: https://example.com/redirected\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
            body.len()
        );
        let body = body.to_vec();
        let fixture = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept fixture");
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .expect("read timeout");
            stream
                .set_write_timeout(Some(Duration::from_secs(2)))
                .expect("write timeout");
            let mut request = Vec::new();
            let mut byte = [0];
            while !request.ends_with(b"\r\n\r\n") {
                assert!(request.len() < 8192);
                stream.read_exact(&mut byte).expect("fixture request");
                request.push(byte[0]);
            }
            // Rejected responses can close before all bytes are written.
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.write_all(&body);
            let _ = stream.write_all(b"\r\n0\r\n\r\n");
            String::from_utf8(request).expect("request text")
        });
        // Only this transport fixture permits local HTTP. Production callers
        // validate GitHub HTTPS URLs before using the anonymous client.
        let agent = ureq::Agent::new_with_config(avatar_config(false));
        let result = download_avatar(&agent, &url);
        (result, fixture.join().expect("fixture completed"))
    }

    #[test]
    fn emails_and_codes_are_checked_before_any_request() {
        assert_eq!(
            clean_email(" User@Example.COM ").as_deref(),
            Some("user@example.com")
        );
        for value in ["", "user", "user@localhost", "a b@example.com"] {
            assert!(clean_email(value).is_none(), "{value}");
        }
        assert_eq!(clean_code(" 12-34 56 ").as_deref(), Some("123456"));
        assert!(clean_code("12345").is_none());
        assert!(clean_code("abcdef").is_none());
    }

    #[test]
    fn the_cloud_service_is_the_default_and_is_https() {
        assert!(CLOUD_URL.starts_with("https://"));
        assert!(transport::validate_server_url(CLOUD_URL).is_ok());
    }

    #[test]
    fn avatar_urls_only_keep_a_github_numeric_id_and_fixed_small_size() {
        assert_eq!(
            github_avatar_url(
                "https://avatars.githubusercontent.com/u/123?v=4&arbitrary=discarded"
            ),
            Some("https://avatars.githubusercontent.com/u/123?s=64".to_owned())
        );
        for input in [
            "http://avatars.githubusercontent.com/u/123",
            "https://avatars.githubusercontent.com.evil.example/u/123",
            "https://example.com/avatars.githubusercontent.com/u/123",
            "https://user:password@avatars.githubusercontent.com/u/123",
            "https://avatars.githubusercontent.com:444/u/123",
            "https://avatars.githubusercontent.com/u/123#fragment",
            "https://avatars.githubusercontent.com/u/not-an-id",
            "https://avatars.githubusercontent.com/u/",
            "https://avatars.githubusercontent.com/arbitrary/path",
            "data:image/png;base64,placeholder",
            "https://avatars.githubusercontent.com\\@example.com/u/123",
        ] {
            assert!(github_avatar_url(input).is_none(), "{input}");
        }
        assert!(avatar_data_url(&Value::Null, None).is_none());
        assert!(avatar_data_url(&json!("https://example.com/u/123"), None).is_none());
    }

    #[test]
    fn google_avatar_urls_keep_only_the_picture_id_and_fixed_small_size() {
        assert_eq!(
            google_avatar_url("https://lh3.googleusercontent.com/a/ACg8ocJx=s96-c"),
            Some("https://lh3.googleusercontent.com/a/ACg8ocJx=s64".to_owned())
        );
        assert_eq!(
            google_avatar_url("https://lh6.googleusercontent.com/a-/ABC123?sz=200"),
            Some("https://lh6.googleusercontent.com/a-/ABC123=s64".to_owned())
        );
        for input in [
            "http://lh3.googleusercontent.com/a/x",
            "https://lh3.googleusercontent.com.evil.example/a/x",
            "https://example.com/lh3.googleusercontent.com/a/x",
            "https://lh.googleusercontent.com/a/x",
            "https://lh3x.googleusercontent.com/a/x",
            "https://user:password@lh3.googleusercontent.com/a/x",
            "https://lh3.googleusercontent.com:444/a/x",
            "https://lh3.googleusercontent.com/a/x#fragment",
            "https://lh3.googleusercontent.com/a/",
            "https://lh3.googleusercontent.com/arbitrary/path",
            "data:image/png;base64,placeholder",
            "https://lh3.googleusercontent.com\\@example.com/a/x",
        ] {
            assert!(google_avatar_url(input).is_none(), "{input}");
        }
        assert!(avatar_data_url(&Value::Null, Some("google")).is_none());
        assert!(
            avatar_data_url(
                &json!("https://avatars.githubusercontent.com/u/123"),
                Some("google")
            )
            .is_none(),
            "a GitHub avatar must not pass the Google allowlist"
        );
    }

    #[test]
    fn server_avatar_bytes_become_a_bounded_raster_data_url() {
        let png = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPa0AAAAASUVORK5CYII=")
            .expect("PNG fixture");
        assert_eq!(
            avatar_body_data_url(&png),
            Some(format!("data:image/png;base64,{}", STANDARD.encode(&png)))
        );
        assert!(
            avatar_body_data_url(b"\xff\xd8\xff\xe0fixture")
                .is_some_and(|url| url.starts_with("data:image/jpeg;base64,"))
        );
        for body in [b"<svg/>".to_vec(), b"<script>".to_vec(), {
            let mut bytes = png.clone();
            bytes.resize(MAX_AVATAR_BYTES as usize + 1, 0);
            bytes
        }] {
            assert!(avatar_body_data_url(&body).is_none());
        }
    }

    #[test]
    fn avatar_transport_is_bounded_and_never_follows_redirects() {
        let config = avatar_config(true);
        assert!(config.https_only());
        assert_eq!(config.max_redirects(), 0);
        assert_eq!(config.timeouts().global, Some(Duration::from_secs(3)));
        assert_eq!(config.timeouts().connect, Some(Duration::from_secs(2)));
    }

    #[test]
    fn an_avatar_becomes_inline_image_data_without_sending_credentials() {
        let png = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPa0AAAAASUVORK5CYII=").expect("PNG fixture");
        let (data, request) = avatar_fixture("200 OK", "image/png; charset=binary", &png);
        assert_eq!(
            data,
            Some(format!("data:image/png;base64,{}", STANDARD.encode(&png)))
        );
        let request = request.to_ascii_lowercase();
        assert!(request.starts_with("get /avatar http/1.1\r\n"));
        assert!(!request.contains("authorization:"));
        assert!(!request.contains("cookie:"));
    }

    #[test]
    fn unsafe_oversized_redirected_or_failed_avatar_responses_fall_back() {
        for (status, mime, body) in [
            ("200 OK", "image/svg+xml", b"<svg/>".to_vec()),
            (
                "200 OK",
                "image/png",
                b"<script>invalid raster</script>".to_vec(),
            ),
            ("302 Found", "image/png", b"\x89PNG\r\n\x1a\n".to_vec()),
            ("404 Not Found", "image/png", b"\x89PNG\r\n\x1a\n".to_vec()),
            ("200 OK", "image/png", {
                let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
                bytes.resize(MAX_AVATAR_BYTES as usize + 1, 0);
                bytes
            }),
        ] {
            assert!(
                avatar_fixture(status, mime, &body).0.is_none(),
                "{status} {mime}"
            );
        }
    }

    #[test]
    fn delete_session_ignores_missing_entry_and_propagates_keychain_errors() {
        assert!(map_delete_result(Ok(())).is_ok());
        assert!(map_delete_result(Err(keyring::Error::NoEntry)).is_ok());
        assert_eq!(
            map_delete_result(Err(keyring::Error::PlatformFailure(Box::new(
                std::io::Error::other("keychain locked"),
            )))),
            Err(CommandError::new("keychain"))
        );
    }

    #[test]
    fn remote_avatar_client_is_bounded_and_reads_valid_raster_images() {
        let png = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPa0AAAAASUVORK5CYII=")
            .expect("PNG fixture");
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind fixture");
        let server = format!("http://{}", listener.local_addr().expect("address"));
        let png_bytes = png.clone();
        let fixture = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept fixture");
            let mut request = Vec::new();
            let mut byte = [0];
            while !request.ends_with(b"\r\n\r\n") {
                assert!(request.len() < 8192);
                stream.read_exact(&mut byte).expect("request");
                request.push(byte[0]);
            }
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                png_bytes.len()
            );
            stream.write_all(header.as_bytes()).unwrap();
            stream.write_all(&png_bytes).unwrap();
            String::from_utf8(request).unwrap()
        });
        let data_url = remote_avatar_data_url(&server, "tls_fixture");
        let request = fixture.join().unwrap();
        assert!(request.starts_with("GET /api/account/avatar HTTP/1.1\r\n"));
        assert_eq!(
            data_url,
            Some(format!("data:image/png;base64,{}", STANDARD.encode(&png)))
        );
    }
}
