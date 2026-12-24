use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tauri_plugin_opener::OpenerExt;
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

use crate::icon_resolver::{
    is_dynamic_badge_favicon_host, normalize_domain_host, IconResolver,
};
use crate::media_hub::MediaHub;
use crate::notif_watcher::compute_reply_capability;
use crate::paths::now_ms;
use crate::tray;
use crate::types::{
    AlertPayload, ChromeDownloadItem, ChromeDownloadsState, ChromeSiteCategory, DownloadCommand,
    DownloadCommandAction, DownloadState, MediaPlaybackStatus, MediaSessionItem, MediaSourceType,
    NotificationActionKind, NotificationActionTarget, NotificationItem, NotificationReplyMeta,
    NotificationReplyResult,
};

const BRIDGE_ADDR: &str = "127.0.0.1:48923";
const MAX_WS_PAYLOAD_BYTES: usize = 256 * 1024;
const DISCONNECT_CLEAR_MS: u64 = 3000;
const SIM_DOWNLOAD_ID: i64 = -9001;
const SIM_TOTAL_BYTES: f64 = 48.5 * 1024.0 * 1024.0;
const SIM_DURATION_MS: u64 = 6000;
const SIM_TICK_MS: u64 = 250;

type WebNotificationCb = Arc<dyn Fn(NotificationItem) + Send + Sync>;
type EnrichResultCb = Arc<
    dyn Fn(String, Option<String>, Option<String>, Option<String>, Option<i64>, Option<String>)
        + Send
        + Sync,
>;
type GmailEnrichResultCb = Arc<
    dyn Fn(
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        ) + Send
        + Sync,
>;
type GmailDomNotifCb = Arc<dyn Fn(NotificationItem, Option<String>) + Send + Sync>;

pub struct OpenNotifAck {
    pub handled: bool,
    pub tab_found: bool,
    pub matched: bool,
    pub method: String,
}

impl OpenNotifAck {
    pub fn unhandled(method: &str) -> Self {
        Self {
            handled: false,
            tab_found: false,
            matched: false,
            method: method.to_string(),
        }
    }
}

struct BridgeInner {
    clients: HashMap<u64, mpsc::UnboundedSender<String>>,
    last_client_id: Option<u64>,
    chrome_items: Vec<ChromeDownloadItem>,
    chrome_media_sessions: Vec<MediaSessionItem>,
    origin_favicons: HashMap<String, String>,
    prev_states: HashMap<i64, DownloadState>,
    seen_active_ids: HashSet<i64>,
    dismissed_ids: HashSet<i64>,
    sim_item: Option<ChromeDownloadItem>,
    sim_elapsed_ms: u64,
    sim_generation: u64,
    disconnect_generation: u64,
}

const REPLY_ID_TTL_MS: i64 = 60_000;
const MAX_DEBUG_LOG_BYTES: u64 = 200 * 1024;

fn append_rotating_debug_log(filename: &str, line: &str) {
    use std::io::Write;
    let dir = crate::paths::windai_appdata_dir();
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join(filename);
    let truncate = std::fs::metadata(&path)
        .map(|m| m.len() >= MAX_DEBUG_LOG_BYTES)
        .unwrap_or(false);
    let open = if truncate {
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&path)
    } else {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
    };
    if let Ok(mut f) = open {
        let _ = writeln!(f, "[{}] {line}", now_ms());
    }
}

pub fn log_reply_debug(line: &str) {
    append_rotating_debug_log("reply-debug.log", line);
}

pub fn log_notif_debug_ext(line: &str) {
    append_rotating_debug_log("notif-debug.log", line);
}

pub struct ChromeBridge {
    app: AppHandle,
    media_hub: Arc<MediaHub>,
    icon_resolver: Arc<IconResolver>,
    is_quitting: Arc<AtomicBool>,
    suppress_native_web_notifs: Arc<AtomicBool>,
    app_started_at: i64,
    next_client_id: AtomicU64,
    on_web_notification: Mutex<Option<WebNotificationCb>>,
    on_enrich_result: Mutex<Option<EnrichResultCb>>,
    on_gmail_enrich_result: Mutex<Option<GmailEnrichResultCb>>,
    on_gmail_dom_notif: Mutex<Option<GmailDomNotifCb>>,
    pending_replies: Mutex<HashMap<String, tokio::sync::oneshot::Sender<NotificationReplyResult>>>,
    pending_open_acks: Mutex<HashMap<String, tokio::sync::oneshot::Sender<OpenNotifAck>>>,
    handled_reply_ids: Mutex<HashMap<String, i64>>,
    inner: Mutex<BridgeInner>,
}

