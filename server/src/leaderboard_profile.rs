//! Only a confirmed snapshot can enter the public leaderboard.

use std::io::Cursor;

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, codecs::jpeg};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{accounts::Account, http::ApiError, secrets};

pub(crate) enum ProfileError {
    Request(ApiError),
    Sqlite(rusqlite::Error),
}

impl From<ApiError> for ProfileError {
    fn from(error: ApiError) -> Self {
        Self::Request(error)
    }
}

impl From<rusqlite::Error> for ProfileError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

impl From<ProfileError> for ApiError {
    fn from(error: ProfileError) -> Self {
        match error {
            ProfileError::Request(api) => api,
            ProfileError::Sqlite(sqlite) => {
                tracing::error!(code = ?sqlite.sqlite_error_code(), "leaderboard write failed");
                Self::Internal
            }
        }
    }
}

const AVATAR_PREFIX: &str = "data:image/jpeg;base64,";
const AVATAR_LIMIT: usize = 12_288;
const AVATAR_SIDE: u32 = 64;
const PREVIEW_TTL_MS: i64 = 15 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Provider {
    Github,
    Google,
    Custom,
}

impl Provider {
    fn as_str(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Google => "google",
            Self::Custom => "custom",
        }
    }
}

impl rusqlite::types::FromSql for Provider {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        match value.as_str()? {
            "github" => Ok(Self::Github),
            "google" => Ok(Self::Google),
            "custom" => Ok(Self::Custom),
            _ => Err(rusqlite::types::FromSqlError::InvalidType),
        }
    }
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Profile {
    pub(crate) public_id: String,
    pub(crate) provider: Provider,
    pub(crate) display_name: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub(crate) avatar: Option<String>,
}

#[derive(PartialEq, Serialize)]
struct Identity {
    provider: Provider,
    subject: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
}

fn identity(conn: &Connection, id: &str) -> rusqlite::Result<Option<Identity>> {
    conn.query_row(
        "SELECT provider, subject, display_name, avatar_url FROM account_identities
         WHERE account_id = ?1 AND provider IN ('github', 'google')
         ORDER BY last_login_at DESC, provider, subject LIMIT 1",
        [id],
        |row| {
            Ok(Identity {
                provider: row.get(0)?,
                subject: row.get(1)?,
                display_name: row.get(2)?,
                avatar_url: row.get(3)?,
            })
        },
    )
    .optional()
}

fn digest(value: &impl Serialize) -> String {
    secrets::sha256_hex(&serde_json::to_string(value).expect("only strings and enums in snapshots"))
}

pub(crate) fn personal_space(conn: &Connection, account: &Account) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM accounts WHERE tenant_id = ?1 AND id <> ?2)",
        params![account.tenant_id, account.id],
        |row| row.get(0),
    )
}

pub(crate) fn published(conn: &Connection, id: &str) -> rusqlite::Result<Option<Profile>> {
    conn.prepare_cached(
        "SELECT i.public_id, p.provider, p.display_name, p.avatar
         FROM leaderboard_profiles p JOIN leaderboard_public_ids i USING(account_id)
         WHERE p.account_id = ?1",
    )?
    .query_row([id], |row| {
        Ok(Profile {
            public_id: row.get(0)?,
            provider: row.get(1)?,
            display_name: row.get(2)?,
            avatar: row.get(3)?,
        })
    })
    .optional()
}

fn public_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT public_id FROM leaderboard_public_ids WHERE account_id = ?1",
        [id],
        |row| row.get(0),
    )
    .optional()
}

fn allocate_id(conn: &Connection, id: &str) -> rusqlite::Result<String> {
    if let Some(existing) = public_id(conn, id)? {
        return Ok(existing);
    }
    loop {
        let value = secrets::new_leaderboard_public_id();
        if conn.execute(
            "INSERT INTO leaderboard_public_ids (account_id, public_id) VALUES (?1, ?2)
             ON CONFLICT(public_id) DO NOTHING",
            params![id, value],
        )? == 1
        {
            return Ok(value);
        }
    }
}

fn safe_name(value: &str, max: usize) -> Option<&str> {
    // Reject Bidi_Control in addition to the Unicode control characters.
    if value.chars().any(|ch| {
        matches!(ch, '@' | '\u{ff20}' | '\u{fe6b}')
            || ch.is_control()
            || matches!(ch, '\u{061c}' | '\u{200e}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{206f}')
    }) {
        return None;
    }
    let trimmed = value.trim();
    (1..=max)
        .contains(&trimmed.chars().count())
        .then_some(trimmed)
}

