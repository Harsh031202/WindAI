use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;

use crate::chrome_bridge::ChromeBridge;
use crate::icon_resolver::{detect_image_mime, IconResolver};
use crate::paths::now_ms;
use crate::types::{MediaCommand, MediaPlaybackStatus, MediaSessionItem, MediaSourceType};

#[cfg(windows)]
use windows::core::{HSTRING, Interface};
#[cfg(windows)]
use windows::Foundation::TypedEventHandler;
#[cfg(windows)]
use windows::Media::MediaPlaybackAutoRepeatMode;
#[cfg(windows)]
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as GsmtcSession,
    GlobalSystemMediaTransportControlsSessionManager as GsmtcManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as GsmtcStatus,
};
#[cfg(windows)]
use windows::Storage::Streams::{DataReader, IInputStream};
#[cfg(windows)]
use windows::Win32::Foundation::CloseHandle;
#[cfg(windows)]
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
#[cfg(windows)]
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

const DEPARTED_RETENTION_MS: i64 = 5000;
const POSITION_TICK_MS: u64 = 1000;
const COALESCE_MS: u64 = 60;
const MAX_THUMB_BYTES: usize = 4 * 1024 * 1024;
const TICKS_PER_SEC: f64 = 10_000_000.0;
const FILETIME_EPOCH_DIFF_MS: i64 = 11_644_473_600_000;

enum GsmtcMsg {
    Refresh,
    Command(MediaCommand),
    Shutdown,
}

type SessionsChangedCb = Arc<dyn Fn(Vec<MediaSessionItem>) + Send + Sync>;

struct MediaHubInner {
    native_sessions: Vec<MediaSessionItem>,
    desktop_fallback_sessions: Vec<MediaSessionItem>,
    chrome_sessions: Vec<MediaSessionItem>,
    merged_sessions: Vec<MediaSessionItem>,
    session_order: Vec<String>,
    session_last_seen: HashMap<String, i64>,
}

pub struct MediaHub {
    inner: Mutex<MediaHubInner>,
    icon_resolver: Arc<IconResolver>,
    is_quitting: Arc<AtomicBool>,
    chrome_bridge_connected: AtomicBool,
    on_sessions_changed: SessionsChangedCb,
    gsmtc_tx: Mutex<Option<Sender<GsmtcMsg>>>,
}

