use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use crate::paths::now_ms;
use crate::types::{MediaPlaybackStatus, MediaSessionItem, MediaSourceType};

#[cfg(windows)]
use windows::core::Interface;
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
#[cfg(windows)]
use windows_core::BOOL;
#[cfg(windows)]
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
#[cfg(windows)]
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
    IMMDeviceEnumerator, MMDeviceEnumerator,
};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_MULTITHREADED,
};
#[cfg(windows)]
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindow,
    IsWindowVisible, PostMessageW, WM_APPCOMMAND,
};

const POLL_INTERVAL_MS: u64 = 1200;
const PEAK_HOLD_MS: i64 = 1500;
const PEAK_THRESHOLD: f32 = 0.002;
const APPCOMMAND_MEDIA_NEXTTRACK: isize = 11;
const APPCOMMAND_MEDIA_PREVIOUSTRACK: isize = 12;
const APPCOMMAND_MEDIA_PLAY_PAUSE: isize = 14;

struct PlayerRule {
    exe_lower: &'static str,
    stem: &'static str,
    source_label: &'static str,
    artist_label: &'static str,
    source_type: MediaSourceType,
    bare_titles: &'static [&'static str],
    strip_suffixes: &'static [&'static str],
}

const KNOWN_DESKTOP_PLAYERS: &[PlayerRule] = &[
    PlayerRule {
        exe_lower: "vlc.exe",
        stem: "vlc",
        source_label: "VLC",
        artist_label: "VLC media player",
        source_type: MediaSourceType::Vlc,
        bare_titles: &["vlc media player", "vlc"],
        strip_suffixes: &[" - VLC media player", " - VLC"],
    },
    PlayerRule {
        exe_lower: "mpv.exe",
        stem: "mpv",
        source_label: "mpv",
        artist_label: "mpv",
        source_type: MediaSourceType::Other,
        bare_titles: &["mpv", "no file - mpv"],
        strip_suffixes: &[" - mpv"],
    },
    PlayerRule {
        exe_lower: "mpc-hc64.exe",
        stem: "mpc-hc",
        source_label: "MPC-HC",
        artist_label: "Media Player Classic",
        source_type: MediaSourceType::Other,
        bare_titles: &["media player classic", "mpc-hc", "mpc-hc x64"],
        strip_suffixes: &[
            " - Media Player Classic Home Cinema",
            " - Media Player Classic",
            " - MPC-HC",
        ],
    },
    PlayerRule {
        exe_lower: "mpc-hc.exe",
        stem: "mpc-hc",
        source_label: "MPC-HC",
        artist_label: "Media Player Classic",
        source_type: MediaSourceType::Other,
        bare_titles: &["media player classic", "mpc-hc"],
        strip_suffixes: &[
            " - Media Player Classic Home Cinema",
            " - Media Player Classic",
            " - MPC-HC",
        ],
    },
    PlayerRule {
        exe_lower: "mpc-be64.exe",
        stem: "mpc-be",
        source_label: "MPC-BE",
        artist_label: "Media Player Classic BE",
        source_type: MediaSourceType::Other,
        bare_titles: &["mpc-be", "mpc-be x64", "media player classic - be"],
        strip_suffixes: &[" - MPC-BE x64", " - MPC-BE", " - Media Player Classic - BE"],
    },
    PlayerRule {
        exe_lower: "potplayermini64.exe",
        stem: "potplayer",
        source_label: "PotPlayer",
        artist_label: "PotPlayer",
        source_type: MediaSourceType::Other,
        bare_titles: &["potplayer", "potplayermini64"],
        strip_suffixes: &[" - PotPlayer", " - PotPlayerMini64"],
    },
    PlayerRule {
        exe_lower: "potplayer64.exe",
        stem: "potplayer",
        source_label: "PotPlayer",
        artist_label: "PotPlayer",
        source_type: MediaSourceType::Other,
        bare_titles: &["potplayer", "potplayer64"],
        strip_suffixes: &[" - PotPlayer", " - PotPlayer64"],
    },
    PlayerRule {
        exe_lower: "foobar2000.exe",
        stem: "foobar2000",
        source_label: "foobar2000",
        artist_label: "foobar2000",
        source_type: MediaSourceType::Other,
        bare_titles: &["foobar2000"],
        strip_suffixes: &[" [foobar2000]", " - foobar2000"],
    },
    PlayerRule {
        exe_lower: "musicbee.exe",
        stem: "musicbee",
        source_label: "MusicBee",
        artist_label: "MusicBee",
        source_type: MediaSourceType::Other,
        bare_titles: &["musicbee"],
        strip_suffixes: &[" - MusicBee"],
    },
    PlayerRule {
        exe_lower: "aimp.exe",
        stem: "aimp",
        source_label: "AIMP",
        artist_label: "AIMP",
        source_type: MediaSourceType::Other,
        bare_titles: &["aimp"],
        strip_suffixes: &[" - AIMP"],
    },
    PlayerRule {
        exe_lower: "kmplayer.exe",
        stem: "kmplayer",
        source_label: "KMPlayer",
        artist_label: "KMPlayer",
        source_type: MediaSourceType::Other,
        bare_titles: &["kmplayer", "the kmplayer"],
        strip_suffixes: &[" - KMPlayer", " - The KMPlayer"],
    },
    PlayerRule {
        exe_lower: "gom.exe",
        stem: "gom",
        source_label: "GOM Player",
        artist_label: "GOM Player",
        source_type: MediaSourceType::Other,
        bare_titles: &["gom player", "gom"],
        strip_suffixes: &[" - GOM Player"],
    },
    PlayerRule {
        exe_lower: "winamp.exe",
        stem: "winamp",
        source_label: "Winamp",
        artist_label: "Winamp",
        source_type: MediaSourceType::Other,
        bare_titles: &["winamp"],
        strip_suffixes: &[" - Winamp"],
    },
    PlayerRule {
        exe_lower: "vidi.exe",
        stem: "vidi",
        source_label: "Vidi",
        artist_label: "Vidi",
        source_type: MediaSourceType::Other,
        bare_titles: &["vidi"],
        strip_suffixes: &[" - Vidi"],
    },
];