pub(crate) struct Preview {
    profile: Profile,
    pub(crate) avatar_url: Option<String>,
    reservation: String,
}

// Ask for a small source when the provider's size parameter is recognizable.
// The existing proxy enforces the same host and byte limits on the final URL.
fn preview_avatar_url(url: &str) -> Option<String> {
    if !crate::avatar_data::avatar_url_allowed(url) {
        return None;
    }
    let path = url.split(['?', '#']).next()?;
    if path.starts_with("https://avatars.githubusercontent.com/u/") {
        return Some(format!("{path}?s=128"));
    }
    if let Some((base, size)) = path.rsplit_once("=s")
        && let Some(digits) = size.strip_suffix("-c")
        && !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
    {
        return Some(format!("{base}=s128-c{}", &url[path.len()..]));
    }
    Some(url.to_owned())
}

pub(crate) fn begin_preview(
    conn: &Connection,
    account: &Account,
    now: i64,
) -> Result<Preview, ProfileError> {
    if !personal_space(conn, account)? {
        return Err(ApiError::SharedSpace.into());
    }
    let identity = identity(conn, &account.id)?;
    let public_id = allocate_id(conn, &account.id)?;
    let mut profile = Profile {
        public_id,
        provider: Provider::Custom,
        display_name: String::new(),
        avatar: None,
    };
    let mut avatar_url = None;
    if let Some(source) = &identity {
        profile.provider = source.provider;
        let name = source
            .display_name
            .as_deref()
            .and_then(|value| safe_name(value, 64))
            .filter(|value| {
                source.provider != Provider::Github || crate::github::valid_profile_login(value)
            })
            .ok_or(ApiError::ProfileUnavailable)?;
        profile.display_name = name.to_owned();
        avatar_url = source.avatar_url.as_deref().and_then(preview_avatar_url);
    } else if let Some(previous) = published(conn, &account.id)?
        && previous.provider == Provider::Custom
    {
        profile = previous;
    }
    // Reserve the draft before using the avatar proxy. Other requests can
    // supersede or invalidate it while the network request is in flight.
    let reservation = conn.query_row(
        "INSERT INTO leaderboard_profile_previews
            (account_id, reservation, identity_digest, profile_digest, expires_at)
         VALUES (?1, lower(hex(randomblob(16))), ?2, NULL, ?3)
         ON CONFLICT(account_id) DO UPDATE SET reservation = excluded.reservation,
           identity_digest = excluded.identity_digest, profile_digest = NULL,
           expires_at = excluded.expires_at
         RETURNING reservation",
        params![
            account.id,
            digest(&identity),
            now.saturating_add(PREVIEW_TTL_MS)
        ],
        |row| row.get(0),
    )?;
    Ok(Preview {
        profile,
        avatar_url,
        reservation,
    })
}

pub(crate) fn finish_preview(
    conn: &Connection,
    account: &Account,
    now: i64,
    mut preview: Preview,
    oauth_avatar: Option<String>,
) -> Result<Profile, ProfileError> {
    if !personal_space(conn, account)? {
        return Err(ApiError::SharedSpace.into());
    }
    if preview.profile.provider != Provider::Custom {
        preview.profile.avatar = oauth_avatar;
    }
    let updated = conn.execute(
        "UPDATE leaderboard_profile_previews SET profile_digest = ?1
         WHERE account_id = ?2 AND reservation = ?3 AND identity_digest = ?4 AND expires_at > ?5",
        params![
            digest(&preview.profile),
            account.id,
            preview.reservation,
            digest(&identity(conn, &account.id)?),
            now
        ],
    )?;
    if updated == 0 {
        return Err(ApiError::PreviewRequired.into());
    }
    Ok(preview.profile)
}

pub(crate) fn discard_preview(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM leaderboard_profile_previews WHERE account_id = ?1",
        [id],
    )?;
    Ok(())
}

pub(crate) struct ConfirmedProfile {
    pub(crate) profile: Profile,
    pub(crate) was_public: bool,
}