pub(crate) fn extract_gmail_account_index(url: &str) -> Option<u8> {
    let lower = url.to_ascii_lowercase();
    let idx = lower.find("/mail/u/")?;
    let rest = &lower[idx + "/mail/u/".len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u8>().ok()
}

pub(crate) fn extract_gmail_message_id(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let idx = lower.find("message_id=")?;
    let rest = &url[idx + "message_id=".len()..];
    let hex: String = rest.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
    if hex.is_empty() {
        None
    } else {
        Some(hex)
    }
}

/// Telegram Web K peer id (`123` user, `-123` chat/channel) from a notification tag:
/// `peer-123` (service-worker push) or `u123_…` / `s123_…` / `c123_…` / `g123` (in-page).
/// Web A tags are bare message ids, so plain digits are deliberately rejected.
pub(crate) fn telegram_peer_from_tag(tag: &str) -> Option<String> {
    let (sign, id) = if let Some(rest) = tag.strip_prefix("peer") {
        match rest.strip_prefix('-') {
            Some(id) => ("-", id),
            None => ("", rest),
        }
    } else if let Some(rest) = tag.strip_prefix('u') {
        ("", rest)
    } else {
        ("-", tag.strip_prefix(['s', 'c', 'g'])?)
    };
    let id = id.split('_').next().unwrap_or("");
    (!id.is_empty() && id.chars().all(|c| c.is_ascii_digit())).then(|| format!("{sign}{id}"))
}

/// Same, from Chrome's toast `launch` string (`…|p#https://web.telegram.org/#1<tag>`; `#1` = tagged).
pub(crate) fn telegram_peer_from_launch(launch: &str) -> Option<String> {
    telegram_peer_from_tag(launch.rsplit_once('#')?.1.strip_prefix('1')?)
}

pub(crate) fn extract_ig_thread_id(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let idx = lower.find("/direct/t/")?;
    let rest = &url[idx + "/direct/t/".len()..];
    let tid: String = rest
        .chars()
        .take_while(|c| *c != '/' && *c != '?' && *c != '#')
        .collect();
    let trimmed = tid.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

impl ChromeBridge {
    pub fn new(
        app: AppHandle,
        media_hub: Arc<MediaHub>,
        icon_resolver: Arc<IconResolver>,
        is_quitting: Arc<AtomicBool>,
        suppress_native_web_notifs: Arc<AtomicBool>,
        app_started_at: i64,
    ) -> Arc<Self> {
        Arc::new(Self {
            app,
            media_hub,
            icon_resolver,
            is_quitting,
            suppress_native_web_notifs,
            app_started_at,
            next_client_id: AtomicU64::new(1),
            on_web_notification: Mutex::new(None),
            on_enrich_result: Mutex::new(None),
            on_gmail_enrich_result: Mutex::new(None),
            on_gmail_dom_notif: Mutex::new(None),
            pending_replies: Mutex::new(HashMap::new()),
            pending_open_acks: Mutex::new(HashMap::new()),
            handled_reply_ids: Mutex::new(HashMap::new()),
            inner: Mutex::new(BridgeInner {
                clients: HashMap::new(),
                last_client_id: None,
                chrome_items: Vec::new(),
                chrome_media_sessions: Vec::new(),
                origin_favicons: HashMap::new(),
                prev_states: HashMap::new(),
                seen_active_ids: HashSet::new(),
                dismissed_ids: HashSet::new(),
                sim_item: None,
                sim_elapsed_ms: 0,
                sim_generation: 0,
                disconnect_generation: 0,
            }),
        })
    }

    pub fn broadcast_windai_status(&self, suppress_native_web_notifs: bool) {
        let msg = json!({
            "type": "windai-status",
            "suppressNativeWebNotifs": suppress_native_web_notifs,
        })
        .to_string();
        self.broadcast(&msg);
    }

    pub async fn send_quick_reply(
        &self,
        meta: &NotificationReplyMeta,
        text: &str,
    ) -> NotificationReplyResult {
        if !self.is_connected() {
            return NotificationReplyResult {
                ok: false,
                error: Some("Chrome bridge disconnected".to_string()),
                reason: Some("bridge-offline".to_string()),
            };
        }
        let request_id = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        if let Ok(mut seen) = self.handled_reply_ids.lock() {
            seen.retain(|_, ts| now - *ts <= REPLY_ID_TTL_MS);
            if seen.contains_key(&request_id) {
                log_reply_debug(&format!("req={request_id} duplicate-blocked-rust"));
                return NotificationReplyResult {
                    ok: false,
                    error: Some("Duplicate reply blocked".to_string()),
                    reason: Some("duplicate".to_string()),
                };
            }
            seen.insert(request_id.clone(), now);
        }
        let (tx, rx) = tokio::sync::oneshot::channel::<NotificationReplyResult>();
        if let Ok(mut pending) = self.pending_replies.lock() {
            pending.insert(request_id.clone(), tx);
        }

        let mut payload = json!({
            "type": "web-quick-reply",
            "requestId": request_id,
            "platform": meta.platform,
            "senderName": meta.sender_name,
            "origin": meta.origin,
            "text": text,
        });
        if let Some(tid) = meta.tab_id {
            payload["tabId"] = json!(tid);
        }
        if let Some(ref thread_id) = meta.thread_id {
            if !thread_id.trim().is_empty() {
                payload["threadId"] = json!(thread_id.trim());
            }
        }
        if let Some(ref tag) = meta.tag {
            if !tag.trim().is_empty() {
                payload["tag"] = json!(tag.trim());
            }
        }
        // Strictly send to ONE newest WS client — never broadcast replies to multiple sockets!
        let sent = self.send_to_primary_client(&payload.to_string());
        if !sent {
            if let Ok(mut pending) = self.pending_replies.lock() {
                pending.remove(&request_id);
            }
            log_reply_debug(&format!("req={request_id} no-primary-ws-client"));
            return NotificationReplyResult {
                ok: false,
                error: Some("Chrome bridge disconnected".to_string()),
                reason: Some("bridge-offline".to_string()),
            };
        }
        log_reply_debug(&format!(
            "req={request_id} dispatch plat={:?} target={:?} tab={:?} thread={:?}",
            meta.platform, meta.sender_name, meta.tab_id, meta.thread_id
        ));

        match tokio::time::timeout(Duration::from_millis(12000), rx).await {
            Ok(Ok(res)) => {
                log_reply_debug(&format!(
                    "req={request_id} result ok={} reason={:?} err={:?}",
                    res.ok, res.reason, res.error
                ));
                res
            }
            Ok(Err(_)) => NotificationReplyResult {
                ok: false,
                error: Some("Reply channel closed".to_string()),
                reason: Some("closed".to_string()),
            },
            Err(_) => {
                if let Ok(mut pending) = self.pending_replies.lock() {
                    pending.remove(&request_id);
                }
                log_reply_debug(&format!("req={request_id} result=timeout"));
                NotificationReplyResult {
                    ok: false,
                    error: Some("Reply timed out".to_string()),
                    reason: Some("timeout".to_string()),
                }
            }
        }
    }

    pub fn set_web_notification_handler(&self, cb: WebNotificationCb) {
        if let Ok(mut g) = self.on_web_notification.lock() {
            *g = Some(cb);
        }
    }

    pub fn set_enrich_result_handler(&self, cb: EnrichResultCb) {
        if let Ok(mut g) = self.on_enrich_result.lock() {
            *g = Some(cb);
        }
    }

    pub fn set_gmail_enrich_result_handler(&self, cb: GmailEnrichResultCb) {
        if let Ok(mut g) = self.on_gmail_enrich_result.lock() {
            *g = Some(cb);
        }
    }

    pub fn set_gmail_dom_notif_handler(&self, cb: GmailDomNotifCb) {
        if let Ok(mut g) = self.on_gmail_dom_notif.lock() {
            *g = Some(cb);
        }
    }

    pub fn request_enrich_gmail_notif(
        &self,
        notification_id: &str,
        sender_name: &str,
        subject: &str,
        body: &str,
        tab_id: Option<i64>,
    ) {
        if !self.is_connected() {
            return;
        }
        let mut payload = json!({
            "type": "enrich-gmail-notif",
            "requestId": uuid::Uuid::new_v4().to_string(),
            "notificationId": notification_id,
            "senderName": sender_name,
            "subject": subject,
            "body": body,
        });
        if let Some(tid) = tab_id {
            payload["tabId"] = json!(tid);
        }
        let _ = self.send_to_primary_client(&payload.to_string());
    }

    pub fn request_enrich_web_notification(
        &self,
        notification_id: &str,
        platform: &str,
        sender_name: &str,
        body: &str,
        tab_id: Option<i64>,
    ) {
        if !self.is_connected() {
            return;
        }
        let mut payload = json!({
            "type": "enrich-web-notification",
            "requestId": uuid::Uuid::new_v4().to_string(),
            "notificationId": notification_id,
            "platform": platform,
            "senderName": sender_name,
            "body": body,
        });
        if let Some(tid) = tab_id {
            payload["tabId"] = json!(tid);
        }
        let _ = self.send_to_primary_client(&payload.to_string());
    }

    pub fn request_enrich_instagram_notif(
        &self,
        notification_id: &str,
        title: &str,
        body: &str,
        launch_url: Option<&str>,
        tab_id: Option<i64>,
    ) {
        if !self.is_connected() {
            return;
        }
        let mut payload = json!({
            "type": "enrich-instagram-notif",
            "requestId": uuid::Uuid::new_v4().to_string(),
            "notificationId": notification_id,
            "title": title,
            "body": body,
        });
        if let Some(url) = launch_url {
            if !url.trim().is_empty() {
                payload["launchUrl"] = json!(url.trim());
            }
        }
        if let Some(tid) = tab_id {
            payload["tabId"] = json!(tid);
        }
        let _ = self.send_to_primary_client(&payload.to_string());
    }

    pub fn is_connected(&self) -> bool {
        self.inner
            .lock()
            .map(|g| !g.clients.is_empty())
            .unwrap_or(false)
    }

    pub fn get_origin_favicon(&self, domain_or_origin: &str) -> Option<String> {
        let host = normalize_domain_host(domain_or_origin)?;
        if is_dynamic_badge_favicon_host(&host) {
            return None;
        }
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.origin_favicons.get(&host).cloned())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn open_notif_target(
        &self,
        app: &str,
        notification_id: Option<&str>,
        domain: Option<&str>,
        launch_url: Option<&str>,
        click_url: Option<&str>,
        thread_id: Option<&str>,
        account_index: Option<u8>,
        sender_name: Option<&str>,
        body: Option<&str>,
        email_subject: Option<&str>,
    ) -> OpenNotifAck {
        if !self.is_connected() {
            return OpenNotifAck::unhandled("bridge-offline");
        }
        let request_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = tokio::sync::oneshot::channel::<OpenNotifAck>();
        if let Ok(mut pending) = self.pending_open_acks.lock() {
            pending.insert(request_id.clone(), tx);
        }

        let mut payload = json!({
            "type": "open-notif-target",
            "id": request_id,
            "app": app,
        });
        if let Some(nid) = notification_id.map(str::trim).filter(|s| !s.is_empty()) {
            payload["notificationId"] = json!(nid);
        }
        if let Some(d) = domain.map(str::trim).filter(|s| !s.is_empty()) {
            payload["domain"] = json!(d);
        }
        if let Some(l) = launch_url.map(str::trim).filter(|s| !s.is_empty()) {
            payload["launchUrl"] = json!(l);
        }
        if let Some(u) = click_url.map(str::trim).filter(|s| !s.is_empty()) {
            payload["clickUrl"] = json!(u);
        }
        if let Some(tid) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
            payload["threadId"] = json!(tid);
        }
        if let Some(acct) = account_index {
            payload["accountIndex"] = json!(acct);
        }
        if let Some(sn) = sender_name.map(str::trim).filter(|s| !s.is_empty()) {
            payload["senderName"] = json!(sn);
        }
        if let Some(b) = body.map(str::trim).filter(|s| !s.is_empty()) {
            payload["body"] = json!(b);
        }
        if let Some(subj) = email_subject.map(str::trim).filter(|s| !s.is_empty()) {
            payload["emailSubject"] = json!(subj);
        }

        let sent = self.send_to_primary_client(&payload.to_string());
        if !sent {
            if let Ok(mut pending) = self.pending_open_acks.lock() {
                pending.remove(&request_id);
            }
            return OpenNotifAck::unhandled("no-primary-ws");
        }

        let timeout_ms = if app.eq_ignore_ascii_case("Instagram") {
            1200
        } else if app.eq_ignore_ascii_case("Telegram") {
            2500
        } else {
            700
        };
        match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(ack)) => ack,
            Ok(Err(_)) => OpenNotifAck::unhandled("channel-closed"),
            Err(_) => {
                if let Ok(mut pending) = self.pending_open_acks.lock() {
                    pending.remove(&request_id);
                }
                OpenNotifAck::unhandled("timeout")
            }
        }
    }

    pub fn focus_or_open_url(
        &self,
        tab_id: Option<i64>,
        url: Option<&str>,
        origin: Option<&str>,
    ) {
        let mut payload = json!({
            "type": "focus-or-open-url",
        });
        if let Some(tid) = tab_id {
            payload["tabId"] = json!(tid);
        }
        if let Some(u) = url {
            if !u.trim().is_empty() {
                payload["url"] = json!(u.trim());
            }
        }
        if let Some(o) = origin {
            if !o.trim().is_empty() {
                payload["origin"] = json!(o.trim());
            }
        }
        self.broadcast(&payload.to_string());
    }

    pub fn start(self: &Arc<Self>) {
        let bridge = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let listener = match TcpListener::bind(BRIDGE_ADDR).await {
                Ok(l) => l,
                Err(err) => {
                    eprintln!("Chrome bridge WebSocket port {BRIDGE_ADDR} unavailable: {err}");
                    return;
                }
            };

            while !bridge.is_quitting.load(Ordering::Relaxed) {
                let Ok((stream, addr)) = listener.accept().await else {
                    continue;
                };
                if bridge.is_quitting.load(Ordering::Relaxed) {
                    break;
                }
                if !addr.ip().is_loopback() {
                    continue;
                }

                let conn_bridge = Arc::clone(&bridge);
                tauri::async_runtime::spawn(async move {
                    let mut config = WebSocketConfig::default();
                    config.max_message_size = Some(MAX_WS_PAYLOAD_BYTES);
                    config.max_frame_size = Some(MAX_WS_PAYLOAD_BYTES);

                    let Ok(ws_stream) =
                        tokio_tungstenite::accept_async_with_config(stream, Some(config)).await
                    else {
                        return;
                    };

                    let (mut sink, mut stream) = ws_stream.split();
                    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
                    let client_id = conn_bridge.next_client_id.fetch_add(1, Ordering::Relaxed);

                    let init_msg = json!({
                        "type": "bridge-init",
                        "sinceMs": conn_bridge.app_started_at,
                        "suppressNativeWebNotifs": conn_bridge.suppress_native_web_notifs.load(Ordering::Relaxed),
                    })
                    .to_string();
                    let sync_msg = json!({ "type": "request-sync" }).to_string();
                    let _ = tx.send(init_msg);
                    let _ = tx.send(sync_msg);

                    {
                        if let Ok(mut g) = conn_bridge.inner.lock() {
                            g.disconnect_generation = g.disconnect_generation.wrapping_add(1);
                            g.clients.insert(client_id, tx);
                            g.last_client_id = Some(client_id);
                        }
                    }
                    conn_bridge.media_hub.set_chrome_bridge_connected(true);
                    conn_bridge.emit_state();

                    let writer = tauri::async_runtime::spawn(async move {
                        while let Some(msg) = rx.recv().await {
                            if sink.send(Message::Text(msg.into())).await.is_err() {
                                break;
                            }
                        }
                    });

                    while let Some(frame) = stream.next().await {
                        if conn_bridge.is_quitting.load(Ordering::Relaxed) {
                            break;
                        }
                        match frame {
                            Ok(Message::Text(text)) => {
                                conn_bridge.handle_ws_message(text.as_str());
                            }
                            Ok(Message::Binary(bin)) => {
                                if let Ok(text) = std::str::from_utf8(&bin) {
                                    conn_bridge.handle_ws_message(text);
                                }
                            }
                            Ok(Message::Close(_)) => break,
                            Ok(_) => {}
                            Err(_) => break,
                        }
                    }

                    writer.abort();
                    conn_bridge.handle_client_disconnect(client_id);
                });
            }
        });
    }

    pub fn get_state(&self) -> ChromeDownloadsState {
        let Ok(g) = self.inner.lock() else {
            return ChromeDownloadsState {
                items: Vec::new(),
                bridge_connected: false,
                chrome_media_count: 0,
            };
        };
        build_state_locked(&g, self.icon_resolver.get_cached_app_icon("chrome").as_deref())
    }

    pub fn send_media_command(&self, tab_id: i64, action: &str, seek_sec: Option<f64>) {
        let mut payload = json!({
            "type": "media-command",
            "tabId": tab_id,
            "action": action,
        });
        if let Some(sec) = seek_sec {
            if sec.is_finite() && sec >= 0.0 {
                payload["seekSec"] = json!(sec);
            }
        }
        self.broadcast(&payload.to_string());
    }

    pub fn pause_all_chrome_media_except(&self, keep_tab_id: Option<i64>) {
        let payload = json!({
            "type": "media-pause-all-except",
            "keepTabId": keep_tab_id.unwrap_or(-1),
        });
        self.broadcast(&payload.to_string());
    }

    pub fn send_command(self: &Arc<Self>, command: &DownloadCommand) {
        let action = command.action;
        let download_id = command.download_id;

        if action == DownloadCommandAction::Dismiss {
            if let Ok(mut g) = self.inner.lock() {
                if download_id == SIM_DOWNLOAD_ID {
                    g.sim_generation = g.sim_generation.wrapping_add(1);
                    g.sim_item = None;
                } else {
                    g.dismissed_ids.insert(download_id);
                }
            }
            self.emit_state();
            return;
        }

        if download_id == SIM_DOWNLOAD_ID {
            self.handle_sim_command(action);
            return;
        }

        let target_path = self.inner.lock().ok().and_then(|g| {
            g.chrome_items
                .iter()
                .find(|item| item.id == download_id)
                .map(|item| item.full_path.clone())
        });

        match action {
            DownloadCommandAction::Open => {
                if let Some(path) = target_path {
                    if !path.is_empty() && Path::new(&path).exists() {
                        let _ = self.app.opener().open_path(path, None::<&str>);
                        return;
                    }
                }
                self.broadcast(
                    &json!({ "action": "open", "downloadId": download_id }).to_string(),
                );
            }
            DownloadCommandAction::ShowInFolder => {
                if let Some(path) = target_path {
                    if !path.is_empty() && Path::new(&path).exists() {
                        let win_path = path.replace('/', "\\");
                        let _ = Command::new("explorer.exe")
                            .arg(format!("/select,{win_path}"))
                            .spawn();
                        return;
                    }
                }
                self.broadcast(
                    &json!({ "action": "show", "downloadId": download_id }).to_string(),
                );
            }
            DownloadCommandAction::Pause => {
                self.broadcast(
                    &json!({ "action": "pause", "downloadId": download_id }).to_string(),
                );
            }
            DownloadCommandAction::Resume => {
                self.broadcast(
                    &json!({ "action": "resume", "downloadId": download_id }).to_string(),
                );
            }
            DownloadCommandAction::Cancel => {
                self.broadcast(
                    &json!({ "action": "cancel", "downloadId": download_id }).to_string(),
                );
            }
            DownloadCommandAction::Dismiss => {}
        }
    }

    pub fn simulate_download(self: &Arc<Self>) {
        let gen = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.sim_generation = g.sim_generation.wrapping_add(1);
            let gen = g.sim_generation;
            g.sim_elapsed_ms = 0;
            g.sim_item = Some(ChromeDownloadItem {
                id: SIM_DOWNLOAD_ID,
                filename: "WindAI-Installer-v2.exe".to_string(),
                full_path: String::new(),
                url: "https://releases.windai.app/WindAI-Installer-v2.exe".to_string(),
                state: DownloadState::InProgress,
                paused: false,
                bytes_received: 0.0,
                total_bytes: SIM_TOTAL_BYTES,
                progress: 0.0,
                speed_bps: (5.4_f64 * 1024.0 * 1024.0).round(),
                eta_sec: Some(6),
                started_at: now_ms(),
                finished_at: None,
                app_icon_data_url: None,
            });
            g.prev_states.insert(SIM_DOWNLOAD_ID, DownloadState::InProgress);
            gen
        };
        self.emit_state();

        let bridge = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(SIM_TICK_MS)).await;
                if bridge.is_quitting.load(Ordering::Relaxed) {
                    break;
                }

                let (state_opt, alert_opt, keep_going) = {
                    let Ok(mut g) = bridge.inner.lock() else {
                        break;
                    };
                    if g.sim_generation != gen {
                        break;
                    }
                    let Some(cur) = g.sim_item.clone() else {
                        break;
                    };
                    if cur.state != DownloadState::InProgress {
                        break;
                    }
                    if cur.paused {
                        (None, None, true)
                    } else {
                        g.sim_elapsed_ms = (g.sim_elapsed_ms + SIM_TICK_MS).min(SIM_DURATION_MS);
                        let t = g.sim_elapsed_ms as f64 / SIM_DURATION_MS as f64;
                        let fraction = if t < 1.0 {
                            t.powf(0.92).min(0.99)
                        } else {
                            1.0
                        };
                        let bytes_received = (fraction * SIM_TOTAL_BYTES).round();
                        let speed_wave = 1.0 + 0.35 * (t * std::f64::consts::PI).sin();
                        let speed_bps = if t >= 1.0 {
                            0.0
                        } else {
                            (8.2 * 1024.0 * 1024.0 * speed_wave).round()
                        };
                        let remaining = (SIM_TOTAL_BYTES - bytes_received).max(0.0);
                        let eta_sec = if t >= 1.0 {
                            Some(0)
                        } else {
                            Some((remaining / speed_bps.max(1.0)).ceil().max(1.0) as i64)
                        };

                        if t >= 1.0 {
                            let finished_at = now_ms();
                            let completed = ChromeDownloadItem {
                                id: cur.id,
                                filename: cur.filename.clone(),
                                full_path: cur.full_path.clone(),
                                url: cur.url.clone(),
                                state: DownloadState::Complete,
                                paused: false,
                                bytes_received: SIM_TOTAL_BYTES,
                                total_bytes: SIM_TOTAL_BYTES,
                                progress: 100.0,
                                speed_bps: 0.0,
                                eta_sec: Some(0),
                                started_at: cur.started_at,
                                finished_at: Some(finished_at),
                                app_icon_data_url: None,
                            };
                            let chrome_icon = bridge.icon_resolver.get_cached_app_icon("chrome");
                            let alert = AlertPayload::Download {
                                id: format!("dl:{}:{}", completed.id, finished_at),
                                download_id: completed.id,
                                filename: completed.filename.clone(),
                                full_path: completed.full_path.clone(),
                                total_bytes: completed.total_bytes,
                                state: DownloadState::Complete,
                                timestamp: finished_at,
                                app_icon_data_url: chrome_icon.clone(),
                            };
                            g.sim_item = Some(completed);
                            g.prev_states.insert(SIM_DOWNLOAD_ID, DownloadState::Complete);
                            (Some(build_state_locked(&g, chrome_icon.as_deref())), Some(alert), false)
                        } else {
                            if let Some(ref mut item) = g.sim_item {
                                item.bytes_received = bytes_received;
                                item.progress = (fraction * 100.0).round();
                                item.speed_bps = speed_bps;
                                item.eta_sec = eta_sec;
                            }
                            let chrome_icon = bridge.icon_resolver.get_cached_app_icon("chrome");
                            (Some(build_state_locked(&g, chrome_icon.as_deref())), None, true)
                        }
                    }
                };

                if let Some(st) = state_opt {
                    bridge.emit_state_payload(&st);
                }
                if let Some(alert) = alert_opt {
                    let _ = bridge.app.emit("island:alert", &alert);
                }
                if !keep_going {
                    break;
                }
            }
        });
    }

    fn handle_sim_command(&self, action: DownloadCommandAction) {
        let changed = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            let Some(ref mut sim) = g.sim_item else {
                return;
            };
            match action {
                DownloadCommandAction::Pause if sim.state == DownloadState::InProgress => {
                    sim.paused = true;
                    sim.speed_bps = 0.0;
                    true
                }
                DownloadCommandAction::Resume if sim.state == DownloadState::InProgress => {
                    sim.paused = false;
                    sim.speed_bps = (8.4_f64 * 1024.0 * 1024.0).round();
                    true
                }
                DownloadCommandAction::Cancel => {
                    g.sim_generation = g.sim_generation.wrapping_add(1);
                    g.sim_item = None;
                    g.prev_states.remove(&SIM_DOWNLOAD_ID);
                    true
                }
                _ => false,
            }
        };
        if changed {
            self.emit_state();
        }
    }

    fn handle_client_disconnect(self: &Arc<Self>, client_id: u64) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let schedule_clear_gen = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.clients.remove(&client_id);
            if g.clients.is_empty() {
                g.disconnect_generation = g.disconnect_generation.wrapping_add(1);
                Some(g.disconnect_generation)
            } else {
                None
            }
        };
        self.emit_state();

        if let Some(gen) = schedule_clear_gen {
            let bridge = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(DISCONNECT_CLEAR_MS)).await;
                if bridge.is_quitting.load(Ordering::Relaxed) {
                    return;
                }
                let (still_disconnected, clear_sessions) = {
                    let Ok(mut g) = bridge.inner.lock() else {
                        return;
                    };
                    if g.disconnect_generation == gen && g.clients.is_empty() {
                        let had_sessions = !g.chrome_media_sessions.is_empty();
                        g.chrome_media_sessions.clear();
                        (true, had_sessions)
                    } else {
                        (false, false)
                    }
                };
                if still_disconnected {
                    bridge.media_hub.set_chrome_bridge_connected(false);
                }
                if clear_sessions {
                    bridge.media_hub.update_chrome_sessions(Vec::new());
                    bridge.emit_state();
                }
            });
        }
    }

    fn handle_ws_message(&self, raw: &str) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
            return;
        };
        let Some(msg) = parsed.as_object() else {
            return;
        };
        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");

        if msg_type == "bridge-hello" {
            return;
        }

        if msg_type == "web-quick-reply-result" {
            let Some(request_id) = msg.get("requestId").and_then(|v| v.as_str()) else {
                return;
            };
            let ok = msg.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let error = msg
                .get("error")
                .and_then(|v| v.as_str())
                .map(ToOwned::to_owned);
            let reason = msg
                .get("reason")
                .and_then(|v| v.as_str())
                .map(ToOwned::to_owned);
            if let Ok(mut pending) = self.pending_replies.lock() {
                if let Some(tx) = pending.remove(request_id) {
                    let _ = tx.send(NotificationReplyResult { ok, error, reason });
                }
            }
            return;
        }

        if msg_type == "open-notif-target-ack" {
            if let Some(req_id) = msg.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                let handled = msg.get("handled").and_then(|v| v.as_bool()).unwrap_or(false);
                let tab_found = msg.get("tabFound").and_then(|v| v.as_bool()).unwrap_or(handled);
                let matched = msg.get("matched").and_then(|v| v.as_bool()).unwrap_or(false);
                let method = msg
                    .get("method")
                    .and_then(|v| v.as_str())
                    .unwrap_or(if handled { "ok" } else { "unhandled" })
                    .to_string();
                if let Ok(mut pending) = self.pending_open_acks.lock() {
                    if let Some(tx) = pending.remove(req_id) {
                        let _ = tx.send(OpenNotifAck {
                            handled,
                            tab_found,
                            matched,
                            method,
                        });
                    }
                }
            }
            return;
        }

        if msg_type == "log-reply-debug" {
            if let Some(line) = msg.get("line").and_then(|v| v.as_str()) {
                log_reply_debug(line);
            }
            return;
        }

        if msg_type == "log-notif-debug" {
            if let Some(line) = msg.get("line").and_then(|v| v.as_str()) {
                log_notif_debug_ext(line);
            }
            return;
        }

        if msg_type == "enrich-gmail-notif-result" {
            let notif_id = msg
                .get("notificationId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if notif_id.is_empty() {
                return;
            }
            let sender_email = msg
                .get("senderEmail")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let sender_domain = msg
                .get("senderDomain")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let sender_icon_data_url = msg
                .get("senderIconDataUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with("data:image/") && s.len() <= 96_000)
                .map(ToOwned::to_owned);
            let email_subject = msg
                .get("emailSubject")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let email_snippet = msg
                .get("emailSnippet")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let cb = self
                .on_gmail_enrich_result
                .lock()
                .ok()
                .and_then(|g| g.clone());
            if let Some(handler) = cb {
                handler(
                    notif_id,
                    sender_email,
                    sender_domain,
                    sender_icon_data_url,
                    email_subject,
                    email_snippet,
                );
            }
            return;
        }

        if msg_type == "enrich-instagram-notif-result" || msg_type == "enrich-web-notification-result" {
            let notif_id = msg
                .get("notificationId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if notif_id.is_empty() {
                return;
            }
            let sender_name = msg
                .get("senderName")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let enriched_body = msg
                .get("realBody")
                .or_else(|| msg.get("body"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let avatar_data_url = msg
                .get("avatarDataUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with("data:image/") && s.len() <= 96_000)
                .map(ToOwned::to_owned);
            let tab_id = msg
                .get("tabId")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite() && *n >= 0.0)
                .map(|n| n as i64);
            let thread_id = msg
                .get("threadId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            if msg_type == "enrich-instagram-notif-result" {
                log_notif_debug_ext(&format!(
                    "ig-enrich-rx notif={notif_id} ok={:?} source={:?} status={:?} sender={:?} hasAvatar={} thread={:?} err={:?}",
                    msg.get("ok").and_then(|v| v.as_bool()),
                    msg.get("source").and_then(|v| v.as_str()),
                    msg.get("statusCode").and_then(|v| v.as_i64()),
                    sender_name,
                    avatar_data_url.is_some(),
                    thread_id,
                    msg.get("error").and_then(|v| v.as_str()),
                ));
            }
            let cb = self
                .on_enrich_result
                .lock()
                .ok()
                .and_then(|g| g.clone());
            if let Some(handler) = cb {
                handler(notif_id, sender_name, enriched_body, avatar_data_url, tab_id, thread_id);
            }
            return;
        }

        if msg_type == "telegram-avatars" {
            for item in msg.get("items").and_then(|v| v.as_array()).into_iter().flatten() {
                let field = |k: &str| item.get(k).and_then(|v| v.as_str()).unwrap_or("");
                let data_url = field("dataUrl");
                if data_url.starts_with("data:image/") && data_url.len() <= 96_000 {
                    crate::icon_resolver::save_telegram_avatar(field("peerId"), data_url);
                }
            }
            return;
        }

        if msg_type == "tab-favicons" {
            if let Some(arr) = msg.get("items").and_then(|v| v.as_array()) {
                if let Ok(mut g) = self.inner.lock() {
                    for entry in arr {
                        let Some(obj) = entry.as_object() else {
                            continue;
                        };
                        let Some(origin) = obj.get("origin").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let Some(fav) = sanitize_http_or_data_url(obj.get("favIconUrl")) else {
                            continue;
                        };
                        if let Some(host) = normalize_domain_host(origin) {
                            if !is_dynamic_badge_favicon_host(&host) {
                                g.origin_favicons.insert(host, fav);
                            }
                        }
                    }
                }
            }
            return;
        }

        if msg_type == "gmail-atom-notif" {
            let sender_name = msg
                .get("senderName")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let sender_email = msg
                .get("senderEmail")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_ascii_lowercase());
            let raw_subj = msg
                .get("emailSubject")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let raw_snip = msg
                .get("emailSnippet")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let email_subject = raw_subj.filter(|s| !s.eq_ignore_ascii_case("(no subject)"));
            let email_snippet = crate::notif_watcher::strip_leading_subject_from_snippet(
                email_subject.as_deref(),
                raw_snip.as_deref(),
            );
            let link = msg
                .get("link")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with("https://mail.google.com/"))
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| "https://mail.google.com".to_string());
            let account_index = msg
                .get("accountIndex")
                .and_then(|v| v.as_u64())
                .and_then(|n| u8::try_from(n).ok())
                .or_else(|| extract_gmail_account_index(&link));
            let thread_id = msg
                .get("threadId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .or_else(|| extract_gmail_message_id(&link));
            let timestamp = msg
                .get("issuedAt")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .map(|n| n as i64)
                .unwrap_or_else(now_ms);
            let sender_icon_data_url = msg
                .get("senderIconDataUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with("data:image/") && s.len() <= 96_000)
                .map(ToOwned::to_owned);

            let display_sender = if !sender_name.is_empty() {
                sender_name
            } else {
                sender_email.clone().unwrap_or_else(|| "Gmail".to_string())
            };
            let body = match (&email_subject, &email_snippet) {
                (Some(s), Some(sn)) => format!("{s} - {sn}"),
                (Some(s), None) => s.clone(),
                (None, Some(sn)) => sn.clone(),
                (None, None) => "New email".to_string(),
            };
            let item = NotificationItem {
                id: format!("gmail-atom:{timestamp}:{}", uuid::Uuid::new_v4().simple()),
                wpn_id: None,
                app_name: "Gmail".to_string(),
                title: display_sender.clone(),
                body,
                timestamp,
                read: false,
                source: "gmail-atom".to_string(),
                is_chrome: true,
                site_domain: Some("mail.google.com".to_string()),
                site_icon_url: None,
                site_category: ChromeSiteCategory::Gmail,
                thumbnail_base64: None,
                image_data_url: None,
                avatar_data_url: None,
                app_icon_data_url: None,
                sender_icon_data_url,
                email_subject,
                email_snippet,
                click_url: Some(link.clone()),
                thread_id,
                account_index,
                sender_name: Some(display_sender),
                can_reply: None,
                reply_meta: None,
                action_target: Some(NotificationActionTarget {
                    kind: Some(NotificationActionKind::ChromeWeb),
                    tab_id: None,
                    url: Some(link),
                    origin: Some("https://mail.google.com".to_string()),
                    aumid: None,
                    process_name: Some("chrome.exe".to_string()),
                    exe_path: None,
                }),
            };
            let cb = self
                .on_gmail_dom_notif
                .lock()
                .ok()
                .and_then(|g| g.clone());
            if let Some(handler) = cb {
                handler(item, sender_email);
            }
            return;
        }

        if msg_type == "gmail-dom-notif" {
            let sender_name = msg
                .get("senderName")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let sender_email = msg
                .get("senderEmail")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_ascii_lowercase());
            let raw_subj = msg
                .get("emailSubject")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let raw_snip = msg
                .get("emailSnippet")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let email_subject = raw_subj.filter(|s| !s.eq_ignore_ascii_case("(no subject)"));
            let email_snippet = crate::notif_watcher::strip_leading_subject_from_snippet(
                email_subject.as_deref(),
                raw_snip.as_deref(),
            );
            let thread_id = msg
                .get("threadId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let tab_id = msg
                .get("tabId")
                .and_then(|v| v.as_i64())
                .filter(|&id| id >= 0);
            let timestamp = msg
                .get("timestamp")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .map(|n| n as i64)
                .unwrap_or_else(now_ms);
            let sender_icon_data_url = msg
                .get("senderIconDataUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| s.starts_with("data:image/") && s.len() <= 96_000)
                .map(ToOwned::to_owned);

            let display_sender = if !sender_name.is_empty() {
                sender_name
            } else {
                sender_email.clone().unwrap_or_else(|| "Gmail".to_string())
            };
            let body = match (&email_subject, &email_snippet) {
                (Some(s), Some(sn)) => format!("{s} - {sn}"),
                (Some(s), None) => s.clone(),
                (None, Some(sn)) => sn.clone(),
                (None, None) => "New email".to_string(),
            };
            let account_index = msg
                .get("accountIndex")
                .and_then(|v| v.as_u64())
                .and_then(|n| u8::try_from(n).ok())
                .unwrap_or(0);
            let launch_url = match thread_id {
                Some(ref tid) => format!("https://mail.google.com/mail/u/{account_index}/#all/{tid}"),
                None => format!("https://mail.google.com/mail/u/{account_index}/#inbox"),
            };
            let item = NotificationItem {
                id: format!("gmail-dom:{timestamp}:{}", uuid::Uuid::new_v4().simple()),
                wpn_id: None,
                app_name: "Gmail".to_string(),
                title: display_sender.clone(),
                body,
                timestamp,
                read: false,
                source: "gmail-dom".to_string(),
                is_chrome: true,
                site_domain: Some("mail.google.com".to_string()),
                site_icon_url: None,
                site_category: ChromeSiteCategory::Gmail,
                thumbnail_base64: None,
                image_data_url: None,
                avatar_data_url: None,
                app_icon_data_url: None,
                sender_icon_data_url,
                email_subject,
                email_snippet,
                click_url: Some(launch_url.clone()),
                thread_id,
                account_index: Some(account_index),
                sender_name: Some(display_sender),
                can_reply: None,
                reply_meta: None,
                action_target: Some(NotificationActionTarget {
                    kind: Some(NotificationActionKind::ChromeWeb),
                    tab_id,
                    url: Some(launch_url),
                    origin: Some("https://mail.google.com".to_string()),
                    aumid: None,
                    process_name: Some("chrome.exe".to_string()),
                    exe_path: None,
                }),
            };
            let cb = self
                .on_gmail_dom_notif
                .lock()
                .ok()
                .and_then(|g| g.clone());
            if let Some(handler) = cb {
                handler(item, sender_email);
            }
            return;
        }

        if msg_type == "web-notification" {
            let Some(payload) = msg.get("payload") else {
                return;
            };
            let Some(notif) = sanitize_web_notification(payload) else {
                return;
            };
            if let (Some(ref dom), Some(ref fav)) = (
                notif.site_domain.as_deref(),
                payload
                    .as_object()
                    .and_then(|o| sanitize_http_or_data_url(o.get("tabFavIconUrl"))),
            ) {
                if let Some(host) = normalize_domain_host(dom) {
                    if !is_dynamic_badge_favicon_host(&host) {
                        if let Ok(mut g) = self.inner.lock() {
                            g.origin_favicons.insert(host, fav.clone());
                        }
                    }
                }
            }
            let cb = self
                .on_web_notification
                .lock()
                .ok()
                .and_then(|g| g.clone());
            if let Some(handler) = cb {
                handler(notif);
            }
            return;
        }

        if msg_type == "chrome-media" {
            let Some(sessions_arr) = msg.get("sessions").and_then(|v| v.as_array()) else {
                return;
            };
            let sanitized: Vec<MediaSessionItem> = sessions_arr
                .iter()
                .filter_map(sanitize_chrome_media_session)
                .collect();
            let count_changed = {
                let Ok(mut g) = self.inner.lock() else {
                    return;
                };
                let prev = g.chrome_media_sessions.len();
                g.chrome_media_sessions = sanitized.clone();
                prev != sanitized.len()
            };
            self.media_hub.update_chrome_sessions(sanitized);
            if count_changed {
                self.emit_state();
            }
            return;
        }

        if msg_type != "downloads" {
            return;
        }
        let Some(items_arr) = msg.get("items").and_then(|v| v.as_array()) else {
            return;
        };

        let (state_snapshot, alerts) = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            let mut sanitized: Vec<ChromeDownloadItem> = Vec::new();
            let mut incoming_ids: HashSet<i64> = HashSet::new();
            let mut pending_alerts: Vec<AlertPayload> = Vec::new();

            for raw_item in items_arr {
                let Some(item) = sanitize_download_item(raw_item) else {
                    continue;
                };

                if item.state == DownloadState::InProgress {
                    g.seen_active_ids.insert(item.id);
                } else if item.state == DownloadState::Interrupted {
                    if !g.seen_active_ids.contains(&item.id) {
                        continue;
                    }
                } else if !g.seen_active_ids.contains(&item.id)
                    && item.started_at < self.app_started_at
                {
                    continue;
                }

                incoming_ids.insert(item.id);

                if item.state == DownloadState::InProgress {
                    g.dismissed_ids.remove(&item.id);
                }

                let prev = g.prev_states.insert(item.id, item.state);
                if prev == Some(DownloadState::InProgress)
                    && matches!(item.state, DownloadState::Complete | DownloadState::Interrupted)
                {
                    g.dismissed_ids.remove(&item.id);
                    let ts = item.finished_at.unwrap_or_else(now_ms);
                    pending_alerts.push(AlertPayload::Download {
                        id: format!("dl:{}:{ts}", item.id),
                        download_id: item.id,
                        filename: item.filename.clone(),
                        full_path: item.full_path.clone(),
                        total_bytes: if item.total_bytes > 0.0 {
                            item.total_bytes
                        } else {
                            item.bytes_received
                        },
                        state: item.state,
                        timestamp: ts,
                        app_icon_data_url: self.icon_resolver.get_cached_app_icon("chrome"),
                    });
                }

                sanitized.push(item);
            }

            let stale_ids: Vec<i64> = g
                .prev_states
                .keys()
                .copied()
                .filter(|id| *id != SIM_DOWNLOAD_ID && !incoming_ids.contains(id))
                .collect();
            for old_id in stale_ids {
                g.prev_states.remove(&old_id);
                g.seen_active_ids.remove(&old_id);
                g.dismissed_ids.remove(&old_id);
            }

            g.chrome_items = sanitized;
            let chrome_icon = self.icon_resolver.get_cached_app_icon("chrome");
            (build_state_locked(&g, chrome_icon.as_deref()), pending_alerts)
        };

        self.emit_state_payload(&state_snapshot);
        for alert in alerts {
            let _ = self.app.emit("island:alert", &alert);
        }
    }

    fn send_to_primary_client(&self, serialized: &str) -> bool {
        let Ok(mut g) = self.inner.lock() else {
            return false;
        };
        if let Some(primary_id) = g.last_client_id {
            if let Some(tx) = g.clients.get(&primary_id) {
                if tx.send(serialized.to_string()).is_ok() {
                    return true;
                }
            }
            g.clients.remove(&primary_id);
        }
        // Fallback: send to exactly one remaining live client (newest id).
        let mut ids: Vec<u64> = g.clients.keys().copied().collect();
        ids.sort_unstable_by(|a, b| b.cmp(a));
        for id in ids {
            if let Some(tx) = g.clients.get(&id) {
                if tx.send(serialized.to_string()).is_ok() {
                    g.last_client_id = Some(id);
                    return true;
                }
            }
            g.clients.remove(&id);
        }
        g.last_client_id = None;
        false
    }

    fn broadcast(&self, serialized: &str) {
        let Ok(mut g) = self.inner.lock() else {
            return;
        };
        g.clients.retain(|_, tx| tx.send(serialized.to_string()).is_ok());
    }

    fn emit_state(&self) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let state = self.get_state();
        self.emit_state_payload(&state);
    }

    fn emit_state_payload(&self, state: &ChromeDownloadsState) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        tray::update_bridge_status(
            &self.app,
            state.bridge_connected,
            state.chrome_media_count,
            &self.is_quitting,
        );
        let _ = self.app.emit("downloads:updated", state);
    }
}