#[derive(Clone, Debug)]
struct TrackedDesktopPlayer {
    hwnd_raw: isize,
    last_nonzero_peak_ms: i64,
    last_title: String,
    source_label: String,
    artist_label: String,
    source_type: MediaSourceType,
}

type OnSessionsCb = Arc<dyn Fn(Vec<MediaSessionItem>) + Send + Sync>;
type GetGsmtcLabelsCb = Arc<dyn Fn() -> HashSet<String> + Send + Sync>;

pub struct DesktopMediaFallback {
    enabled: Arc<AtomicBool>,
    is_quitting: Arc<AtomicBool>,
    tracked: Arc<Mutex<HashMap<String, TrackedDesktopPlayer>>>,
    on_sessions: OnSessionsCb,
    get_gsmtc_labels: GetGsmtcLabelsCb,
}

impl DesktopMediaFallback {
    pub fn new(
        enabled: bool,
        is_quitting: Arc<AtomicBool>,
        get_gsmtc_labels: GetGsmtcLabelsCb,
        on_sessions: OnSessionsCb,
    ) -> Arc<Self> {
        Arc::new(Self {
            enabled: Arc::new(AtomicBool::new(enabled)),
            is_quitting,
            tracked: Arc::new(Mutex::new(HashMap::new())),
            on_sessions,
            get_gsmtc_labels,
        })
    }

    pub fn set_enabled(&self, enabled: bool) {
        let prev = self.enabled.swap(enabled, Ordering::SeqCst);
        if prev == enabled {
            return;
        }
        if !enabled {
            if let Ok(mut map) = self.tracked.lock() {
                map.clear();
            }
            (self.on_sessions)(Vec::new());
        }
    }

