//! A ZIP is a transport only. Store a bounded metadata header and a freshly
//! encoded RGBA PNG in a single app-owned file. Archive names are never paths.
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

use base64::{Engine, engine::general_purpose::STANDARD};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::error::LimitErrorKind;
use image::{ImageDecoder, ImageEncoder, ImageError, ImageFormat, ImageReader, Limits, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::{CompressionMethod, ZipArchive};

use crate::remote::{CmdResult, CommandError};

const MAX_ZIP: usize = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 16;
const MAX_MANIFEST: usize = 16 * 1024;
const MAX_EXTRA: usize = 64 * 1024;
const MAX_HEADER: usize = 64 * 1024;
const MAX_PNG: usize = 16 * 1024 * 1024;
const MAX_PACKS: usize = 24;
const STORE_DIR: &str = "pet-packs";
const MAGIC: &[u8; 4] = b"TLP1";
pub(super) const CELL_WIDTH: u32 = 192;
pub(super) const CELL_HEIGHT: u32 = 208;
pub(super) const COLUMNS: usize = 8;
const WIDTH: u32 = CELL_WIDTH * COLUMNS as u32;
const MAX_ROWS: usize = 12;

fn error(kind: &'static str) -> CommandError {
    CommandError::new(kind)
}

pub(super) fn reserved(id: &str) -> bool {
    id.starts_with("custom-")
}

fn storage_id(id: &str) -> bool {
    id.strip_prefix("custom-").is_some_and(|digest| {
        digest.len() == 56
            && digest
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: String,
    display_name: String,
    #[serde(default)]
    description: String,
    #[serde(default = "legacy_version")]
    sprite_version_number: u8,
    spritesheet_path: String,
}

fn legacy_version() -> u8 {
    1
}

impl Manifest {
    fn valid(&self) -> bool {
        super::model::slug(&self.id)
            && !self.display_name.trim().is_empty()
            && self.display_name.chars().count() <= 128
            && self.description.chars().count() <= 2048
            && [&self.display_name, &self.description]
                .into_iter()
                .all(|text| {
                    text.chars()
                        .all(|c| !c.is_control() || matches!(c, '\t' | '\r' | '\n'))
                })
            && matches!(self.sprite_version_number, 1 | 2)
            && matches!(
                self.spritesheet_path.as_str(),
                "spritesheet.webp" | "spritesheet.png"
            )
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pack {
    pub(super) key: String,
    #[serde(flatten)]
    manifest: Manifest,
    pub(super) frames: Vec<u8>,
    thumbnail_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) head_anchors: Option<super::head::Anchors>,
}

impl Pack {
    pub(super) fn name(&self) -> &str {
        &self.manifest.display_name
    }

    #[cfg(target_os = "macos")]
    pub(super) fn version(&self) -> u8 {
        self.manifest.sprite_version_number
    }

    fn valid(&self, id: &str) -> bool {
        storage_id(id)
            && self.key == id
            && self.manifest.valid()
            && valid_rows(self.manifest.sprite_version_number, self.frames.len())
            && self
                .frames
                .iter()
                .all(|&count| (1..=COLUMNS as u8).contains(&count))
            && self.thumbnail_url.starts_with("data:image/png;base64,")
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pack: Pack,
    wave_urls: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSprite {
    key: String,
    sprite_version_number: u8,
    frames: Vec<u8>,
    sprite_url: String,
    head_anchors: Option<super::head::Anchors>,
}

#[cfg(target_os = "macos")]
pub(super) struct NativeSprite {
    pub(super) pack: Pack,
    pub(super) pixels: RgbaImage,
}

struct Candidate {
    pack: Pack,
    pixels: RgbaImage,
}

fn valid_rows(version: u8, rows: usize) -> bool {
    matches!((version, rows), (1, 9) | (2, 11 | 12))
}

/// Bound central-directory allocation before opening with zip. The supported
/// single-disk ZIPs use the ordinary footer. Comparing the count after parsing
/// also rejects duplicate names (the reader indexes entries by name).
fn directory_bounds(bytes: &[u8]) -> Option<(usize, usize)> {
    const FOOTER: usize = 22;
    let start = bytes.len().saturating_sub(FOOTER + usize::from(u16::MAX));
    let end = bytes.len().checked_sub(FOOTER)?;
    let (offset, footer) = (start..=end).rev().find_map(|offset| {
        let tail = &bytes[offset..];
        let comment = u16::from_le_bytes(tail[20..22].try_into().ok()?) as usize;
        (tail.starts_with(b"PK\x05\x06") && tail.len() == FOOTER + comment)
            .then_some((offset, tail))
    })?;
    let count = u16::from_le_bytes(footer[10..12].try_into().ok()?) as usize;
    let directory_size = u32::from_le_bytes(footer[12..16].try_into().ok()?) as usize;
    let directory_offset = u32::from_le_bytes(footer[16..20].try_into().ok()?) as usize;
    (footer[4..8] == [0; 4]
        && footer[8..10] == footer[10..12]
        && (1..=MAX_ENTRIES).contains(&count)
        && directory_offset.checked_add(directory_size) == Some(offset)
        && directory_size <= MAX_ENTRIES * 4096)
        .then_some((directory_offset, count))
}

fn safe_component(part: &str) -> bool {
    !part.is_empty()
        && part != "."
        && part != ".."
        && !part.ends_with(['.', ' '])
        && !part.chars().any(|c| {
            c.is_control() || matches!(c, '\\' | ':' | '/' | '<' | '>' | '"' | '|' | '?' | '*')
        })
}

fn asset_limit(name: &str) -> Option<usize> {
    match name {
        "pet.json" => Some(MAX_MANIFEST),
        "spritesheet.webp" | "spritesheet.png" => Some(MAX_ZIP),
        _ => {
            let (stem, extension) = name.split_once('.').unwrap_or((name, ""));
            let stem = stem.to_ascii_lowercase();
            let kind = stem
                .split_once(['-', '_'])
                .map_or(stem.as_str(), |(kind, _)| kind);
            (matches!(
                kind,
                "readme" | "license" | "licence" | "notice" | "copying"
            ) && matches!(
                extension.to_ascii_lowercase().as_str(),
                "" | "txt" | "md" | "markdown"
            ))
            .then_some(MAX_EXTRA)
        }
    }
}

fn read_assets(bytes: &[u8]) -> CmdResult<(Manifest, Vec<u8>)> {
    if bytes.len() > MAX_ZIP {
        return Err(error("pet_zip_size"));
    }
    let (directory_offset, count) =
        directory_bounds(bytes).ok_or_else(|| error("pet_zip_invalid"))?;
    let invalid = |_| error("pet_zip_invalid");
    let config = zip::read::Config {
        archive_offset: zip::read::ArchiveOffset::Known(0),
    };
    let mut archive = ZipArchive::with_config(config, Cursor::new(bytes)).map_err(invalid)?;
    if archive.len() != count
        || archive.central_directory_start() != directory_offset as u64
        || archive.has_overlapping_files().map_err(invalid)?
    {
        return Err(error("pet_zip_invalid"));
    }
    archive.validate_header_consistency().map_err(invalid)?;
    let mut root = None;
    let mut dir = None;
    let mut names = std::collections::BTreeSet::new();
    let mut extra_folders = std::collections::BTreeSet::new();
    let mut assets = BTreeMap::new();
    let mut total = 0usize;
    for index in 0..archive.len() {
        let mut file = archive.by_index(index).map_err(invalid)?;
        let name = file.name().map_err(invalid)?.into_owned();
        let bad_layout = || error("pet_zip_layout");
        if name.len() > 200
            || file.is_symlink()
            || !matches!(
                file.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
        {
            return Err(bad_layout());
        }
        if file.is_dir() {
            let folder = name
                .strip_suffix('/')
                .filter(|part| safe_component(part))
                .ok_or_else(bad_layout)?;
            if file.size() != 0 || dir.replace(folder.to_owned()).is_some() {
                return Err(bad_layout());
            }
            continue;
        }
        if !file.is_file() {
            return Err(bad_layout());
        }
        let (folder, asset) = name.split_once('/').unwrap_or(("", &name));
        if (!folder.is_empty() && !safe_component(folder))
            || (folder.is_empty() && name.contains('/'))
            || !safe_component(asset)
            || !names.insert(name.to_lowercase())
        {
            return Err(bad_layout());
        }
        let limit = asset_limit(asset).ok_or_else(bad_layout)?;
        let size = usize::try_from(file.size()).map_err(|_| error("pet_zip_size"))?;
        total = total
            .checked_add(size)
            .filter(|&n| n <= MAX_ZIP + MAX_MANIFEST + MAX_EXTRA)
            .ok_or_else(|| error("pet_zip_size"))?;
        if size > limit {
            return Err(error("pet_zip_size"));
        }
        // Check actual output and CRC, including ignored documentation files.
        let mut decoded = Vec::new();
        file.by_ref()
            .take((size + 1) as u64)
            .read_to_end(&mut decoded)
            .map_err(|_| error("pet_zip_invalid"))?;
        if decoded.len() != size {
            return Err(error("pet_zip_invalid"));
        }
        if matches!(asset, "pet.json" | "spritesheet.webp" | "spritesheet.png") {
            if root.get_or_insert_with(|| folder.to_owned()) != folder {
                return Err(bad_layout());
            }
            assets.insert(asset.to_owned(), decoded);
        } else if !folder.is_empty() {
            extra_folders.insert(folder.to_owned());
        }
    }
    if (dir.is_some() && dir != root)
        || extra_folders
            .iter()
            .any(|folder| Some(folder) != root.as_ref())
    {
        return Err(error("pet_zip_layout"));
    }
    let manifest: Manifest = serde_json::from_slice(
        &assets
            .remove("pet.json")
            .ok_or_else(|| error("pet_zip_layout"))?,
    )
    .map_err(|_| error("pet_zip_manifest"))?;
    if !manifest.valid() {
        return Err(error("pet_zip_manifest"));
    }
    let sprite = assets
        .remove(&manifest.spritesheet_path)
        .ok_or_else(|| error("pet_zip_layout"))?;
    if !assets.is_empty() {
        return Err(error("pet_zip_layout"));
    }
    Ok((manifest, sprite))
}

fn decode(bytes: &[u8], format: ImageFormat, version: u8) -> CmdResult<RgbaImage> {
    let image_error = |err| match err {
        ImageError::Limits(limit) if limit.kind() == LimitErrorKind::DimensionError => {
            error("pet_zip_grid")
        }
        _ => error("pet_zip_image"),
    };
    if image::guess_format(bytes).ok() != Some(format) {
        return Err(error("pet_zip_image"));
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(WIDTH);
    limits.max_image_height = Some(MAX_ROWS as u32 * CELL_HEIGHT);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let decoder = reader.into_decoder().map_err(image_error)?;
    let (width, height) = decoder.dimensions();
    if width != WIDTH
        || height % CELL_HEIGHT != 0
        || !valid_rows(version, (height / CELL_HEIGHT) as usize)
    {
        return Err(error("pet_zip_grid"));
    }
    Ok(image::DynamicImage::from_decoder(decoder)
        .map_err(image_error)?
        .into_rgba8())
}

fn frame_counts(pixels: &RgbaImage) -> CmdResult<Vec<u8>> {
    let mut occupied = [[false; COLUMNS]; MAX_ROWS];
    for (x, y, px) in pixels.enumerate_pixels() {
        occupied[(y / CELL_HEIGHT) as usize][(x / CELL_WIDTH) as usize] |= px.0[3] != 0;
    }
    if !pixels.pixels().any(|px| px.0[3] == 0) {
        return Err(error("pet_zip_alpha"));
    }
    occupied[..(pixels.height() / CELL_HEIGHT) as usize]
        .iter()
        .map(|row| {
            let count = row.iter().take_while(|&&used| used).count();
            if count == 0 || row[count..].contains(&true) {
                return Err(error("pet_zip_frames"));
            }
            Ok(count as u8)
        })
        .collect()
}

fn png(pixels: &RgbaImage) -> CmdResult<Vec<u8>> {
    let mut encoded = Vec::new();
    PngEncoder::new_with_quality(&mut encoded, CompressionType::Fast, FilterType::Adaptive)
        .write_image(
            pixels.as_raw(),
            pixels.width(),
            pixels.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|_| error("pet_zip_image"))?;
    Ok(encoded)
}

fn data_url(png: &[u8]) -> String {
    format!("data:image/png;base64,{}", STANDARD.encode(png))
}

fn thumbnail(pixels: &RgbaImage, row: u32, col: u32) -> CmdResult<String> {
    let cell = image::imageops::crop_imm(
        pixels,
        col * CELL_WIDTH,
        row * CELL_HEIGHT,
        CELL_WIDTH,
        CELL_HEIGHT,
    )
    .to_image();
    let small = image::imageops::resize(&cell, 72, 78, image::imageops::FilterType::Triangle);
    png(&small).map(|png| data_url(&png))
}

fn parse(bytes: &[u8]) -> CmdResult<(Candidate, Preview)> {
    let (manifest, sprite) = read_assets(bytes)?;
    let format = if manifest.spritesheet_path.ends_with(".png") {
        ImageFormat::Png
    } else {
        ImageFormat::WebP
    };
    let pixels = decode(&sprite, format, manifest.sprite_version_number)?;
    let frames = frame_counts(&pixels)?;
    let wave_urls = (0..u32::from(frames[3]))
        .map(|i| thumbnail(&pixels, 3, i))
        .collect::<CmdResult<_>>()?;
    let thumbnail_url = thumbnail(&pixels, 0, 0)?;
    let mut digest = Sha256::new();
    // Fixed-order JSON plus exact image bytes. Archive compression, folder
    // name and documentation do not affect selection or deduplication.
    digest.update(serde_json::to_vec(&manifest).map_err(|_| error("pet_zip_manifest"))?);
    digest.update(sprite);
    let hex = format!("{:x}", digest.finalize());
    let pack = Pack {
        key: format!("custom-{}", &hex[..56]),
        manifest,
        frames,
        thumbnail_url,
        head_anchors: None,
    };
    let preview = Preview {
        pack: pack.clone(),
        wave_urls,
    };
    Ok((Candidate { pack, pixels }, preview))
}

fn read_archive(encoded: &str) -> CmdResult<(Candidate, Preview)> {
    if encoded.len() > MAX_ZIP.div_ceil(3) * 4 {
        return Err(error("pet_zip_size"));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| error("pet_zip_invalid"))?;
    parse(&bytes)
}

/// A preview owns no persistent image data. Confirmation checks the same
/// archive and its preview key before writing. Commands serialize the work.
pub(super) struct Store {
    root: PathBuf,
}

impl Store {
    pub(super) fn new(state: &Path) -> Self {
        Self {
            root: state.join(STORE_DIR),
        }
    }

    fn path(&self, id: &str) -> CmdResult<PathBuf> {
        if !storage_id(id) {
            return Err(error("pet_pack_missing"));
        }
        Ok(self.root.join(format!("{id}.pack")))
    }

    fn verify_root(&self) -> std::io::Result<()> {
        if fs::symlink_metadata(&self.root)?.is_dir() {
            Ok(())
        } else {
            Err(std::io::ErrorKind::InvalidData.into())
        }
    }

    fn open(&self, id: &str) -> CmdResult<(Pack, File)> {
        let missing = |_| error("pet_pack_missing");
        let path = self.path(id)?;
        self.verify_root().map_err(missing)?;
        let metadata = fs::symlink_metadata(&path).map_err(missing)?;
        if !metadata.is_file() || metadata.len() > (8 + MAX_HEADER + MAX_PNG) as u64 {
            return Err(error("pet_pack_missing"));
        }
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let mut file = options.open(path).map_err(missing)?;
        let opened = file.metadata().map_err(missing)?;
        if !opened.is_file() || opened.len() > (8 + MAX_HEADER + MAX_PNG) as u64 {
            return Err(error("pet_pack_missing"));
        }
        let mut header = [0; 8];
        file.read_exact(&mut header).map_err(missing)?;
        let size = u32::from_le_bytes(header[4..].try_into().expect("fixed header")) as usize;
        if &header[..4] != MAGIC || size > MAX_HEADER {
            return Err(error("pet_pack_missing"));
        }
        let mut json = vec![0; size];
        file.read_exact(&mut json).map_err(missing)?;
        let pack: Pack = serde_json::from_slice(&json).map_err(|_| error("pet_pack_missing"))?;
        if !pack.valid(id) {
            return Err(error("pet_pack_missing"));
        }
        Ok((pack, file))
    }

    pub(super) fn catalog(&self) -> BTreeMap<String, Pack> {
        if self.verify_root().is_err() {
            return BTreeMap::new();
        }
        let Ok(entries) = fs::read_dir(&self.root) else {
            return BTreeMap::new();
        };
        entries
            .take(MAX_PACKS * 4)
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name();
                let id = name.to_str()?.strip_suffix(".pack")?;
                self.open(id).ok().map(|(pack, _)| (id.to_owned(), pack))
            })
            .take(MAX_PACKS)
            .collect()
    }

    pub(super) fn preview(&self, encoded: &str) -> CmdResult<Preview> {
        read_archive(encoded).map(|(_, preview)| preview)
    }

    pub(super) fn commit(
        &self,
        id: &str,
        archive: &str,
        catalog_size: usize,
    ) -> CmdResult<(Pack, bool)> {
        let path = self.path(id)?;
        let (mut candidate, _) = read_archive(archive)?;
        if id != candidate.pack.key {
            return Err(error("pet_preview_missing"));
        }
        if let Ok((stored, previous)) = self.sprite(id)
            && stored.manifest == candidate.pack.manifest
            && stored.frames == candidate.pack.frames
            && decode(
                &previous,
                ImageFormat::Png,
                stored.manifest.sprite_version_number,
            )
            .is_ok_and(|decoded| decoded == candidate.pixels)
        {
            return Ok((stored, false));
        }
        if catalog_size >= MAX_PACKS {
            return Err(error("pet_pack_limit"));
        }
        let write_error = |_| error("pet_pack_save");
        fs::create_dir_all(&self.root).map_err(write_error)?;
        self.verify_root().map_err(write_error)?;
        let replacing_corrupt = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => true,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => false,
            _ => return Err(error("pet_pack_save")),
        };
        candidate.pack.head_anchors = Some(super::head::estimate(
            &candidate.pixels,
            &candidate.pack.frames,
        ));
        self.write_pack(
            &path,
            &candidate.pack,
            &png(&candidate.pixels)?,
            replacing_corrupt,
        )?;
        Ok((candidate.pack, !replacing_corrupt))
    }

    fn write_pack(&self, path: &Path, pack: &Pack, pixels: &[u8], replace: bool) -> CmdResult<()> {
        let write_error = |_| error("pet_pack_save");
        let mut file = tempfile::NamedTempFile::new_in(&self.root).map_err(write_error)?;
        let json = serde_json::to_vec(pack).map_err(|_| error("pet_pack_save"))?;
        if json.len() > MAX_HEADER || pixels.len() > MAX_PNG {
            return Err(error("pet_pack_save"));
        }
        file.write_all(MAGIC).map_err(write_error)?;
        file.write_all(&(json.len() as u32).to_le_bytes())
            .map_err(write_error)?;
        file.write_all(&json).map_err(write_error)?;
        file.write_all(pixels).map_err(write_error)?;
        file.as_file().sync_all().map_err(write_error)?;
        if replace {
            file.persist(path).map_err(|_| error("pet_pack_save"))?;
        } else {
            file.persist_noclobber(path)
                .map_err(|_| error("pet_pack_save"))?;
        }
        Ok(())
    }

    pub(super) fn undo_create(&self, id: &str) {
        if let Ok(path) = self.path(id) {
            let _ = fs::remove_file(path);
        }
    }

    fn verify_deletable_path(&self, path: &Path) -> CmdResult<bool> {
        match fs::symlink_metadata(&self.root) {
            Ok(meta) if meta.is_dir() => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            _ => return Err(error("pet_pack_delete")),
        }
        match fs::symlink_metadata(path) {
            Ok(meta) if meta.is_file() => Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
            _ => Err(error("pet_pack_delete")),
        }
    }

    pub(super) fn verify_deletable(&self, id: &str) -> CmdResult<()> {
        let path = self.path(id)?;
        self.verify_deletable_path(&path).map(|_| ())
    }

    pub(super) fn delete(&self, id: &str) -> CmdResult<()> {
        let path = self.path(id)?;
        if !self.verify_deletable_path(&path)? {
            return Ok(());
        }
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(error("pet_pack_delete")),
        }
    }

    fn sprite(&self, id: &str) -> CmdResult<(Pack, Vec<u8>)> {
        let (mut pack, file) = self.open(id)?;
        let mut png = Vec::new();
        file.take(MAX_PNG as u64 + 1)
            .read_to_end(&mut png)
            .map_err(|_| error("pet_pack_missing"))?;
        if png.len() > MAX_PNG || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(error("pet_pack_missing"));
        }
        if pack.head_anchors.is_none() {
            let pixels = decode(&png, ImageFormat::Png, pack.manifest.sprite_version_number)?;
            if pixels.height() / CELL_HEIGHT != pack.frames.len() as u32 {
                return Err(error("pet_pack_missing"));
            }
            pack.head_anchors = Some(super::head::estimate(&pixels, &pack.frames));
            // All sprite loads share the import/delete lock. If storage is full,
            // still display the pet and retry the atomic header upgrade next load.
            let _ = self.write_pack(&self.path(id)?, &pack, &png, true);
        }
        Ok((pack, png))
    }

    pub(super) fn web_sprite(&self, id: &str) -> CmdResult<WebSprite> {
        let (pack, png) = self.sprite(id)?;
        Ok(WebSprite {
            key: pack.key,
            sprite_version_number: pack.manifest.sprite_version_number,
            frames: pack.frames,
            sprite_url: data_url(&png),
            head_anchors: pack.head_anchors,
        })
    }

    #[cfg(target_os = "macos")]
    pub(super) fn native_sprite(&self, id: &str) -> CmdResult<NativeSprite> {
        let (pack, png) = self.sprite(id)?;
        let pixels = decode(&png, ImageFormat::Png, pack.version())?;
        if (pixels.height() / CELL_HEIGHT) as usize != pack.frames.len() {
            return Err(error("pet_pack_missing"));
        }
        Ok(NativeSprite { pack, pixels })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn sheet(rows: u32, gap: bool) -> RgbaImage {
        let mut image = RgbaImage::new(WIDTH, rows * CELL_HEIGHT);
        for row in 0..rows {
            let count = match row {
                0 => 7,
                3 => 4,
                _ => 8,
            };
            for col in 0..count {
                if row == 3 && col == 1 && gap {
                    continue;
                }
                image.put_pixel(
                    col * CELL_WIDTH + 90,
                    row * CELL_HEIGHT + 100,
                    image::Rgba([255, 60, 100, 255]),
                );
            }
        }
        image
    }

    fn manifest(version: u8, ext: &str) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "id": "clawd",
            "displayName": "  玩家 · 雪\n 名称  ",
            "description": "",
            "spriteVersionNumber": version,
            "spritesheetPath": format!("spritesheet.{ext}")
        }))
        .unwrap()
    }

    fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in entries {
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            if name.ends_with('/') {
                archive.add_directory(*name, options).unwrap();
            } else {
                archive.start_file(*name, options).unwrap();
                archive.write_all(content).unwrap();
            }
        }
        archive.finish().unwrap().into_inner()
    }

    fn verify_error(zip: &[u8], kind: &str) {
        assert_eq!(parse(zip).err().unwrap().kind, kind);
    }

    #[test]
    fn preview_commit_dedup_restart_and_namespace() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let sheet = png(&sheet(11, false)).unwrap();
        let manifest = manifest(2, "png");
        let wrapped = zip(&[
            ("雪宝/", b""),
            ("雪宝/pet.json", &manifest),
            ("雪宝/spritesheet.png", &sheet),
            ("雪宝/LICENSE.txt", b"demo"),
            ("LICENSE-ASSETS.md", b"demo"),
        ]);
        let wrapped = STANDARD.encode(wrapped);
        let preview = store.preview(&wrapped).unwrap();
        assert!(store.preview(&STANDARD.encode(b"broken")).is_err());
        assert!(!store.root.exists());
        assert_eq!(preview.pack.name(), "  玩家 · 雪\n 名称  ");
        assert_eq!(preview.pack.manifest.description, "");
        assert_eq!(preview.pack.manifest.id, "clawd");
        assert!(storage_id(&preview.pack.key));
        assert_eq!(preview.pack.frames[0], 7);
        assert_eq!(preview.pack.frames[3], 4);
        assert_eq!(preview.wave_urls.len(), 4);
        assert!(store.commit("clawd", &wrapped, 0).is_err());
        assert_eq!(
            store
                .commit(&format!("custom-{}", "0".repeat(56)), &wrapped, 0)
                .unwrap_err()
                .kind,
            "pet_preview_missing"
        );
        assert_eq!(
            store
                .commit(&preview.pack.key, &wrapped, MAX_PACKS)
                .err()
                .unwrap()
                .kind,
            "pet_pack_limit"
        );
        let (stored, created) = store.commit(&preview.pack.key, &wrapped, 0).unwrap();
        assert!(created);
        assert_eq!(stored.key, preview.pack.key);

        let reopened = Store::new(dir.path());
        assert_eq!(reopened.catalog().len(), 1);
        let sprite = reopened.web_sprite(&stored.key).unwrap();
        assert_eq!(sprite.key, preview.pack.key);
        assert_eq!(sprite.frames, preview.pack.frames);
        assert!(sprite.sprite_url.starts_with("data:image/png;base64,"));
        // A pre-D088 pack is upgraded on its first sprite load. Both rendering
        // paths see the same stored row lengths and subpixel contacts.
        let heads = sprite.head_anchors.as_ref().unwrap();
        assert_eq!(heads[3].len(), 4);
        assert_eq!(heads[0][0], Some([90.5, 100.5, 0., 40., 22.]));
        let mut legacy = stored.clone();
        legacy.head_anchors = None;
        let path = reopened.path(&stored.key).unwrap();
        reopened.write_pack(&path, &legacy, &sheet, true).unwrap();
        assert!(reopened.open(&stored.key).unwrap().0.head_anchors.is_none());
        assert_eq!(
            reopened.web_sprite(&stored.key).unwrap().head_anchors,
            stored.head_anchors
        );
        assert_eq!(
            reopened.open(&stored.key).unwrap().0.head_anchors,
            stored.head_anchors
        );
        #[cfg(target_os = "macos")]
        assert_eq!(
            reopened
                .native_sprite(&stored.key)
                .unwrap()
                .pack
                .head_anchors,
            stored.head_anchors
        );
        let root = STANDARD.encode(zip(&[("pet.json", &manifest), ("spritesheet.png", &sheet)]));
        let duplicate = reopened.preview(&root).unwrap();
        assert_eq!(duplicate.pack.key, stored.key);
        assert!(
            !reopened
                .commit(&duplicate.pack.key, &root, MAX_PACKS)
                .unwrap()
                .1
        );
        assert_eq!(reopened.catalog().len(), 1);
    }

    #[test]
    fn commit_changes_only_character_and_recovers_from_preferences_write_failure() {
        use super::super::{PetState, lock, model::Prefs};
        let dir = tempfile::tempdir().unwrap();
        let mut prefs = Prefs::default();
        prefs.settings.bubbles = false;
        prefs.settings.size = super::super::model::Size::Large;
        prefs.high_water_xp = 1_234;
        prefs.save(dir.path()).unwrap();
        let state = PetState::load(dir.path().to_owned());
        let archive = STANDARD.encode(zip(&[
            ("pet.json", &manifest(2, "png")),
            ("spritesheet.png", &png(&sheet(11, false)).unwrap()),
        ]));
        let preview = lock(&state.imports).preview(&archive).unwrap();
        let prefs_path = dir.path().join("pet.json");
        fs::remove_file(&prefs_path).unwrap();
        fs::create_dir(&prefs_path).unwrap();
        assert_eq!(
            state
                .commit_import(&preview.pack.key, &archive)
                .unwrap_err()
                .kind,
            "pet_pack_save"
        );
        assert_eq!(state.prefs(), prefs);
        assert!(lock(&state.imports).catalog().is_empty());

        fs::remove_dir(&prefs_path).unwrap();
        state.commit_import(&preview.pack.key, &archive).unwrap();
        let reopened = PetState::load(dir.path().to_owned());
        prefs.settings.character = preview.pack.key;
        assert_eq!(reopened.prefs(), prefs);
        assert!(
            lock(&reopened.data)
                .imported
                .contains_key(&prefs.settings.character)
        );
    }

    #[test]
    fn reimport_recovers_the_same_selected_missing_or_corrupt_pack() {
        use super::super::{PetState, lock, model::Prefs, snapshot_changed};
        use std::time::Instant;

        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let archive = STANDARD.encode(zip(&[
            ("pet.json", &manifest(2, "png")),
            ("spritesheet.png", &png(&sheet(11, false)).unwrap()),
        ]));
        let key = store.preview(&archive).unwrap().pack.key;
        let mut prefs = Prefs::default();
        prefs.settings.character.clone_from(&key);
        prefs.save(dir.path()).unwrap();
        let state = PetState::load(dir.path().to_owned());
        let now = Instant::now();
        let utc = chrono::Utc::now();
        let before = {
            let data = lock(&state.data);
            assert!(data.imported.is_empty());
            (data.lifetime, data.snapshot(now, utc))
        };
        assert_eq!(before.1.character, key);

        state.commit_import(&key, &archive).unwrap();
        {
            let data = lock(&state.data);
            let current = data.snapshot(now, utc);
            assert_eq!(current.character, before.1.character);
            assert!(snapshot_changed(data.lifetime, Some(&before), &current));
            assert!(!snapshot_changed(
                data.lifetime,
                Some(&(data.lifetime, current.clone())),
                &current
            ));
        }
        let path = store.path(&key).unwrap();
        let pristine = fs::read(&path).unwrap();
        // Keep the header and PNG signature but truncate the image body.
        let header_size = u32::from_le_bytes(pristine[4..8].try_into().unwrap()) as usize;
        fs::write(&path, &pristine[..8 + header_size + 8]).unwrap();
        state.commit_import(&key, &archive).unwrap();
        assert_eq!(fs::read(path).unwrap(), pristine);
        assert_eq!(state.prefs(), prefs);
        assert_eq!(store.web_sprite(&key).unwrap().frames[3], 4);
    }

    #[test]
    fn accepts_standard_webp_legacy_and_sleep_extension() {
        let mut webp = Vec::new();
        let pixels = sheet(11, false);
        image::codecs::webp::WebPEncoder::new_lossless(&mut webp)
            .write_image(
                pixels.as_raw(),
                pixels.width(),
                pixels.height(),
                image::ExtendedColorType::Rgba8,
            )
            .unwrap();
        let zip_bytes = zip(&[
            ("pet.json", &manifest(2, "webp")),
            ("spritesheet.webp", &webp),
        ]);
        assert_eq!(parse(&zip_bytes).unwrap().0.pack.frames.len(), 11);
        for (rows, version) in [(9, 1), (12, 2)] {
            let zip_bytes = zip(&[
                ("pet.json", &manifest(version, "png")),
                ("spritesheet.png", &png(&sheet(rows, false)).unwrap()),
            ]);
            assert_eq!(
                parse(&zip_bytes).unwrap().0.pack.frames.len(),
                rows as usize
            );
        }
    }

    #[test]
    fn rejects_invalid_layout_size_and_grid() {
        let manifest = manifest(2, "png");
        let valid_png = png(&sheet(11, false)).unwrap();
        verify_error(b"not a ZIP", "pet_zip_invalid");
        verify_error(&zip(&[("pet.json", &manifest)]), "pet_zip_layout");
        verify_error(&vec![0; MAX_ZIP + 1], "pet_zip_size");
        verify_error(
            &zip(&[
                ("../pet.json", &manifest),
                ("../spritesheet.png", &valid_png),
            ]),
            "pet_zip_layout",
        );
        verify_error(
            &zip(&[
                ("one/pet.json", &manifest),
                ("two/spritesheet.png", &valid_png),
            ]),
            "pet_zip_layout",
        );
        verify_error(
            &zip(&[("pet.json", b"no JSON"), ("spritesheet.png", &valid_png)]),
            "pet_zip_manifest",
        );
        let mut blank_name: Manifest = serde_json::from_slice(&manifest).unwrap();
        blank_name.display_name = "\t ".into();
        let blank_name = serde_json::to_vec(&blank_name).unwrap();
        verify_error(
            &zip(&[("pet.json", &blank_name), ("spritesheet.png", &valid_png)]),
            "pet_zip_manifest",
        );
        verify_error(
            &zip(&[("pet.json", &manifest), ("spritesheet.png", b"not PNG")]),
            "pet_zip_image",
        );
        verify_error(
            &zip(&[
                ("pet.json", &manifest),
                ("spritesheet.png", &png(&sheet(9, false)).unwrap()),
            ]),
            "pet_zip_grid",
        );
        verify_error(
            &zip(&[
                ("pet.json", &manifest),
                (
                    "spritesheet.png",
                    &png(&RgbaImage::new(WIDTH + 1, CELL_HEIGHT * 11)).unwrap(),
                ),
            ]),
            "pet_zip_grid",
        );
        verify_error(
            &zip(&[
                ("pet.json", &manifest),
                ("spritesheet.png", &png(&sheet(11, true)).unwrap()),
            ]),
            "pet_zip_frames",
        );
        verify_error(
            &zip(&[
                ("pet.json", &manifest),
                ("spritesheet.png", &valid_png),
                ("README.txt", &vec![0; MAX_EXTRA + 1]),
            ]),
            "pet_zip_size",
        );
        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        for index in 0..=MAX_ENTRIES {
            archive
                .start_file(format!("{index}.txt"), SimpleFileOptions::default())
                .unwrap();
        }
        verify_error(&archive.finish().unwrap().into_inner(), "pet_zip_invalid");

        let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default();
        archive.start_file("pet.json", options).unwrap();
        archive.write_all(&manifest).unwrap();
        archive
            .add_symlink("spritesheet.png", "elsewhere.png", options)
            .unwrap();
        verify_error(&archive.finish().unwrap().into_inner(), "pet_zip_layout");

        let opaque = RgbaImage::from_pixel(WIDTH, CELL_HEIGHT * 11, image::Rgba([0, 0, 0, 255]));
        assert_eq!(frame_counts(&opaque).unwrap_err().kind, "pet_zip_alpha");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_import_wave_never_crops_a_transparent_slot() {
        use super::super::render::{Frame, Sprite, TapMotion};
        use std::time::Duration;
        let pixels = sheet(11, false);
        let archive = zip(&[
            ("pet.json", &manifest(2, "png")),
            ("spritesheet.png", &png(&pixels).unwrap()),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let archive = STANDARD.encode(archive);
        let preview = store.preview(&archive).unwrap();
        store.commit(&preview.pack.key, &archive, 0).unwrap();
        let sprite = Sprite::custom(store.native_sprite(&preview.pack.key).unwrap()).unwrap();
        assert!(sprite.imported);
        use super::super::life::Activity::*;
        for a in [Work, Focus, Sit, Lie, Sleep, Eat, Drink, Stretch, Yawn] {
            let pose = sprite.atlas.activity_pose(a, 250, 0, true);
            assert_eq!(pose.prop, Some(a));
            assert_eq!(pose.frame, sprite.atlas.frame(pose.frame.0, pose.frame.1));
        }
        let motion = TapMotion::for_tap(0, sprite.atlas);
        for column in 0..4 {
            assert_eq!(
                motion
                    .frame_at(Duration::from_millis(111 * column), sprite.atlas)
                    .unwrap()
                    .0,
                Frame(3, column as usize),
            );
        }
        assert!(
            motion
                .frame_at(Duration::from_millis(444), sprite.atlas)
                .is_none()
        );
        assert_eq!(sprite.atlas.frame(3, 4), Frame(3, 0));
        assert_eq!(sprite.atlas.frame(0, 6), Frame(0, 6));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn imported_headwear_tracks_the_body_and_only_gold_adds_a_halo() {
        use super::super::render::{self, Frame, Scene, Sprite};
        use objc2_core_foundation::CGSize;
        use objc2_core_graphics::{
            CGBitmapContextCreate, CGColorSpace, CGContext, CGImageAlphaInfo,
        };

        let mut pixels = sheet(11, false);
        for (col, dx) in [(0, 0), (1, 24)] {
            for x in 54..98 {
                for y in 70..116 {
                    pixels.put_pixel(
                        col * CELL_WIDTH + x + dx,
                        y,
                        image::Rgba([12, 150, 30, 255]),
                    );
                }
            }
        }
        let archive = STANDARD.encode(zip(&[
            ("pet.json", &manifest(2, "png")),
            ("spritesheet.png", &png(&pixels).unwrap()),
        ]));
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let key = store.preview(&archive).unwrap().pack.key;
        store.commit(&key, &archive, 0).unwrap();
        let mut sprite = Sprite::custom(store.native_sprite(&key).unwrap()).unwrap();
        let mut scene = render::fixture();
        let mut raster = |level, enabled, col| {
            let mut rgba = vec![0u8; 272 * 336 * 4];
            let space = CGColorSpace::new_device_rgb().unwrap();
            // SAFETY: the bitmap borrows this fixed RGBA buffer only until cg is dropped.
            let cg = unsafe {
                CGBitmapContextCreate(
                    rgba.as_mut_ptr().cast(),
                    272,
                    336,
                    8,
                    272 * 4,
                    Some(&space),
                    CGImageAlphaInfo::PremultipliedLast.0,
                )
            }
            .unwrap();
            CGContext::translate_ctm(Some(&cg), 0., 336.);
            CGContext::scale_ctm(Some(&cg), 2., -2.);
            scene.growth.level = level;
            scene.growth_decorations = enabled;
            render::draw(
                &cg,
                CGSize::new(136., 168.),
                &mut sprite,
                Scene {
                    snapshot: &scene,
                    frame: Frame(0, col),
                    activity_pose: None,
                    sparkle: false,
                    popover: None,
                    dark: false,
                    reduced: true,
                },
            );
            drop(cg);
            rgba
        };
        let bare = [raster(2, false, 0), raster(2, false, 1)];
        for level in 2..=5 {
            let mut centroids = Vec::new();
            for (col, base) in bare.iter().enumerate() {
                assert_eq!(raster(level, false, col), *base);
                let decorated = raster(level, true, col);
                let mut xs = Vec::new();
                let mut faint = 0;
                for (i, (after, before)) in decorated
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(base.as_chunks::<4>().0)
                    .enumerate()
                {
                    if after != before && after[3] > 200 {
                        xs.push(i % 272);
                    }
                    if before[3] == 0 && after[3] > 0 && after[3] <= 100 {
                        faint += 1;
                    }
                }
                assert!(xs.len() > 10, "Lv.{level} missing sticker");
                assert!(xs.iter().all(|x| (47..225).contains(x)));
                assert_eq!(
                    faint > 1000,
                    level == 5,
                    "only the gold level lights the space around the body"
                );
                centroids.push(xs.iter().sum::<usize>() as f64 / xs.len() as f64);
            }
            // 24 source pixels * 89.76 pt / 192 * 2 backing pixels per point.
            assert!(
                (centroids[1] - centroids[0] - 22.44).abs() < 2.,
                "Lv.{level}: {centroids:?}"
            );
        }
    }

    fn named_archive(display_name: &str) -> String {
        let manifest = serde_json::to_vec(&serde_json::json!({
            "id": "custom",
            "displayName": display_name,
            "description": "",
            "spriteVersionNumber": 2,
            "spritesheetPath": "spritesheet.png"
        }))
        .unwrap();
        STANDARD.encode(zip(&[
            ("pet.json", &manifest),
            ("spritesheet.png", &png(&sheet(11, false)).unwrap()),
        ]))
    }

    #[test]
    fn delete_unselected_pack_preserves_settings_and_frees_limit() {
        use super::super::{PetState, lock, model::Prefs};

        let dir = tempfile::tempdir().unwrap();
        let mut prefs = Prefs::default();
        prefs.settings.character = "clawd".into();
        prefs.settings.bubbles = false;
        prefs.settings.size = super::super::model::Size::Large;
        prefs.high_water_xp = 2_400;
        prefs.save(dir.path()).unwrap();

        let state = PetState::load(dir.path().to_owned());
        let store = Store::new(dir.path());
        let archive = named_archive("Pack A");
        let other = named_archive("Pack B");
        let key = store.preview(&archive).unwrap().pack.key;
        let other_key = store.preview(&other).unwrap().pack.key;

        state.commit_import(&key, &archive).unwrap();
        assert!(store.path(&key).unwrap().exists());
        // Switch back to a built-in pet so the custom pack is unselected.
        {
            let mut data = lock(&state.data);
            state.save(&mut data, prefs.clone()).unwrap();
            let template = data.imported.get(&key).unwrap().clone();
            for index in 1..MAX_PACKS {
                let mut filler = template.clone();
                filler.key = format!("custom-{index:056x}");
                data.imported.insert(filler.key.clone(), filler);
            }
            assert_eq!(data.imported.len(), MAX_PACKS);
        }
        let rev_before = lock(&state.data).appearance_revision;
        assert_eq!(
            state.commit_import(&other_key, &other).unwrap_err().kind,
            "pet_pack_limit"
        );

        let (result, notify) = state.delete_import(&key);
        let settings = result.unwrap();
        assert!(notify.is_none());
        assert_eq!(settings, prefs.settings);
        assert_eq!(state.prefs(), prefs);
        assert_eq!(lock(&state.data).appearance_revision, rev_before);
        assert!(!store.path(&key).unwrap().exists());
        assert!(!lock(&state.data).imported.contains_key(&key));

        // Slot is freed: the same ZIP can be re-imported cleanly.
        let reimported = state.commit_import(&key, &archive).unwrap();
        assert_eq!(reimported.character, key);
        assert!(store.path(&key).unwrap().exists());
        assert!(lock(&state.data).imported.contains_key(&key));
    }

    #[test]
    fn delete_selected_pack_falls_back_to_lensy_and_persists() {
        use super::super::{PetState, lock, model::Prefs, snapshot_changed};
        use std::time::Instant;

        let dir = tempfile::tempdir().unwrap();
        let mut prefs = Prefs::default();
        prefs.settings.bubbles = false;
        prefs.settings.size = super::super::model::Size::Small;
        prefs.high_water_xp = 4_800;
        prefs.save(dir.path()).unwrap();

        let state = PetState::load(dir.path().to_owned());
        let store = Store::new(dir.path());
        let archive = named_archive("Selected Pack");
        let key = store.preview(&archive).unwrap().pack.key;
        state.commit_import(&key, &archive).unwrap();

        let now = Instant::now();
        let utc = chrono::Utc::now();
        let before = {
            let data = lock(&state.data);
            (data.lifetime, data.snapshot(now, utc))
        };
        assert_eq!(before.1.character, key);

        let (result, notify) = state.delete_import(&key);
        let settings = result.unwrap();
        assert_eq!(notify.as_ref(), Some(&settings));
        assert_eq!(settings.character, "lensy");
        assert!(!settings.bubbles);
        assert_eq!(settings.size, super::super::model::Size::Small);
        assert!(!store.path(&key).unwrap().exists());
        {
            let data = lock(&state.data);
            assert!(!data.imported.contains_key(&key));
            let after = data.snapshot(now, utc);
            assert_eq!(after.character, "lensy");
            assert_eq!(after.appearance_revision, before.1.appearance_revision + 1);
            assert!(snapshot_changed(data.lifetime, Some(&before), &after));
        }

        let reopened = PetState::load(dir.path().to_owned());
        prefs.settings.character = "lensy".into();
        assert_eq!(reopened.prefs(), prefs);
        assert!(lock(&reopened.data).imported.is_empty());
    }

    #[test]
    fn delete_rejects_builtin_traversal_and_unknown_keys() {
        use super::super::{PetState, lock};

        let dir = tempfile::tempdir().unwrap();
        let state = PetState::load(dir.path().to_owned());
        let store = Store::new(dir.path());
        let archive = named_archive("Existing Pack");
        let key = store.preview(&archive).unwrap().pack.key;
        state.commit_import(&key, &archive).unwrap();

        let unknown = format!("custom-{}", "0".repeat(56));
        for bad in ["clawd", "lensy", "../pet", "custom-short", unknown.as_str()] {
            let (result, notify) = state.delete_import(bad);
            assert_eq!(
                result.unwrap_err().kind,
                "pet_pack_missing",
                "key should be rejected: {bad}"
            );
            assert!(notify.is_none());
        }
        assert!(store.path(&key).unwrap().exists());
        assert!(lock(&state.data).imported.contains_key(&key));
    }

    #[test]
    fn delete_selected_pack_keeps_pack_when_prefs_save_fails() {
        use super::super::{PetState, lock};

        let dir = tempfile::tempdir().unwrap();
        let state = PetState::load(dir.path().to_owned());
        let store = Store::new(dir.path());
        let archive = named_archive("Keep On Failure");
        let key = store.preview(&archive).unwrap().pack.key;
        state.commit_import(&key, &archive).unwrap();

        let prefs_path = dir.path().join("pet.json");
        fs::remove_file(&prefs_path).unwrap();
        fs::create_dir(&prefs_path).unwrap();

        let (result, notify) = state.delete_import(&key);
        assert_eq!(result.unwrap_err().kind, "pet_pack_delete");
        assert!(notify.is_none());
        assert!(store.path(&key).unwrap().exists());
        assert!(lock(&state.data).imported.contains_key(&key));
        assert_eq!(state.prefs().settings.character, key);

        fs::remove_dir(&prefs_path).unwrap();
    }

    #[test]
    fn delete_cleans_up_state_when_pack_file_already_missing() {
        use super::super::{PetState, lock};

        let dir = tempfile::tempdir().unwrap();
        let state = PetState::load(dir.path().to_owned());
        let store = Store::new(dir.path());
        let archive = named_archive("Externally Removed");
        let key = store.preview(&archive).unwrap().pack.key;
        state.commit_import(&key, &archive).unwrap();

        fs::remove_file(store.path(&key).unwrap()).unwrap();
        assert!(!store.path(&key).unwrap().exists());

        let (result, notify) = state.delete_import(&key);
        let settings = result.unwrap();
        assert_eq!(notify.as_ref(), Some(&settings));
        assert_eq!(settings.character, "lensy");
        assert!(!lock(&state.data).imported.contains_key(&key));

        let reopened = PetState::load(dir.path().to_owned());
        assert_eq!(reopened.prefs().settings.character, "lensy");
        assert!(lock(&reopened.data).imported.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn delete_refuses_symlinked_root_or_pack() {
        use super::super::{PetState, lock};
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let state = PetState::load(dir.path().to_owned());
        let store = Store::new(dir.path());
        let archive = named_archive("Symlink Guard");
        let key = store.preview(&archive).unwrap().pack.key;
        state.commit_import(&key, &archive).unwrap();

        // Case 1: <key>.pack is a symlink to an external file.
        let pack_path = store.path(&key).unwrap();
        let target_file = outside.path().join("do-not-delete.txt");
        fs::write(&target_file, b"keep-me").unwrap();
        fs::remove_file(&pack_path).unwrap();
        symlink(&target_file, &pack_path).unwrap();

        let (result, notify) = state.delete_import(&key);
        assert_eq!(result.unwrap_err().kind, "pet_pack_delete");
        assert!(notify.is_none());
        assert_eq!(fs::read(&target_file).unwrap(), b"keep-me");
        assert!(
            fs::symlink_metadata(&pack_path)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert!(lock(&state.data).imported.contains_key(&key));
        assert_eq!(state.prefs().settings.character, key);

        // Case 2: pet-packs root itself is a symlink to an external directory.
        fs::remove_file(&pack_path).unwrap();
        fs::remove_dir(&store.root).unwrap();
        let external_dir = outside.path().join("external-packs");
        fs::create_dir(&external_dir).unwrap();
        let external_pack = external_dir.join(format!("{key}.pack"));
        fs::write(&external_pack, b"keep-dir-file").unwrap();
        symlink(&external_dir, &store.root).unwrap();

        let (result, notify) = state.delete_import(&key);
        assert_eq!(result.unwrap_err().kind, "pet_pack_delete");
        assert!(notify.is_none());
        assert_eq!(fs::read(&external_pack).unwrap(), b"keep-dir-file");
        assert!(lock(&state.data).imported.contains_key(&key));
        assert_eq!(state.prefs().settings.character, key);
    }
}