fn build_state_locked(g: &BridgeInner, chrome_icon: Option<&str>) -> ChromeDownloadsState {
    let mut items: Vec<ChromeDownloadItem> = Vec::new();
    if let Some(ref sim) = g.sim_item {
        let mut cloned = sim.clone();
        if cloned.app_icon_data_url.is_none() {
            cloned.app_icon_data_url = chrome_icon.map(ToOwned::to_owned);
        }
        items.push(cloned);
    }
    for item in &g.chrome_items {
        if !g.dismissed_ids.contains(&item.id) {
            let mut cloned = item.clone();
            if cloned.app_icon_data_url.is_none() {
                cloned.app_icon_data_url = chrome_icon.map(ToOwned::to_owned);
            }
            items.push(cloned);
        }
    }
    ChromeDownloadsState {
        items,
        bridge_connected: !g.clients.is_empty(),
        chrome_media_count: g.chrome_media_sessions.len(),
    }
}

fn sanitize_download_item(raw: &Value) -> Option<ChromeDownloadItem> {
    let obj = raw.as_object()?;
    let id = obj.get("id")?.as_f64().filter(|n| n.is_finite())? as i64;
    let state = match obj.get("state").and_then(|v| v.as_str()) {
        Some("complete") => DownloadState::Complete,
        Some("interrupted") => DownloadState::Interrupted,
        _ => DownloadState::InProgress,
    };
    let filename = obj
        .get("filename")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Download")
        .to_string();
    let full_path = obj
        .get("fullPath")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let url = obj
        .get("url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let paused = obj.get("paused").and_then(|v| v.as_bool()).unwrap_or(false);
    let bytes_received = obj
        .get("bytesReceived")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n.max(0.0))
        .unwrap_or(0.0);
    let total_bytes = obj
        .get("totalBytes")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .unwrap_or(-1.0);
    let mut progress = obj
        .get("progress")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .unwrap_or(-1.0);
    if state == DownloadState::Complete {
        progress = 100.0;
    } else if total_bytes > 0.0 && progress < 0.0 {
        progress = ((bytes_received / total_bytes) * 100.0)
            .round()
            .clamp(0.0, 100.0);
    }
    let speed_bps = obj
        .get("speedBps")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n.max(0.0))
        .unwrap_or(0.0);
    let eta_sec = obj
        .get("etaSec")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && *n >= 0.0)
        .map(|n| n.round() as i64);
    let started_at = obj
        .get("startedAt")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n as i64)
        .unwrap_or_else(now_ms);
    let finished_at = obj
        .get("finishedAt")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n as i64);

    Some(ChromeDownloadItem {
        id,
        filename,
        full_path,
        url,
        state,
        paused,
        bytes_received,
        total_bytes,
        progress,
        speed_bps,
        eta_sec,
        started_at,
        finished_at,
        app_icon_data_url: None,
    })
}

