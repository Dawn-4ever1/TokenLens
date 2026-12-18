//! HTTP transport (blocking, small) and server URL rules.

use std::io::Write;
use std::time::Duration;

/// Responses larger than this are treated as failures.
pub const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(3600);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub retry_after: Option<Duration>,
    pub body: Vec<u8>,
}

/// No URL or response text is kept: the server URL is configuration and
/// error bodies could echo request details.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum TransportError {
    #[error("the server could not be reached")]
    Network,
    #[error("the server response could not be read")]
    Body,
}

pub trait Transport: Send {
    fn post(
        &self,
        url: &str,
        bearer: Option<&str>,
        gzip: bool,
        body: &[u8],
    ) -> Result<HttpResponse, TransportError>;
}

pub struct UreqTransport {
    agent: ureq::Agent,
}

impl Default for UreqTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl UreqTransport {
    pub fn new() -> Self {
        Self::with_timeouts(Duration::from_secs(10), Duration::from_secs(60))
    }

    pub fn with_timeouts(connect: Duration, global: Duration) -> Self {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            // A redirect could carry the bearer token to another host.
            .max_redirects(0)
            .timeout_connect(Some(connect))
            .timeout_global(Some(global))
            .tls_config(
                ureq::tls::TlsConfig::builder()
                    .provider(if cfg!(any(target_os = "windows", target_os = "macos")) {
                        ureq::tls::TlsProvider::NativeTls
                    } else {
                        ureq::tls::TlsProvider::Rustls
                    })
                    .build(),
            )
            .build();
        Self {
            agent: ureq::Agent::new_with_config(config),
        }
    }
}

/// Dashboard replies (session lists, coverage matrices) can be larger than
/// ingest replies.
pub const MAX_GET_RESPONSE_BYTES: u64 = 8 * 1024 * 1024;

impl UreqTransport {
    pub fn get(&self, url: &str, bearer: Option<&str>) -> Result<HttpResponse, TransportError> {
        let mut request = self.agent.get(url).header("Accept", "application/json");
        if let Some(token) = bearer {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        let mut response = request.call().map_err(|_| TransportError::Network)?;
        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .with_config()
            .limit(MAX_GET_RESPONSE_BYTES)
            .read_to_vec()
            .map_err(|_| TransportError::Body)?;
        Ok(HttpResponse {
            status,
            retry_after: None,
            body,
        })
    }
}

impl Transport for UreqTransport {
    fn post(
        &self,
        url: &str,
        bearer: Option<&str>,
        gzip: bool,
        body: &[u8],
    ) -> Result<HttpResponse, TransportError> {
        let mut request = self
            .agent
            .post(url)
            .header("Content-Type", "application/json");
        if gzip {
            request = request.header("Content-Encoding", "gzip");
        }
        if let Some(token) = bearer {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        let mut response = request.send(body).map_err(|_| TransportError::Network)?;
        let status = response.status().as_u16();
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .map(|secs| Duration::from_secs(secs.min(MAX_RETRY_AFTER.as_secs())));
        let body = response
            .body_mut()
            .with_config()
            .limit(MAX_RESPONSE_BYTES)
            .read_to_vec()
            .map_err(|_| TransportError::Body)?;
        Ok(HttpResponse {
            status,
            retry_after,
            body,
        })
    }
}

pub fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    // Writing to a Vec cannot fail.
    let _ = encoder.write_all(bytes);
    encoder.finish().unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum UrlError {
    #[error(
        "the server address must start with https:// (http:// is only allowed for this computer)"
    )]
    Scheme,
    #[error("the server address must not contain a user, query or fragment")]
    Shape,
}

/// `https://host[:port][/prefix]`, or plain http for a loopback host only.
/// Returns the address without a trailing `/`.
pub fn validate_server_url(input: &str) -> Result<String, UrlError> {
    let (scheme, rest) = input.trim().split_once("://").ok_or(UrlError::Scheme)?;
    let rest = rest.trim_end_matches('/');
    if rest.is_empty()
        || rest
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, '@' | '?' | '#' | '\\'))
    {
        return Err(UrlError::Shape);
    }
    let authority = rest.split('/').next().unwrap_or_default();
    let (host, port_part) = if let Some(after_open) = authority.strip_prefix('[') {
        let Some((inner, after_close)) = after_open.split_once(']') else {
            return Err(UrlError::Shape);
        };
        if inner.is_empty() {
            return Err(UrlError::Shape);
        }
        let port = match after_close {
            "" => None,
            _ => Some(after_close.strip_prefix(':').ok_or(UrlError::Shape)?),
        };
        (format!("[{inner}]"), port)
    } else {
        if authority.contains('[') || authority.contains(']') {
            return Err(UrlError::Shape);
        }
        match authority.split_once(':') {
            Some((host, port)) => (host.to_owned(), Some(port)),
            None => (authority.to_owned(), None),
        }
    };
    if host.is_empty()
        || port_part
            .is_some_and(|port| port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(UrlError::Shape);
    }
    match scheme {
        "https" => {}
        "http" if matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]") => {}
        _ => return Err(UrlError::Scheme),
    }
    Ok(format!("{scheme}://{rest}"))
}