pub(crate) fn confirm(
    conn: &Connection,
    account: &Account,
    now: i64,
    mut profile: Profile,
) -> Result<Option<ConfirmedProfile>, ProfileError> {
    let current_identity = identity(conn, &account.id)?;
    if public_id(conn, &account.id)?.as_deref() != Some(&profile.public_id)
        || profile.provider
            != current_identity
                .as_ref()
                .map_or(Provider::Custom, |i| i.provider)
    {
        return Err(ApiError::PreviewRequired.into());
    }
    let previous = published(conn, &account.id)?;
    // Compare the canonical thumbnail, including on a retry after a lost reply.
    // Keep the stored bytes unchanged when the user only edits their name.
    if profile.provider == Provider::Custom {
        profile.display_name = safe_name(&profile.display_name, 24)
            .ok_or(ApiError::BadRequest)?
            .to_owned();
        if let Some(avatar) = &profile.avatar
            && previous.as_ref().and_then(|p| p.avatar.as_ref()) != Some(avatar)
        {
            profile.avatar = Some(custom_thumbnail(avatar).ok_or(ApiError::BadRequest)?);
        }
    }
    // A retry of the already visible snapshot leaves pending edits intact.
    if previous.as_ref() == Some(&profile) {
        return Ok(None);
    }
    let preview = conn
        .query_row(
            "SELECT profile_digest FROM leaderboard_profile_previews
             WHERE account_id = ?1 AND identity_digest = ?2 AND expires_at > ?3
               AND profile_digest IS NOT NULL",
            params![account.id, digest(&current_identity), now],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    let expected = preview.ok_or(ApiError::PreviewRequired)?;
    if profile.provider != Provider::Custom && digest(&profile) != expected {
        return Err(ApiError::PreviewRequired.into());
    }
    Ok(Some(ConfirmedProfile {
        profile,
        was_public: previous.is_some(),
    }))
}

pub(crate) fn publish(conn: &Connection, id: &str, profile: &Profile) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO leaderboard_profiles (account_id, provider, display_name, avatar)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(account_id) DO UPDATE SET provider = excluded.provider,
           display_name = excluded.display_name, avatar = excluded.avatar",
        params![
            id,
            profile.provider.as_str(),
            profile.display_name,
            profile.avatar
        ],
    )?;
    discard_preview(conn, id)
}

fn bounded_decoder(
    bytes: &[u8],
    format: ImageFormat,
    max_side: u32,
) -> Option<impl ImageDecoder + '_> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(max_side);
    limits.max_image_height = Some(max_side);
    limits.max_alloc = Some(32 * 1024 * 1024);
    reader.limits(limits);
    reader.into_decoder().ok()
}

pub(crate) fn oauth_thumbnail(bytes: &[u8], mime: &str) -> Option<String> {
    let format = match mime {
        "image/jpeg" => ImageFormat::Jpeg,
        "image/png" => ImageFormat::Png,
        "image/webp" => ImageFormat::WebP,
        "image/gif" => ImageFormat::Gif,
        _ => return None,
    };
    let image = DynamicImage::from_decoder(bounded_decoder(bytes, format, 2048)?).ok()?;
    let side = image.width().min(image.height());
    let square = image.crop_imm(
        (image.width() - side) / 2,
        (image.height() - side) / 2,
        side,
        side,
    );
    let thumbnail = square.resize_exact(
        AVATAR_SIDE,
        AVATAR_SIDE,
        image::imageops::FilterType::Triangle,
    );
    // Match the desktop canvas when flattening transparent pixels for JPEG.
    let mut white = image::RgbaImage::from_pixel(AVATAR_SIDE, AVATAR_SIDE, image::Rgba([255; 4]));
    image::imageops::overlay(&mut white, &thumbnail, 0, 0);
    encode_thumbnail(&DynamicImage::ImageRgba8(white).into_rgb8())
}

fn custom_thumbnail(value: &str) -> Option<String> {
    if value.len() > AVATAR_LIMIT {
        return None;
    }
    let bytes = STANDARD.decode(value.strip_prefix(AVATAR_PREFIX)?).ok()?;
    let decoder = bounded_decoder(&bytes, ImageFormat::Jpeg, AVATAR_SIDE)?;
    if decoder.dimensions() != (AVATAR_SIDE, AVATAR_SIDE) {
        return None;
    }
    encode_thumbnail(&DynamicImage::from_decoder(decoder).ok()?.into_rgb8())
}

