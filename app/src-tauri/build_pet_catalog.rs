//! The native renderer consumes the same source manifests as the Vite catalog.
use std::fmt::Write as _;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, message)
}

/// A real file or directory inside `inside`; symbolic links are refused so
/// nothing outside the pet asset folders can be embedded in the binary.
fn real(path: &Path, inside: &Path, dir: bool) -> io::Result<Option<PathBuf>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if meta.file_type().is_symlink() {
        return Err(invalid("symbolic links are not allowed in pet assets"));
    }
    if (dir && !meta.is_dir()) || (!dir && !meta.is_file()) {
        return Ok(None);
    }
    let canon = path.canonicalize()?;
    if !canon.starts_with(inside) {
        return Err(invalid("pet asset outside its folder"));
    }
    Ok(Some(canon))
}

/// Exactly `pet::model::slug` (a unit test keeps the two in step).
pub fn slug(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

/// No component of the asset root itself may be a symbolic link, otherwise
/// its target would become the "trusted" folder.
fn no_links_on_the_way(root: &Path) -> io::Result<()> {
    let mut at = PathBuf::new();
    for part in root.components() {
        at.push(part);
        if matches!(part, std::path::Component::Normal(_))
            && fs::symlink_metadata(&at)?.file_type().is_symlink()
        {
            return Err(invalid("the pet asset folder must not be a symbolic link"));
        }
    }
    Ok(())
}

/// Reads a file that `real` accepted, refusing it if what was opened is not
/// that same file (it was swapped after the check).
///
/// Threat model: this runs at build time over the repository's own checkout.
/// It stops accidental inclusion (links, files outside the pet folders); it
/// does not try to defend against someone who can rewrite the working tree
/// during a build, who could change any source file anyway.
fn read_checked(path: &Path) -> io::Result<Vec<u8>> {
    use std::io::Read as _;
    let checked = fs::symlink_metadata(path)?;
    let mut file = fs::File::open(path)?;
    let opened = file.metadata()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        if checked.file_type().is_symlink()
            || !opened.is_file()
            || (checked.dev(), checked.ino()) != (opened.dev(), opened.ino())
        {
            return Err(invalid("pet asset changed while it was being read"));
        }
    }
    #[cfg(not(unix))]
    if checked.file_type().is_symlink() || !opened.is_file() {
        return Err(invalid("pet asset changed while it was being read"));
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Returns the generated catalog and every path whose change must rerun it.
/// Spritesheets are copied into `out` and embedded from there, so the
/// compiler never reopens a path inside the asset folders.
pub fn generate(root: &Path, out: &Path) -> io::Result<(String, Vec<PathBuf>)> {
    no_links_on_the_way(root)?;
    let trusted = root.canonicalize()?;
    let mut entries = Vec::new();
    let mut watch = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    let mut has_lensy = false;
    for source in ["own", "official"] {
        let folder = root.join(source);
        watch.push(folder.clone());
        let Some(inside) = real(&folder, &trusted, true)? else {
            if source == "official" {
                continue;
            }
            return Err(io::Error::new(ErrorKind::NotFound, "own pets are required"));
        };
        for dir in fs::read_dir(&folder)? {
            let dir = dir?.path();
            watch.push(dir.clone());
            if real(&dir, &inside, true)?.is_none() {
                continue;
            }
            let manifest = dir.join("pet.json");
            watch.push(manifest.clone());
            let Some(manifest) = real(&manifest, &inside, false)? else {
                continue;
            };
            let json: serde_json::Value = serde_json::from_slice(&read_checked(&manifest)?)?;
            let leaf = |value: &serde_json::Value| {
                value
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            };
            let id = leaf(&json["id"])
                .unwrap_or_else(|| dir.file_name().unwrap().to_string_lossy().into());
            if !slug(&id) || id.starts_with("custom-") {
                return Err(invalid("invalid native pet id"));
            }
            if !seen.insert(id.clone()) {
                return Err(invalid("duplicate pet id"));
            }
            let name = leaf(&json["displayName"])
                .or_else(|| leaf(&json["name"]))
                .unwrap_or_else(|| id.clone());
            let sheet = leaf(&json["spritesheetPath"]).unwrap_or_else(|| "spritesheet.webp".into());
            let sheet = sheet.strip_prefix("./").unwrap_or(&sheet);
            if !matches!(sheet, "spritesheet.png" | "spritesheet.webp") {
                return Err(io::Error::new(
                    ErrorKind::InvalidData,
                    "invalid pet spritesheet name",
                ));
            }
            watch.push(dir.join(sheet));
            let source_sheet = real(&dir.join(sheet), &inside, false)?
                .ok_or_else(|| invalid("pet spritesheet is missing"))?;
            let extension = if sheet.ends_with(".png") {
                "png"
            } else {
                "webp"
            };
            let path = out.join(format!("pet-{id}.{extension}"));
            fs::write(&path, read_checked(&source_sheet)?)?;
            let crown = dir.join("crown.png");
            let crown_sheet = if let Some(source) = real(&crown, &inside, false)? {
                watch.push(crown);
                let output = out.join(format!("pet-{id}-crown.png"));
                fs::write(&output, read_checked(&source)?)?;
                format!("Some(include_bytes!({output:?}))")
            } else {
                "None".to_string()
            };
            if source == "own" && id == "lensy" && dir.file_name() == Some("lensy".as_ref()) {
                has_lensy = true;
            }
            let rank = match (id.as_str(), source) {
                ("clawd", _) => 0,
                ("lensy", "own") => 1,
                (_, "official") => 2,
                _ => 3,
            };
            // Preserve the frontend's Codex v2 gaze and optional sleep row layout.
            let extras = &json["tokenlens"];
            let number = |key: &str, fallback: u64| {
                json[key].as_u64().filter(|n| *n > 0).unwrap_or(fallback)
            };
            let v2 = number("spriteVersionNumber", 1) == 2;
            let sleep = extras["sleepRow"].as_u64() == Some(11)
                || json["hasSleepRow"].as_bool() == Some(true)
                || number("rows", 0) >= 12;
            let rows = number("rows", if v2 { if sleep { 12 } else { 11 } } else { 9 });
            let columns = number("columns", 8);
            let frame_counts = if let Some(value) = extras.get("frameCounts") {
                let counts: Vec<u8> = serde_json::from_value(value.clone())?;
                let mut padded = [1_u8; 12];
                if counts.len() as u64 != rows
                    || counts.len() > padded.len()
                    || counts.iter().any(|&n| n == 0 || u64::from(n) > columns)
                {
                    return Err(invalid("invalid pet frame counts"));
                }
                padded[..counts.len()].copy_from_slice(&counts);
                format!("Some({padded:?})")
            } else {
                String::from("None")
            };
            let width = number("cellWidth", 192);
            let height = number("cellHeight", 208);
            let badge_y = |point: &str, fallback: f64| {
                json["anchors"][point]["y"]
                    .as_f64()
                    .filter(|y| (0.0..=1.0).contains(y))
                    .unwrap_or(fallback)
            };
            let right_y = badge_y("badgeRight", 0.24);
            let left_y = badge_y("badgeLeft", 0.26);
            let pixels = extras["pixelArt"].as_bool().unwrap_or(false);
            let mut tap_clips = String::new();
            if let Some(clips) = extras["tapClips"].as_array() {
                for clip in clips {
                    let row = clip["row"]
                        .as_u64()
                        .ok_or_else(|| invalid("missing tap clip row"))?;
                    let frames = clip["frames"].as_u64().unwrap_or(0);
                    let fps = clip["fps"].as_u64().unwrap_or(0);
                    if row < 12
                        || !(1..=240).contains(&frames)
                        || !(1..=24).contains(&fps)
                        || row.saturating_add(frames.div_ceil(columns)) > rows
                        || !clip["label"]
                            .as_str()
                            .is_some_and(|label| !label.is_empty())
                    {
                        return Err(invalid("invalid pet tap clip"));
                    }
                    write!(
                        tap_clips,
                        "TapClip {{ row: {row}, frames: {frames}, fps: {fps} }},"
                    )
                    .unwrap();
                }
            }
            let entry = format!(
                "    CharacterSpec {{ id: {id:?}, name: {name:?}, sheet: include_bytes!({path:?}), crown_sheet: {crown_sheet}, atlas: Atlas {{ columns: {columns}, rows: {rows}, width: {width}, height: {height}, v2: {v2}, sleep: {sleep}, pixels: {pixels}, tap_clips: &[{tap_clips}], frame_counts: {frame_counts} }}, right_y: {right_y:?}, left_y: {left_y:?} }},"
            );
            entries.push((rank, id, entry));
        }
    }
    if !has_lensy {
        return Err(invalid("own/lensy is required"));
    }
    entries.sort_unstable();
    let mut out = String::from("static CHARACTERS: &[CharacterSpec] = &[\n");
    for (_, _, entry) in entries {
        writeln!(out, "{entry}").unwrap();
    }
    out.push_str("];\n");
    Ok((out, watch))
}