impl MediaHub {
    pub fn new(
        icon_resolver: Arc<IconResolver>,
        is_quitting: Arc<AtomicBool>,
        on_sessions_changed: SessionsChangedCb,
    ) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(MediaHubInner {
                native_sessions: Vec::new(),
                desktop_fallback_sessions: Vec::new(),
                chrome_sessions: Vec::new(),
                merged_sessions: Vec::new(),
                session_order: Vec::new(),
                session_last_seen: HashMap::new(),
            }),
            icon_resolver,
            is_quitting,
            chrome_bridge_connected: AtomicBool::new(false),
            on_sessions_changed,
            gsmtc_tx: Mutex::new(None),
        })
    }

    pub fn set_chrome_bridge_connected(&self, connected: bool) {
        let prev = self
            .chrome_bridge_connected
            .swap(connected, Ordering::SeqCst);
        if prev == connected || self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let ordered = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            recompute_locked(&mut g, connected)
        };
        self.emit_enriched(ordered);
    }

    pub fn start_gsmtc(self: &Arc<Self>) {
        #[cfg(windows)]
        {
            let (tx, rx) = mpsc::channel::<GsmtcMsg>();
            if let Ok(mut guard) = self.gsmtc_tx.lock() {
                *guard = Some(tx.clone());
            }
            let hub = Arc::clone(self);
            let quitting = Arc::clone(&self.is_quitting);

            thread::Builder::new()
                .name("windai-gsmtc-watcher".to_string())
                .spawn(move || {
                    run_gsmtc_thread(hub, tx, rx, quitting);
                })
                .ok();
        }
    }

    pub fn stop(&self) {
        if let Ok(guard) = self.gsmtc_tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(GsmtcMsg::Shutdown);
            }
        }
    }

    pub fn get_sessions(&self) -> Vec<MediaSessionItem> {
        self.inner
            .lock()
            .map(|g| g.merged_sessions.clone())
            .unwrap_or_default()
    }

    pub fn enrich_session(&self, mut session: MediaSessionItem) -> MediaSessionItem {
        if session.origin.as_deref() == Some("chrome-ext") {
            if let Some(ref tab_icon) = session.tab_icon_url {
                if let Some(cached) = self.icon_resolver.get_cached_image_url(tab_icon) {
                    session.app_icon_data_url = Some(cached);
                    return session;
                }
                self.icon_resolver.request_tab_icon(tab_icon);
            }
            let chrome = self.icon_resolver.get_cached_app_icon("chrome");
            if chrome.is_none() {
                self.icon_resolver.request_app_icon("chrome");
            }
            if chrome.is_some() {
                session.app_icon_data_url = chrome;
            }
            return session;
        }

        let cached = self.icon_resolver.get_cached_app_icon(&session.source_label);
        if cached.is_none() {
            self.icon_resolver.request_app_icon(&session.source_label);
        }
        if cached.is_some() {
            session.app_icon_data_url = cached;
        }
        session
    }

    pub fn update_chrome_sessions(&self, sessions: Vec<MediaSessionItem>) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let ordered = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.chrome_sessions = sessions
                .into_iter()
                .map(|mut s| {
                    s.origin = Some("chrome-ext".to_string());
                    s
                })
                .collect();
            recompute_locked(&mut g, self.chrome_bridge_connected.load(Ordering::Relaxed))
        };
        self.emit_enriched(ordered);
    }

    pub fn update_native_sessions(&self, sessions: Vec<MediaSessionItem>) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let ordered = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.native_sessions = sessions
                .into_iter()
                .map(|mut s| {
                    s.origin = Some("gsmtc".to_string());
                    s.source_type = Some(infer_desktop_source_type(&s));
                    s
                })
                .collect();
            recompute_locked(&mut g, self.chrome_bridge_connected.load(Ordering::Relaxed))
        };
        self.emit_enriched(ordered);
    }

    pub fn get_gsmtc_labels(&self) -> HashSet<String> {
        self.inner
            .lock()
            .map(|g| {
                let mut set = HashSet::new();
                for s in &g.native_sessions {
                    set.insert(s.source_label.to_ascii_lowercase());
                    set.insert(s.id.to_ascii_lowercase());
                }
                set
            })
            .unwrap_or_default()
    }

    pub fn update_desktop_fallback_sessions(&self, sessions: Vec<MediaSessionItem>) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let ordered = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.desktop_fallback_sessions = sessions;
            recompute_locked(&mut g, self.chrome_bridge_connected.load(Ordering::Relaxed))
        };
        self.emit_enriched(ordered);
    }

    pub fn prune_session(&self, session_id: &str) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let ordered = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.session_last_seen.remove(session_id);
            g.session_order.retain(|id| id != session_id);
            g.native_sessions.retain(|s| s.id != session_id);
            g.desktop_fallback_sessions.retain(|s| s.id != session_id);
            g.chrome_sessions.retain(|s| s.id != session_id);
            recompute_locked(&mut g, self.chrome_bridge_connected.load(Ordering::Relaxed))
        };
        self.emit_enriched(ordered);
    }

    pub fn send_command_with_fallback(
        &self,
        bridge: &ChromeBridge,
        fallback: &crate::desktop_media_fallback::DesktopMediaFallback,
        command: &MediaCommand,
    ) {
        match command {
            MediaCommand::PauseOthers {
                keep_session_id, ..
            } => {
                let keep_tab_id = parse_chrome_tab_id(keep_session_id);
                bridge.pause_all_chrome_media_except(keep_tab_id);
                self.send_gsmtc_command(command.clone());
                let playing_desktop_ids: Vec<String> = self
                    .inner
                    .lock()
                    .map(|g| {
                        g.desktop_fallback_sessions
                            .iter()
                            .filter(|s| s.status == MediaPlaybackStatus::Playing)
                            .map(|s| s.id.clone())
                            .collect()
                    })
                    .unwrap_or_default();
                fallback.pause_all_playing_except(keep_session_id, &playing_desktop_ids);
            }
            MediaCommand::Session {
                session_id,
                action,
                seek_sec,
            } => {
                if let Some(tab_id) = parse_chrome_tab_id(session_id) {
                    bridge.send_media_command(tab_id, action, *seek_sec);
                } else if session_id.starts_with("desktop:") {
                    if !fallback.send_command(session_id, action) {
                        self.prune_session(session_id);
                    }
                } else {
                    self.send_gsmtc_command(command.clone());
                }
            }
        }
    }

    fn send_gsmtc_command(&self, command: MediaCommand) {
        if let Ok(guard) = self.gsmtc_tx.lock() {
            if let Some(ref tx) = *guard {
                let _ = tx.send(GsmtcMsg::Command(command));
            }
        }
    }

    fn emit_enriched(&self, sessions: Vec<MediaSessionItem>) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let enriched: Vec<MediaSessionItem> = sessions
            .into_iter()
            .map(|s| self.enrich_session(s))
            .collect();
        (self.on_sessions_changed)(enriched);
    }
}

