//! Speech to text on this PC, with Telegram's TinyASR compiled in. Sound goes in, words come out, nothing is kept.

use crate::microphone::loudness;
use tinyasr::{Files, Models, Options, Session, Transcription};

/// Samples a second, one channel.
pub const RATE: usize = 16_000;

static MODEL: &[u8] = include_bytes!("../tinyasr/models/en-ru-uk.tzf");
/// Finds speech in the sound.
static SPEECH: &[u8] = include_bytes!("../tinyasr/models/silero_vad.onnx");

/// How much an expected phrase counts. With more, "stop" is heard as "show".
const EXPECT: f32 = 1.3;
/// How many readings are compared. With TinyASR's usual 4, "volume forty" is heard as nothing.
const READINGS: usize = 8;

pub struct Listener(Models);

impl Listener {
    /// The command model (`gemma.c`) is built for these. Without them it would crash.
    pub fn is_supported() -> bool {
        is_x86_feature_detected!("avx2")
            && is_x86_feature_detected!("fma")
            && is_x86_feature_detected!("f16c")
            && is_x86_feature_detected!("bmi2")
    }

    /// Takes about 0.2 s, and about 90 MB until it is dropped.
    pub fn load() -> Result<Self, String> {
        let mut models = Models::load(Files { asr: MODEL, vad: SPEECH })?;
        models.set_threads(threads());
        Ok(Self(models))
    }

    /// Hears while someone speaks.
    pub fn live(&self) -> Result<Session<'_>, String> {
        Session::new(&self.0, "en", Options::default())
    }

    /// `phrases` are commands and names to expect. TinyASR takes the first 64.
    pub fn hear(&self, sound: &[f32], phrases: &[&str]) -> Result<String, String> {
        let mut heard = Transcription::new(&self.0, "en", READINGS)?;
        heard.set_context_phrases(phrases, EXPECT);
        heard.push(&evened(sound));
        heard.finish();
        let words: Vec<String> = heard.flatten().map(|word| word.text).collect();
        Ok(plain(&words.join(" ")))
    }
}

/// As loud as the recordings that the model knows, however far the microphone is.
fn evened(sound: &[f32]) -> Vec<f32> {
    const SPEECH: f32 = 0.1;
    const MOST: f32 = 40.0;
    let mut blocks: Vec<f32> = sound.chunks(512).map(loudness).collect();
    blocks.sort_by(f32::total_cmp);
    // Most of a recording can be the room, and its loudest part a click.
    let speech = blocks.get(blocks.len() * 9 / 10).copied().unwrap_or_default();
    let peak = sound.iter().fold(0.0f32, |most, s| most.max(s.abs()));
    let by = (SPEECH / speech.max(1e-5)).min(0.95 / peak.max(1e-5)).min(MOST);
    sound.iter().map(|s| s * by).collect()
}

/// The same words from a higher voice, or from a deeper one with less than 1.
pub fn in_another_voice(sound: &[f32], higher: f32) -> Vec<f32> {
    let length = (sound.len().saturating_sub(1) as f32 / higher) as usize;
    (0..length)
        .map(|i| {
            let at = i as f32 * higher;
            let (from, part) = (at as usize, at.fract());
            sound[from] * (1.0 - part) + sound[from + 1] * part
        })
        .collect()
}

/// TinyASR writes «these quotes», and "..." after a sentence that could go on.
fn plain(heard: &str) -> String {
    let heard = heard.replace(['«', '»'], "");
    heard.strip_suffix("...").unwrap_or(&heard).trim().into()
}

/// One real core stays free. The threads wait for each other, so one busy core would hold up all of them.
fn threads() -> usize {
    let logical = std::thread::available_parallelism().map_or(4, |n| n.get());
    (logical / 2).saturating_sub(1).clamp(2, 6)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_inside_works() {
        let listener = Listener::load().unwrap();
        assert_eq!(listener.hear(&vec![0.0; RATE], &["Go back"]).unwrap(), "");
        assert_eq!(listener.hear(&[], &[]).unwrap(), "");
    }

    #[test]
    fn everyone_is_equally_loud() {
        let tone = |loud: f32| (0..RATE).map(|i| (i as f32 * 0.08).sin() * loud).collect::<Vec<_>>();
        for loud in [0.004, 0.05, 0.14, 0.9] {
            assert!((0.09..0.11).contains(&loudness(&evened(&tone(loud)))), "{loud}");
        }
        // A click must not become too loud to write down, and silence stays silent.
        let mut click = tone(0.01);
        click[8000] = 0.9;
        assert!(evened(&click).iter().all(|s| s.abs() <= 0.96));
        assert_eq!(evened(&[0.0; 600]), [0.0; 600]);
        assert!(evened(&[]).is_empty());
    }

    #[test]
    fn another_voice_is_shorter_or_longer() {
        assert_eq!(in_another_voice(&[0.0, 1.0, 2.0, 3.0, 4.0], 2.0), [0.0, 2.0]);
        assert_eq!(in_another_voice(&[0.0, 1.0, 2.0], 0.5), [0.0, 0.5, 1.0, 1.5]);
        assert!(in_another_voice(&[], 1.1).is_empty());
    }

    #[test]
    fn only_the_words_are_kept() {
        for (written, text) in [
            ("Open Notepad and type «hello world».", "Open Notepad and type hello world."),
            ("23...", "23"),
            ("Volume 2.5", "Volume 2.5"),
            ("What is 2 plus 2?", "What is 2 plus 2?"),
            ("", ""),
        ] {
            assert_eq!(plain(written), text);
        }
    }
}
