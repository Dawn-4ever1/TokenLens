//! Native counterpart of atlas.ts, overlays.ts and interactions.ts.
use super::life::Activity;
use std::f64::consts::TAU;
use std::time::Duration;

use objc2::{AnyThread, runtime::AnyObject};
use objc2_app_kit::{
    NSAttributedStringNSStringDrawing, NSAttributedStringNSStringDrawingDeprecated,
    NSBitmapImageRep, NSColor, NSFont, NSFontAttributeName, NSForegroundColorAttributeName,
    NSLineBreakMode, NSMutableParagraphStyle, NSParagraphStyleAttributeName,
    NSStringDrawingOptions, NSStrokeColorAttributeName, NSStrokeWidthAttributeName,
    NSTextAlignment,
};
use objc2_core_foundation::{CFData, CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapInfo, CGColorRenderingIntent, CGColorSpace, CGContext, CGDataProvider, CGGradient,
    CGGradientDrawingOptions, CGImage, CGImageAlphaInfo, CGInterpolationQuality, CGLineCap,
    CGLineJoin, CGPath, CGPathDrawingMode,
};
use objc2_foundation::{NSAttributedString, NSData, NSDictionary, NSNumber, NSString};

use super::model::{OneShot, PetSnapshot, Quota, Size, State};
use super::tasks::{LivePose, TaskPhase};

type Point = (f64, f64);
pub(super) fn rect(x: f64, y: f64, w: f64, h: f64) -> CGRect {
    CGRect::new(CGPoint::new(x, y), CGSize::new(w, h))
}

#[derive(Clone, Copy)]
pub(super) struct Atlas {
    columns: usize,
    rows: usize,
    width: usize,
    height: usize,
    v2: bool,
    sleep: bool,
    pixels: bool,
    activities: &'static [(Activity, ActionClip)],
    neck_y: f64,
    tap_clips: &'static [TapClip],
    frame_counts: Option<[u8; MAX_FRAME_ROWS]>,
}

/// Rows a `frameCounts` table may describe. Bundled sheets grow past the 12
/// Codex rows with activity rows (T89); imported packs stay at 9 or 12.
pub(super) const MAX_FRAME_ROWS: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Frame(pub usize, pub usize);

impl Atlas {
    pub(super) fn wave(self) -> Motion {
        Motion {
            row: if self.rows > 3 && self.frame_count(3) > 1 {
                3
            } else {
                motion(State::Celebrating, self).row
            },
            fps: 9,
            millis: 3000,
        }
    }
    pub(super) fn next_tap_index(self, index: usize) -> usize {
        (index + 1) % (TAP_REACTION_COUNT * self.tap_clips.len().max(1))
    }
    fn frame_count(self, row: usize) -> usize {
        self.frame_counts.map_or(self.columns, |counts| {
            usize::from(counts[row.min(self.rows - 1)])
        })
    }

    fn frame_rect(self, Frame(row, col): Frame) -> CGRect {
        let Frame(row, col) = self.frame(row, col);
        rect(
            (col * self.width) as f64,
            (row.min(self.rows - 1) * self.height) as f64,
            self.width as f64,
            self.height as f64,
        )
    }

    pub(super) fn frame(self, row: usize, step: usize) -> Frame {
        Frame(row, step % self.frame_count(row))
    }

    pub(super) fn blink_pose(self, row: usize) -> Option<Frame> {
        let count = self.frame_count(row);
        if count < 2 {
            return None;
        }
        // Imported rows use the same midpoint as the WebView scheduler. The
        // bundled sheets keep their dedicated blink and shifted sleep poses.
        let column = if self.frame_counts.is_some() {
            count / 2
        } else if row == 11 {
            4
        } else {
            6
        };
        Some(Frame(row, column.min(count - 1)))
    }

    pub(super) fn gaze(self, dx: f64, dy: f64) -> Option<Frame> {
        if !self.v2 || self.rows < 11 || dx.hypot(dy) < 2.0 {
            return None;
        }
        // Top-down coordinates: the atlas starts at up, then rotates clockwise.
        let sector = ((dx.atan2(-dy) / (TAU / 16.0)).rem_euclid(16.0).round() as usize) % 16;
        let (row, col) = (9 + sector / 8, sector % 8);
        (col < self.frame_count(row)).then_some(Frame(row, col))
    }
}

pub(super) struct CharacterSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub name_en: &'static str,
    sheet: &'static [u8],
    anchor_json: &'static str,
    crown_sheet: Option<&'static [u8]>,
    atlas: Atlas,
    right_y: f64,
    left_y: f64,
}

include!(concat!(env!("OUT_DIR"), "/pet_catalog.rs"));

pub(super) fn catalog() -> &'static [CharacterSpec] {
    CHARACTERS
}

pub(super) fn character(id: &str) -> &'static CharacterSpec {
    CHARACTERS
        .iter()
        .find(|c| c.id == id)
        .or_else(|| CHARACTERS.iter().find(|c| c.id == "lensy"))
        .expect("build-time catalog requires own/lensy")
}

pub(super) struct Sprite {
    spec: &'static CharacterSpec,
    pub(super) imported: bool,
    pub atlas: Atlas,
    image: Option<CFRetained<CGImage>>,
    cropped: Option<(Frame, CFRetained<CGImage>)>,
    crowned: bool,
    heads: super::head::Anchors,
    stickers: Option<[Option<CFRetained<CGImage>>; 5]>,
    last_head: Option<(Frame, f64, f64)>,
}