fn sanitize_http_or_data_url(raw: Option<&Value>) -> Option<String> {
    let trimmed = raw?.as_str()?.trim();
    if trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("data:image/")
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn sanitize_chrome_media_session(raw: &Value) -> Option<MediaSessionItem> {
    let obj = raw.as_object()?;
    let id = obj.get("id")?.as_str()?;
    if !id.starts_with("chrome-tab:") {
        return None;
    }
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();

    let status = match obj.get("status").and_then(|v| v.as_str()) {
        Some("playing") => MediaPlaybackStatus::Playing,
        Some("paused") => MediaPlaybackStatus::Paused,
        _ => MediaPlaybackStatus::Stopped,
    };

    let source_type = match obj.get("sourceType").and_then(|v| v.as_str()) {
        Some("youtube") => MediaSourceType::Youtube,
        Some("ytmusic") => MediaSourceType::Ytmusic,
        Some("spotify") => MediaSourceType::Spotify,
        Some("twitch") => MediaSourceType::Twitch,
        Some("vlc") => MediaSourceType::Vlc,
        Some("edge") => MediaSourceType::Edge,
        Some("other") => MediaSourceType::Other,
        _ => MediaSourceType::Web,
    };

    let source_label = obj
        .get("sourceLabel")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Chrome")
        .to_string();

    let artist = obj
        .get("artist")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    let position_sec = obj
        .get("positionSec")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n.max(0.0))
        .unwrap_or(0.0);

    let duration_sec = obj
        .get("durationSec")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n.max(0.0))
        .unwrap_or(0.0);

    let last_updated_ms = obj
        .get("lastUpdatedMs")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n as i64)
        .unwrap_or_else(now_ms);

    let thumbnail_url = sanitize_http_or_data_url(obj.get("thumbnailUrl"));
    let tab_icon_url = sanitize_http_or_data_url(obj.get("tabIconUrl"));
    let can_next = obj.get("canNext").and_then(|v| v.as_bool()).unwrap_or(true);
    let can_prev = obj.get("canPrev").and_then(|v| v.as_bool()).unwrap_or(true);
    let can_seek = obj
        .get("canSeek")
        .and_then(|v| v.as_bool())
        .unwrap_or(duration_sec > 0.0);
    let is_live = obj.get("isLive").and_then(|v| v.as_bool());
    let is_at_live_edge = obj.get("isAtLiveEdge").and_then(|v| v.as_bool());
    let live_edge_sec = obj
        .get("liveEdgeSec")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && *n >= 0.0);
    let is_short_form = obj.get("isShortForm").and_then(|v| v.as_bool());
    let can_like = obj.get("canLike").and_then(|v| v.as_bool());
    let is_liked = obj.get("isLiked").and_then(|v| v.as_bool());
    let is_muted = obj.get("isMuted").and_then(|v| v.as_bool());

    Some(MediaSessionItem {
        id: id.to_string(),
        origin: Some("chrome-ext".to_string()),
        source_type: Some(source_type),
        source_label,
        title,
        artist,
        status,
        position_sec,
        duration_sec,
        last_updated_ms,
        thumbnail_url,
        tab_icon_url,
        app_icon_data_url: None,
        can_next: Some(can_next),
        can_prev: Some(can_prev),
        can_seek: Some(can_seek),
        has_timeline: obj.get("hasTimeline").and_then(|v| v.as_bool()),
        is_live,
        is_at_live_edge,
        live_edge_sec,
        is_short_form,
        can_like,
        is_liked,
        is_muted,
        status_note: None,
    })
}

