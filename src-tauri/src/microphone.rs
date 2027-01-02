//! Records the default microphone while someone holds the keys or voice mode is open. The sound stays in memory.

use std::time::Duration;

use windows::core::{Interface, Result};
use windows::Win32::Foundation::{CloseHandle, E_ACCESSDENIED, HANDLE};
use windows::Win32::Media::Audio::{
    eCapture, eCommunications, AudioCategory_Communications, AudioClientProperties, IAudioCaptureClient,
    IAudioClient, IAudioClient2, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT,
    AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX, WAVE_FORMAT_PCM,
};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

use crate::listen::RATE;

/// The end of the last word comes after the keys are up.
const TAIL: Duration = Duration::from_millis(100);
const LONGEST: usize = 10 * RATE;
/// 32 ms, so about 31 levels a second.
const BLOCK: usize = 512;
/// Quieter than this is only the room, so it never reaches the speech model.
const QUIET: f32 = 0.002;

#[derive(Debug, PartialEq, Eq)]
pub enum MicError {
    Missing,
    Blocked,
    Other(String),
}

impl From<windows::core::Error> for MicError {
    fn from(error: windows::core::Error) -> Self {
        const NOT_FOUND: u32 = 0x8007_0490;
        match error.code() {
            E_ACCESSDENIED => Self::Blocked,
            code if code.0 as u32 == NOT_FOUND => Self::Missing,
            _ => Self::Other(error.message()),
        }
    }
}

struct Event(HANDLE);

impl Drop for Event {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// Mono at `RATE`, for as long as `held` says so and 10 s at most. `level` gets the loudness, 0 to 1.
/// COM has to be ready on this thread.
pub fn record(
    mut held: impl FnMut() -> bool,
    mut level: impl FnMut(f32),
) -> std::result::Result<Vec<f32>, MicError> {
    let mut microphone = Microphone::open()?;
    let mut sound = Vec::with_capacity(4 * RATE);
    let mut told = 0;
    let mut released = None;
    while sound.len() < LONGEST {
        if released.is_none() && !held() {
            released = Some(std::time::Instant::now());
        }
        if released.is_some_and(|at| at.elapsed() >= TAIL) {
            break;
        }
        microphone.read(&mut sound)?;
        if released.is_none() && sound.len() - told >= BLOCK {
            level(to_level(loudness(&sound[sound.len() - BLOCK..])));
            told = sound.len();
        }
    }
    Ok(sound)
}

/// Stays on while `open` says so, and hands over one sentence after the other.
/// COM has to be ready on this thread.
pub fn sentences(
    open: impl FnMut() -> bool,
    level: impl FnMut(f32),
    mut sentence: impl FnMut(Vec<f32>),
) -> std::result::Result<(), MicError> {
    let mut splitter = Splitter::default();
    blocks(open, level, |block| {
        if let Some(sound) = splitter.feed(&block) {
            sentence(sound);
        }
    })
}

/// The same with everything the microphone hears, 32 ms at a time.
pub fn blocks(
    mut open: impl FnMut() -> bool,
    mut level: impl FnMut(f32),
    mut block: impl FnMut(Vec<f32>),
) -> std::result::Result<(), MicError> {
    let mut microphone = Microphone::open()?;
    let mut fresh = Vec::new();
    while open() {
        microphone.read(&mut fresh)?;
        while fresh.len() >= BLOCK {
            let sound: Vec<f32> = fresh.drain(..BLOCK).collect();
            level(to_level(loudness(&sound)));
            block(sound);
        }
    }
    Ok(())
}

/// Finds where a sentence begins and ends, over whatever noise the room has.
struct Splitter {
    sound: Vec<f32>,
    /// Loudness of the room.
    room: f32,
    loud: usize,
    quiet: usize,
    speaking: bool,
    /// Too long for a command: not again before there is a pause.
    skipping: bool,
}

/// The first letter is often too soft to count as speech.
const BEFORE: usize = 10 * BLOCK;
/// 0.45 s. Shorter would cut sentences in two, longer would make every command wait.
const PAUSE: usize = 14;
/// 0.1 s of sound begins a sentence, and 0.16 s make one. A click or a cough is shorter.
const BEGINS: usize = 3;
const LEAST: usize = 5;

impl Default for Splitter {
    fn default() -> Self {
        Self { sound: Vec::new(), room: QUIET / 2.0, loud: 0, quiet: 0, speaking: false, skipping: false }
    }
}

impl Splitter {
    fn feed(&mut self, block: &[f32]) -> Option<Vec<f32>> {
        let now = loudness(block);
        let is_loud = now > (self.room * 3.0).max(QUIET * 1.5);
        // Down at once, up slowly: a fan becomes part of the room, a sentence does not.
        self.room += (now - self.room) * if now < self.room { 0.2 } else { 0.001 };
        self.quiet = if is_loud { 0 } else { self.quiet + 1 };
        if self.skipping {
            self.skipping = self.quiet < PAUSE;
            return None;
        }
        self.sound.extend_from_slice(block);
        self.loud = if is_loud { self.loud + 1 } else if self.speaking { self.loud } else { 0 };
        if !self.speaking {
            self.speaking = self.loud >= BEGINS;
            if !self.speaking && self.sound.len() > BEFORE {
                self.sound.drain(..self.sound.len() - BEFORE);
            }
            return None;
        }
        let too_long = self.sound.len() >= LONGEST;
        if self.quiet < PAUSE && !too_long {
            return None;
        }
        let long_enough = self.loud >= LEAST;
        (self.speaking, self.loud, self.skipping) = (false, 0, too_long);
        let sound = std::mem::take(&mut self.sound);
        long_enough.then_some(sound)
    }
}

struct Microphone {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    ready: Event,
}

impl Microphone {
    fn open() -> Result<Self> {
        unsafe {
            let (client, ready) = open()?;
            let capture = client.GetService()?;
            client.Start()?;
            Ok(Self { client, capture, ready })
        }
    }