fn recompute_locked(g: &mut MediaHubInner, chrome_bridge_connected: bool) -> Vec<MediaSessionItem> {
    let suppress_chrome_gsmtc = chrome_bridge_connected || !g.chrome_sessions.is_empty();
    let mut combined: Vec<MediaSessionItem> = Vec::with_capacity(
        g.chrome_sessions.len() + g.native_sessions.len() + g.desktop_fallback_sessions.len(),
    );
    combined.extend(g.chrome_sessions.iter().cloned());
    let mut gsmtc_labels: HashSet<String> = HashSet::new();
    for s in &g.native_sessions {
        // Unconditionally suppress Windows GSMTC Chrome sessions (including hashed Chrome AUMIDs)
        // while the extension is connected so blocked feed autoplay videos (e.g. Instagram Home)
        // never leak through as raw Chrome sessions.
        if suppress_chrome_gsmtc && is_generic_chrome_gsmtc(s, &g.chrome_sessions) {
            continue;
        }
        gsmtc_labels.insert(s.source_label.to_ascii_lowercase());
        combined.push(s.clone());
    }
    for s in &g.desktop_fallback_sessions {
        let lbl = s.source_label.to_ascii_lowercase();
        if gsmtc_labels.iter().any(|g| g.contains(&lbl)) {
            continue;
        }
        combined.push(s.clone());
    }

    let now = now_ms();
    let incoming_ids: HashSet<String> = combined.iter().map(|s| s.id.clone()).collect();

    for s in &combined {
        g.session_last_seen.insert(s.id.clone(), now);
        if !g.session_order.iter().any(|id| id == &s.id) {
            g.session_order.push(s.id.clone());
        }
    }

    let last_seen = &mut g.session_last_seen;
    g.session_order.retain(|id| {
        if incoming_ids.contains(id) {
            return true;
        }
        let seen = last_seen.get(id).copied().unwrap_or(0);
        if now - seen <= DEPARTED_RETENTION_MS {
            true
        } else {
            last_seen.remove(id);
            false
        }
    });

    // Strictly preserve stable session_order — NEVER re-sort by playing status.
    let mut by_id: HashMap<String, MediaSessionItem> =
        combined.into_iter().map(|s| (s.id.clone(), s)).collect();
    let mut ordered = Vec::with_capacity(by_id.len());
    for id in &g.session_order {
        if let Some(item) = by_id.remove(id) {
            ordered.push(item);
        }
    }

    g.merged_sessions = ordered.clone();
    ordered
}

fn parse_chrome_tab_id(session_id: &str) -> Option<i64> {
    session_id.strip_prefix("chrome-tab:")?.parse::<i64>().ok()
}