fn sanitize_web_notification(raw: &Value) -> Option<NotificationItem> {
    let obj = raw.as_object()?;
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let body = obj
        .get("body")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let origin = obj
        .get("origin")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let url = obj
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
        .map(ToOwned::to_owned);
    let tab_id = obj
        .get("tabId")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && *n >= 0.0)
        .map(|n| n as i64);
    let raw_domain = obj
        .get("siteDomain")
        .and_then(|v| v.as_str())
        .or(origin.as_deref())
        .or(url.as_deref())
        .unwrap_or("");
    let site_domain = normalize_domain_host(raw_domain);
    let app_name = obj
        .get("siteName")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| site_domain.clone())
        .unwrap_or_else(|| "Chrome".to_string());
    let site_category = match obj.get("siteCategory").and_then(|v| v.as_str()) {
        Some("youtube") => ChromeSiteCategory::Youtube,
        Some("gmail") => ChromeSiteCategory::Gmail,
        Some("github") => ChromeSiteCategory::Github,
        Some("whatsapp") => ChromeSiteCategory::Whatsapp,
        Some("telegram") => ChromeSiteCategory::Telegram,
        Some("instagram") => ChromeSiteCategory::Instagram,
        Some("snapchat") => ChromeSiteCategory::Snapchat,
        Some("discord") => ChromeSiteCategory::Discord,
        Some("x") => ChromeSiteCategory::X,
        Some("calendar") => ChromeSiteCategory::Calendar,
        _ => ChromeSiteCategory::Chrome,
    };
    let site_icon_url = sanitize_http_or_data_url(obj.get("icon"))
        .or_else(|| sanitize_http_or_data_url(obj.get("tabFavIconUrl")));
    let thumbnail_base64 = sanitize_http_or_data_url(obj.get("image"));
    let image_data_url = thumbnail_base64.clone();
    if site_category == ChromeSiteCategory::Instagram
        && crate::notif_watcher::is_instagram_filler_notification(&title, &body)
    {
        return None;
    }
    let is_generic_title = title.eq_ignore_ascii_case(&app_name)
        || matches!(
            title.to_ascii_lowercase().as_str(),
            "instagram" | "messages" | "notifications" | "whatsapp" | "telegram"
        );
    let avatar_data_url = if is_generic_title {
        None
    } else {
        obj.get("avatarDataUrl")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| s.starts_with("data:image/") && s.len() <= 72_000)
            .map(ToOwned::to_owned)
    };
    let thread_id = obj
        .get("threadId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let tag = obj
        .get("tag")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    let (can_reply, mut reply_meta) = compute_reply_capability(
        site_category,
        site_domain.as_deref(),
        &title,
        &app_name,
        tab_id,
    );
    if let Some(ref mut rm) = reply_meta {
        if let Some(ref tid) = thread_id {
            rm.thread_id = Some(tid.clone());
        }
        if !tag.is_empty() {
            rm.tag = Some(tag.to_string());
        }
    }
    let timestamp = obj
        .get("timestamp")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n as i64)
        .unwrap_or_else(now_ms);

    let (email_subject, email_snippet) = if site_category == ChromeSiteCategory::Gmail {
        let obj_subj = obj
            .get("emailSubject")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let obj_snip = obj
            .get("emailSnippet")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        if obj_subj.is_some() || obj_snip.is_some() {
            (obj_subj, obj_snip)
        } else {
            crate::notif_watcher::parse_gmail_notification(&title, &body)
        }
    } else {
        (None, None)
    };
    let sender_icon_data_url = obj
        .get("senderIconDataUrl")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| s.starts_with("data:image/") && s.len() <= 96_000)
        .map(ToOwned::to_owned);

    Some(NotificationItem {
        id: format!(
            "web:{}:{timestamp}:{}",
            if tag.is_empty() {
                "notag".to_string()
            } else {
                format!("{}-{tag}", site_domain.as_deref().unwrap_or("site"))
            },
            uuid::Uuid::new_v4().simple()
        ),
        wpn_id: None,
        app_name,
        title: title.clone(),
        body: if body.is_empty() {
            "New notification".to_string()
        } else {
            body
        },
        timestamp,
        read: false,
        source: "chrome-ext".to_string(),
        is_chrome: true,
        site_domain,
        site_icon_url,
        site_category,
        thumbnail_base64,
        image_data_url,
        avatar_data_url,
        app_icon_data_url: None,
        sender_icon_data_url,
        email_subject,
        email_snippet,
        click_url: url.clone(),
        thread_id: thread_id.clone().or_else(|| {
            if site_category == ChromeSiteCategory::Telegram {
                return telegram_peer_from_tag(tag);
            }
            url.as_deref().and_then(|u| match site_category {
                ChromeSiteCategory::Gmail => extract_gmail_message_id(u),
                ChromeSiteCategory::Instagram => extract_ig_thread_id(u),
                _ => None,
            })
        }),
        account_index: if site_category == ChromeSiteCategory::Gmail {
            url.as_deref().and_then(extract_gmail_account_index)
        } else {
            None
        },
        sender_name: if is_generic_title {
            None
        } else {
            Some(title.clone())
        },
        can_reply,
        reply_meta,
        action_target: Some(NotificationActionTarget {
            kind: Some(NotificationActionKind::ChromeWeb),
            tab_id,
            url,
            origin,
            aumid: None,
            process_name: Some("chrome.exe".to_string()),
            exe_path: None,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telegram_peer_ids() {
        let launch = |tag: &str| {
            telegram_peer_from_launch(&format!(
                "0|0|Default|Chrome|0|https://web.telegram.org/|p#https://web.telegram.org/#1{tag}"
            ))
        };
        assert_eq!(launch("peer7338750550").as_deref(), Some("7338750550"));
        assert_eq!(launch("peer-1882500159").as_deref(), Some("-1882500159"));
        assert_eq!(launch("u42_-987").as_deref(), Some("42"));
        assert_eq!(launch("c42_987").as_deref(), Some("-42"));
        assert_eq!(launch("g42").as_deref(), Some("-42"));
        // Web A tags with the message id, which must never be opened as a chat.
        assert_eq!(launch("123456"), None);
        assert_eq!(launch("unknown_peer"), None);
        assert_eq!(launch("call_12"), None);
        assert_eq!(telegram_peer_from_launch(""), None);
    }
}