    /// Waits up to 20 ms for something new.
    fn read(&mut self, sound: &mut Vec<f32>) -> Result<()> {
        unsafe {
            WaitForSingleObject(self.ready.0, 20);
            while self.capture.GetNextPacketSize()? > 0 {
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut::<u8>(), 0, 0);
                self.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                let silent = data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                sound.extend((0..frames as usize).map(|i| {
                    if silent { 0.0 } else { f32::from(data.cast::<i16>().add(i).read_unaligned()) / 32768.0 }
                }));
                self.capture.ReleaseBuffer(frames)?;
            }
        }
        Ok(())
    }
}

impl Drop for Microphone {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

unsafe fn open() -> Result<(IAudioClient, Event)> {
    let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
    let client: IAudioClient =
        devices.GetDefaultAudioEndpoint(eCapture, eCommunications)?.Activate(CLSCTX_INPROC_SERVER, None)?;
    // As in a call: Windows removes echo and turns other sound down, so "pause the music" is heard over the music.
    let call = AudioClientProperties {
        cbSize: size_of::<AudioClientProperties>() as u32,
        eCategory: AudioCategory_Communications,
        ..Default::default()
    };
    let _ = client.cast::<IAudioClient2>().and_then(|c| c.SetClientProperties(&call));
    let rate = RATE as u32;
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM as u16,
        nChannels: 1,
        nSamplesPerSec: rate,
        nAvgBytesPerSec: rate * 2,
        nBlockAlign: 2,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    client.Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        0,
        0,
        &format,
        None,
    )?;
    let ready = Event(CreateEventW(None, false, false, None)?);
    client.SetEventHandle(ready.0)?;
    Ok((client, ready))
}

pub fn loudness(block: &[f32]) -> f32 {
    (block.iter().map(|s| s * s).sum::<f32>() / block.len().max(1) as f32).sqrt()
}

/// -52 dB is nothing, -18 dB is all the way.
fn to_level(loudness: f32) -> f32 {
    ((20.0 * (loudness + 1e-6).log10() + 52.0) / 34.0).clamp(0.0, 1.0)
}

