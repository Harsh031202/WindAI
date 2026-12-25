//! Turns one music app's sound into a single 0..1 "how far is the speaker cone pushed out" number.
//! It hears only that app (Windows process loopback), never the microphone, and keeps no audio.

use std::mem::ManuallyDrop;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter};
use windows::core::{implement, Interface, IUnknown, Ref, Result, HRESULT};
use windows::Win32::Foundation::{CloseHandle, E_FAIL, HANDLE, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, ActivateAudioInterfaceAsync, AudioSessionStateActive,
    IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler,
    IActivateAudioInterfaceCompletionHandler_Impl, IAudioCaptureClient, IAudioClient,
    IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator,
    MMDeviceEnumerator,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDIOCLIENT_ACTIVATION_PARAMS,
    AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
    AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
    VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX, WAVE_FORMAT_PCM,
};
use windows::Win32::System::Com::StructuredStorage::{
    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, BLOB, CLSCTX_INPROC_SERVER,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;

use crate::desktop_media_fallback::query_process_exe_path;

// Only the bass and a rough loudness are needed, so a low mono rate is plenty.
const RATE: u32 = 8000;
const BLOCK: usize = 160; // 20 ms
const LOOK_AGAIN: Duration = Duration::from_millis(500);
/// Quiet blocks (2 s) before checking whether another process makes the sound now.
const QUIET_BLOCKS: u32 = 100;

/// Bumped by every start and stop; a listener ends as soon as it is no longer the newest one.
static NEWEST: AtomicU64 = AtomicU64::new(0);

/// Follows the sound of the first of `players` (exe names without ".exe") that is audible; empty stops.
#[tauri::command]
pub fn set_music_pulse(app: AppHandle, players: Vec<String>) {
    let me = NEWEST.fetch_add(1, Ordering::SeqCst) + 1;
    if players.is_empty() {
        return;
    }
    let _ = thread::Builder::new()
        .name("windai-music-pulse".to_string())
        .spawn(move || unsafe {
            let com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
            let live = || NEWEST.load(Ordering::SeqCst) == me;
            let mut last = 0.0_f32;
            let mut send = |level: f32| {
                if (level - last).abs() >= 0.01 || (level == 0.0 && last != 0.0) {
                    last = level;
                    let _ = app.emit_to("main", "music:level", level);
                }
            };
            while live() {
                if let Some(pid) = audible_process(&players) {
                    let _ = follow(pid, &live, &mut send);
                    if !live() {
                        break;
                    }
                    send(0.0);
                }
                thread::sleep(LOOK_AGAIN);
            }
            if com {
                CoUninitialize();
            }
        });
}

pub(crate) unsafe fn default_speakers() -> Result<IMMDevice> {
    let devices: IMMDeviceEnumerator =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
    devices.GetDefaultAudioEndpoint(eRender, eMultimedia)
}

/// The process of one of `players` that is playing sound right now, the loudest one first.
unsafe fn audible_process(players: &[String]) -> Option<u32> {
    let manager: IAudioSessionManager2 =
        default_speakers().ok()?.Activate(CLSCTX_INPROC_SERVER, None).ok()?;
    let sessions = manager.GetSessionEnumerator().ok()?;
    let mut best: Option<(f32, u32)> = None;
    for i in 0..sessions.GetCount().ok()? {
        let Ok(session) = sessions.GetSession(i) else { continue };
        if session.GetState().ok() != Some(AudioSessionStateActive) {
            continue;
        }
        let pid = session
            .cast::<IAudioSessionControl2>()
            .and_then(|s| s.GetProcessId())
            .unwrap_or(0);
        if pid == 0 || !query_process_exe_path(pid).is_some_and(|exe| is_player(&exe, players)) {
            continue;
        }
        let peak = session
            .cast::<IAudioMeterInformation>()
            .and_then(|m| m.GetPeakValue())
            .unwrap_or(0.0);
        if best.is_none_or(|(loudest, _)| peak > loudest) {
            best = Some((peak, pid));
        }
    }
    best.map(|(_, pid)| pid)
}

/// "C:\...\YouTube Music.exe" matches "youtubemusic".
fn is_player(exe_path: &str, players: &[String]) -> bool {
    let stem = Path::new(exe_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .replace(' ', "")
        .to_ascii_lowercase();
    players.iter().any(|p| *p == stem)
}

struct Event(HANDLE);

impl Drop for Event {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

/// Sends levels until this listener is replaced or the process has been quiet for a while.
unsafe fn follow(pid: u32, live: &dyn Fn() -> bool, send: &mut dyn FnMut(f32)) -> Result<()> {
    let client = open_loopback(pid)?;
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM as u16,
        nChannels: 1,
        nSamplesPerSec: RATE,
        nAvgBytesPerSec: RATE * 2,
        nBlockAlign: 2,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    let ready = Event(CreateEventW(None, false, false, None)?);
    client.Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        0,
        0,
        &format,
        None,
    )?;
    client.SetEventHandle(ready.0)?;
    let capture: IAudioCaptureClient = client.GetService()?;
    client.Start()?;

    let mut cone = Cone::default();
    let mut block: Vec<i16> = Vec::with_capacity(BLOCK);
    let mut quiet = 0;
    while live() && quiet < QUIET_BLOCKS {
        if WaitForSingleObject(ready.0, 100) != WAIT_OBJECT_0 {
            // No packets at all: let the pill settle, at the pace of the blocks that never came.
            for _ in 0..5 {
                send(cone.push(&[0; BLOCK]));
                quiet += 1;
            }
            continue;
        }
        while capture.GetNextPacketSize()? > 0 {
            let (mut data, mut frames, mut flags) = (std::ptr::null_mut::<u8>(), 0, 0);
            capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
            let silent = data.is_null() || flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
            for i in 0..frames as usize {
                block.push(if silent { 0 } else { data.cast::<i16>().add(i).read_unaligned() });
                if block.len() == BLOCK {
                    let level = cone.push(&block);
                    quiet = if level == 0.0 { quiet + 1 } else { 0 };
                    send(level);
                    block.clear();
                }
            }
            capture.ReleaseBuffer(frames)?;
        }
    }
    let _ = client.Stop();
    Ok(())
}

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Activated(mpsc::Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Activated_Impl {
    fn ActivateCompleted(&self, _: Ref<'_, IActivateAudioInterfaceAsyncOperation>) -> Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// An audio client that hears `pid` and its children, whatever else is playing.
unsafe fn open_loopback(pid: u32) -> Result<IAudioClient> {
    let mut params = Box::new(AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: pid,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            },
        },
    });
    // ManuallyDrop: the blob points at our box, so nothing else may try to free it.
    let blob = ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: BLOB {
                        cbSize: std::mem::size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                        pBlobData: (&raw mut *params).cast(),
                    },
                },
                ..Default::default()
            }),
        },
    });
    let (done, wait) = mpsc::channel();
    let handler: IActivateAudioInterfaceCompletionHandler = Activated(done).into();
    let operation = ActivateAudioInterfaceAsync(
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        &IAudioClient::IID,
        Some(&*blob),
        &handler,
    )?;
    if wait.recv_timeout(Duration::from_secs(2)).is_err() {
        // Windows may still read the parameters, so they must outlive this call.
        std::mem::forget(params);
        return Err(E_FAIL.into());
    }
    let mut status = HRESULT(0);
    let mut client: Option<IUnknown> = None;
    operation.GetActivateResult(&mut status, &mut client)?;
    status.ok()?;
    client.ok_or(E_FAIL)?.cast()
}