impl Sprite {
    pub(super) fn load(spec: &'static CharacterSpec, level: u8) -> Self {
        let decode = |sheet| {
            NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &NSData::with_bytes(sheet))
                .and_then(|rep| rep.CGImage())
        };
        let mut atlas = spec.atlas;
        let crown = if level == 5 {
            spec.crown_sheet.and_then(decode).filter(|image| {
                atlas.columns.checked_mul(atlas.width) == Some(CGImage::width(Some(image)))
                    && atlas.rows.checked_mul(atlas.height) == Some(CGImage::height(Some(image)))
            })
        } else {
            None
        };
        let crowned = crown.is_some();
        let image = crown.or_else(|| decode(spec.sheet));
        if let Some(image) = &image {
            let (w, h) = (CGImage::width(Some(image)), CGImage::height(Some(image)));
            atlas.width = (w / atlas.columns).max(1);
            // Legacy Codex v1/v2 manifests can omit dimensions, including sleep row.
            let rows = h / atlas.height;
            if matches!(rows, 9 | 11 | 12) && h.is_multiple_of(atlas.height) {
                atlas.rows = rows;
                atlas.v2 |= rows >= 11;
                atlas.sleep |= rows == 12;
            } else {
                atlas.height = (h / atlas.rows).max(1);
            }
        }
        Self {
            spec,
            imported: false,
            atlas,
            image: image.map(Into::into),
            cropped: None,
            crowned,
            heads: serde_json::from_str(spec.anchor_json).expect("generated pet head anchors"),
            stickers: None,
            last_head: None,
        }
    }

    pub(super) fn custom(imported: super::import::NativeSprite) -> Option<Self> {
        use super::import::{CELL_HEIGHT, CELL_WIDTH, COLUMNS};
        let (width, height) = imported.pixels.dimensions();
        let bytes = CFData::from_bytes(imported.pixels.as_raw());
        let provider = CGDataProvider::with_cf_data(Some(&bytes))?;
        let space = CGColorSpace::new_device_rgb()?;
        // SAFETY: the provider owns validated, tightly packed RGBA bytes.
        // The null decode array selects the default channel mapping.
        let image = unsafe {
            CGImage::new(
                width as usize,
                height as usize,
                8,
                32,
                width as usize * 4,
                Some(&space),
                CGBitmapInfo(CGImageAlphaInfo::Last.0),
                Some(&provider),
                std::ptr::null(),
                true,
                CGColorRenderingIntent::RenderingIntentDefault,
            )
        }?;
        let rows = imported.pack.frames.len();
        let mut frame_counts = [1; MAX_FRAME_ROWS];
        frame_counts[..rows].copy_from_slice(&imported.pack.frames);
        Some(Self {
            spec: character("lensy"),
            imported: true,
            atlas: Atlas {
                columns: COLUMNS,
                rows,
                width: CELL_WIDTH as usize,
                height: CELL_HEIGHT as usize,
                v2: imported.pack.version() == 2,
                sleep: rows == 12,
                pixels: false,
                activities: &[],
                neck_y: 0.76,
                tap_clips: &[],
                frame_counts: Some(frame_counts),
            },
            image: Some(image),
            cropped: None,
            crowned: false,
            heads: imported.pack.head_anchors.unwrap_or_default(),
            stickers: None,
            last_head: None,
        })
    }

    fn draw_head(&mut self, cg: &CGContext, b: CGRect, frame: Frame, level: u8, reduced: bool) {
        let Some(&Some([x, y, angle, width, height])) =
            self.heads.get(frame.0).and_then(|row| row.get(frame.1))
        else {
            return;
        };
        if level < 2 || self.crowned {
            self.last_head = None;
            return;
        }
        let tiles = self.stickers.get_or_insert_with(|| {
            let bytes: &[u8] = if self.atlas.pixels {
                include_bytes!("../../../src/assets/pets/growth/pixel.png")
            } else {
                include_bytes!("../../../src/assets/pets/growth/hd.png")
            };
            let sheet = NSBitmapImageRep::initWithData(
                NSBitmapImageRep::alloc(),
                &NSData::with_bytes(bytes),
            )
            .and_then(|rep| rep.CGImage());
            std::array::from_fn(|i| {
                let img = sheet.as_deref()?;
                let width = CGImage::width(Some(img)) as f64;
                let height = (CGImage::height(Some(img)) / 5) as f64;
                CGImage::with_image_in_rect(Some(img), rect(0., i as f64 * height, width, height))
            })
        });
        let swing = if reduced || level != 3 {
            0.
        } else {
            match self.last_head {
                Some((previous, _, swing)) if previous == frame => swing,
                previous => {
                    let dx = previous.map_or(0., |(_, prev_x, _)| (x - prev_x) / width);
                    (-dx * 32. + 4. * (frame.1 as f64 * std::f64::consts::FRAC_PI_4).sin())
                        .clamp(-8., 8.)
                        .to_radians()
                }
            }
        };
        self.last_head = Some((frame, x, swing));
        let c = Some(cg);
        CGContext::save_g_state(c);
        CGContext::translate_ctm(c, b.origin.x, b.origin.y);
        CGContext::scale_ctm(
            c,
            b.size.width / self.atlas.width as f64,
            b.size.height / self.atlas.height as f64,
        );
        // Upright pixel stickers sit on whole cells so they share the sprite's grid.
        let (x, y) = if self.atlas.pixels && angle == 0. {
            (x.round(), y.round())
        } else {
            (x, y)
        };
        CGContext::translate_ctm(c, x, y);
        CGContext::rotate_ctm(c, angle);
        if self.atlas.pixels {
            CGContext::set_interpolation_quality(c, CGInterpolationQuality::None);
        }
        let tile = |i: usize| {
            CGContext::save_g_state(c);
            CGContext::scale_ctm(c, 1., -1.);
            CGContext::draw_image(
                c,
                rect(-0.75 * width, -0.75 * height, 1.5 * width, 2. * height),
                tiles[i].as_deref(),
            );
            CGContext::restore_g_state(c);
        };
        match level {
            2 => tile(0),
            3 => {
                tile(1);
                CGContext::rotate_ctm(c, swing);
                tile(2);
            }
            4 => tile(3),
            5 => tile(4),
            _ => (),
        }
        CGContext::restore_g_state(c);
    }

    fn draw(&mut self, cg: &CGContext, b: CGRect, frame: Frame) -> bool {
        if self.cropped.as_ref().is_none_or(|(old, _)| *old != frame) {
            self.cropped = self
                .image
                .as_deref()
                .and_then(|image| {
                    CGImage::with_image_in_rect(Some(image), self.atlas.frame_rect(frame))
                })
                .map(|part| (frame, part));
        }
        let Some((_, image)) = &self.cropped else {
            return false;
        };
        let c = Some(cg);
        CGContext::save_g_state(c);
        // CGImage draws bottom-up, unlike the flipped overlay coordinate system.
        CGContext::translate_ctm(c, b.origin.x, b.origin.y + b.size.height);
        CGContext::scale_ctm(c, 1.0, -1.0);
        if self.atlas.pixels {
            CGContext::set_interpolation_quality(c, CGInterpolationQuality::None);
        }
        CGContext::draw_image(c, rect(0.0, 0.0, b.size.width, b.size.height), Some(image));
        CGContext::restore_g_state(c);
        true
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Motion {
    pub row: usize,
    pub fps: u64,
    pub millis: u64,
}
impl Motion {
    pub(super) fn period(self) -> Duration {
        Duration::from_millis((1000 + self.fps / 2) / self.fps)
    }
}

pub(super) const TAP_REACTION_COUNT: usize = 3;

#[derive(Clone, Copy)]
pub(super) struct TapClip {
    row: usize,
    frames: usize,
    fps: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Playback {
    Once,
    Loop,
    Breathe,
}

#[derive(Clone, Copy)]
struct ActionClip {
    clip: TapClip,
    mode: Playback,
}

#[derive(Clone, Copy)]
pub(super) struct ActivityPose {
    pub frame: Frame,
    pub prop: Option<Activity>,
    pub phase: usize,
    pub next_ms: Option<u64>,
}

impl Atlas {
    fn action(self, activity: Activity, variant: usize) -> (ActionClip, bool) {
        if let Some((_, clip)) = self.activities.iter().find(|(a, _)| *a == activity) {
            return (*clip, true);
        }
        use Activity::*;
        if activity == Play && !self.tap_clips.is_empty() {
            return (
                ActionClip {
                    clip: self.tap_clips[variant % self.tap_clips.len()],
                    mode: Playback::Once,
                },
                false,
            );
        }
        let (row, fps, mode) = match activity {
            Work => (7, 4, Playback::Loop),
            Focus => (8, 3, Playback::Breathe),
            Sit => (0, 1, Playback::Breathe),
            Eat | Drink => (0, 2, Playback::Loop),
            Lie => (5, 2, Playback::Breathe),
            Sleep => (if self.sleep { 11 } else { 5 }, 2, Playback::Breathe),
            Stretch => (4, 4, Playback::Once),
            Yawn => (3, 3, Playback::Once),
            Play => (3 + variant % 2, 5, Playback::Once),
            Look => (if self.v2 { 9 } else { 8 }, 3, Playback::Once),
        };
        let frames = match activity {
            Sit => 1,
            Eat | Drink | Sleep => 4,
            Look if self.v2 => self.columns * 2,
            _ => self.frame_count(row),
        };
        (
            ActionClip {
                clip: TapClip { row, frames, fps },
                mode,
            },
            false,
        )
    }

    /// Same sampled timeline as activityPose() in atlas.ts. Long wrapped clips
    /// traverse the whole motion within the 24-frame/4-second ceiling.
    pub fn activity_pose(
        self,
        a: Activity,
        elapsed: u64,
        variant: usize,
        animate: bool,
    ) -> ActivityPose {
        let (ActionClip { clip, mode }, dedicated) = self.action(a, variant);
        let period = 1000_u64.div_ceil(clip.fps.min(6));
        let slots = (clip.frames as u64).min(4000 / period);
        let pass = period * slots;
        let burst = if mode == Playback::Loop {
            pass * (4000 / pass).min(2)
        } else {
            pass
        };
        let rest = 10000 + (variant % 10001) as u64;
        let t = match mode {
            Playback::Once => elapsed,
            Playback::Loop => elapsed % (burst + rest),
            Playback::Breathe => (elapsed % (burst + rest) + burst) % (burst + rest),
        };
        let (step, next_ms) = if !animate || clip.frames == 1 {
            (0, None)
        } else if t >= burst {
            if mode == Playback::Once {
                (clip.frames - 1, None)
            } else {
                (0, Some(burst + rest - t))
            }
        } else {
            let slot = (t % pass) / period;
            (
                ((slot * (clip.frames - 1) as u64) / (slots - 1).max(1)) as usize,
                Some(period - t % period),
            )
        };
        let frame = if !dedicated && matches!(a, Activity::Eat | Activity::Drink | Activity::Sleep)
        {
            self.frame(clip.row, step)
        } else {
            self.frame(clip.row + step / self.columns, step % self.columns)
        };
        ActivityPose {
            frame,
            prop: (!dedicated).then_some(a),
            phase: step,
            next_ms,
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum TapMotion {
    Clip(TapClip),
    Row(Motion),
    Glance { left: Frame, right: Frame },
}

impl TapMotion {
    pub(super) fn for_tap(index: usize, atlas: Atlas) -> Self {
        if !atlas.tap_clips.is_empty() {
            return Self::Clip(atlas.tap_clips[index % atlas.tap_clips.len()]);
        }
        let (row, fps) = match index % TAP_REACTION_COUNT {
            0 => (3, 9),
            1 => (4, 10),
            _ => {
                if let (Some(left), Some(right)) = (atlas.gaze(-4.0, 0.0), atlas.gaze(4.0, 0.0)) {
                    return Self::Glance { left, right };
                }
                (8, 8)
            }
        };
        let mut motion = Motion {
            row,
            fps,
            millis: 0,
        };
        motion.millis = motion.period().as_millis() as u64 * atlas.frame_count(row) as u64;
        Self::Row(motion)
    }

    pub(super) fn frame_at(self, elapsed: Duration, atlas: Atlas) -> Option<(Frame, Duration)> {
        match self {
            Self::Clip(clip) => {
                let period = Duration::from_millis((1000 + clip.fps / 2) / clip.fps);
                if elapsed >= period * clip.frames as u32 {
                    return None;
                }
                let step = (elapsed.as_millis() / period.as_millis()) as usize;
                Some((
                    atlas.frame(clip.row + step / atlas.columns, step),
                    period * (step as u32 + 1),
                ))
            }
            Self::Row(motion) => {
                let end = Duration::from_millis(motion.millis);
                if elapsed >= end {
                    return None;
                }
                let period = motion.period();
                let step = (elapsed.as_millis() / period.as_millis()) as u32;
                Some((
                    atlas.frame(motion.row, step as usize),
                    (period * (step + 1)).min(end),
                ))
            }
            Self::Glance { left, right } => {
                let half = Duration::from_millis(300);
                if elapsed < half {
                    Some((left, half))
                } else if elapsed < half * 2 {
                    Some((right, half * 2))
                } else {
                    None
                }
            }
        }
    }
}

pub(super) fn motion(state: State, atlas: Atlas) -> Motion {
    let (row, fps, millis) = match state {
        State::Attention => (6, 8, 2400),
        State::Exhausted => (5, 8, 2000),
        State::Celebrating => (4, 10, 2200),
        State::Thinking => (8, 8, 3200),
        State::Working => (7, 8, 3000),
        State::Sleeping if atlas.sleep && atlas.rows > 11 => (11, 0, 0),
        State::Sleeping | State::Idle | State::Paused => (0, 0, 0),
    };
    Motion { row, fps, millis }
}

pub(super) fn motion_for_snapshot(snapshot: &PetSnapshot, atlas: Atlas) -> Motion {
    let (row, fallback) = match snapshot.live_pose {
        Some(LivePose::Waiting) => (6, State::Attention),
        Some(LivePose::Error) => (5, State::Attention),
        None => return motion(snapshot.state, atlas),
    };
    if row < atlas.rows && atlas.frame_count(row) > 0 {
        Motion {
            row,
            fps: 8,
            millis: 2400,
        }
    } else {
        motion(fallback, atlas)
    }
}

// Keep the complete sprite cell between the two side gutters.
const GUTTER_RATIO: f64 = 0.17;

pub(super) fn body(size: CGSize, atlas: Atlas, level: u8) -> CGRect {
    let scale = if level <= 1 { 0.92 } else { 1.0 };
    let aspect = atlas.width as f64 / atlas.height as f64;
    let h = (size.height * 0.62)
        .max(24.0)
        .min(size.width * (1. - 2. * GUTTER_RATIO) / aspect)
        * scale;
    let w = h * aspect;
    rect((size.width - w) / 2.0, size.height - 6.0 - h, w, h)
}

fn total(s: &PetSnapshot) -> String {
    s.today
        .total_tokens
        .filter(|n| n.is_finite())
        .map_or_else(|| "—".into(), crate::format::compact)
}
fn tool(q: &Quota) -> &str {
    if q.tool.eq_ignore_ascii_case("codex") {
        "Codex"
    } else if q.tool.eq_ignore_ascii_case("claude") {
        "Claude"
    } else if q.tool.eq_ignore_ascii_case("devin-desktop") {
        "Devin"
    } else if q.tool.eq_ignore_ascii_case("windsurf") {
        "Windsurf"
    } else if q.tool.eq_ignore_ascii_case("jetbrains") {
        "JetBrains AI"
    } else {
        q.tool
    }
}
fn percent(q: &Quota, with_label: bool) -> String {
    if q.used_percent >= 100.0 {
        crate::i18n::current().limit_reached().into()
    } else {
        let value = (q.used_percent + 0.5).floor() as i64;
        if with_label {
            crate::i18n::current().usage_percent(value)
        } else {
            format!("{value}%")
        }
    }
}
pub(super) fn tap_sentence(s: &PetSnapshot, index: usize) -> String {
    let g = &s.growth;
    match index % TAP_REACTION_COUNT {
        0 if s.today.total_tokens.is_none_or(|n| n <= 0.0) => {
            crate::i18n::current().waiting().into()
        }
        0 => crate::i18n::current().today_total(total(s)),
        1 if g.current_streak > 0 => crate::i18n::current().streak(g.level, g.current_streak),
        1 => format!("Lv.{} {}", g.level, g.stage),
        _ => s.quota.as_ref().map_or_else(
            || crate::i18n::current().active_days(g.active_days),
            |q| format!("{} {} {}", tool(q), q.label, percent(q, true)),
        ),
    }
}
pub(super) fn hover_card_lines(s: &PetSnapshot) -> [String; 2] {
    let g = &s.growth;
    let extra = s.quota.as_ref().map_or_else(
        || g.stage.to_string(),
        |q| format!("{} {}", tool(q), percent(q, false)),
    );
    [
        crate::i18n::current().today_streak(total(s), g.current_streak),
        format!("Lv.{} · {extra}", g.level),
    ]
}
pub(super) fn one_shot_sentence(shot: OneShot, s: &PetSnapshot) -> String {
    match shot {
        OneShot::LevelUp => crate::i18n::current().level_up(s.growth.level, s.growth.stage),
        OneShot::FirstToday => crate::i18n::current().morning().into(),
        OneShot::Record => crate::i18n::current().record().into(),
    }
}

type Color = (u32, f64);
fn rgb(hex: u32) -> [f64; 3] {
    [16, 8, 0].map(|shift| f64::from(((hex >> shift) & 255) as u8) / 255.0)
}
struct Canvas<'a>(Option<&'a CGContext>);
impl Canvas<'_> {
    fn fill(&self, (hex, a): Color) {
        let [r, g, b] = rgb(hex);
        CGContext::set_rgb_fill_color(self.0, r, g, b, a);
    }
    fn stroke(&self, hex: u32, width: f64) {
        let [r, g, b] = rgb(hex);
        CGContext::set_rgb_stroke_color(self.0, r, g, b, 1.0);
        CGContext::set_line_width(self.0, width);
    }
    fn begin(&self, (x, y): Point) {
        CGContext::begin_path(self.0);
        CGContext::move_to_point(self.0, x, y);
    }
    fn line(&self, (x, y): Point) {
        CGContext::add_line_to_point(self.0, x, y);
    }
    fn quad(&self, (x, y): Point, (x1, y1): Point) {
        CGContext::add_quad_curve_to_point(self.0, x, y, x1, y1);
    }
    fn bezier(&self, (x, y): Point, (x1, y1): Point, (x2, y2): Point) {
        CGContext::add_curve_to_point(self.0, x, y, x1, y1, x2, y2);
    }
    fn finish(&self, hex: u32, edge: u32, width: f64) {
        CGContext::close_path(self.0);
        self.fill((hex, 1.0));
        self.stroke(edge, width);
        CGContext::draw_path(self.0, CGPathDrawingMode::FillStroke);
    }
    fn disc(&self, (x, y): Point, r: f64, color: Color, stroke: Option<(u32, f64)>) {
        let b = rect(x - r, y - r, 2. * r, 2. * r);
        self.fill(color);
        CGContext::fill_ellipse_in_rect(self.0, b);
        if let Some((c, w)) = stroke {
            self.stroke(c, w);
            CGContext::stroke_ellipse_in_rect(self.0, b);
        }
    }
    fn fill_rect(&self, r: CGRect, hex: u32) {
        self.fill((hex, 1.0));
        CGContext::fill_rect(self.0, r);
    }
}

fn text(
    value: &str,
    size: f64,
    color: u32,
    center: bool,
    outline: bool,
) -> objc2::rc::Retained<NSAttributedString> {
    let [r, g, b] = rgb(color);
    let color = NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, 1.0);
    let font = if outline {
        NSFont::boldSystemFontOfSize(size)
    } else {
        NSFont::systemFontOfSize(size)
    };
    let paragraph = NSMutableParagraphStyle::new();
    paragraph.setAlignment(if center {
        NSTextAlignment::Center
    } else {
        NSTextAlignment::Left
    });
    paragraph.setLineBreakMode(if center {
        NSLineBreakMode::ByCharWrapping
    } else {
        NSLineBreakMode::ByTruncatingTail
    });
    // SAFETY: keys are AppKit's attributed-string constants and values are
    // respectively NSFont, NSColor, NSParagraphStyle, NSColor and NSNumber.
    unsafe {
        let keys = [
            NSFontAttributeName,
            NSForegroundColorAttributeName,
            NSParagraphStyleAttributeName,
            NSStrokeColorAttributeName,
            NSStrokeWidthAttributeName,
        ];
        let stroke = NSColor::colorWithSRGBRed_green_blue_alpha(0.12, 0.1, 0.09, 1.0);
        let stroke_width = NSNumber::new_f64(-7.0);
        let values: [&AnyObject; 5] = [&font, &color, &paragraph, &stroke, &stroke_width];
        let n = if outline { 5 } else { 3 };
        let attributes = NSDictionary::from_slices(&keys[..n], &values[..n]);
        NSAttributedString::initWithString_attributes(
            NSAttributedString::alloc(),
            &NSString::from_str(value),
            Some(&attributes),
        )
    }
}

pub(super) enum Popover<'a> {
    Bubble(&'a str),
    Hover,
}

fn popover(c: &Canvas<'_>, size: CGSize, s: &PetSnapshot, content: Popover<'_>, dark: bool) {
    let small = s.size == Size::Small;
    let font = if small { 9.5 } else { 10.5 };
    let (px, py) = if small { (5.0, 3.0) } else { (7.0, 4.0) };
    let (background, edge, fg, secondary) = if dark {
        (0x231e19, 0x3f3831, 0xf4efe6, 0xb7aea2)
    } else {
        (0xfffdf9, 0xd9d0c3, 0x211d18, 0x5c544b)
    };
    let (first, second, hover) = match content {
        Popover::Bubble(value) => (text(value, font, fg, true, false), None, false),
        Popover::Hover => {
            let [one, two] = hover_card_lines(s);
            (
                text(&one, font, fg, false, false),
                Some(text(&two, font, secondary, false, false)),
                true,
            )
        }
    };
    let w = first
        .size()
        .width
        .max(second.as_ref().map_or(0.0, |two| two.size().width))
        .ceil();
    let width = (w + px * 2. + 2.).min(size.width - if hover { 6.0 } else { 8.0 });
    let x = (size.width - width) / 2.;
    let inner = width - px * 2. - 2.;
    let options = NSStringDrawingOptions::UsesLineFragmentOrigin;
    let line = (font * 1.35).ceil();
    let height = match second {
        Some(_) => line * 2.0 + 1.0,
        None => first
            .boundingRectWithSize_options(CGSize::new(inner, 64.0), options)
            .size
            .height
            .ceil()
            .max(line),
    };
    let bounds = rect(x, 4., width, height + py * 2. + 2.);
    // SAFETY: a null transform is the documented identity transform.
    // CoreGraphics requires 2 × radius to fit both sides of the rectangle.
    let radius = 8.0_f64
        .min(bounds.size.width / 2.)
        .min(bounds.size.height / 2.)
        .max(0.);
    let rounded = unsafe { CGPath::with_rounded_rect(bounds, radius, radius, std::ptr::null()) };
    c.fill((background, 1.));
    c.stroke(edge, 1.);
    CGContext::add_path(c.0, Some(&rounded));
    CGContext::draw_path(c.0, CGPathDrawingMode::FillStroke);
    let y = 5. + py;
    let x = x + px + 1.;
    if let Some(second) = second {
        let opts = options | NSStringDrawingOptions::TruncatesLastVisibleLine;
        first.drawWithRect_options(rect(x, y, inner, line), opts);
        second.drawWithRect_options(rect(x, y + line + 1., inner, line), opts);
    } else {
        first.drawWithRect_options(rect(x, y, inner, height), options);
    }
}

// Both renderers use the same normalized vector outlines. Decorations stay
// inside the body cell, leaving the growth and status gutters unobstructed.
fn prop(c: &Canvas<'_>, b: CGRect, a: Activity, neck: f64, phase: usize) {
    use std::{collections::BTreeMap, sync::LazyLock};
    type Shapes = BTreeMap<String, Vec<(String, Vec<f64>)>>;
    static SHAPES: LazyLock<Shapes> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../src/pet/art/props.json"))
            .expect("bundled pet props")
    });
    let key = match a {
        Activity::Work | Activity::Focus => "laptop",
        Activity::Sit => "cushion",
        Activity::Eat => "bowl",
        Activity::Drink => "cup",
        Activity::Lie => "pillow",
        Activity::Sleep => "quilt",
        _ => return,
    };
    let dy = if matches!(a, Activity::Sit | Activity::Lie | Activity::Sleep) {
        0.
    } else {
        (neck - 0.76).clamp(-0.12, 0.06)
    };
    for (i, (color, path)) in SHAPES[key].iter().enumerate() {
        let points = path.as_chunks::<2>().0.iter().map(|p| {
            (
                b.origin.x + p[0] * 0.01 * b.size.width,
                b.origin.y + (p[1] * 0.01 + dy) * b.size.height,
            )
        });
        for (index, p) in points.enumerate() {
            if index == 0 { c.begin(p) } else { c.line(p) }
        }
        let fill = if key == "laptop" && i == 2 && phase % 4 >= 2 {
            0xc6e8da
        } else {
            u32::from_str_radix(color, 16).expect("pet color")
        };
        c.finish(fill, 0x423f43, (b.size.width / 96.).max(0.75));
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HitRegion {
    Close,
    Task(usize),
    Allow(usize),
    Deny(usize),
    Terminal(usize),
    Dismiss(usize),
}

struct HudButton {
    bounds: CGRect,
    // A disabled control is painted but has no hit target.
    target: Option<HitRegion>,
    label: &'static str,
}

struct HudRow {
    bounds: CGRect,
    dismiss: Option<CGRect>,
    buttons: Vec<HudButton>,
    ambiguous: bool,
}

pub(super) struct PetHudLayout {
    pub size: CGSize,
    close: CGRect,
    rows: Vec<HudRow>,
    overflow: usize,
}

impl PetHudLayout {
    /// Bound the backing image as well as the transient copies AppKit keeps
    /// during a contents swap. A short card stays at the full display scale.
    pub fn backing_scale(&self, display: f64) -> f64 {
        let area = self.size.width * self.size.height;
        display.clamp(1., 2.).min((225_000. / area).sqrt())
    }

    pub fn hit(&self, point: CGPoint) -> Option<HitRegion> {
        let contains = |r: CGRect| {
            point.x >= r.min().x
                && point.x < r.max().x
                && point.y >= r.min().y
                && point.y < r.max().y
        };
        if contains(self.close) {
            return Some(HitRegion::Close);
        }
        for (index, row) in self.rows.iter().enumerate() {
            if row.dismiss.is_some_and(contains) {
                return Some(HitRegion::Dismiss(index));
            }
            if let Some(button) = row.buttons.iter().find(|b| contains(b.bounds)) {
                return button.target;
            }
            if contains(row.bounds)
                && (row.buttons.is_empty() || point.y < row.bounds.origin.y + 39.)
            {
                return Some(HitRegion::Task(index));
            }
        }
        None
    }
}

// Drawing and hit testing consume these exact same rectangles. In particular
// the summary text must never occupy a live Allow region.
pub(super) fn hud_layout(snapshot: &PetSnapshot, armed: bool) -> PetHudLayout {
    let lang = crate::i18n::current();
    let mut y = 36.;
    let mut rows = Vec::with_capacity(super::card::ROWS);
    for (index, task) in snapshot
        .live_tasks
        .iter()
        .take(super::card::ROWS)
        .enumerate()
    {
        let mut buttons = Vec::with_capacity(3);
        // Share the Rust ambiguity check with TaskHub and CardState.
        let mut ambiguous = false;
        if let Some(a) = &task.approval {
            ambiguous = !a.high_risk
                && ((a.can_inline_deny && !a.can_inline_allow)
                    || ((a.can_inline_allow || a.can_inline_deny)
                        && super::tasks::public_approval_is_ambiguous(
                            task,
                            &snapshot.live_tasks,
                            snapshot.live_counts,
                        )));
            let mut button = |x, w, label, target| {
                buttons.push(HudButton {
                    bounds: rect(x, y + 60., w, 24.),
                    label,
                    target,
                })
            };
            if a.high_risk {
                // The CLI already owns this prompt. Ignore even inconsistent
                // inline capability flags: there is no pending decision.
                button(
                    14.,
                    240.,
                    lang.hud_check(),
                    Some(HitRegion::Terminal(index)),
                );
            } else if ambiguous {
                button(
                    14.,
                    148.,
                    lang.hud_check(),
                    Some(HitRegion::Terminal(index)),
                );
                button(
                    168.,
                    86.,
                    lang.hud_deny(),
                    a.can_inline_deny.then_some(HitRegion::Deny(index)),
                );
            } else if a.can_inline_allow {
                button(
                    14.,
                    66.,
                    lang.hud_allow(),
                    (a.armed && armed).then_some(HitRegion::Allow(index)),
                );
                button(
                    86.,
                    66.,
                    lang.hud_deny(),
                    a.can_inline_deny.then_some(HitRegion::Deny(index)),
                );
                button(
                    158.,
                    96.,
                    lang.hud_terminal(),
                    Some(HitRegion::Terminal(index)),
                );
            } else {
                button(14., 240., lang.hud_jump(), Some(HitRegion::Task(index)));
            }
        }
        let height = if buttons.is_empty() { 42. } else { 92. };
        rows.push(HudRow {
            bounds: rect(7., y, 254., height),
            dismiss: (!task.phase.active()).then(|| rect(234., y + 9., 22., 22.)),
            buttons,
            ambiguous,
        });
        y += height + 3.;
    }
    let total = usize::from(snapshot.live_counts.total).max(snapshot.live_tasks.len());
    let overflow = total.saturating_sub(rows.len());
    if overflow > 0 {
        y += 19.;
    }
    PetHudLayout {
        size: CGSize::new(268., y + 30.),
        close: rect(235., 6., 24., 24.),
        rows,
        overflow,
    }
}

pub(super) fn hud_size(snapshot: &PetSnapshot) -> CGSize {
    let visible = snapshot.live_tasks.len().min(super::card::ROWS);
    let mut y = 36.;
    for task in snapshot.live_tasks.iter().take(super::card::ROWS) {
        y += if task.approval.is_some() { 92. } else { 42. } + 3.;
    }
    let total = usize::from(snapshot.live_counts.total).max(snapshot.live_tasks.len());
    if total > visible {
        y += 19.;
    }
    CGSize::new(268., y + 30.)
}

pub(super) fn hud_frame_placement(
    pet: CGRect,
    visible: CGRect,
    size: CGSize,
) -> (CGRect, super::card::Placement) {
    let size = CGSize::new(
        size.width.min(visible.size.width),
        size.height.min(visible.size.height),
    );
    let (x, y, above) = super::card::origin_with_side(
        [
            pet.origin.x - visible.origin.x,
            visible.max().y - pet.max().y,
            pet.size.width,
            pet.size.height,
        ],
        [visible.size.width, visible.size.height],
        [size.width, size.height],
        6.,
    );
    let frame = rect(
        visible.origin.x + x,
        visible.max().y - y - size.height,
        size.width,
        size.height,
    );
    let placement = super::card::Placement {
        above,
        x: frame.origin.x.round() as i32,
        y: frame.origin.y.round() as i32,
        width: frame.size.width.round() as i32,
        height: frame.size.height.round() as i32,
    };
    (frame, placement)
}

pub(super) fn hud_frame(pet: CGRect, visible: CGRect, size: CGSize) -> CGRect {
    hud_frame_placement(pet, visible, size).0
}

fn hud_phase(phase: TaskPhase) -> &'static str {
    let lang = crate::i18n::current();
    match phase {
        TaskPhase::WaitingApproval => lang.hud_waiting(),
        TaskPhase::WaitingInput => lang.hud_input(),
        TaskPhase::Error => lang.hud_error(),
        TaskPhase::Running => lang.hud_running(),
        TaskPhase::Completed => lang.hud_completed(),
    }
}

fn pill(c: &Canvas<'_>, bounds: CGRect, radius: f64, fill: Color) {
    // SAFETY: the path fits within the given rect; null means identity.
    let path = unsafe { CGPath::with_rounded_rect(bounds, radius, radius, std::ptr::null()) };
    c.fill(fill);
    CGContext::add_path(c.0, Some(&path));
    CGContext::draw_path(c.0, CGPathDrawingMode::Fill);
}

fn hud_text(value: &str, font: f64, color: u32, bounds: CGRect, centered: bool) {
    let label = text(value, font, color, centered, false);
    let h = label.size().height.ceil().min(bounds.size.height);
    label.drawWithRect_options(
        rect(
            bounds.origin.x,
            bounds.mid().y - h * 0.5,
            bounds.size.width,
            h,
        ),
        NSStringDrawingOptions::UsesLineFragmentOrigin
            | NSStringDrawingOptions::TruncatesLastVisibleLine,
    );
}

// Render into a bounded CPU bitmap, also used by the PNG review command.
// Direct AppKit drawing on a large view can initialize a process-wide Metal
// shader archive even when drawing only a handful of labels and round rects.
pub(super) fn hud_bitmap(
    snapshot: &PetSnapshot,
    layout: &PetHudLayout,
    dark: bool,
    scale: f64,
) -> Option<CFRetained<CGImage>> {
    use objc2_app_kit::NSGraphicsContext;
    use objc2_core_graphics::{CGBitmapContextCreate, CGBitmapContextCreateImage};
    let size = layout.size;
    let width = (size.width * scale).round();
    let height = (size.height * scale).round();
    let space = CGColorSpace::new_device_rgb()?;
    // SAFETY: Quartz owns this small premultiplied BGRA buffer and its stride;
    // dimensions come only from the fixed four-row layout, never user strings.
    let cg = unsafe {
        CGBitmapContextCreate(
            std::ptr::null_mut(),
            width as usize,
            height as usize,
            8,
            0,
            Some(&space),
            CGImageAlphaInfo::PremultipliedFirst.0
                | objc2_core_graphics::CGImageByteOrderInfo::Order32Little.0,
        )
    }?;
    CGContext::translate_ctm(Some(&cg), 0., height);
    CGContext::scale_ctm(Some(&cg), width / size.width, -height / size.height);
    let graphics = NSGraphicsContext::graphicsContextWithCGContext_flipped(&cg, true);
    let old = NSGraphicsContext::currentContext();
    NSGraphicsContext::setCurrentContext(Some(&graphics));
    draw_hud(&cg, snapshot, layout, dark);
    NSGraphicsContext::setCurrentContext(old.as_deref());
    CGBitmapContextCreateImage(Some(&cg))
}

fn draw_hud(cg: &CGContext, snapshot: &PetSnapshot, layout: &PetHudLayout, dark: bool) {
    let c = Canvas(Some(cg));
    let size = layout.size;
    let lang = crate::i18n::current();
    let (bg, edge, fg, dim, blue, amber, red) = if dark {
        (
            0x241f1a, 0x504639, 0xf6f0e6, 0xc2b6a7, 0xa8cde7, 0xffc675, 0xff9c8c,
        )
    } else {
        (
            0xfffdf8, 0xddcfbc, 0x29251f, 0x675d52, 0x284e6b, 0x85530c, 0xa7382f,
        )
    };
    CGContext::save_g_state(c.0);
    CGContext::clear_rect(c.0, rect(0., 0., size.width, size.height));
    pill(&c, rect(0., 0., size.width, size.height), 14., (edge, 1.));
    pill(
        &c,
        rect(1., 1., size.width - 2., size.height - 2.),
        13.,
        (bg, 1.),
    );
    let counts = snapshot.live_counts;
    let mut parts = Vec::new();
    if counts.waiting > 0 {
        let input_only = snapshot
            .live_tasks
            .iter()
            .all(|t| t.phase != TaskPhase::WaitingApproval);
        let label = if input_only {
            lang.hud_input()
        } else {
            lang.hud_waiting()
        };
        parts.push(format!("{label} ({})", counts.waiting));
    }
    if counts.error > 0 {
        parts.push(format!("{} ({})", lang.hud_error(), counts.error));
    }
    if counts.running > 0 {
        parts.push(format!("{} ({})", lang.hud_running(), counts.running));
    }
    if parts.is_empty() {
        parts.push(format!("{} ({})", lang.hud_completed(), counts.total));
    }
    hud_text(
        &parts.join(" · "),
        11.5,
        fg,
        rect(14., 6., 220., 24.),
        false,
    );
    hud_text("×", 18., dim, layout.close, true);
    for (row, task) in layout.rows.iter().zip(&snapshot.live_tasks) {
        let y = row.bounds.origin.y;
        let tool_color = match task.tool {
            "claude" => 0xd97663,
            "codex" => 0x399673,
            "antigravity" => 0x8d7ed6,
            "qoder" => 0x4b92b9,
            _ => 0x67849c,
        };
        let phase_color = match task.phase {
            TaskPhase::Error => red,
            TaskPhase::WaitingApproval | TaskPhase::WaitingInput => amber,
            TaskPhase::Running => blue,
            TaskPhase::Completed => dim,
        };
        if !row.buttons.is_empty() {
            pill(
                &c,
                row.bounds,
                9.,
                (0xf3aa36, if dark { 0.11 } else { 0.13 }),
            );
        }
        c.disc((18., y + 13.), 3.5, (tool_color, 1.), None);
        let right = if row.dismiss.is_some() { 232. } else { 254. };
        let stage = hud_phase(task.phase);
        let sw = text(stage, 10., phase_color, false, false)
            .size()
            .width
            .ceil()
            + 1.;
        hud_text(
            stage,
            10.,
            phase_color,
            rect(right - sw, y + 4., sw, 18.),
            false,
        );
        let tw = if task.subagents > 0 {
            right - sw - 76.
        } else {
            right - sw - 34.
        };
        hud_text(
            &task.tool_label,
            11.5,
            fg,
            rect(28., y + 4., tw, 18.),
            false,
        );
        if task.subagents > 0 {
            let badge = rect(right - sw - 45., y + 5., 38., 16.);
            pill(&c, badge, 8., (blue, 0.12));
            hud_text(&format!("+{}", task.subagents), 9.5, blue, badge, true);
        }
        let detail = match (task.title.as_str(), task.project.as_deref()) {
            ("", Some(project)) => project.into(),
            (title, Some(project)) if title == task.tool_label || title == project => {
                project.into()
            }
            (title, Some(project)) => format!("{title} · {project}"),
            (title, None) => title.to_owned(),
        };
        hud_text(
            &detail,
            10.5,
            dim,
            rect(28., y + 22., right - 28., 16.),
            false,
        );
        if let Some(r) = row.dismiss {
            hud_text("×", 15., dim, r, true);
        }
        if let Some(a) = &task.approval {
            let label = if a.high_risk {
                lang.high_risk()
            } else if row.ambiguous {
                lang.hud_ambiguous()
            } else if a.action_label.is_empty() {
                lang.hud_waiting()
            } else {
                &a.action_label
            };
            hud_text(
                label,
                10.5,
                if a.high_risk { red } else { amber },
                rect(14., y + 39., 240., 17.),
                false,
            );
        }
        for button in &row.buttons {
            let (fill, color) = match button.target {
                Some(HitRegion::Allow(_)) => ((0x287354, 1.), 0xffffff),
                Some(HitRegion::Deny(_)) => ((red, 0.13), red),
                None => ((dim, 0.12), if dark { 0xa49b8f } else { 0x847d73 }),
                _ => ((blue, 0.12), blue),
            };
            pill(&c, button.bounds, 7., fill);
            hud_text(button.label, 10.5, color, button.bounds, true);
        }
    }
    let footer_y = size.height - 30.;
    if layout.overflow > 0 {
        hud_text(
            &lang.hud_overflow(layout.overflow),
            10.,
            dim,
            rect(14., footer_y - 19., 240., 18.),
            false,
        );
    }
    c.fill_rect(rect(14., footer_y, 240., 1.), edge);
    let quota = snapshot.quota.as_ref().map_or_else(
        || snapshot.growth.stage.to_string(),
        |q| format!("{} {}", tool(q), percent(q, false)),
    );
    let footer = format!(
        "{} {} · {quota} · Lv.{}",
        lang.hud_today(),
        total(snapshot),
        snapshot.growth.level
    );
    hud_text(
        &footer,
        10.,
        dim,
        rect(14., footer_y + 3., 240., 23.),
        false,
    );
    CGContext::restore_g_state(c.0);
}

fn live_badge(s: &PetSnapshot) -> Option<(u32, u32, String)> {
    s.live_pose
        .map(|pose| match pose {
            LivePose::Waiting => (
                0xe0a43b,
                0x5c3b0a,
                if s.live_counts.waiting > 1 {
                    format!("?{}", s.live_counts.waiting)
                } else {
                    "?".into()
                },
            ),
            LivePose::Error => (0xe47a68, 0x6a2430, "!".into()),
        })
        .or_else(|| {
            let has_subagents = s
                .live_tasks
                .iter()
                .any(|task| task.phase.active() && task.subagents > 0);
            (s.live_counts.running > 0 && (s.live_counts.running >= 2 || has_subagents))
                .then(|| (0x416b8f, 0x1d3857, s.live_counts.running.to_string()))
        })
}

pub(super) struct Scene<'a> {
    pub snapshot: &'a PetSnapshot,
    pub reduced: bool,
    pub frame: Frame,
    pub activity_pose: Option<ActivityPose>,
    pub sparkle: bool,
    pub popover: Option<Popover<'a>>,
    pub dark: bool,
}

