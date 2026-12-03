//! Dashboard-only export. No caller-controlled directories, paths in errors, or overwrites.
use std::io::{Cursor, ErrorKind, Write};
use std::path::{Path, PathBuf};

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader, Limits, RgbaImage};
use tauri::WebviewWindow;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tempfile::NamedTempFile;

use crate::commands::require_main;
use crate::remote::{CmdResult, CommandError};

const MAX_BYTES: usize = 16 * 1024 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const BAD: CommandError = CommandError::new("bad_request");
const UNAVAILABLE: CommandError = CommandError::new("unavailable");

fn png_bytes(encoded: &str) -> CmdResult<Vec<u8>> {
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(BAD);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| BAD)?;
    if bytes.len() > MAX_BYTES || !bytes.starts_with(PNG) {
        return Err(BAD);
    }
    Ok(bytes)
}

fn file_stem(name: &str) -> String {
    let clean: String = name.chars().filter(|c| {
        c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}')
    }).take(80).collect();
    let clean = clean.trim_matches([' ', '.']);
    let stem = if clean.to_ascii_lowercase().ends_with(".png") {
        &clean[..clean.len() - 4]
    } else {
        clean
    }
    .trim_matches([' ', '.']);
    // Windows device names remain reserved even when followed by an extension.
    let first = stem
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if stem.is_empty()
        || matches!(first.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((first.starts_with("COM") || first.starts_with("LPT"))
            && first.len() == 4
            && first.as_bytes()[3].is_ascii_digit())
    {
        return "TokenLens".to_string();
    }
    stem.to_string()
}

fn save_in(dir: &Path, name: &str, bytes: &[u8]) -> CmdResult<String> {
    let stem = file_stem(name);
    let mut temp = NamedTempFile::new_in(dir).map_err(|_| UNAVAILABLE)?;
    temp.write_all(bytes).map_err(|_| UNAVAILABLE)?;
    for index in 1..=10000 {
        let suffix = if index == 1 {
            ".png".to_string()
        } else {
            format!(" ({index}).png")
        };
        let base: String = stem.chars().take(80 - suffix.len()).collect();
        let name = format!("{base}{suffix}");
        match temp.persist_noclobber(dir.join(&name)) {
            Ok(_) => return Ok(name),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => temp = e.file,
            Err(_) => return Err(UNAVAILABLE),
        }
    }
    Err(UNAVAILABLE)
}

fn rgba(bytes: &[u8]) -> CmdResult<RgbaImage> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png);
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    Ok(reader.decode().map_err(|_| BAD)?.into_rgba8())
}

fn export_dir() -> CmdResult<PathBuf> {
    dirs::download_dir()
        .filter(|p| p.is_dir())
        .or_else(|| dirs::desktop_dir().filter(|p| p.is_dir()))
        .ok_or(UNAVAILABLE)
}

#[tauri::command]
pub async fn save_share_image<R: tauri::Runtime>(
    caller: WebviewWindow<R>,
    png_base64: String,
    file_name: String,
) -> CmdResult<String> {
    require_main(&caller)?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = png_bytes(&png_base64)?;
        save_in(&export_dir()?, &file_name, &bytes)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub async fn copy_share_image<R: tauri::Runtime>(
    caller: WebviewWindow<R>,
    png_base64: String,
) -> CmdResult<()> {
    require_main(&caller)?;
    tauri::async_runtime::spawn_blocking(move || {
        let pixels = rgba(&png_bytes(&png_base64)?)?;
        let (width, height) = pixels.dimensions();
        let image = tauri::image::Image::new_owned(pixels.into_raw(), width, height);
        caller
            .clipboard()
            .write_image(&image)
            .map_err(|_| UNAVAILABLE)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downloads_are_confined_numbered_and_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        for (bytes, expected) in [
            (b"first".as_slice(), "月报.png"),
            (b"second", "月报 (2).png"),
            (b"third", "月报 (3).png"),
        ] {
            assert_eq!(
                save_in(dir.path(), "../\\月报.PnG", bytes).unwrap(),
                expected
            );
        }
        assert_eq!(
            std::fs::read(dir.path().join("月报.png")).unwrap(),
            b"first"
        );
        assert_eq!(file_stem("NUL.png"), "TokenLens");
        let name = save_in(dir.path(), &"年".repeat(100), PNG).unwrap();
        assert_eq!(name.chars().count(), 80);
    }

    #[test]
    fn refuses_non_png_invalid_encoding_and_oversize() {
        assert!(png_bytes("??").is_err());
        assert!(png_bytes(&STANDARD.encode(b"bad")).is_err());
        let mut bytes = vec![0; MAX_BYTES + 1];
        bytes[..8].copy_from_slice(PNG);
        assert!(png_bytes(&STANDARD.encode(bytes)).is_err());
    }

    // Opt-in only: intended for a test desktop with an expendable clipboard.
    #[test]
    #[ignore = "native clipboard round-trip on an isolated desktop"]
    fn native_clipboard_round_trip() {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_clipboard_manager::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let pet = tauri::WebviewWindowBuilder::new(&app, "pet", Default::default())
            .build()
            .unwrap();
        let mut png = Cursor::new(Vec::new());
        let fixture = RgbaImage::from_pixel(4, 3, image::Rgba([24, 32, 56, 255]));
        fixture.write_to(&mut png, ImageFormat::Png).unwrap();
        let encoded = STANDARD.encode(png.get_ref());
        // Export twice through the command. Remove only the two new receipts.
        let file_name = format!("TokenLens-T86-test-{:016x}.png", getrandom::u64().unwrap());
        let first = tauri::async_runtime::block_on(save_share_image(
            main.clone(),
            encoded.clone(),
            file_name.clone(),
        ))
        .unwrap();
        let second = tauri::async_runtime::block_on(save_share_image(
            main.clone(),
            encoded.clone(),
            file_name.clone(),
        ))
        .unwrap();
        let dir = export_dir().unwrap();
        let contents = [&first, &second].map(|receipt| {
            let path = dir.join(receipt);
            let contents = std::fs::read(&path);
            std::fs::remove_file(path).unwrap();
            contents.unwrap()
        });
        assert_eq!(first, file_name);
        assert_eq!(
            second,
            format!("{} (2).png", file_name.trim_end_matches(".png"))
        );
        assert!(contents.iter().all(|bytes| bytes == png.get_ref()));
        assert_eq!(
            tauri::async_runtime::block_on(copy_share_image(pet, encoded.clone()))
                .unwrap_err()
                .kind,
            "forbidden"
        );
        tauri::async_runtime::block_on(copy_share_image(main.clone(), encoded)).unwrap();
        let image = main.clipboard().read_image().unwrap();
        assert_eq!((image.width(), image.height()), (4, 3));
        assert_eq!(image.rgba(), fixture.as_raw());
    }

    #[test]
    fn clipboard_requires_decodable_png_with_bounded_dimensions() {
        for (w, ok) in [(2, true), (4097, false)] {
            let mut bytes = Cursor::new(Vec::new());
            image::DynamicImage::new_rgba8(w, 1)
                .write_to(&mut bytes, ImageFormat::Png)
                .unwrap();
            let data = png_bytes(&STANDARD.encode(bytes.into_inner())).unwrap();
            assert_eq!(rgba(&data).is_ok(), ok);
        }
        assert!(rgba(PNG).is_err());
    }
}
