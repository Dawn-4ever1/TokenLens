//! Small, dependency-free notification chimes for the desktop pet.
//!
//! The samples are generated once in memory.  This keeps the application
//! self-contained and avoids shipping another audio asset or an audio crate.
#[cfg(any(target_os = "macos", windows, test))]
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use super::tasks::TaskPhase;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Chime {
    Urgent,
    Done,
}

#[cfg(any(target_os = "macos", windows, test))]
fn sample(chime: Chime) -> &'static [u8] {
    static URGENT: OnceLock<Vec<u8>> = OnceLock::new();
    static DONE: OnceLock<Vec<u8>> = OnceLock::new();
    match chime {
        Chime::Urgent => URGENT.get_or_init(|| wav(&[(587.0, 0.13), (784.0, 0.15)])),
        Chime::Done => DONE.get_or_init(|| wav(&[(659.0, 0.27)])),
    }
}

#[cfg(any(target_os = "macos", windows, test))]
fn wav(notes: &[(f32, f32)]) -> Vec<u8> {
    const RATE: u32 = 22_050;
    let seconds: f32 = notes.iter().map(|(_, seconds)| *seconds).sum();
    let frames = (seconds * RATE as f32).ceil() as usize;
    let mut pcm = Vec::with_capacity(frames * 2);
    for (frequency, duration) in notes {
        let count = (*duration * RATE as f32).ceil() as usize;
        for i in 0..count {
            let t = i as f32 / RATE as f32;
            let progress = i as f32 / count.max(1) as f32;
            // A short attack and a soft exponential release prevent clicks.
            let attack = (progress / 0.08).min(1.0);
            let release = (1.0 - progress).powf(1.65);
            let envelope = attack * release;
            let tone = (std::f32::consts::TAU * *frequency * t).sin();
            let second = if *frequency > 700.0 {
                (std::f32::consts::TAU * (*frequency * 0.5) * t).sin() * 0.08
            } else {
                0.0
            };
            let value = ((tone + second) * envelope * 0.24 * i16::MAX as f32) as i16;
            pcm.extend_from_slice(&value.to_le_bytes());
        }
    }
    let data_len = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&RATE.to_le_bytes());
    out.extend_from_slice(&(RATE * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(&pcm);
    out
}

fn automatic(last: &mut Option<Instant>, now: Instant, phase: TaskPhase) -> Option<Chime> {
    let chime = match phase {
        TaskPhase::WaitingApproval | TaskPhase::WaitingInput | TaskPhase::Error => Chime::Urgent,
        TaskPhase::Completed => Chime::Done,
        TaskPhase::Running => return None,
    };
    if last.is_some_and(|t| now.saturating_duration_since(t) < Duration::from_secs(8)) {
        return None;
    }
    *last = Some(now);
    Some(chime)
}

/// Called on the UI thread after checking the pet lifetime, settings and lock.
pub(super) fn handle_event(phase: TaskPhase) {
    static LAST: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);
    let Some(chime) = automatic(&mut super::lock(&LAST), Instant::now(), phase) else {
        return;
    };
    #[cfg(windows)]
    drop(tauri::async_runtime::spawn_blocking(move || {
        if !super::notify::system_suspended() {
            play(chime);
        }
    }));
    #[cfg(not(windows))]
    play(chime);
}

/// Explicit previews bypass both the preference and the automatic clock.
pub(super) async fn test(app: &tauri::AppHandle, kind: &str) -> bool {
    let chime = match kind {
        "urgent" => Chime::Urgent,
        "done" => Chime::Done,
        _ => return false,
    };
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(play(chime));
        })
        .is_ok()
            && rx.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        tauri::async_runtime::spawn_blocking(move || play(chime))
            .await
            .unwrap_or(false)
    }
}

#[cfg(target_os = "macos")]
fn play(chime: Chime) -> bool {
    use objc2::{
        AnyThread, MainThreadMarker,
        rc::{Retained, autoreleasepool},
    };
    use objc2_app_kit::NSSound;
    use objc2_foundation::NSData;
    thread_local! {
        static PLAYING: std::cell::RefCell<Option<Retained<NSSound>>> = const { std::cell::RefCell::new(None) };
    }
    if MainThreadMarker::new().is_none() {
        return false;
    }
    autoreleasepool(|_| {
        let data = NSData::with_bytes(sample(chime));
        let Some(sound) = NSSound::initWithData(NSSound::alloc(), &data) else {
            return false;
        };
        PLAYING.with_borrow_mut(|current| {
            if let Some(old) = current.take() {
                old.stop();
            }
            let started = sound.play();
            if started {
                *current = Some(sound);
            }
            started
        })
    })
}

#[cfg(windows)]
fn play(chime: Chime) -> bool {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
    // SAFETY: SND_MEMORY consumes a WAV, not a wide string. OnceLock keeps
    // this slice alive for the entire asynchronous playback.
    unsafe {
        PlaySoundW(
            sample(chime).as_ptr().cast(),
            std::ptr::null_mut(),
            SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
        ) != 0
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn play(_: Chime) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chimes_are_bounded_pcm_and_share_the_automatic_throttle() {
        let urgent = sample(Chime::Urgent);
        let done = sample(Chime::Done);
        assert!(urgent.len() + done.len() < 25_000);
        for bytes in [urgent, done] {
            assert_eq!(&bytes[..4], b"RIFF");
            assert_eq!(&bytes[8..16], b"WAVEfmt ");
            assert_eq!(&bytes[34..36], &16u16.to_le_bytes());
            assert_eq!(
                u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize,
                bytes.len() - 44
            );
            assert!((bytes.len() - 44) as f64 / 44100. < 0.35);
        }
        let now = Instant::now();
        let mut last = None;
        assert_eq!(automatic(&mut last, now, TaskPhase::Running), None);
        assert_eq!(
            automatic(&mut last, now, TaskPhase::WaitingInput),
            Some(Chime::Urgent)
        );
        assert_eq!(
            automatic(
                &mut last,
                now + Duration::from_millis(7999),
                TaskPhase::Completed
            ),
            None
        );
        assert_eq!(
            automatic(
                &mut last,
                now + Duration::from_secs(8),
                TaskPhase::Completed
            ),
            Some(Chime::Done)
        );
    }
}