/// Speaker cone: jumps on each hit rather than resting on a held bass line, and is measured against
/// the song's own recent loudness so the volume does not matter.
#[derive(Default)]
struct Cone {
    low: [f32; 2],
    peak: f32,
    body: f32,
    hardest: f32,
    level: f32,
}

impl Cone {
    /// One 20 ms block in, 0..1 out.
    fn push(&mut self, block: &[i16]) -> f32 {
        let (mut bass, mut all) = (0.0, 0.0);
        for &sample in block {
            let x = f32::from(sample) / 32768.0;
            // Two one-pole low-passes at about 150 Hz.
            self.low[0] += (x - self.low[0]) * 0.111;
            self.low[1] += (self.low[0] - self.low[1]) * 0.111;
            bass += self.low[1] * self.low[1];
            all += x * x;
        }
        let n = block.len() as f32;
        let loud = (bass / n).sqrt() + 0.3 * (all / n).sqrt();
        self.peak = loud.max(self.peak * 0.9975); // forgets a loud part in about 8 s
        // The body lags the sound by about 0.15 s; what sticks out above it is a hit.
        self.body += (loud - self.body) * 0.12;
        let hit = (loud - self.body).max(0.0);
        self.hardest = hit.max(self.hardest * 0.995); // about 4 s
        let target = if self.peak < 0.0004 {
            0.0
        } else {
            // Hits far weaker than the song itself are ripples in the bass line, not beats.
            let thump = 1.25 * hit / self.hardest.max(0.12 * self.peak);
            (thump + 0.15 * loud / self.peak).min(1.0)
        };
        self.level += (target - self.level) * if target > self.level { 0.8 } else { 0.2 };
        if self.level < 0.005 {
            self.level = 0.0;
        }
        self.level
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Four seconds of a 60 Hz kick drum every 0.5 s over a held bass note, then the strongest and
    /// weakest levels of the second half.
    fn swing(volume: f32, held_bass: f32) -> (f32, f32) {
        let mut cone = Cone::default();
        let mut levels = Vec::new();
        for b in 0..200 {
            let block: Vec<i16> = (0..BLOCK)
                .map(|i| {
                    let t = (b * BLOCK + i) as f32 / RATE as f32;
                    let hit = (-(t % 0.5) * 14.0).exp();
                    let kick = (t * 60.0 * std::f32::consts::TAU).sin() * hit;
                    let bass = (t * 55.0 * std::f32::consts::TAU).sin() * held_bass;
                    ((kick + bass) * volume * 32767.0) as i16
                })
                .collect();
            levels.push(cone.push(&block));
        }
        let later = &levels[100..];
        (later.iter().copied().fold(0.0, f32::max), later.iter().copied().fold(1.0, f32::min))
    }

    #[test]
    fn cone_follows_the_beat_at_any_volume_and_rests_in_silence() {
        for (volume, bass) in [(0.02, 0.0), (0.8, 0.0), (0.5, 0.5), (0.02, 0.5)] {
            let (high, low) = swing(volume, bass);
            assert!(high > 0.85 && low < 0.25, "volume {volume}, bass {bass}: {low}..{high}");
        }
        let mut cone = Cone::default();
        cone.push(&[12000; BLOCK]);
        for _ in 0..60 {
            cone.push(&[0; BLOCK]);
        }
        assert_eq!(cone.level, 0.0);
    }

    #[test]
    fn only_the_named_player_matches() {
        let players = ["spotify".to_string(), "youtubemusic".to_string()];
        assert!(is_player(r"C:\Apps\Spotify.exe", &players));
        assert!(is_player(r"C:\Apps\YouTube Music.exe", &players));
        assert!(!is_player(r"C:\Apps\Discord.exe", &players));
        assert!(!is_player(r"C:\Spotify\game.exe", &players));
    }

    /// Manual: set WINDAI_PULSE_APP to an exe name that is playing sound, and OTHER to one that is not.
    #[test]
    #[ignore]
    fn hears_a_real_process() {
        let players = [std::env::var("WINDAI_PULSE_APP").unwrap()];
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap();
            let pid = audible_process(&players).expect("player is not playing");
            let until = std::time::Instant::now() + Duration::from_secs(5);
            let mut levels = Vec::new();
            follow(pid, &|| std::time::Instant::now() < until, &mut |l| levels.push(l)).unwrap();
            let line: Vec<String> = levels.iter().map(|l| format!("{l:.2}")).collect();
            println!("pid {pid}: {} levels: {}", levels.len(), line.join(" "));
            assert!(levels.len() > 150);
        }
    }
}