fn is_known_native_media_app(id_lower: &str, label_lower: &str) -> bool {
    const NATIVE_APPS: &[&str] = &[
        "spotify",
        "vlc",
        "apple music",
        "applemusic",
        "itunes",
        "foobar",
        "musicbee",
        "tidal",
        "msedge",
        "edge",
        "firefox",
        "opera",
        "brave",
        "discord",
        "potplayer",
        "mpv",
    ];
    NATIVE_APPS
        .iter()
        .any(|app| id_lower.contains(app) || label_lower.contains(app))
}

fn is_generic_chrome_gsmtc(session: &MediaSessionItem, chrome_sessions: &[MediaSessionItem]) -> bool {
    if session.id.starts_with("chrome-tab:") {
        return false;
    }
    let id = session.id.to_ascii_lowercase();
    let label = session.source_label.to_ascii_lowercase();
    let title = session.title.trim().to_ascii_lowercase();
    let artist = session.artist.trim().to_ascii_lowercase();

    let explicit_chrome = |s: &str| {
        s.contains("chrome")
            || s.contains("chromium")
            || s.contains("google")
    };
    if explicit_chrome(&id) || explicit_chrome(&label) {
        return true;
    }

    // Never suppress recognized native desktop players / other browsers.
    if is_known_native_media_app(&id, &label) {
        return false;
    }

    // Catch hashed Chrome AUMIDs (e.g. 308046B0AF4A39CB) surfacing web apps.
    const WEB_APP_TOKENS: &[&str] = &["instagram", "youtube", "whatsapp"];
    if WEB_APP_TOKENS
        .iter()
        .any(|tok| title.contains(tok) || artist.contains(tok) || label.contains(tok))
    {
        return true;
    }
    if !title.is_empty()
        && chrome_sessions.iter().any(|cs| {
            let ct = cs.title.trim().to_ascii_lowercase();
            !ct.is_empty() && (ct == title || ct.contains(&title) || title.contains(&ct))
        })
    {
        return true;
    }
    false
}

fn infer_desktop_source_type(session: &MediaSessionItem) -> MediaSourceType {
    let id = session.id.to_ascii_lowercase();
    let label = session.source_label.to_ascii_lowercase();
    if label.contains("spotify") || id.contains("spotify") {
        MediaSourceType::Spotify
    } else if label.contains("vlc") || id.contains("vlc") {
        MediaSourceType::Vlc
    } else if label.contains("edge") || id.contains("msedge") {
        MediaSourceType::Edge
    } else if label.contains("yt music") || label.contains("youtube music") {
        MediaSourceType::Ytmusic
    } else if label.contains("youtube") {
        MediaSourceType::Youtube
    } else if label.contains("twitch") {
        MediaSourceType::Twitch
    } else {
        MediaSourceType::Other
    }
}

#[cfg(windows)]
struct SubscribedSession {
    session: GsmtcSession,
    props_token: i64,
    playback_token: i64,
    timeline_token: i64,
}