fn encode_thumbnail(image: &image::RgbImage) -> Option<String> {
    let mut bytes = Vec::new();
    for quality in [88, 75, 60, 45, 30] {
        bytes.clear();
        jpeg::JpegEncoder::new_with_quality(&mut bytes, quality)
            .encode_image(image)
            .ok()?;
        let data = format!("{AVATAR_PREFIX}{}", STANDARD.encode(&bytes));
        if data.len() <= AVATAR_LIMIT {
            return Some(data);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_thumbnails_use_small_images_on_a_white_background() {
        assert_eq!(
            preview_avatar_url("https://avatars.githubusercontent.com/u/4242?v=4").as_deref(),
            Some("https://avatars.githubusercontent.com/u/4242?s=128")
        );
        assert_eq!(
            preview_avatar_url("https://lh3.googleusercontent.com/a/abc=s512-c").as_deref(),
            Some("https://lh3.googleusercontent.com/a/abc=s128-c")
        );
        assert!(preview_avatar_url("https://invalid.example/avatar").is_none());
        let mut rgba = image::RgbaImage::new(128, 96);
        for (x, _, pixel) in rgba.enumerate_pixels_mut() {
            if x >= 64 {
                *pixel = image::Rgba([0, 0, 0, 255]);
            }
        }
        let source = DynamicImage::ImageRgba8(rgba);
        for (format, mime) in [
            (ImageFormat::Png, "image/png"),
            (ImageFormat::WebP, "image/webp"),
            (ImageFormat::Gif, "image/gif"),
        ] {
            let mut encoded = Cursor::new(Vec::new());
            source.write_to(&mut encoded, format).unwrap();
            let data = oauth_thumbnail(encoded.get_ref(), mime).unwrap();
            assert!(data.len() <= AVATAR_LIMIT);
            let bytes = STANDARD
                .decode(data.strip_prefix(AVATAR_PREFIX).unwrap())
                .unwrap();
            let jpeg = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg)
                .unwrap()
                .into_rgb8();
            assert_eq!(jpeg.dimensions(), (64, 64));
            assert!(jpeg.get_pixel(8, 32).0.iter().all(|&v| v >= 250), "{mime}");
            assert!(jpeg.get_pixel(56, 32).0.iter().all(|&v| v <= 5), "{mime}");
        }
    }

    #[test]
    fn delayed_oauth_preview_rechecks_identity_and_confirms_only_its_thumbnail() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open(&dir.path().join("fixtures.sqlite"))
            .unwrap()
            .conn;
        let account = crate::accounts::login_with_identity(
            &mut conn,
            "github",
            "fixture",
            "preview@example.com",
            Some("github-fixture"),
            None,
            1,
        )
        .unwrap()
        .account;
        let in_flight = begin_preview(&conn, &account, 2).ok().unwrap();
        conn.execute(
            "UPDATE account_identities SET display_name = 'other-fixture' WHERE subject = 'fixture'",
            [],
        ).unwrap();
        conn.execute(
            "UPDATE account_identities SET display_name = 'github-fixture' WHERE subject = 'fixture'",
            [],
        ).unwrap();
        assert!(matches!(
            finish_preview(&conn, &account, 4, in_flight, None),
            Err(ProfileError::Request(ApiError::PreviewRequired))
        ));

        let mut png = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(256, 128)
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        let avatar = oauth_thumbnail(&png.into_inner(), "image/png").unwrap();
        assert_eq!(custom_thumbnail(&avatar).as_deref(), Some(avatar.as_str()));
        assert!(oauth_thumbnail(b"invalid jpeg", "image/jpeg").is_none());
        let ready = begin_preview(&conn, &account, 5).ok().unwrap();
        let ready = finish_preview(&conn, &account, 5, ready, Some(avatar.clone()))
            .ok()
            .unwrap();
        let mut forged = ready.clone();
        forged.avatar = None;
        assert!(matches!(
            confirm(&conn, &account, 6, forged),
            Err(ProfileError::Request(ApiError::PreviewRequired))
        ));
        assert_eq!(
            confirm(&conn, &account, 6, ready)
                .ok()
                .flatten()
                .unwrap()
                .profile
                .avatar,
            Some(avatar)
        );
    }
}