// The view and PNG review renderer both enter here with a top-down AppKit graphics context.
pub(super) fn draw(cg: &CGContext, size: CGSize, sprite: &mut Sprite, scene: Scene<'_>) {
    let c = Canvas(Some(cg));
    let s = scene.snapshot;
    let level = s.growth.level;
    CGContext::save_g_state(c.0);
    CGContext::clear_rect(c.0, rect(0., 0., size.width, size.height));
    CGContext::set_line_cap(c.0, CGLineCap::Round);
    CGContext::set_line_join(c.0, CGLineJoin::Round);
    let b = body(size, sprite.atlas, level);
    let w = b.size.width;
    let h = b.size.height;
    let u = w / 96.0;
    let pt = |(x, y)| (b.origin.x + w * x, b.origin.y + h * y);
    let (cx, cy) = pt((0.5, 0.56));
    let has_contact = !sprite.imported
        || sprite
            .heads
            .get(scene.frame.0)
            .and_then(|row| row.get(scene.frame.1))
            .is_some_and(Option::is_some);
    if s.decoration_level() == 5 && has_contact {
        let components = [
            0.965, 0.776, 0.282, 0.38, 0.965, 0.776, 0.282, 0.14, 0.965, 0.776, 0.282, 0.0,
        ];
        let stops = [0.0, 0.65, 1.0];
        let space = CGColorSpace::new_device_rgb();
        // SAFETY: RGB with alpha has four components for each of the three stops.
        let gradient = unsafe {
            CGGradient::with_color_components(
                space.as_deref(),
                components.as_ptr(),
                stops.as_ptr(),
                3,
            )
        };
        let center = CGPoint::new(cx, cy);
        CGContext::draw_radial_gradient(
            c.0,
            gradient.as_deref(),
            center,
            w * 0.12,
            center,
            w * 0.56,
            CGGradientDrawingOptions::DrawsBeforeStartLocation,
        );
    }
    c.fill((0x14100c, 0.16));
    let ry = (4.5 * u).max(2.5);
    CGContext::fill_ellipse_in_rect(
        c.0,
        rect(
            cx - w * 0.32,
            b.origin.y + h - 3. * u - ry,
            w * 0.64,
            ry * 2.,
        ),
    );
    let prop_pose = scene
        .activity_pose
        .and_then(|pose| pose.prop.map(|a| (a, pose.phase)));
    let mut sprite_box = b;
    if let Some((a, phase)) = prop_pose {
        if matches!(a, Activity::Sit | Activity::Lie) {
            prop(&c, b, a, sprite.atlas.neck_y, phase);
        }
        if a == Activity::Eat && phase % 2 == 1 {
            sprite_box.origin.y += 2. * u;
        }
    }
    if sprite.draw(cg, sprite_box, scene.frame) {
        sprite.draw_head(
            cg,
            sprite_box,
            scene.frame,
            s.decoration_level(),
            scene.reduced,
        );
    } else {
        c.disc((cx, cy), w * 0.28, (0xe5813f, 0.35), None);
    }

    if let Some((a, phase)) = prop_pose
        && !matches!(a, Activity::Sit | Activity::Lie)
    {
        prop(&c, b, a, sprite.atlas.neck_y, phase);
    }
    let spec = sprite.spec;
    let gutter = size.width * GUTTER_RATIO;
    let marker_u = gutter / 26.;
    let at = |(x, y), dx, dy| (x + dx * marker_u, y + dy * marker_u);
    let right = (size.width - gutter / 2., b.origin.y + h * spec.right_y);
    if prop_pose.is_some_and(|(a, _)| a == Activity::Sleep)
        || (s.state == State::Sleeping && s.activity.is_none())
    {
        for (letter, dx, dy, sz) in [("z", -3., 4., 10.), ("Z", 3., -6., 13.)] {
            let drift = prop_pose.map_or(0., |(_, p)| (p % 4) as f64);
            let (x, y) = at(right, dx + drift * 0.4, dy - drift);
            let label = text(letter, (sz * marker_u).round(), 0xf7f2e7, true, true);
            let size = label.size();
            label.drawAtPoint(CGPoint::new(x - size.width / 2., y - size.height / 2.));
        }
    } else if s.live_pose.is_none() && (s.badges.quota_warn || s.state == State::Exhausted) {
        let p = at(right, 2., 4.);
        c.begin(at(p, 0., -9.));
        c.bezier(at(p, 7., 0.), at(p, 7., 8.), at(p, 0., 8.));
        c.bezier(at(p, -7., 8.), at(p, -7., 0.), at(p, 0., -9.));
        c.finish(0x52b6f5, 0x194366, (1.5 * marker_u).max(1.2));
        c.disc(at(p, -2., 2.), 1.8 * marker_u, (0xe8f7ff, 1.), None);
    }
    let left = (gutter / 2., b.origin.y + h * spec.left_y);
    if s.badges.paused || s.state == State::Paused {
        c.disc(
            left,
            9.5 * marker_u,
            (0x2b2622, 1.),
            Some((0xf6f1e7, (1.5 * marker_u).max(1.2))),
        );
        for dx in [-3.6, 1.1] {
            c.fill_rect(
                rect(
                    left.0 + dx * marker_u,
                    left.1 - 4.2 * marker_u,
                    2.5 * marker_u,
                    8.4 * marker_u,
                ),
                0xf6f1e7,
            );
        }
    } else if s.badges.offline {
        c.disc(
            left,
            9.5 * marker_u,
            (0x3c2a14, 1.),
            Some((0xf3b04c, (1.6 * marker_u).max(1.2))),
        );
        c.stroke(0xf3b04c, (1.8 * marker_u).max(1.4));
        CGContext::stroke_ellipse_in_rect(
            c.0,
            rect(
                left.0 - 4. * marker_u,
                left.1 - 4. * marker_u,
                8. * marker_u,
                8. * marker_u,
            ),
        );
        c.begin(at(left, -5., 5.));
        c.line(at(left, 5., -5.));
        CGContext::stroke_path(c.0);
    }
    // High-priority live state stays in the status gutter and never replaces
    // the legacy hover capsule when there are no live tasks.
    if let Some((fill, edge, label)) = live_badge(s) {
        let font = (marker_u * 10.).max(9.);
        let diameter = (marker_u * 18.).max(15.);
        let w = diameter.max(text(&label, font, edge, false, false).size().width.ceil() + 8.);
        let x = (size.width - gutter * 0.52 - w / 2.).min(size.width - w - 1.);
        let y = b.origin.y + h * 0.14 - diameter / 2.;
        let bounds = rect(x, y, w, diameter);
        pill(&c, bounds, diameter / 2., (edge, 1.));
        pill(
            &c,
            rect(x + 1., y + 1., w - 2., diameter - 2.),
            diameter / 2. - 1.,
            (fill, 1.),
        );
        hud_text(
            &label,
            font,
            if s.live_pose.is_some() {
                0x391f10
            } else {
                0xffffff
            },
            bounds,
            true,
        );
    }
    let at = |(x, y), dx, dy| (x + dx * u, y + dy * u);
    if scene.sparkle {
        for (fx, fy, r) in [(0.25, 0.07, 5.5), (0.75, 0.07, 6.2), (0.5, 0.01, 4.8)] {
            let p = pt((fx, fy));
            c.begin(at(p, 0., -r));
            for (dx, dy) in [(r, 0.), (0., r), (-r, 0.), (0., -r)] {
                c.quad(p, at(p, dx, dy));
            }
            c.finish(0xffd95e, 0x8a5a08, u.max(0.8));
        }
    }
    if let Some(content) = scene.popover {
        popover(&c, size, s, content, scene.dark);
    }
    CGContext::restore_g_state(c.0);
}