#[cfg(windows)]
fn run_gsmtc_thread(
    hub: Arc<MediaHub>,
    tx: Sender<GsmtcMsg>,
    rx: mpsc::Receiver<GsmtcMsg>,
    is_quitting: Arc<AtomicBool>,
) {
    let ro_ok = unsafe { RoInitialize(RO_INIT_MULTITHREADED).is_ok() };

    let manager = match GsmtcManager::RequestAsync().and_then(|op| op.get()) {
        Ok(m) => m,
        Err(err) => {
            eprintln!("GSMTC RequestAsync failed: {err}");
            if ro_ok {
                unsafe { RoUninitialize() };
            }
            return;
        }
    };

    let tx_mgr = tx.clone();
    let mgr_token = manager
        .SessionsChanged(&TypedEventHandler::new(move |_, _| {
            let _ = tx_mgr.send(GsmtcMsg::Refresh);
            Ok(())
        }))
        .ok();

    let mut subs: HashMap<String, SubscribedSession> = HashMap::new();
    let mut thumb_cache: HashMap<String, (String, Option<String>)> = HashMap::new();

    let mut any_playing = scan_and_publish(&hub, &manager, &tx, &mut subs, &mut thumb_cache);

    while !is_quitting.load(Ordering::Relaxed) {
        let recv_result = if any_playing {
            rx.recv_timeout(Duration::from_millis(POSITION_TICK_MS))
        } else {
            // 0% CPU wait while no GSMTC session is actively playing.
            rx.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };

        let mut need_refresh = false;
        let mut pending_cmds: Vec<MediaCommand> = Vec::new();
        let mut should_exit = false;

        match recv_result {
            Ok(GsmtcMsg::Shutdown) => should_exit = true,
            Ok(GsmtcMsg::Refresh) => need_refresh = true,
            Ok(GsmtcMsg::Command(cmd)) => pending_cmds.push(cmd),
            Err(RecvTimeoutError::Timeout) => {
                // 1000ms position tick while playing
                need_refresh = true;
            }
            Err(RecvTimeoutError::Disconnected) => should_exit = true,
        }

        // Coalesce bursty events cleanly within 60ms.
        if !should_exit && need_refresh && pending_cmds.is_empty() {
            while let Ok(extra) = rx.recv_timeout(Duration::from_millis(COALESCE_MS)) {
                match extra {
                    GsmtcMsg::Shutdown => {
                        should_exit = true;
                        break;
                    }
                    GsmtcMsg::Refresh => {}
                    GsmtcMsg::Command(cmd) => pending_cmds.push(cmd),
                }
            }
        }

        if should_exit || is_quitting.load(Ordering::Relaxed) {
            break;
        }

        for cmd in pending_cmds {
            let is_seek = matches!(
                &cmd,
                MediaCommand::Session { action, .. } if action == "seek"
            );
            execute_gsmtc_command(&hub, &manager, &cmd);
            // Avoid immediately echoing a stale pre-seek GSMTC position right after TryChangePlaybackPositionAsync.
            if !is_seek {
                need_refresh = true;
            }
        }

        if need_refresh {
            any_playing = scan_and_publish(&hub, &manager, &tx, &mut subs, &mut thumb_cache);
        }
    }

    for (_, sub) in subs.drain() {
        let _ = sub.session.RemoveMediaPropertiesChanged(sub.props_token);
        let _ = sub.session.RemovePlaybackInfoChanged(sub.playback_token);
        let _ = sub.session.RemoveTimelinePropertiesChanged(sub.timeline_token);
    }
    if let Some(tok) = mgr_token {
        let _ = manager.RemoveSessionsChanged(tok);
    }
    if ro_ok {
        unsafe { RoUninitialize() };
    }
}