    pub fn start(self: &Arc<Self>) {
        #[cfg(windows)]
        {
            let worker = Arc::clone(self);
            thread::Builder::new()
                .name("windai-desktop-media-fallback".to_string())
                .spawn(move || {
                    worker.run_loop();
                })
                .ok();
        }
    }

    /// Sends a background WM_APPCOMMAND directly to the player's HWND (zero focus steal).
    /// Returns false if the window is dead so MediaHub can reactively prune the session.
    pub fn send_command(&self, session_id: &str, action: &str) -> bool {
        #[cfg(windows)]
        {
            let hwnd_raw = self
                .tracked
                .lock()
                .ok()
                .and_then(|m| m.get(session_id).map(|t| t.hwnd_raw));
            let Some(raw) = hwnd_raw else {
                return false;
            };
            let hwnd = HWND(raw as *mut std::ffi::c_void);
            if unsafe { !IsWindow(Some(hwnd)).as_bool() } {
                return false;
            }
            let cmd = match action {
                "toggle" | "play" | "pause" => APPCOMMAND_MEDIA_PLAY_PAUSE,
                "next" => APPCOMMAND_MEDIA_NEXTTRACK,
                "previous" => APPCOMMAND_MEDIA_PREVIOUSTRACK,
                _ => return true,
            };
            let lparam = LPARAM(cmd << 16);
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_APPCOMMAND, WPARAM(raw as usize), lparam);
            }
            true
        }
        #[cfg(not(windows))]
        {
            let _ = (session_id, action);
            false
        }
    }

    /// On Solo: toggle pause ONLY on currently playing desktop fallback players.
    pub fn pause_all_playing_except(&self, keep_session_id: &str, current_playing_ids: &[String]) {
        for id in current_playing_ids {
            if id != keep_session_id && id.starts_with("desktop:") {
                let _ = self.send_command(id, "pause");
            }
        }
    }

    #[cfg(windows)]
    fn run_loop(&self) {
        let com_ok = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).is_ok() };
        let mut last_signature = String::new();

        while !self.is_quitting.load(Ordering::Relaxed) {
            if !self.enabled.load(Ordering::Relaxed) {
                if !last_signature.is_empty() {
                    last_signature.clear();
                    (self.on_sessions)(Vec::new());
                }
                thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
                continue;
            }

            let sessions = self.poll_once();
            let sig = sessions
                .iter()
                .map(|s| {
                    format!(
                        "{}|{}|{:?}|{}",
                        s.id, s.title, s.status, s.source_label
                    )
                })
                .collect::<Vec<_>>()
                .join(";;");

            if sig != last_signature {
                last_signature = sig;
                (self.on_sessions)(sessions);
            }

            thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
        }

        if com_ok {
            unsafe {
                CoUninitialize();
            }
        }
    }

    #[cfg(windows)]
    fn poll_once(&self) -> Vec<MediaSessionItem> {
        let gsmtc_labels = (self.get_gsmtc_labels)();
        let now = now_ms();

        // Step 1: Query WASAPI audio sessions on the default render endpoint.
        let mut audio_by_pid: HashMap<u32, (bool, f32, String)> = HashMap::new();
        unsafe {
            let enumerator_res: windows_core::Result<IMMDeviceEnumerator> =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER);
            if let Ok(enumerator) = enumerator_res {
                if let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) {
                    if let Ok(mgr) =
                        device.Activate::<IAudioSessionManager2>(CLSCTX_INPROC_SERVER, None)
                    {
                        if let Ok(session_enum) = mgr.GetSessionEnumerator() {
                            let count = session_enum.GetCount().unwrap_or(0);
                            for i in 0..count {
                                let Ok(ctrl) = session_enum.GetSession(i) else {
                                    continue;
                                };
                                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                                    continue;
                                };
                                let pid = ctrl2.GetProcessId().unwrap_or(0);
                                if pid == 0 {
                                    continue;
                                }
                                let Some(exe_path) = query_process_exe_path(pid) else {
                                    continue;
                                };
                                let exe_name = Path::new(&exe_path)
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .unwrap_or("")
                                    .to_ascii_lowercase();
                                if find_player_rule(&exe_name).is_none() {
                                    continue;
                                }
                                let state = ctrl.GetState().ok();
                                let is_active = state == Some(AudioSessionStateActive);
                                let peak = ctrl
                                    .cast::<IAudioMeterInformation>()
                                    .ok()
                                    .and_then(|m| m.GetPeakValue().ok())
                                    .unwrap_or(0.0);
                                let entry = audio_by_pid
                                    .entry(pid)
                                    .or_insert_with(|| (false, 0.0, exe_name.clone()));
                                entry.0 |= is_active;
                                if peak > entry.1 {
                                    entry.1 = peak;
                                }
                            }
                        }
                    }
                }
            }
        }

        // Step 2: Update tracked desktop players & inspect top-level windows.
        let mut alive_ids: HashSet<String> = HashSet::new();
        let mut out: Vec<MediaSessionItem> = Vec::new();

        let Ok(mut tracked) = self.tracked.lock() else {
            return out;
        };

        // Add/update players discovered via WASAPI audio sessions.
        for (pid, (is_active, peak, exe_name)) in &audio_by_pid {
            let Some(rule) = find_player_rule(exe_name) else {
                continue;
            };
            // Skip any player already surfaced by Windows GSMTC to prevent duplicates.
            let label_l = rule.source_label.to_ascii_lowercase();
            let stem_l = rule.stem.to_ascii_lowercase();
            if gsmtc_labels
                .iter()
                .any(|g| g.contains(&label_l) || g.contains(&stem_l))
            {
                continue;
            }
            let session_id = format!("desktop:{pid}:{}", rule.stem);
            let Some((hwnd_raw, raw_title)) = find_main_window_for_pid(*pid) else {
                continue;
            };
            let Some(clean_title) = clean_player_title(&raw_title, rule) else {
                tracked.remove(&session_id);
                continue;
            };

            let rec = tracked
                .entry(session_id.clone())
                .or_insert_with(|| TrackedDesktopPlayer {
                    hwnd_raw,
                    last_nonzero_peak_ms: 0,
                    last_title: clean_title.clone(),
                    source_label: rule.source_label.to_string(),
                    artist_label: rule.artist_label.to_string(),
                    source_type: rule.source_type,
                });
            rec.hwnd_raw = hwnd_raw;
            rec.last_title = clean_title;
            if *is_active && *peak > PEAK_THRESHOLD {
                rec.last_nonzero_peak_ms = now;
            }
            alive_ids.insert(session_id);
        }

        // Retain already-tracked players while their window stays open with loaded media (as paused).
        let existing_keys: Vec<String> = tracked.keys().cloned().collect();
        for key in existing_keys {
            if alive_ids.contains(&key) {
                continue;
            }
            let Some(pid) = key
                .strip_prefix("desktop:")
                .and_then(|rest| rest.split(':').next())
                .and_then(|p| p.parse::<u32>().ok())
            else {
                tracked.remove(&key);
                continue;
            };
            let stem = key
                .strip_prefix("desktop:")
                .and_then(|rest| rest.split(':').nth(1))
                .unwrap_or("");
            let Some(rule) = KNOWN_DESKTOP_PLAYERS.iter().find(|r| r.stem == stem) else {
                tracked.remove(&key);
                continue;
            };
            let label_l = rule.source_label.to_ascii_lowercase();
            if gsmtc_labels
                .iter()
                .any(|g| g.contains(&label_l) || g.contains(stem))
            {
                tracked.remove(&key);
                continue;
            }
            let Some((hwnd_raw, raw_title)) = find_main_window_for_pid(pid) else {
                tracked.remove(&key);
                continue;
            };
            let Some(clean_title) = clean_player_title(&raw_title, rule) else {
                tracked.remove(&key);
                continue;
            };
            if let Some(rec) = tracked.get_mut(&key) {
                rec.hwnd_raw = hwnd_raw;
                rec.last_title = clean_title;
            }
            alive_ids.insert(key);
        }

        tracked.retain(|k, _| alive_ids.contains(k));

        for (session_id, rec) in tracked.iter() {
            let pid_active = session_id
                .strip_prefix("desktop:")
                .and_then(|rest| rest.split(':').next())
                .and_then(|p| p.parse::<u32>().ok())
                .and_then(|pid| audio_by_pid.get(&pid).map(|(a, _, _)| *a))
                .unwrap_or(false);
            let within_peak_hold = rec.last_nonzero_peak_ms > 0 && now - rec.last_nonzero_peak_ms <= PEAK_HOLD_MS;
            let status = if pid_active && within_peak_hold {
                MediaPlaybackStatus::Playing
            } else {
                MediaPlaybackStatus::Paused
            };

            out.push(MediaSessionItem {
                id: session_id.clone(),
                origin: Some("desktop-fallback".to_string()),
                source_type: Some(rec.source_type),
                source_label: rec.source_label.clone(),
                title: rec.last_title.clone(),
                artist: rec.artist_label.clone(),
                status,
                position_sec: 0.0,
                duration_sec: 0.0,
                last_updated_ms: now,
                thumbnail_url: None,
                tab_icon_url: None,
                app_icon_data_url: None,
                can_next: Some(true),
                can_prev: Some(true),
                can_seek: Some(false),
                has_timeline: Some(false),
                is_live: None,
                is_at_live_edge: None,
                live_edge_sec: None,
                is_short_form: None,
                can_like: None,
                is_liked: None,
                is_muted: None,
                status_note: None,
            });
        }

        out
    }
}