#[cfg(any(test, debug_assertions))]
pub(super) fn fixture() -> PetSnapshot {
    use super::model::{Badges, Growth, Scope, Today};
    PetSnapshot {
        character: "lensy".into(),
        appearance_revision: 0,
        size: Size::Medium,
        click_through: false,
        bubbles: true,
        hover_card: true,
        growth_decorations: true,
        state: State::Idle,
        live_pose: None,
        live_tasks: Vec::new(),
        live_counts: Default::default(),
        activity: None,
        activity_line: None,
        one_shot: None,
        notice: None,
        badges: Badges::default(),
        today: Today {
            total_tokens: Some(1_234_567.0),
            scope: Scope::Local,
        },
        quota: Some(Quota {
            tool: "codex",
            label: crate::i18n::current().five_hours().into(),
            used_percent: 82.5,
            resets_at: None,
        }),
        growth: Growth {
            level: 3,
            stage: crate::i18n::current().partner(),
            current_streak: 8,
            active_days: 12,
            ..Growth::default()
        },
        generated_at: chrono::Utc::now(),
    }
}

#[cfg(debug_assertions)]
pub(super) fn review(dir: &std::path::Path) -> std::io::Result<()> {
    use objc2::{MainThreadMarker, rc::autoreleasepool};
    use objc2_app_kit::{NSApplication, NSBitmapImageFileType, NSGraphicsContext};
    use objc2_core_graphics::{
        CGBitmapContextCreate, CGBitmapContextCreateImage, CGImageAlphaInfo,
    };

    let mtm = MainThreadMarker::new().expect("review renderer runs on main");
    let _application = NSApplication::sharedApplication(mtm);
    std::fs::create_dir_all(dir)?;
    let save = |s: &PetSnapshot,
                name: &str,
                frame: Frame,
                sparkle: bool,
                content: Option<Popover<'_>>,
                dark| {
        autoreleasepool(|_| -> std::io::Result<()> {
            let (w, h) = s.size.dimensions();
            let space = CGColorSpace::new_device_rgb();
            // SAFETY: NULL requests Quartz-owned RGBA storage; dimensions
            // and pixel stride match the requested 8-bit RGBA bitmap.
            let cg = unsafe {
                CGBitmapContextCreate(
                    std::ptr::null_mut(),
                    (w * 2.) as usize,
                    (h * 2.) as usize,
                    8,
                    0,
                    space.as_deref(),
                    CGImageAlphaInfo::PremultipliedLast.0,
                )
            }
            .ok_or_else(|| std::io::Error::other("create review bitmap"))?;
            CGContext::translate_ctm(Some(&cg), 0., h * 2.);
            CGContext::scale_ctm(Some(&cg), 2., -2.);
            let graphics = NSGraphicsContext::graphicsContextWithCGContext_flipped(&cg, true);
            let old = NSGraphicsContext::currentContext();
            NSGraphicsContext::setCurrentContext(Some(&graphics));
            let mut sprite = Sprite::load(character(&s.character), s.decoration_level());
            if sprite.image.is_none() {
                return Err(std::io::Error::other("decode review character"));
            }
            draw(
                &cg,
                CGSize::new(w, h),
                &mut sprite,
                Scene {
                    snapshot: s,
                    reduced: true,
                    activity_pose: s
                        .activity
                        .map(|a| character(&s.character).atlas.activity_pose(a, 0, 0, false)),
                    frame,
                    sparkle,
                    popover: content,
                    dark,
                },
            );
            NSGraphicsContext::setCurrentContext(old.as_deref());
            let image = CGBitmapContextCreateImage(Some(&cg))
                .ok_or_else(|| std::io::Error::other("create review image"))?;
            let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &image);
            // SAFETY: encoding options are empty, so no untyped values.
            let png = unsafe {
                rep.representationUsingType_properties(
                    NSBitmapImageFileType::PNG,
                    &NSDictionary::new(),
                )
            }
            .ok_or_else(|| std::io::Error::other("encode review PNG"))?;
            std::fs::write(dir.join(format!("{name}.png")), png.to_vec())
        })
    };
    let mut s = fixture();
    s.growth.level = 1;
    for (name, state, col) in [
        ("attention", State::Attention, 2),
        ("exhausted", State::Exhausted, 2),
        ("paused", State::Paused, 0),
        ("celebrating", State::Celebrating, 3),
        ("thinking", State::Thinking, 3),
        ("working", State::Working, 2),
        ("sleeping", State::Sleeping, 0),
        ("idle", State::Idle, 0),
    ] {
        s.state = state;
        s.badges.offline = state == State::Attention;
        let row = motion(state, character(&s.character).atlas).row;
        save(
            &s,
            name,
            Frame(row, col),
            state == State::Celebrating,
            None,
            false,
        )?;
    }
    s.state = State::Idle;
    for level in 1..=5 {
        s.growth.level = level;
        save(
            &s,
            &format!("level-{level}"),
            Frame(0, 0),
            false,
            None,
            false,
        )?;
    }
    for c in catalog() {
        s.character = c.id.into();
        s.growth.level = 1;
        save(
            &s,
            &format!("character-{}", c.id),
            Frame(0, 0),
            false,
            None,
            false,
        )?;
    }
    for c in catalog() {
        s.character = c.id.into();
        for level in 2..=5 {
            s.growth.level = level;
            s.activity = None;
            for state in [
                State::Idle,
                State::Sleeping,
                State::Working,
                State::Thinking,
                State::Celebrating,
                State::Attention,
                State::Paused,
                State::Exhausted,
            ] {
                s.state = state;
                save(
                    &s,
                    &format!("state-{}-{level}-{state:?}", c.id).to_lowercase(),
                    Frame(motion(state, c.atlas).row, 0),
                    false,
                    None,
                    false,
                )?;
            }
            s.state = State::Idle;
            s.growth_decorations = false;
            save(
                &s,
                &format!("off-{}-{level}", c.id),
                Frame(0, 0),
                false,
                None,
                false,
            )?;
            s.growth_decorations = true;
            for a in [
                Activity::Work,
                Activity::Focus,
                Activity::Sit,
                Activity::Lie,
                Activity::Sleep,
                Activity::Eat,
                Activity::Drink,
                Activity::Stretch,
                Activity::Yawn,
            ] {
                s.activity = Some(a);
                let pose = c.atlas.activity_pose(a, 0, 0, false);
                save(
                    &s,
                    &format!("activity-{}-{level}-{a:?}", c.id).to_lowercase(),
                    pose.frame,
                    false,
                    None,
                    false,
                )?;
            }
        }
    }
    s = fixture();
    save(&s, "hover", Frame(9, 0), false, Some(Popover::Hover), false)?;
    save(
        &s,
        "hover-dark",
        Frame(9, 0),
        false,
        Some(Popover::Hover),
        true,
    )?;
    let tap = tap_sentence(&s, 0);
    save(
        &s,
        "tap",
        Frame(3, 2),
        false,
        Some(Popover::Bubble(&tap)),
        false,
    )?;
    s.size = Size::Small;
    save(
        &s,
        "tap-small",
        Frame(3, 2),
        false,
        Some(Popover::Bubble(&tap_sentence(&s, 2))),
        false,
    )?;

    // A compact pair of HUD samples is kept beside the regular pet review
    // renders so the native card can be checked without opening WebKit.
    use super::tasks::{Channel, PublicApproval, PublicLiveTask, TaskPhase};
    s.size = Size::Medium;
    s.live_counts = super::tasks::LiveCounts {
        waiting: 2,
        running: 1,
        total: 3,
        error: 0,
    };
    s.live_tasks = vec![
        PublicLiveTask {
            id: "review-task".into(),
            channel: Channel::Hook,
            tool: "codex",
            tool_label: "Codex".into(),
            title: "Review changes".into(),
            project: Some("TokenLens".into()),
            subagents: 1,
            phase: TaskPhase::WaitingApproval,
            elapsed_secs: 12,
            approval: Some(PublicApproval {
                request_id: "review-request".into(),
                action_label: "Apply the reviewed patch".into(),
                can_inline_allow: true,
                can_inline_deny: true,
                high_risk: false,
                armed: true,
            }),
        },
        PublicLiveTask {
            id: "review-high-risk".into(),
            channel: Channel::Hook,
            tool: "qoder",
            tool_label: "Qoder".into(),
            title: "Check permissions".into(),
            project: Some("TokenLens".into()),
            subagents: 0,
            phase: TaskPhase::WaitingApproval,
            elapsed_secs: 8,
            approval: Some(PublicApproval {
                request_id: "review-terminal".into(),
                action_label: crate::i18n::current().high_risk().into(),
                can_inline_allow: false,
                can_inline_deny: false,
                high_risk: true,
                armed: false,
            }),
        },
        PublicLiveTask {
            id: "review-running".into(),
            channel: Channel::T3,
            tool: "claude",
            tool_label: "Claude Code".into(),
            title: "Background analysis".into(),
            project: Some("TokenLens".into()),
            subagents: 2,
            phase: TaskPhase::Running,
            elapsed_secs: 48,
            approval: None,
        },
    ];
    s.live_pose = Some(LivePose::Waiting);
    let save_hud = |name: &str, dark: bool| -> std::io::Result<()> {
        autoreleasepool(|_| {
            let layout = hud_layout(&s, true);
            let image = hud_bitmap(&s, &layout, dark, layout.backing_scale(2.))
                .ok_or_else(|| std::io::Error::other("create hud image"))?;
            let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &image);
            let png = unsafe {
                rep.representationUsingType_properties(
                    NSBitmapImageFileType::PNG,
                    &NSDictionary::new(),
                )
            }
            .ok_or_else(|| std::io::Error::other("encode hud PNG"))?;
            std::fs::write(dir.join(format!("{name}.png")), png.to_vec())
        })
    };
    save_hud("hud-card", false)?;
    save_hud("hud-card-dark", true)?;
    Ok(())
}