#[cfg(windows)]
fn scan_and_publish(
    hub: &Arc<MediaHub>,
    manager: &GsmtcManager,
    tx: &Sender<GsmtcMsg>,
    subs: &mut HashMap<String, SubscribedSession>,
    thumb_cache: &mut HashMap<String, (String, Option<String>)>,
) -> bool {
    let Ok(list) = manager.GetSessions() else {
        return false;
    };
    let count = list.Size().unwrap_or(0);
    let running_procs = snapshot_running_process_names();

    let mut alive_raw_ids = HashSet::new();
    let mut items: Vec<MediaSessionItem> = Vec::new();
    let mut any_playing = false;

    for i in 0..count {
        let Ok(session) = list.GetAt(i) else {
            continue;
        };
        let aumid = session
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();
        if aumid.trim().is_empty() {
            continue;
        }
        let session_id = format!("gsmtc:{}", aumid.trim().to_ascii_lowercase());
        alive_raw_ids.insert(session_id.clone());

        // Subscribe to per-session change events once per session ID.
        if !subs.contains_key(&session_id) {
            let t1 = tx.clone();
            let props_token = session
                .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = t1.send(GsmtcMsg::Refresh);
                    Ok(())
                }))
                .unwrap_or(0);
            let t2 = tx.clone();
            let playback_token = session
                .PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = t2.send(GsmtcMsg::Refresh);
                    Ok(())
                }))
                .unwrap_or(0);
            let t3 = tx.clone();
            let timeline_token = session
                .TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                    let _ = t3.send(GsmtcMsg::Refresh);
                    Ok(())
                }))
                .unwrap_or(0);
            subs.insert(
                session_id.clone(),
                SubscribedSession {
                    session: session.clone(),
                    props_token,
                    playback_token,
                    timeline_token,
                },
            );
        }

        // Strict session hygiene: drop Closed/Stopped and dead backing processes.
        let Ok(info) = session.GetPlaybackInfo() else {
            continue;
        };
        let status = match info.PlaybackStatus().ok() {
            Some(GsmtcStatus::Playing) => MediaPlaybackStatus::Playing,
            Some(GsmtcStatus::Paused) => MediaPlaybackStatus::Paused,
            _ => continue,
        };

        if is_known_backing_process_dead(&aumid, &running_procs) {
            continue;
        }

        let Ok(props) = session.TryGetMediaPropertiesAsync().and_then(|op| op.get()) else {
            continue;
        };
        let title = props
            .Title()
            .map(|s| s.to_string().trim().to_string())
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let artist = props
            .Artist()
            .map(|s| s.to_string().trim().to_string())
            .unwrap_or_default();

        let thumb_key = format!("{title}|{artist}");
        let thumbnail_url = match thumb_cache.get(&session_id) {
            Some((k, v)) if k == &thumb_key => v.clone(),
            _ => {
                let fetched = props.Thumbnail().ok().and_then(|r| read_thumbnail_data_url(&r));
                thumb_cache.insert(session_id.clone(), (thumb_key, fetched.clone()));
                fetched
            }
        };

        let (mut position_sec, duration_sec, last_updated_ms) = match session.GetTimelineProperties() {
            Ok(tl) => {
                let start = tl.StartTime().map(|t| t.Duration as f64 / TICKS_PER_SEC).unwrap_or(0.0);
                let end = tl.EndTime().map(|t| t.Duration as f64 / TICKS_PER_SEC).unwrap_or(0.0);
                let pos = tl.Position().map(|t| t.Duration as f64 / TICKS_PER_SEC).unwrap_or(0.0);
                let dur = (end - start).max(0.0);
                let clamped_pos = (pos - start).max(0.0);
                let updated = tl
                    .LastUpdatedTime()
                    .ok()
                    .map(|dt| (dt.UniversalTime / 10_000) - FILETIME_EPOCH_DIFF_MS)
                    .filter(|&ms| ms > 946_684_800_000 && ms < 4_102_444_800_000)
                    .unwrap_or_else(now_ms);
                (clamped_pos, dur, updated)
            }
            Err(_) => (0.0, 0.0, now_ms()),
        };

        let now = now_ms();
        if status == MediaPlaybackStatus::Playing && last_updated_ms < now {
            let delta = ((now - last_updated_ms) as f64 / 1000.0).clamp(0.0, 3600.0);
            position_sec += delta;
        }
        if duration_sec > 0.0 {
            position_sec = position_sec.clamp(0.0, duration_sec);
        }

        let (can_next, can_prev, can_seek) = info
            .Controls()
            .map(|c| {
                (
                    c.IsNextEnabled().unwrap_or(true),
                    c.IsPreviousEnabled().unwrap_or(true),
                    c.IsPlaybackPositionEnabled().unwrap_or(duration_sec > 0.0),
                )
            })
            .unwrap_or((true, true, duration_sec > 0.0));

        if status == MediaPlaybackStatus::Playing {
            any_playing = true;
        }

        items.push(MediaSessionItem {
            id: session_id,
            origin: Some("gsmtc".to_string()),
            source_type: None,
            source_label: format_source_app_name(&aumid),
            title,
            artist,
            status,
            position_sec,
            duration_sec,
            last_updated_ms: now,
            thumbnail_url,
            tab_icon_url: None,
            app_icon_data_url: None,
            can_next: Some(can_next),
            can_prev: Some(can_prev),
            can_seek: Some(can_seek),
            has_timeline: None,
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

    // Revoke event subscriptions for departed sessions.
    let departed: Vec<String> = subs
        .keys()
        .filter(|id| !alive_raw_ids.contains(*id))
        .cloned()
        .collect();
    for id in departed {
        if let Some(sub) = subs.remove(&id) {
            let _ = sub.session.RemoveMediaPropertiesChanged(sub.props_token);
            let _ = sub.session.RemovePlaybackInfoChanged(sub.playback_token);
            let _ = sub.session.RemoveTimelinePropertiesChanged(sub.timeline_token);
        }
        thumb_cache.remove(&id);
    }

    hub.update_native_sessions(items);
    any_playing
}

#[cfg(windows)]
fn execute_gsmtc_command(hub: &Arc<MediaHub>, manager: &GsmtcManager, command: &MediaCommand) {
    let Ok(list) = manager.GetSessions() else {
        return;
    };
    let count = list.Size().unwrap_or(0);

    match command {
        MediaCommand::PauseOthers {
            keep_session_id, ..
        } => {
            let keep_lower = keep_session_id.to_ascii_lowercase();
            for i in 0..count {
                let Ok(session) = list.GetAt(i) else {
                    continue;
                };
                let aumid = session
                    .SourceAppUserModelId()
                    .map(|s| s.to_string().trim().to_ascii_lowercase())
                    .unwrap_or_default();
                let id = format!("gsmtc:{aumid}");
                if id == keep_lower {
                    continue;
                }
                let _ = session.TryPauseAsync().and_then(|op| op.get());
            }
        }
        MediaCommand::Session {
            session_id,
            action,
            seek_sec,
        } => {
            let target_lower = session_id.to_ascii_lowercase();
            let mut matched: Option<(GsmtcSession, String)> = None;
            for i in 0..count {
                let Ok(session) = list.GetAt(i) else {
                    continue;
                };
                let aumid = session
                    .SourceAppUserModelId()
                    .map(|s| s.to_string().trim().to_string())
                    .unwrap_or_default();
                let id = format!("gsmtc:{}", aumid.to_ascii_lowercase());
                if id == target_lower {
                    matched = Some((session, aumid));
                    break;
                }
            }

            let Some((session, aumid)) = matched else {
                // Reactive click-to-prune: session already vanished from GSMTC.
                hub.prune_session(session_id);
                return;
            };

            let ok = match action.as_str() {
                "toggle" => session
                    .TryTogglePlayPauseAsync()
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                "play" => session
                    .TryPlayAsync()
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                "pause" => session
                    .TryPauseAsync()
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                "next" => session
                    .TrySkipNextAsync()
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                "previous" => session
                    .TrySkipPreviousAsync()
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                "seek" => {
                    let secs = seek_sec.unwrap_or(0.0).max(0.0);
                    let ticks = (secs * TICKS_PER_SEC).round() as i64;
                    session
                        .TryChangePlaybackPositionAsync(ticks)
                        .and_then(|op| op.get())
                        .unwrap_or(false)
                }
                "shuffle-on" | "shuffle-off" => session
                    .TryChangeShuffleActiveAsync(action == "shuffle-on")
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                "repeat-on" | "repeat-off" => session
                    .TryChangeAutoRepeatModeAsync(if action == "repeat-on" { MediaPlaybackAutoRepeatMode::Track } else { MediaPlaybackAutoRepeatMode::None })
                    .and_then(|op| op.get())
                    .unwrap_or(false),
                _ => true,
            };

            // Reactive click-to-prune if control failed and session/process is dead.
            if !ok {
                let running_procs = snapshot_running_process_names();
                let dead_status = session
                    .GetPlaybackInfo()
                    .and_then(|i| i.PlaybackStatus())
                    .map(|s| matches!(s, GsmtcStatus::Closed | GsmtcStatus::Stopped))
                    .unwrap_or(true);
                if dead_status || is_known_backing_process_dead(&aumid, &running_procs) {
                    hub.prune_session(session_id);
                }
            }
        }
    }
}

#[cfg(windows)]
fn read_thumbnail_data_url(
    thumb_ref: &windows::Storage::Streams::IRandomAccessStreamReference,
) -> Option<String> {
    let stream = thumb_ref.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()? as usize;
    if size == 0 || size > MAX_THUMB_BYTES {
        let _ = stream.Close();
        return None;
    }

    let content_type = stream
        .ContentType()
        .ok()
        .map(|s| s.to_string().trim().to_ascii_lowercase())
        .unwrap_or_default();

    let input: IInputStream = stream.cast().ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()? as usize;
    if loaded == 0 {
        let _ = reader.Close();
        let _ = stream.Close();
        return None;
    }
    let mut buf = vec![0u8; loaded];
    reader.ReadBytes(&mut buf).ok()?;
    let _ = reader.Close();
    let _ = stream.Close();

    let mime = if content_type.starts_with("image/") {
        content_type
    } else {
        detect_image_mime(&buf).unwrap_or("image/png").to_string()
    };
    Some(format!("data:{mime};base64,{}", BASE64.encode(&buf)))
}

#[cfg(windows)]
fn snapshot_running_process_names() -> HashSet<String> {
    let mut set = HashSet::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return set;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                set.insert(name);
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
    set
}

#[cfg(windows)]
fn is_known_backing_process_dead(aumid: &str, running: &HashSet<String>) -> bool {
    let lower = aumid.to_ascii_lowercase();
    let expected_exes: &[&str] = if lower.contains("spotify") {
        &["spotify.exe"]
    } else if lower.contains("vlc") {
        &["vlc.exe"]
    } else if lower.contains("msedge") {
        &["msedge.exe"]
    } else if lower.contains("firefox") {
        &["firefox.exe"]
    } else if lower.contains("brave") {
        &["brave.exe"]
    } else if lower.contains("chrome") {
        &["chrome.exe"]
    } else if lower.contains("wmplayer") {
        &["wmplayer.exe"]
    } else {
        return false;
    };

    !expected_exes.iter().any(|exe| running.contains(*exe))
}

#[cfg(windows)]
fn format_source_app_name(raw_id: &str) -> String {
    let lower = raw_id.to_ascii_lowercase();
    if lower.contains("chrome") {
        return "Chrome".to_string();
    }
    if lower.contains("msedge") || lower.contains("edge") {
        return "Edge".to_string();
    }
    if lower.contains("firefox") {
        return "Firefox".to_string();
    }
    if lower.contains("spotify") {
        return "Spotify".to_string();
    }
    if lower.contains("vlc") {
        return "VLC".to_string();
    }
    if lower.contains("applemusic") || lower.contains("itunes") {
        return "Apple Music".to_string();
    }
    if lower.contains("zunemusic")
        || lower.contains("microsoft.media")
        || lower.contains("mediaplayer")
    {
        return "Media Player".to_string();
    }
    if lower.contains("brave") {
        return "Brave".to_string();
    }
    if lower.contains("tidal") {
        return "TIDAL".to_string();
    }

    let mut clean = raw_id.trim();
    if let Some((left, _)) = clean.split_once('!') {
        clean = left;
    }
    if let Some((left, _)) = clean.split_once('_') {
        clean = left;
    }
    if clean.contains('\\') || clean.contains('/') {
        let file = clean.rsplit(['\\', '/']).next().unwrap_or(clean);
        return file.strip_suffix(".exe").unwrap_or(file).to_string();
    }
    if let Some(last) = clean.rsplit('.').next() {
        if !last.is_empty() {
            return last.to_string();
        }
    }
    let _ = HSTRING::new();
    if clean.is_empty() {
        "Media".to_string()
    } else {
        clean.to_string()
    }
}