fn find_player_rule(exe_lower: &str) -> Option<&'static PlayerRule> {
    KNOWN_DESKTOP_PLAYERS
        .iter()
        .find(|r| r.exe_lower == exe_lower)
}

fn clean_player_title(raw_title: &str, rule: &PlayerRule) -> Option<String> {
    let trimmed = raw_title.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if rule.bare_titles.iter().any(|b| lower == *b) {
        return None;
    }
    let mut cleaned = trimmed.to_string();
    for suffix in rule.strip_suffixes {
        if cleaned.to_ascii_lowercase().ends_with(&suffix.to_ascii_lowercase()) {
            cleaned = cleaned[..cleaned.len() - suffix.len()].trim().to_string();
            break;
        }
    }
    let cleaned_l = cleaned.to_ascii_lowercase();
    if cleaned.is_empty() || rule.bare_titles.iter().any(|b| cleaned_l == *b) {
        return None;
    }
    Some(cleaned)
}

#[cfg(windows)]
pub(crate) fn query_process_exe_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok && len > 0 {
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        } else {
            None
        }
    }
}

#[cfg(windows)]
struct FindWindowCtx {
    target_pid: u32,
    best: Option<(isize, String)>,
}

#[cfg(windows)]
unsafe extern "system" fn enum_player_window_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut FindWindowCtx);
    let mut win_pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
    if win_pid != ctx.target_pid {
        return BOOL(1);
    }
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return BOOL(1);
    }
    let mut buf = vec![0u16; (len + 1) as usize];
    let read = GetWindowTextW(hwnd, &mut buf);
    if read <= 0 {
        return BOOL(1);
    }
    let title = String::from_utf16_lossy(&buf[..read as usize]).trim().to_string();
    if title.is_empty() {
        return BOOL(1);
    }
    if ctx
        .best
        .as_ref()
        .is_none_or(|(_, prev)| title.len() > prev.len())
    {
        ctx.best = Some((hwnd.0 as isize, title));
    }
    BOOL(1)
}

#[cfg(windows)]
fn find_main_window_for_pid(pid: u32) -> Option<(isize, String)> {
    let mut ctx = FindWindowCtx {
        target_pid: pid,
        best: None,
    };
    unsafe {
        let _ = EnumWindows(
            Some(enum_player_window_proc),
            LPARAM(&mut ctx as *mut FindWindowCtx as isize),
        );
    }
    ctx.best
}