#[cfg(test)]
#[path = "../../build_pet_catalog.rs"]
mod build_pet_catalog;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imported_blinks_use_the_midpoint_of_each_populated_row() {
        let mut counts = [1; MAX_FRAME_ROWS];
        counts[0] = 6;
        counts[11] = 4;
        let mut atlas = Atlas {
            frame_counts: Some(counts),
            ..character("lensy").atlas
        };
        assert_eq!(atlas.blink_pose(0), Some(Frame(0, 3)));
        assert_eq!(atlas.blink_pose(11), Some(Frame(11, 2)));
        counts[0] = 1;
        atlas.frame_counts = Some(counts);
        assert_eq!(atlas.blink_pose(0), None);
    }

    #[test]
    fn embedded_crown_loads_at_level_five_with_the_original_frame_grid() {
        for spec in catalog() {
            let base = Sprite::load(spec, 4);
            let level_five = Sprite::load(spec, 5);
            assert!(base.image.is_some(), "{}", spec.id);
            assert!(!base.crowned);
            assert_eq!(
                level_five.crowned,
                spec.crown_sheet.is_some(),
                "{}",
                spec.id
            );
            assert_eq!(level_five.atlas.rows, base.atlas.rows, "{}", spec.id);
            assert_eq!(level_five.atlas.width, base.atlas.width, "{}", spec.id);
            assert_eq!(level_five.atlas.height, base.atlas.height, "{}", spec.id);
        }
        assert!(Sprite::load(character("lensy"), 5).crowned);
    }

    #[test]
    fn sprite_cells_leave_room_for_growth_and_status_in_all_sizes() {
        for character in catalog() {
            for size in [Size::Small, Size::Medium, Size::Large] {
                let (width, height) = size.dimensions();
                let gutter = width * GUTTER_RATIO;
                let badge_edge = gutter * (0.5 + 0.39) + 1.1 / 2.;
                for level in 1..=5 {
                    let cell = body(CGSize::new(width, height), character.atlas, level);
                    assert!(cell.origin.x > badge_edge, "{} {size:?}", character.id);
                    assert!(cell.origin.x + cell.size.width < width - badge_edge);
                    assert!(cell.origin.y >= 0. && cell.origin.y + cell.size.height < height);
                }
            }
        }
    }

    #[test]
    fn rows_rates_and_bursts_match_the_atlas_contract() {
        let atlas = character("lensy").atlas;
        for (state, row, fps, millis) in [
            (State::Idle, 0, 0, 0),
            (State::Sleeping, 11, 0, 0),
            (State::Paused, 0, 0, 0),
            (State::Working, 7, 8, 3000),
            (State::Thinking, 8, 8, 3200),
            (State::Celebrating, 4, 10, 2200),
            (State::Attention, 6, 8, 2400),
            (State::Exhausted, 5, 8, 2000),
        ] {
            assert_eq!(motion(state, atlas), Motion { row, fps, millis });
        }
        let v1 = Atlas {
            rows: 9,
            v2: false,
            sleep: false,
            tap_clips: &[],
            ..atlas
        };
        assert_eq!(motion(State::Sleeping, v1).row, 0);
        assert_eq!(v1.gaze(0., -10.), None);
        let fallback = TapMotion::for_tap(2, v1);
        assert_eq!(
            fallback.frame_at(Duration::ZERO, v1),
            Some((Frame(8, 0), Duration::from_millis(125)))
        );
        assert_eq!(fallback.frame_at(Duration::from_secs(1), v1), None);
    }

    #[test]
    fn authored_taps_and_idle_play_share_the_nine_sequences() {
        for c in catalog()
            .iter()
            .filter(|c| matches!(c.id, "lensy" | "deepseek-whale" | "gugu-gaga"))
        {
            let a = c.atlas;
            assert_eq!(a.tap_clips.len(), 9);
            for (index, row) in [3, 20, 4, 21, 22, 23, 24, 25, 26, 3]
                .into_iter()
                .enumerate()
            {
                let tap = TapMotion::for_tap(index, a);
                let (clip, _) = a.action(Activity::Play, index);
                assert_eq!(clip.clip.row, row);
                let tick = (1000 + clip.clip.fps / 2) / clip.clip.fps;
                for col in 0..clip.clip.frames {
                    assert_eq!(
                        tap.frame_at(Duration::from_millis(tick * col as u64), a)
                            .unwrap()
                            .0,
                        Frame(row, col)
                    );
                }
                assert!(
                    tap.frame_at(Duration::from_millis(tick * clip.clip.frames as u64), a)
                        .is_none()
                );
            }
        }
    }

    #[test]
    fn clawd_plays_each_official_clip_across_rows_then_settles() {
        // Official artwork is removable as a group.
        let Some(spec) = catalog().iter().find(|character| character.id == "clawd") else {
            return;
        };
        let atlas = spec.atlas;
        assert_eq!(atlas.tap_clips.len(), 9);
        let mut index = 0;
        for expected in [12, 15, 20, 23, 28, 32, 37, 43, 46, 12] {
            let motion = TapMotion::for_tap(index, atlas);
            let TapMotion::Clip(clip) = motion else {
                panic!("missing official tap clip")
            };
            let period = Duration::from_millis(83);
            assert_eq!(
                motion.frame_at(Duration::ZERO, atlas),
                Some((Frame(expected, 0), period))
            );
            assert_eq!(
                motion.frame_at(period * 8, atlas),
                Some((Frame(expected + 1, 0), period * 9))
            );
            assert!(
                motion
                    .frame_at(period * clip.frames as u32, atlas)
                    .is_none()
            );
            index = atlas.next_tap_index(index);
        }
    }

    #[test]
    fn cell_rects_and_gaze_direction_match_the_generator() {
        let a = character("lensy").atlas;
        let (w, h) = (a.width as f64, a.height as f64);
        assert_eq!(a.frame_rect(Frame(11, 7)), rect(7. * w, 11. * h, w, h));
        assert_eq!(
            a.frame_rect(Frame(a.rows + 1, 8)),
            rect(0., (a.rows - 1) as f64 * h, w, h)
        );
        assert_eq!(a.gaze(0., -5.), Some(Frame(9, 0)));
        assert_eq!(a.gaze(5., 0.), Some(Frame(9, 4)));
        assert_eq!(a.gaze(0., 5.), Some(Frame(10, 0)));
        assert_eq!(a.gaze(-5., 0.), Some(Frame(10, 4)));
        assert_eq!(a.gaze(1., 1.), None);
    }

    #[test]
    fn sentences_match_the_webview_for_unknown_totals_streaks_and_quota() {
        let mut s = fixture();
        assert_eq!(tap_sentence(&s, 0), "今日 1.23M（含缓存）");
        assert_eq!(tap_sentence(&s, 1), "Lv.3 · 已连续 8 天");
        assert_eq!(tap_sentence(&s, 2), "Codex 5 小时 已用 83%");
        assert_eq!(
            hover_card_lines(&s),
            ["今日 1.23M · 连续 8 天", "Lv.3 · Codex 83%"]
        );
        s.quota.as_mut().unwrap().used_percent = 100.0;
        assert_eq!(tap_sentence(&s, 2), "Codex 5 小时 已用完");
        s.today.total_tokens = None;
        s.quota = None;
        s.growth.current_streak = 0;
        assert_eq!(tap_sentence(&s, 0), "今天还没开工，随时待命");
        assert_eq!(tap_sentence(&s, 1), "Lv.3 默契 · 搭档");
        assert_eq!(tap_sentence(&s, 2), "累计活跃 12 天");
        assert_eq!(
            hover_card_lines(&s),
            ["今日 — · 连续 0 天", "Lv.3 · 默契 · 搭档"]
        );
        assert_eq!(
            one_shot_sentence(OneShot::LevelUp, &s),
            "升级啦！Lv.3 默契 · 搭档"
        );
        assert_eq!(
            one_shot_sentence(OneShot::FirstToday, &s),
            "早安，今天开工啦"
        );
        assert_eq!(
            one_shot_sentence(OneShot::Record, &s),
            "今日总量刷新个人纪录！"
        );
    }

    #[test]
    fn frame_counts_cover_activity_rows_beyond_the_codex_twelve() {
        use super::build_pet_catalog::generate;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let out = tempfile::tempdir().unwrap();
        let pet = root.join("own/lensy");
        std::fs::create_dir_all(&pet).unwrap();
        std::fs::write(pet.join("spritesheet.png"), character("lensy").sheet).unwrap();
        let manifest = |rows: usize| {
            let counts = vec!["6"; rows].join(",");
            format!(
                r#"{{"id":"lensy","spritesheetPath":"spritesheet.png","spriteVersionNumber":2,"rows":{rows},"tokenlens":{{"sleepRow":11,"frameCounts":[{counts}]}}}}"#
            )
        };
        std::fs::write(pet.join("pet.json"), manifest(20)).unwrap();
        let (generated, _) = generate(&root, out.path()).unwrap();
        let padded = [6_u8; 20]
            .iter()
            .chain([1_u8; 12].iter())
            .copied()
            .collect::<Vec<_>>();
        assert!(generated.contains(&format!("frame_counts: Some({padded:?})")));
        assert_eq!(padded.len(), MAX_FRAME_ROWS);
        std::fs::write(pet.join("pet.json"), manifest(MAX_FRAME_ROWS + 1)).unwrap();
        assert!(generate(&root, out.path()).is_err());
    }

    #[test]
    fn counted_activity_manifest_loads_valid_entries_and_skips_invalid_ones() {
        let keys = [
            "sleep", "work", "focus", "sit", "lie", "eat", "drink", "stretch", "yawn",
        ];
        let art: serde_json::Map<_, _> = keys
            .iter()
            .enumerate()
            .map(|(i, k)| {
                (
                    k.to_string(),
                    serde_json::json!({"row":11+i,"frames":6,"fps":3,"loop":"breathe"}),
                )
            })
            .collect();
        let counts = vec![6; 20];
        let mut extras = serde_json::json!({"sleepRow":11,"frameCounts":counts,"activities":art});
        assert_eq!(
            super::build_pet_catalog::activity_specs(&extras, 8, 20)
                .matches("Activity::")
                .count(),
            9
        );
        extras["activities"]["work"]["frames"] = 7.into();
        extras["activities"]["lie"]["row"] = 20.into();
        extras["activities"]["sit"]["clip"] = "absent".into();
        extras["activities"]["sleep"] = serde_json::Value::Null;
        let generated = super::build_pet_catalog::activity_specs(&extras, 8, 20);
        assert_eq!(generated.matches("Activity::").count(), 5);
        assert!(generated.contains("Activity::Stretch"));
    }

    #[test]
    fn authored_wrapped_clip_uses_the_last_cell_then_rests() {
        let Some(c) = catalog().iter().find(|c| c.id == "clawd") else {
            return;
        };
        for level in [1, 5] {
            let art = Sprite::load(c, level).atlas;
            for (key, _) in art.activities {
                assert!(art.activity_pose(*key, 0, 0, true).prop.is_none());
            }
            assert_eq!(art.activities.len(), 9);
            let pose = art.activity_pose(Activity::Sit, 10_000 + 22 * 167, 0, true);
            assert_eq!(pose.frame, Frame(50, 3));
            assert_eq!(
                art.activity_pose(Activity::Sit, 10_000 + 23 * 167, 0, true)
                    .next_ms,
                Some(10_000)
            );
            assert_eq!(
                art.activity_pose(Activity::Yawn, 50_000, 0, true).frame,
                Frame(58, 5)
            );
        }
    }

    #[test]
    fn fallback_and_build_time_catalog_without_official() {
        use super::build_pet_catalog::generate;
        assert_eq!(character("not-installed").id, "lensy");
        let dir = tempfile::tempdir().unwrap();
        // macOS reaches the temp folder through /var -> /private/var; the real
        // build passes a relative path inside the project, so use the real one.
        let root = dir.path().canonicalize().unwrap();
        let out = tempfile::tempdir().unwrap();
        let own = root.join("own/lensy");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(
            own.join("pet.json"),
            include_bytes!("../../../src/assets/pets/own/lensy/pet.json"),
        )
        .unwrap();
        std::fs::write(own.join("spritesheet.png"), character("lensy").sheet).unwrap();
        let (generated, watch) = generate(&root, out.path()).unwrap();
        assert_eq!(generated.matches("CharacterSpec {").count(), 1);
        assert!(generated.contains("id: \"lensy\""));
        let atlas = character("lensy").atlas;
        assert!(generated.contains(&format!("width: {}, height: {}", atlas.width, atlas.height)));
        assert!(!generated.contains("clawd"));
        assert!(watch.iter().any(|p| p.ends_with("own/lensy/pet.json")));
        // The compiler embeds a copy in OUT_DIR, never the asset path itself.
        let copy = out.path().join("pet-lensy.png");
        assert_eq!(std::fs::read(&copy).unwrap(), character("lensy").sheet);
        assert!(generated.contains(&format!("{:?}", copy)));
        assert!(!generated.contains(&format!("{}", own.display())));

        // A symbolic link must never pull a file from outside into the binary.
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), b"x").unwrap();
        let linked = root.join("own/linked");
        std::fs::create_dir_all(&linked).unwrap();
        std::fs::write(
            linked.join("pet.json"),
            br#"{"id":"linked","spritesheetPath":"spritesheet.png"}"#,
        )
        .unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("secret"),
            linked.join("spritesheet.png"),
        )
        .unwrap();
        assert!(generate(&root, out.path()).is_err());
        std::fs::remove_dir_all(&linked).unwrap();

        // Nor may the asset root itself be a link to somewhere else.
        let alias = tempfile::tempdir().unwrap();
        let root_link = alias.path().canonicalize().unwrap().join("pets");
        std::os::unix::fs::symlink(&root, &root_link).unwrap();
        assert!(generate(&root_link, out.path()).is_err());

        // Ids follow exactly the runtime slug rule, and must be unique.
        for id in [
            "lensy", "a-b", "a1", "-", "a-", "-a", "foo--bar", "A", "a_b", "",
        ] {
            assert_eq!(
                super::build_pet_catalog::slug(id),
                crate::pet::model::slug(id),
                "{id:?}"
            );
        }
        let bad = root.join("own/bad");
        std::fs::create_dir_all(&bad).unwrap();
        std::fs::write(bad.join("pet.json"), br#"{"id":"foo--bar"}"#).unwrap();
        assert!(generate(&root, out.path()).is_err());
        std::fs::write(bad.join("pet.json"), br#"{"id":"lensy"}"#).unwrap();
        std::fs::write(bad.join("spritesheet.webp"), b"x").unwrap();
        assert!(generate(&root, out.path()).is_err());
        std::fs::remove_dir_all(&bad).unwrap();

        // `own/lensy` itself is required, not merely some pet called lensy.
        std::fs::rename(&own, root.join("own/renamed")).unwrap();
        assert!(generate(&root, out.path()).is_err());
    }

    #[test]
    fn urgent_badges_override_counts_and_single_running_tasks_stay_quiet() {
        let mut s = fixture();
        assert_eq!(live_badge(&s), None);
        s.live_counts.running = 1;
        let mut t = super::super::card::tests::approval("t");
        t.phase = TaskPhase::Running;
        t.approval = None;
        s.live_tasks.push(t);
        assert_eq!(live_badge(&s), None);
        s.live_tasks[0].subagents = 2;
        assert_eq!(live_badge(&s).unwrap().2, "1");
        s.live_counts.running = 2;
        assert_eq!(live_badge(&s).unwrap().2, "2");
        s.live_pose = Some(LivePose::Error);
        assert_eq!(live_badge(&s).unwrap().2, "!");
        s.live_pose = Some(LivePose::Waiting);
        s.live_counts.waiting = 2;
        assert_eq!(live_badge(&s).unwrap().2, "?2");
    }

    #[test]
    fn tallest_hud_limits_bitmap_and_keeps_coordinates_in_the_work_area() {
        let mut s = fixture();
        s.live_tasks = vec![super::super::card::tests::approval("t"); 8];
        let layout = hud_layout(&s, false);
        let scale = layout.backing_scale(2.);
        let size = layout.size;
        assert_eq!(layout.backing_scale(1.), 1.);
        assert!(scale > 1. && scale < 2.);
        assert!((size.width * scale).round() * (size.height * scale).round() * 4. < 910_000.);
        let visible = rect(-820., 94., 210., 300.);
        assert_eq!(
            hud_frame(rect(-780., 130., 130., 160.), visible, size),
            visible
        );
    }

    #[test]
    fn hud_layout_disables_unarmed_allow_and_only_jumps_for_high_risk() {
        use super::super::tasks::{Channel, PublicApproval, PublicLiveTask, TaskPhase};
        let mut s = fixture();
        s.live_tasks = vec![
            PublicLiveTask {
                id: "a".into(),
                channel: Channel::Hook,
                tool: "codex",
                tool_label: "Codex".into(),
                title: "Review".into(),
                project: Some("Project".into()),
                subagents: 0,
                phase: TaskPhase::WaitingApproval,
                elapsed_secs: 0,
                approval: Some(PublicApproval {
                    request_id: "r".into(),
                    action_label: "Review".into(),
                    can_inline_allow: true,
                    can_inline_deny: true,
                    high_risk: false,
                    armed: false,
                }),
            },
            PublicLiveTask {
                id: "b".into(),
                channel: Channel::Hook,
                tool: "claude",
                tool_label: "Claude Code".into(),
                title: "Risk".into(),
                project: None,
                subagents: 0,
                phase: TaskPhase::WaitingApproval,
                elapsed_secs: 0,
                approval: Some(PublicApproval {
                    request_id: "r2".into(),
                    action_label: "Risk".into(),
                    can_inline_allow: false,
                    can_inline_deny: false,
                    high_risk: true,
                    armed: false,
                }),
            },
        ];
        let at = |x, y| CGPoint::new(x, y);
        let layout = hud_layout(&s, true);
        assert_eq!(layout.hit(at(40., 104.)), None);
        assert_eq!(layout.hit(at(40., 83.)), None); // label is not a button
        assert_eq!(layout.hit(at(100., 105.)), Some(HitRegion::Deny(0)));
        assert_eq!(layout.hit(at(183., 105.)), Some(HitRegion::Terminal(0)));
        assert_eq!(layout.hit(at(40., 205.)), Some(HitRegion::Terminal(1)));
        assert_eq!(layout.hit(at(185., 205.)), Some(HitRegion::Terminal(1)));
        assert_eq!(layout.rows[1].buttons.len(), 1);
        s.live_tasks[0].approval.as_mut().unwrap().armed = true;
        assert_eq!(hud_layout(&s, false).hit(at(40., 104.)), None);
        assert_eq!(
            hud_layout(&s, true).hit(at(40., 104.)),
            Some(HitRegion::Allow(0))
        );
        let mut duplicate = s.live_tasks[0].clone();
        duplicate.id = "other".into();
        s.live_tasks.push(duplicate);
        assert_eq!(
            hud_layout(&s, true).hit(at(40., 104.)),
            Some(HitRegion::Terminal(0))
        );
        s.live_tasks.pop();
        s.live_counts.waiting = 9;
        assert_eq!(
            hud_layout(&s, true).hit(at(40., 104.)),
            Some(HitRegion::Terminal(0))
        );
        s.live_counts.waiting = 2;
        s.live_tasks[0].approval.as_mut().unwrap().can_inline_allow = false;
        let downgraded = hud_layout(&s, true);
        assert!(downgraded.rows[0].ambiguous);
        assert_eq!(downgraded.hit(at(40., 104.)), Some(HitRegion::Terminal(0)));
        assert_eq!(downgraded.hit(at(200., 104.)), Some(HitRegion::Deny(0)));
        s.live_tasks[0].approval.as_mut().unwrap().can_inline_allow = true;
        let risk = s.live_tasks[1].approval.as_mut().unwrap();
        risk.can_inline_allow = true;
        risk.can_inline_deny = true;
        risk.armed = true;
        let layout = hud_layout(&s, true);
        let buttons = &layout.rows[1].buttons;
        assert_eq!(buttons.len(), 1);
        assert_eq!(buttons[0].label, crate::i18n::current().hud_check());
        assert_eq!(buttons[0].target, Some(HitRegion::Terminal(1)));
        let mut terminal = s.live_tasks[1].clone();
        terminal.approval = None;
        terminal.phase = TaskPhase::Error;
        s.live_tasks.extend(vec![terminal; 5]);
        s.live_counts.total = 13;
        let layout = hud_layout(&s, true);
        assert_eq!(layout.overflow, 9);
        assert_eq!(layout.rows.len(), 4);
        assert_eq!(layout.hit(at(245., 240.)), Some(HitRegion::Dismiss(2)));
        assert_eq!(layout.hit(at(20., 240.)), Some(HitRegion::Task(2)));
    }

    #[test]
    fn hud_frame_flips_below_and_clamps_to_visible_quadrant() {
        let visible = rect(0., 0., 800., 600.);
        let size = CGSize::new(268., 250.);
        let (top, top_place) = hud_frame_placement(rect(300., 550., 80., 40.), visible, size);
        assert!(!top_place.above);
        assert!(top.max().y <= visible.max().y && top.origin.y >= visible.origin.y);
        assert!(top.origin.x >= visible.origin.x && top.max().x <= visible.max().x);
        let (low, low_place) = hud_frame_placement(rect(300., 50., 80., 40.), visible, size);
        assert!(low_place.above);
        assert!(low.origin.y >= 96.);
        let left = hud_frame(rect(-100., 200., 80., 40.), visible, size);
        assert!(left.origin.x >= visible.origin.x && left.max().x <= visible.max().x);
        let mut s = fixture();
        s.live_tasks = vec![super::super::card::tests::approval("t"); 5];
        s.live_counts.total = 5;
        assert_eq!(hud_size(&s), hud_layout(&s, false).size);
    }
}
