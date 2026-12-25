//! Public pages must be readable without an account and isolated from private
//! APIs. They must not become a catch-all for assets or a source of tracking.

mod common;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use common::Harness;
use reqwest::{Method, StatusCode, header, redirect::Policy};
use sha2::{Digest, Sha256};

#[tokio::test]
async fn pages_and_their_assets_are_public_static_and_csp_restricted() {
    let h = Harness::start().await;
    for (path, content_type, expected) in [
        ("/", "text/html; charset=utf-8", "看清 Token"),
        ("/privacy", "text/html; charset=utf-8", "隐私政策"),
        ("/assets/site.css", "text/css; charset=utf-8", "--primary"),
        ("/assets/tokenlens.svg", "image/svg+xml", "<svg"),
    ] {
        let response = h
            .http
            .get(format!("{}{path}", h.base))
            .send()
            .await
            .expect("public page");
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        assert_eq!(
            response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok()),
            Some(content_type),
            "{path}"
        );
        let csp = response
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .and_then(|value| value.to_str().ok())
            .expect("CSP");
        assert!(csp.contains("default-src 'none'"), "{csp}");
        assert!(csp.contains("frame-ancestors 'none'"), "{csp}");
        let script_policy = csp
            .split(';')
            .map(str::trim)
            .find(|d| d.starts_with("script-src"))
            .map(str::to_owned);
        assert_eq!(
            response
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|value| value.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            response
                .headers()
                .get(header::REFERRER_POLICY)
                .and_then(|value| value.to_str().ok()),
            Some("strict-origin-when-cross-origin")
        );
        assert!(response.headers().get(header::SET_COOKIE).is_none());
        let body = response.text().await.expect("body");
        if path == "/" {
            assert!(body.contains(r#"id="faq""#));
            let (_, tail) = body.split_once("<script>").expect("homepage animation");
            let (script, _) = tail.split_once("</script>").expect("closed script");
            let hash = STANDARD.encode(Sha256::digest(script.as_bytes()));
            assert_eq!(script_policy, Some(format!("script-src 'sha256-{hash}'")));
            assert_eq!(body.matches("<script").count(), 1);
            assert!(body.contains(
                "class=\"nav-download\" href=\"https://github.com/Dawn-4ever1/TokenLens\" rel=\"noopener noreferrer\">GitHub <span aria-hidden=\"true\">↗</span></a>"
            ));
            assert!(!body.contains("href=\"#download-title\">下载应用"));
        } else {
            assert!(script_policy.is_none());
            assert!(!body.contains("<script"));
        }
        if path == "/privacy" {
            assert!(body.contains(r#"id="accounts""#));
        }
        assert!(body.contains(expected), "{path}");
        if path == "/assets/tokenlens.svg" {
            let current = include_str!("../../app/public/favicon.svg").replace("\r\n", "\n");
            assert_eq!(
                body.replace("\r\n", "\n"),
                current,
                "website icon must match the current app artwork"
            );
            assert!(body.contains("fill=\"#1a1714\""));
            assert!(!body.contains("fill=\"#1e2b4a\""));
        }
        if path == "/assets/site.css" {
            assert!(body.contains(
                ".download-section { background: #1a1714; color: #f6f1e7; border-top: 0; }"
            ));
        }
        assert!(!body.contains("tls_"), "{path}");
    }
}

async fn search_document(h: &Harness, path: &str, content_type: &str) -> String {
    let url = format!("{}{path}", h.base);
    let get = h.http.get(&url).send().await.expect("GET");
    let head = h.http.head(&url).send().await.expect("HEAD");
    for response in [&get, &head] {
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        let headers = response.headers();
        assert_eq!(headers[header::CONTENT_TYPE], content_type, "{path}");
        assert_eq!(headers[header::CACHE_CONTROL], "public, max-age=300");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert_eq!(
            headers[header::REFERRER_POLICY],
            "strict-origin-when-cross-origin"
        );
        let csp = headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .expect("CSP");
        assert!(csp.contains("default-src 'none'") && !csp.contains("script-src"));
        assert!(csp.contains("frame-ancestors 'none'"), "{path}: {csp}");
        assert!(!headers.contains_key(header::SET_COOKIE));
    }
    assert!(head.bytes().await.expect("HEAD body").is_empty(), "{path}");
    get.text().await.expect("document")
}

#[tokio::test]
async fn search_documents_are_public_and_do_not_count_as_visits() {
    let h = Harness::start().await;
    let plain = "text/plain; charset=utf-8";
    let robots = search_document(&h, "/robots.txt", plain).await;
    assert_eq!(
        robots
            .lines()
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>(),
        [
            "User-agent: *",
            "Disallow: /api/",
            "Disallow: /downloads/",
            "Allow: /",
            "Sitemap: https://tokenlens.online/sitemap.xml",
        ]
    );
    assert!(!robots.to_ascii_lowercase().contains("stats"));

    let llms = search_document(&h, "/llms.txt", plain).await;
    assert!(llms.starts_with("# TokenLens"));
    assert!(llms.contains("## 简体中文"));
    for link in [
        "https://tokenlens.online/",
        "https://tokenlens.online/privacy",
        "https://tokenlens.online/privacy#accounts",
        "https://tokenlens.online/#faq",
        "https://github.com/Dawn-4ever1/TokenLens",
        "https://github.com/Dawn-4ever1/TokenLens/releases",
        "https://github.com/Dawn-4ever1/TokenLens/blob/main/README.md",
        "https://github.com/Dawn-4ever1/TokenLens/blob/main/README.zh-CN.md",
        "https://github.com/Dawn-4ever1/TokenLens/blob/main/deploy/README.md",
    ] {
        assert!(llms.contains(&format!("]({link})")), "{link}");
    }
    for forbidden in ["D0", "TokenLens-", "/downloads/", "/stats"] {
        assert!(!llms.contains(forbidden), "{forbidden}");
    }

    let sitemap = search_document(&h, "/sitemap.xml", "application/xml; charset=utf-8").await;
    assert_public_sitemap(&sitemap);
    search_document(&h, "/guides/codex-token-usage", "text/html; charset=utf-8").await;

    // Flush the in-memory buffer before checking every metric, including downloads.
    h.state.flush_site_metrics().await;
    assert_eq!(h.count("SELECT COUNT(*) FROM site_daily_counts"), 0);
}

fn assert_public_sitemap(xml: &str) {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    enum Sitemap {
        #[serde(rename = "urlset")]
        UrlSet {
            #[serde(rename = "@xmlns")]
            namespace: String,
            #[serde(rename = "url")]
            urls: Vec<Entry>,
        },
    }
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Entry {
        loc: String,
    }

    let Sitemap::UrlSet { namespace, urls } = quick_xml::de::from_str(xml).expect("sitemap XML");
    assert_eq!(namespace, "http://www.sitemaps.org/schemas/sitemap/0.9");
    assert_eq!(
        urls.into_iter().map(|url| url.loc).collect::<Vec<_>>(),
        [
            "https://tokenlens.online/",
            "https://tokenlens.online/privacy",
            "https://tokenlens.online/guides/claude-code-token-usage",
            "https://tokenlens.online/en/guides/claude-code-token-usage",
            "https://tokenlens.online/guides/codex-token-usage",
            "https://tokenlens.online/en/guides/codex-token-usage",
            "https://tokenlens.online/guides/usage-limits",
            "https://tokenlens.online/en/guides/usage-limits",
        ]
    );
}

#[tokio::test]
async fn guides_are_static_paired_by_language_and_not_counted() {
    let h = Harness::start().await;
    let html = "text/html; charset=utf-8";
    let site = "https://tokenlens.online";
    let home = h.http.get(&h.base).send().await.unwrap();
    let home = home.text().await.unwrap();
    let mut titles = std::collections::HashSet::new();
    for topic in [
        "claude-code-token-usage",
        "codex-token-usage",
        "usage-limits",
    ] {
        let chinese = format!("/guides/{topic}");
        let english = format!("/en/guides/{topic}");
        for (path, lang) in [(&chinese, "zh-CN"), (&english, "en")] {
            let body = search_document(&h, path, html).await;
            assert!(body.contains(&format!("<html lang=\"{lang}\">")), "{path}");
            assert!(home.contains(&format!("href=\"{path}\"")), "{path}");
            assert!(
                body.contains(&format!("rel=\"canonical\" href=\"{site}{path}\"")),
                "{path}"
            );
            // Search engines ignore language links that are not mutual.
            for (other, code) in [(&chinese, "zh-CN"), (&english, "en")] {
                assert!(
                    body.contains(&format!("hreflang=\"{code}\" href=\"{site}{other}\"")),
                    "{path}: {code}"
                );
            }
            assert!(!body.contains("<script"), "{path}");
            assert_eq!(body.matches("<h1").count(), 1, "{path}");
            let title = body.split("<title>").nth(1).expect("title");
            assert!(titles.insert(title.split('<').next().unwrap().to_owned()));
            // Every local link has to lead somewhere.
            for link in body.split("href=\"/").skip(1) {
                let target = link.split(['"', '#']).next().unwrap();
                if target.starts_with("downloads/") {
                    continue;
                }
                let response = h.http.get(format!("{}/{target}", h.base)).send();
                assert_eq!(response.await.unwrap().status(), StatusCode::OK, "{target}");
            }
            for anchor in body.split("href=\"#").skip(1) {
                let id = anchor.split('"').next().unwrap();
                assert!(body.contains(&format!("id=\"{id}\"")), "{path}#{id}");
            }
        }
    }
    let posted = h.http.post(format!("{}/guides/codex-token-usage", h.base));
    assert_eq!(
        posted.send().await.unwrap().status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
    let missing = h.http.get(format!("{}/guides/other", h.base));
    assert_eq!(
        missing.send().await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn demo_screenshots_are_explicit_local_assets_with_immutable_caching() {
    let h = Harness::start().await;
    for path in [
        "/assets/overview.webp",
        "/assets/trends.webp",
        "/assets/session-detail.webp",
        "/assets/devices.webp",
    ] {
        let response = h
            .http
            .get(format!("{}{path}", h.base))
            .send()
            .await
            .expect("demo screenshot");
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).expect("type"),
            "image/webp"
        );
        assert_eq!(
            response
                .headers()
                .get(header::CACHE_CONTROL)
                .expect("cache"),
            "public, max-age=86400"
        );
        assert!(response.headers().get(header::SET_COOKIE).is_none());
        let bytes = response.bytes().await.expect("image bytes");
        assert!(bytes.starts_with(b"RIFF"), "{path}: WebP header");
        assert_eq!(&bytes[8..12], b"WEBP", "{path}: WebP format");
        assert!(bytes.len() > 10_000, "{path}: complete image");
        assert!(bytes.len() < 200_000, "{path}: optimized image");
    }
    let response = h
        .http
        .get(format!("{}/assets/overview.webp/extra", h.base))
        .send()
        .await
        .expect("unknown image route");
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_home_page_puts_the_visitors_desktop_download_first_without_scripts() {
    let h = Harness::start().await;
    for (user_agent, recommended, other) in [
        (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15",
            "macos",
            "windows",
        ),
        (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            "windows",
            "macos",
        ),
    ] {
        let response = h
            .http
            .get(format!("{}/", h.base))
            .header(header::USER_AGENT, user_agent)
            .send()
            .await
            .expect("home page");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get(header::VARY)
                .and_then(|value| value.to_str().ok()),
            Some("User-Agent, Sec-CH-UA-Platform")
        );
        assert!(response.headers().get(header::SET_COOKIE).is_none());
        let body = response.text().await.expect("body");
        let primary = |platform: &str| {
            format!("class=\"button button-primary\" data-download-platform=\"{platform}\"")
        };
        assert_eq!(body.matches(&primary(recommended)).count(), 2);
        assert_eq!(body.matches(&primary(other)).count(), 0);
        for section in body.split("class=\"actions download-actions\"").skip(1) {
            let section = section.split("</div>").next().expect("hero downloads");
            let first = format!("data-download-platform=\"{recommended}\"");
            let second = format!("data-download-platform=\"{other}\"");
            assert!(section.find(&first) < section.find(&second), "hero");
        }
        for section in body.split("<div class=\"download-buttons\">").skip(1) {
            let first = format!("data-download-platform=\"{recommended}\"");
            let second = format!("data-download-platform=\"{other}\"");
            if section.contains(&first) && section.contains(&second) {
                assert!(section.find(&first) < section.find(&second), "bottom");
            }
        }
        assert!(body.contains("href=\"/downloads/latest/windows\""));
        assert!(body.contains("href=\"/downloads/latest/macos\""));
        assert_eq!(body.matches("<script").count(), 1);
        assert!(!body.contains("{{"));
    }
}

#[tokio::test]
async fn site_counters_are_anonymous_and_need_the_operator_token() {
    let h = Harness::start_with_stats_token("test-stats-token").await;

    // A wrong or missing token must look exactly like an unknown route.
    for path in ["/stats/wrong-token", "/stats/test-stats-token/extra"] {
        let response = h
            .http
            .get(format!("{}{path}", h.base))
            .send()
            .await
            .expect("stats page");
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
    }

    // GETs count; HEAD checks do not. The privacy page is counted separately.
    for _ in 0..2 {
        assert_eq!(
            h.http
                .get(format!("{}/", h.base))
                .send()
                .await
                .expect("home")
                .status(),
            StatusCode::OK
        );
    }
    assert_eq!(
        h.http
            .head(format!("{}/", h.base))
            .send()
            .await
            .expect("head")
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        h.http
            .get(format!("{}/privacy", h.base))
            .send()
            .await
            .expect("privacy")
            .status(),
        StatusCode::OK
    );

    // Automated crawlers and CLI tools do not inflate page counts.
    assert_eq!(
        h.http
            .get(format!("{}/", h.base))
            .header(
                header::USER_AGENT,
                "Mozilla/5.0 (compatible; Googlebot/2.1)"
            )
            .send()
            .await
            .expect("bot")
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        h.http
            .get(format!("{}/privacy", h.base))
            .header(header::USER_AGENT, "curl/8.7.1")
            .send()
            .await
            .expect("curl")
            .status(),
        StatusCode::OK
    );

    // Buffered counts stay in memory until flushed (or read via /stats/{token}).
    h.state.flush_site_metrics().await;

    assert_eq!(
        h.count("SELECT count FROM site_daily_counts WHERE metric = 'home_view'"),
        2
    );
    assert_eq!(
        h.count("SELECT count FROM site_daily_counts WHERE metric = 'privacy_view'"),
        1
    );
    let columns: Vec<String> = h
        .side_db()
        .prepare("PRAGMA table_info(site_daily_counts)")
        .expect("table")
        .query_map([], |row| row.get(1))
        .expect("columns")
        .collect::<Result<_, _>>()
        .expect("column names");
    assert_eq!(columns, ["day", "metric", "count"]);

    let response = h
        .http
        .get(format!("{}/stats/test-stats-token", h.base))
        .send()
        .await
        .expect("stats");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        response
            .headers()
            .get("x-robots-tag")
            .and_then(|value| value.to_str().ok()),
        Some("noindex, nofollow")
    );
    assert!(response.headers().get(header::SET_COOKIE).is_none());
    let body = response.text().await.expect("body");
    assert!(body.contains("官网访问统计"));
    assert!(body.contains("今日首页打开"));
    assert!(body.contains("<strong>2</strong>"));
    assert!(!body.contains("<script"));
    assert!(!body.contains("test-stats-token"));
}

#[tokio::test]
async fn stats_route_is_absent_without_configuration() {
    let h = Harness::start().await;
    let response = h
        .http
        .get(format!("{}/stats/any-token", h.base))
        .send()
        .await
        .expect("stats");
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(
        h.count("SELECT COUNT(*) FROM site_daily_counts") == 0,
        "the disabled route must not write counters"
    );
}

#[tokio::test]
async fn public_routes_do_not_expose_files_or_relax_private_api_authentication() {
    let h = Harness::start().await;
    // Disable redirects so normalized dot-segments cannot turn into a false
    // pass by landing on a valid route after the server already accepted them.
    let no_redirect = reqwest::Client::builder()
        .redirect(Policy::none())
        .build()
        .expect("client");
    for path in [
        "/index.html",
        "/public/llms.txt",
        "/robots.txt/extra",
        "/sitemap.xml.bak",
        "/assets/../public/privacy.html",
        "/assets/not-found",
        "/privacy/../data/tokenlens.sqlite",
    ] {
        let response = no_redirect
            .get(format!("{}{path}", h.base))
            .send()
            .await
            .expect("unknown path");
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert!(
            response.bytes().await.expect("404 body").is_empty(),
            "{path}"
        );
    }
    for path in [
        "/",
        "/privacy",
        "/assets/site.css",
        "/robots.txt",
        "/sitemap.xml",
        "/llms.txt",
    ] {
        let response = h
            .http
            .request(Method::POST, format!("{}{path}", h.base))
            .send()
            .await
            .expect("POST public page");
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED, "{path}");
    }
    let (status, _) = h.get("/api/auth/me", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = h.get("/api/dashboard/summary", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let health = h
        .http
        .get(format!("{}/healthz", h.base))
        .send()
        .await
        .expect("health");
    assert_eq!(health.status(), StatusCode::OK);
}

#[tokio::test]
async fn stats_page_displays_configured_time_zone_label() {
    let h =
        Harness::start_in_with_stats(chrono_tz::America::New_York, Some("tz-stats-token")).await;
    let body = h
        .http
        .get(format!("{}/stats/tz-stats-token", h.base))
        .send()
        .await
        .expect("stats")
        .text()
        .await
        .expect("text");
    assert!(body.contains("America/New_York"), "{body}");
    assert!(!body.contains("北京时间"), "{body}");
}