pub fn is_silent(sound: &[f32]) -> bool {
    sound.chunks(BLOCK).all(|block| loudness(block) < QUIET)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(loud: f32) -> Vec<f32> {
        (0..RATE).map(|i| (i as f32 * 0.08).sin() * loud).collect()
    }

    #[test]
    fn silence_and_speech() {
        assert!(is_silent(&[]));
        assert!(is_silent(&[0.0; RATE]));
        assert!(is_silent(&tone(0.002)));
        let mut word = vec![0.0; RATE];
        word.extend(&tone(0.05)[..3000]);
        assert!(!is_silent(&word));
    }

    /// The lengths in seconds of what comes out.
    fn split(sound: &[f32]) -> Vec<f32> {
        let mut splitter = Splitter::default();
        sound.chunks_exact(BLOCK).filter_map(|b| splitter.feed(b)).map(|s| s.len() as f32 / RATE as f32).collect()
    }

    fn some(seconds: f32, loud: f32) -> Vec<f32> {
        (0..(seconds * RATE as f32) as usize).map(|i| (i as f32 * 0.08).sin() * loud).collect()
    }

    #[test]
    fn a_pause_ends_a_sentence() {
        // "Open the ... second result", a pause, "volume 40"
        let sound = [some(1.0, 0.001), some(0.8, 0.05), some(0.3, 0.001), some(0.9, 0.05), some(1.0, 0.001), some(1.0, 0.05), some(1.0, 0.001)];
        let found = split(&sound.concat());
        assert_eq!(found.len(), 2, "{found:?}");
        // With a little before and the pause after.
        assert!((2.4..3.0).contains(&found[0]) && (1.4..1.9).contains(&found[1]), "{found:?}");
    }

    #[test]
    fn clicks_and_a_fan_are_no_sentences() {
        let click = [some(1.0, 0.001), some(0.07, 0.3), some(1.0, 0.001)].concat();
        assert!(split(&click).is_empty());
        // The room takes a while to get used to it, then it is quiet.
        let fan = [some(40.0, 0.012), some(1.0, 0.08), some(1.0, 0.012)].concat();
        let found = split(&fan);
        assert!(found.len() <= 3 && (1.4..1.9).contains(found.last().unwrap()), "{found:?}");
    }

    #[test]
    fn talk_without_a_pause_comes_once() {
        let found = split(&[some(25.0, 0.05), some(1.0, 0.001), some(1.0, 0.05), some(1.0, 0.001)].concat());
        assert_eq!(found.len(), 2, "{found:?}");
        assert!(found[0] <= 10.1);
    }

    /// Needs `WINDAI_VOICE_WAV` (16 kHz, mono, 16 bit). Prints each sentence.
    #[test]
    #[ignore = "needs a recording"]
    fn sentences_in_a_recording() {
        use crate::listen::Listener;
        let listener = Listener::load().unwrap();
        let bytes = std::fs::read(std::env::var("WINDAI_VOICE_WAV").unwrap()).unwrap();
        let start = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
        let sound: Vec<f32> =
            bytes[start..].chunks_exact(2).map(|s| f32::from(i16::from_le_bytes([s[0], s[1]])) / 32768.0).collect();
        let mut splitter = Splitter::default();
        for (i, block) in sound.chunks_exact(BLOCK).enumerate() {
            if let Some(sentence) = splitter.feed(block) {
                let text = listener.hear(&sentence, &[]).unwrap();
                println!("until {:.1} s, {:.1} s long: {text}", (i * BLOCK) as f32 / RATE as f32, sentence.len() as f32 / RATE as f32);
            }
        }
    }

    #[test]
    fn levels_run_from_nothing_to_all() {
        assert_eq!(to_level(0.0), 0.0);
        assert_eq!(to_level(0.5), 1.0);
        assert!((0.3..0.8).contains(&to_level(loudness(&tone(0.05)))));
    }
}