/// Only this exact JSON object on a 401 confirms a TokenLens rejection.
/// Serde also accepts positional arrays for structs, so require an object.
pub fn credential_rejected(body: &[u8]) -> bool {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Rejection<'a> {
        error: &'a str,
    }
    body.trim_ascii_start().starts_with(b"{")
        && serde_json::from_slice::<Rejection<'_>>(body).is_ok_and(|r| r.error == "unauthorized")
}

/// Parses `{"error": "<code>"}` and keeps the code only if it looks like one.
pub fn error_code(body: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    let code = value.get("error")?.as_str()?;
    (!code.is_empty()
        && code.len() <= 64
        && code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_'))
    .then(|| code.to_owned())
}

/// `true` when `ours` is a lower `major.minor.patch` than `minimum`.
/// Unparseable versions never block.
pub fn version_below(ours: &str, minimum: &str) -> bool {
    let parse = |text: &str| -> Option<Vec<u64>> {
        let core = text.trim().split(['-', '+']).next()?;
        (!core.is_empty())
            .then(|| core.split('.').map(|part| part.parse().ok()).collect())
            .flatten()
    };
    let (Some(mut ours), Some(mut minimum)) = (parse(ours), parse(minimum)) else {
        return false;
    };
    let len = ours.len().max(minimum.len());
    ours.resize(len, 0);
    minimum.resize(len, 0);
    ours < minimum
}

#[cfg(test)]
pub mod fake {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    #[derive(Debug, Clone)]
    pub struct Sent {
        pub url: String,
        pub bearer: Option<String>,
        pub gzip: bool,
        pub body: Vec<u8>,
    }

    /// Replies from a script; records what was sent.
    #[derive(Clone, Default)]
    pub struct FakeTransport {
        pub replies: Arc<Mutex<VecDeque<Result<HttpResponse, TransportError>>>>,
        pub sent: Arc<Mutex<Vec<Sent>>>,
    }

    impl FakeTransport {
        pub fn push(&self, status: u16, body: serde_json::Value) {
            self.replies
                .lock()
                .expect("lock")
                .push_back(Ok(HttpResponse {
                    status,
                    retry_after: None,
                    body: serde_json::to_vec(&body).expect("json"),
                }));
        }

        pub fn push_raw(&self, reply: Result<HttpResponse, TransportError>) {
            self.replies.lock().expect("lock").push_back(reply);
        }

        pub fn sent(&self) -> Vec<Sent> {
            self.sent.lock().expect("lock").clone()
        }
    }

    impl Transport for FakeTransport {
        fn post(
            &self,
            url: &str,
            bearer: Option<&str>,
            gzip: bool,
            body: &[u8],
        ) -> Result<HttpResponse, TransportError> {
            self.sent.lock().expect("lock").push(Sent {
                url: url.to_owned(),
                bearer: bearer.map(str::to_owned),
                gzip,
                body: body.to_vec(),
            });
            self.replies
                .lock()
                .expect("lock")
                .pop_front()
                .unwrap_or(Err(TransportError::Network))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_urls_are_https_or_loopback_http() {
        assert_eq!(
            validate_server_url(" https://dash.example.com/ "),
            Ok("https://dash.example.com".to_owned())
        );
        assert!(validate_server_url("https://dash.example.com:8443/prefix").is_ok());
        for ok in [
            "http://127.0.0.1:8787",
            "http://localhost:8787/",
            "http://[::1]:8787",
        ] {
            assert!(validate_server_url(ok).is_ok(), "{ok}");
        }
        for (bad, error) in [
            ("http://dash.example.com", UrlError::Scheme),
            ("http://127.0.0.1.example.com", UrlError::Scheme),
            ("ftp://dash.example.com", UrlError::Scheme),
            ("dash.example.com", UrlError::Scheme),
            ("https://user@dash.example.com", UrlError::Shape),
            ("https://dash.example.com/?token=x", UrlError::Shape),
            ("https://dash.example.com/#x", UrlError::Shape),
            ("https://", UrlError::Shape),
            ("https://dash example.com", UrlError::Shape),
            ("http://[::1]evil.com", UrlError::Shape),
            ("http://[::1", UrlError::Shape),
            ("http://[::1]:", UrlError::Shape),
            ("http://127.0.0.1:abc", UrlError::Shape),
            ("http://[]", UrlError::Shape),
        ] {
            assert_eq!(validate_server_url(bad), Err(error), "{bad}");
        }
    }

    #[test]
    fn error_codes_and_versions() {
        assert_eq!(
            error_code(br#"{"error":"invalid_pair_code"}"#).as_deref(),
            Some("invalid_pair_code")
        );
        assert_eq!(error_code(br#"{"error":"/some/path"}"#), None);
        assert_eq!(error_code(b"not json"), None);
        assert!(version_below("0.1.0", "0.2.0"));
        assert!(version_below("0.9.9", "0.10.0"));
        assert!(!version_below("0.1.0", "0.1.0"));
        assert!(!version_below("0.5.34", "0.5.34.0"));
        assert!(version_below("0.5.34", "0.5.34.1"));
        assert!(!version_below("1.0.0-beta", "0.9.0"));
        assert!(!version_below("x", "0.1.0"));
    }

    #[test]
    fn gzip_round_trips() {
        use std::io::Read;
        let packed = gzip(b"hello hello hello");
        let mut out = String::new();
        flate2::read::GzDecoder::new(packed.as_slice())
            .read_to_string(&mut out)
            .expect("gunzip");
        assert_eq!(out, "hello hello hello");
    }
}
