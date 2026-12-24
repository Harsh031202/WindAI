use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use uuid::Uuid;

use crate::icon_resolver::detect_image_mime;
use crate::notif_suppressor::NotifSuppressor;
use crate::paths::{now_ms, windai_appdata_dir};
use crate::types::{
    ChromeSiteCategory, NotificationActionKind, NotificationActionTarget, NotificationItem,
    NotificationReplyMeta, ReplyPlatform,
};

#[cfg(windows)]
use windows::core::{implement, Ref, BSTR};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
#[cfg(windows)]
use windows::Win32::System::Threading::GetCurrentThreadId;
#[cfg(windows)]
use windows::Win32::System::Variant::VARIANT;
#[cfg(windows)]
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationEventHandler,
    IUIAutomationEventHandler_Impl, TreeScope_Descendants, TreeScope_Subtree,
    UIA_AutomationIdPropertyId, UIA_ControlTypePropertyId, UIA_EVENT_ID,
    UIA_TextControlTypeId, UIA_Window_WindowOpenedEventId,
};
#[cfg(windows)]
use windows::Win32::Foundation::HWND;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetClassNameW, GetMessageW, GetWindowTextW, PostThreadMessageW, ShowWindow,
    TranslateMessage, MSG, SW_HIDE, WM_QUIT,
};

const FILETIME_EPOCH_DIFF_MS: i64 = 11_644_473_600_000;
const DEDUP_WINDOW_MS: i64 = 6000;
const WAL_DEBOUNCE_MS: u64 = 250;
const WAL_META_POLL_MS: u64 = 1200;
const MAX_TOAST_THUMB_BYTES: usize = 512 * 1024;
const MAX_NOTIF_DEBUG_LOG_BYTES: u64 = 200 * 1024;

fn file_sig(path: &Path) -> Option<(u64, Option<SystemTime>)> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    Some((meta.len(), meta.modified().ok()))
}

fn log_notif_debug(line: &str) {
    let dir = windai_appdata_dir();
    let _ = fs::create_dir_all(&dir);
    let log_path = dir.join("notif-debug.log");
    let truncate = fs::metadata(&log_path)
        .map(|m| m.len() >= MAX_NOTIF_DEBUG_LOG_BYTES)
        .unwrap_or(false);
    let open_res = if truncate {
        fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
    } else {
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
    };
    if let Ok(mut f) = open_res {
        let _ = writeln!(f, "[{}] {line}", now_ms());
    }
}

const NOISE_TEXTS: &[&str] = &[
    "dismiss",
    "close",
    "settings",
    "more options",
    "go to notification settings",
    "turn off notifications",
    "send",
    "reply",
    "now",
    "just now",
];

type OnNotificationsCb = Arc<dyn Fn(Vec<NotificationItem>) + Send + Sync>;

pub fn strip_leading_subject_from_snippet(
    subject: Option<&str>,
    snippet: Option<&str>,
) -> Option<String> {
    let raw_snip = snippet?.trim();
    if raw_snip.is_empty() {
        return None;
    }
    let Some(raw_subj) = subject.map(str::trim).filter(|s| !s.is_empty()) else {
        let cleaned = raw_snip.trim_start_matches(['-', '–', '—', ':']).trim();
        return if cleaned.is_empty() { None } else { Some(cleaned.to_string()) };
    };
    let lower_snip = raw_snip.to_lowercase();
    let lower_subj = raw_subj.to_lowercase();
    let stripped = if lower_snip.starts_with(&lower_subj) {
        let rest = &raw_snip[raw_snip.char_indices().nth(raw_subj.chars().count()).map(|(i, _)| i).unwrap_or(raw_snip.len())..];
        rest.trim_start_matches([' ', '\t', '\n', '\r', '-', '–', '—', ':']).trim()
    } else {
        raw_snip.trim_start_matches(['-', '–', '—', ':']).trim()
    };
    if stripped.is_empty() || stripped.eq_ignore_ascii_case(raw_subj) {
        None
    } else {
        Some(stripped.to_string())
    }
}

pub fn parse_gmail_notification(raw_title: &str, raw_body: &str) -> (Option<String>, Option<String>) {
    let _title = raw_title.trim();
    let body = raw_body.trim();
    if body.is_empty() {
        return (None, None);
    }

    let (raw_subj, raw_snip) = if let Some(idx) = body.find('\n') {
        (body[..idx].trim(), body[idx + 1..].trim())
    } else if let Some(idx) = body.find(" - ") {
        (body[..idx].trim(), body[idx + 3..].trim())
    } else if let Some(idx) = body.find(" — ") {
        (body[..idx].trim(), body[idx + " — ".len()..].trim())
    } else {
        (body, "")
    };

    let subj_is_empty = raw_subj.is_empty()
        || raw_subj.eq_ignore_ascii_case("(no subject)")
        || raw_subj.eq_ignore_ascii_case("new notification");

    let subject = if subj_is_empty {
        None
    } else {
        Some(raw_subj.to_string())
    };

    let snippet = strip_leading_subject_from_snippet(subject.as_deref(), Some(raw_snip));
    (subject, snippet)
}

fn fnv1a_hash_str(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in s.as_bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn norm_dedup_key_part(raw: &str, max_chars: usize) -> String {
    let (stripped, _) = strip_trailing_domain_suffix(raw);
    stripped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_ascii_lowercase()
        .chars()
        .take(max_chars)
        .collect()
}

pub struct NotificationWatcher {
    app_started_at: i64,
    is_quitting: Arc<AtomicBool>,
    windai_only: Arc<AtomicBool>,
    notif_suppressor: Arc<NotifSuppressor>,
    on_new: OnNotificationsCb,
    seen_signatures: Mutex<HashSet<(i64, i64, u64)>>,
    initialized_snapshot: AtomicBool,
    recent_hashes: Mutex<HashMap<String, i64>>,
    mock_idx: AtomicUsize,
    uia_thread_id: Arc<AtomicU32>,
    wal_stop_tx: Mutex<Option<mpsc::Sender<()>>>,
}

impl NotificationWatcher {
    pub fn new(
        app_started_at: i64,
        is_quitting: Arc<AtomicBool>,
        notif_suppressor: Arc<NotifSuppressor>,
        on_new: OnNotificationsCb,
    ) -> Arc<Self> {
        let windai_only = notif_suppressor.enabled_flag();
        Arc::new(Self {
            app_started_at,
            is_quitting,
            windai_only,
            notif_suppressor,
            on_new,
            seen_signatures: Mutex::new(HashSet::new()),
            initialized_snapshot: AtomicBool::new(false),
            recent_hashes: Mutex::new(HashMap::new()),
            mock_idx: AtomicUsize::new(0),
            uia_thread_id: Arc::new(AtomicU32::new(0)),
            wal_stop_tx: Mutex::new(None),
        })
    }

    pub fn start(self: &Arc<Self>) {
        #[cfg(windows)]
        {
            // Seed existing notification IDs synchronously first so startup never replays old toasts.
            self.poll_wpn_database(true);

            // Start Layer B: notify file watcher + debounced WAL-aware rusqlite reader.
            let (stop_tx, stop_rx) = mpsc::channel::<()>();
            if let Ok(mut g) = self.wal_stop_tx.lock() {
                *g = Some(stop_tx);
            }
            let wal_watcher = Arc::clone(self);
            thread::Builder::new()
                .name("windai-wpn-wal-watcher".to_string())
                .spawn(move || {
                    wal_watcher.run_wal_watcher(stop_rx);
                })
                .ok();

            // Start Layer A: real-time UI Automation toast listener on dedicated STA thread.
            let uia_watcher = Arc::clone(self);
            let tid_out = Arc::clone(&self.uia_thread_id);
            thread::Builder::new()
                .name("windai-uia-toast-watcher".to_string())
                .spawn(move || {
                    run_uia_sta_thread(uia_watcher, tid_out);
                })
                .ok();
        }
    }

    pub fn stop(&self) {
        if let Ok(g) = self.wal_stop_tx.lock() {
            if let Some(ref tx) = *g {
                let _ = tx.send(());
            }
        }
        #[cfg(windows)]
        {
            let tid = self.uia_thread_id.swap(0, Ordering::SeqCst);
            if tid != 0 {
                unsafe {
                    let _ = PostThreadMessageW(
                        tid,
                        WM_QUIT,
                        windows::Win32::Foundation::WPARAM(0),
                        windows::Win32::Foundation::LPARAM(0),
                    );
                }
            }
        }
    }

    pub fn create_mock_chrome_notification(&self) -> NotificationItem {
        let idx = self.mock_idx.fetch_add(1, Ordering::Relaxed) % 2;
        let ts = now_ms();
        if idx == 0 {
            let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FF453A"/><stop offset="100%" stop-color="#FF9F0A"/></linearGradient></defs><rect width="96" height="96" rx="18" fill="url(#g)"/><polygon points="39,30 39,66 67,48" fill="#ffffff" fill-opacity="0.95"/></svg>"##;
            let thumb = format!("data:image/svg+xml;base64,{}", BASE64.encode(svg.as_bytes()));
            NotificationItem {
                id: format!("mock-chrome:{ts}:0"),
                wpn_id: None,
                app_name: "YouTube".to_string(),
                title: "MKBHD: Smartphone Awards 2026!".to_string(),
                body: "Uploaded a new video · Best Camera, Battery & Overall Pick".to_string(),
                timestamp: ts,
                read: false,
                source: "mock".to_string(),
                is_chrome: true,
                site_domain: Some("youtube.com".to_string()),
                site_icon_url: None,
                site_category: ChromeSiteCategory::Youtube,
                thumbnail_base64: Some(thumb.clone()),
                image_data_url: Some(thumb),
                avatar_data_url: None,
                app_icon_data_url: None,
                sender_icon_data_url: None,
                email_subject: None,
                email_snippet: None,
                click_url: Some("https://www.youtube.com".to_string()),
                thread_id: None,
                account_index: None,
                sender_name: None,
                can_reply: None,
                reply_meta: None,
                action_target: Some(NotificationActionTarget {
                    kind: Some(NotificationActionKind::ChromeWeb),
                    tab_id: None,
                    url: Some("https://www.youtube.com".to_string()),
                    origin: Some("https://www.youtube.com".to_string()),
                    aumid: None,
                    process_name: Some("chrome.exe".to_string()),
                    exe_path: None,
                }),
            }
        } else {
            NotificationItem {
                id: format!("mock-chrome:{ts}:1"),
                wpn_id: None,
                app_name: "Gmail".to_string(),
                title: "Alex Chen".to_string(),
                body: "Design Review Feedback Ready - \"The new notification glimpse feels super snappy.\"".to_string(),
                timestamp: ts,
                read: false,
                source: "mock".to_string(),
                is_chrome: true,
                site_domain: Some("mail.google.com".to_string()),
                site_icon_url: None,
                site_category: ChromeSiteCategory::Gmail,
                thumbnail_base64: None,
                image_data_url: None,
                avatar_data_url: None,
                app_icon_data_url: None,
                sender_icon_data_url: None,
                email_subject: Some("Design Review Feedback Ready".to_string()),
                email_snippet: Some(r#""The new notification glimpse feels super snappy.""#.to_string()),
                click_url: Some("https://mail.google.com/mail/u/0/#inbox".to_string()),
                thread_id: None,
                account_index: Some(0),
                sender_name: Some("Alex Chen".to_string()),
                can_reply: None,
                reply_meta: None,
                action_target: Some(NotificationActionTarget {
                    kind: Some(NotificationActionKind::ChromeWeb),
                    tab_id: None,
                    url: Some("https://mail.google.com".to_string()),
                    origin: Some("https://mail.google.com".to_string()),
                    aumid: None,
                    process_name: Some("chrome.exe".to_string()),
                    exe_path: None,
                }),
            }
        }
    }

    pub fn emit_external(&self, item: NotificationItem) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        (self.on_new)(vec![item]);
    }

    fn emit_deduplicated(&self, candidates: Vec<NotificationItem>) {
        if self.is_quitting.load(Ordering::Relaxed) || candidates.is_empty() {
            return;
        }
        // Cross-layer dedup + metadata merge is performed centrally in lib.rs; keep a quick local
        // recent_hashes guard against rapid identical UIA/WAL bursts within the same layer.
        let now = now_ms();
        let accepted: Vec<NotificationItem> = {
            let Ok(mut map) = self.recent_hashes.lock() else {
                return;
            };
            map.retain(|_, ts| now - *ts <= DEDUP_WINDOW_MS * 2);

            let mut out = Vec::new();
            for item in candidates {
                let entity = item
                    .site_domain
                    .as_deref()
                    .unwrap_or(item.app_name.as_str())
                    .trim()
                    .to_ascii_lowercase();
                let norm_title = norm_dedup_key_part(&item.title, 80);
                let norm_body = norm_dedup_key_part(&item.body, 120);
                let body_hash = fnv1a_hash_str(&norm_body);
                let key = format!(
                    "{}|{}|{}|{:x}",
                    item.wpn_id.unwrap_or(0),
                    entity,
                    norm_title,
                    body_hash
                );
                let mut dup_hit = false;
                if let Some(&prev) = map.get(&key) {
                    if now - prev <= DEDUP_WINDOW_MS && item.thumbnail_base64.is_none() {
                        dup_hit = true;
                    }
                }
                if item.site_category == ChromeSiteCategory::Gmail {
                    log_notif_debug(&format!(
                        "gmail-local id={} wpn={:?} hasDuplicateHit={dup_hit} bodyLen={}",
                        item.id,
                        item.wpn_id,
                        item.body.len()
                    ));
                }
                if dup_hit {
                    continue;
                }
                map.insert(key, now);
                out.push(item);
            }
            out
        };

        if !accepted.is_empty() {
            (self.on_new)(accepted);
        }
    }

    #[cfg(windows)]
    fn run_wal_watcher(&self, stop_rx: mpsc::Receiver<()>) {
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_default();
        let notif_dir = local_app_data
            .join("Microsoft")
            .join("Windows")
            .join("Notifications");
        if !notif_dir.is_dir() {
            return;
        }

        let (fs_tx, fs_rx) = mpsc::channel::<()>();
        let watcher_res = RecommendedWatcher::new(
            move |res: notify::Result<notify::Event>| {
                if let Ok(event) = res {
                    let touches_wpn = event.paths.iter().any(|p| {
                        p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.to_ascii_lowercase().starts_with("wpndatabase.db"))
                    });
                    if touches_wpn {
                        let _ = fs_tx.send(());
                    }
                }
            },
            Config::default(),
        );

        let Ok(mut watcher) = watcher_res else {
            return;
        };
        if watcher.watch(&notif_dir, RecursiveMode::NonRecursive).is_err() {
            return;
        }

        let db_path = notif_dir.join("wpndatabase.db");
        let wal_path = notif_dir.join("wpndatabase.db-wal");
        let mut last_db_sig = file_sig(&db_path);
        let mut last_wal_sig = file_sig(&wal_path);
        let mut last_meta_poll = Instant::now();

        while !self.is_quitting.load(Ordering::Relaxed) {
            if stop_rx.try_recv().is_ok() {
                break;
            }
            match fs_rx.recv_timeout(Duration::from_millis(400)) {
                Ok(()) => {
                    // Debounce bursty WAL writes by 250ms.
                    while fs_rx.recv_timeout(Duration::from_millis(WAL_DEBOUNCE_MS)).is_ok() {}
                    if self.is_quitting.load(Ordering::Relaxed) || stop_rx.try_recv().is_ok() {
                        break;
                    }
                    last_db_sig = file_sig(&db_path);
                    last_wal_sig = file_sig(&wal_path);
                    last_meta_poll = Instant::now();
                    self.poll_wpn_database(false);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // On Windows 11, SQLite WAL appends often skip ReadDirectoryChangesW until checkpoint.
                    // Poll (len, mtime) metadata every 1200ms and only copy/query when changed (~0% idle CPU).
                    if last_meta_poll.elapsed() >= Duration::from_millis(WAL_META_POLL_MS) {
                        last_meta_poll = Instant::now();
                        let next_db_sig = file_sig(&db_path);
                        let next_wal_sig = file_sig(&wal_path);
                        if next_db_sig != last_db_sig || next_wal_sig != last_wal_sig {
                            last_db_sig = next_db_sig;
                            last_wal_sig = next_wal_sig;
                            self.poll_wpn_database(false);
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    }

    #[cfg(windows)]
    fn poll_wpn_database(&self, seed_only: bool) {
        if self.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_default();
        let notif_dir = local_app_data
            .join("Microsoft")
            .join("Windows")
            .join("Notifications");
        let db_src = notif_dir.join("wpndatabase.db");
        if !db_src.is_file() {
            self.initialized_snapshot.store(true, Ordering::SeqCst);
            return;
        }

        let temp_dir = std::env::temp_dir().join("windai-wpn");
        let _ = fs::create_dir_all(&temp_dir);
        let db_copy = temp_dir.join("wpndatabase.db");
        let wal_src = notif_dir.join("wpndatabase.db-wal");
        let wal_copy = temp_dir.join("wpndatabase.db-wal");
        let shm_src = notif_dir.join("wpndatabase.db-shm");
        let shm_copy = temp_dir.join("wpndatabase.db-shm");

        if fs::copy(&db_src, &db_copy).is_err() {
            self.initialized_snapshot.store(true, Ordering::SeqCst);
            return;
        }
        if wal_src.is_file() {
            let _ = fs::copy(&wal_src, &wal_copy);
        } else {
            let _ = fs::remove_file(&wal_copy);
        }
        if shm_src.is_file() {
            let _ = fs::copy(&shm_src, &shm_copy);
        } else {
            let _ = fs::remove_file(&shm_copy);
        }

        let Ok(conn) = Connection::open_with_flags(&db_copy, OpenFlags::SQLITE_OPEN_READ_ONLY)
        else {
            return;
        };

        let sql = if seed_only {
            "
            SELECT
                n.Id,
                n.Payload,
                n.ArrivalTime,
                COALESCE(n.Tag, ''),
                h.PrimaryId,
                a.AssetValue AS DisplayName
            FROM Notification n
            LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId
            LEFT JOIN HandlerAssets a ON n.HandlerId = a.HandlerId AND a.AssetKey = 'DisplayName'
            WHERE LOWER(n.Type) = 'toast'
            ORDER BY n.ArrivalTime DESC, n.Id DESC
            "
        } else {
            "
            SELECT
                n.Id,
                n.Payload,
                n.ArrivalTime,
                COALESCE(n.Tag, ''),
                h.PrimaryId,
                a.AssetValue AS DisplayName
            FROM Notification n
            LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId
            LEFT JOIN HandlerAssets a ON n.HandlerId = a.HandlerId AND a.AssetKey = 'DisplayName'
            WHERE LOWER(n.Type) = 'toast'
            ORDER BY n.ArrivalTime DESC, n.Id DESC
            LIMIT 25
            "
        };

        let Ok(mut stmt) = conn.prepare(sql) else {
            return;
        };

        let mut incoming: Vec<NotificationItem> = Vec::new();
        let rows = stmt.query_map([], |row| {
            let id: i64 = row.get(0)?;
            let payload = match row.get_ref(1)? {
                ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).to_string(),
                ValueRef::Blob(bytes) => decode_payload_bytes(bytes),
                _ => String::new(),
            };
            let arrival: i64 = row.get(2).unwrap_or(0);
            let tag: String = row.get(3).unwrap_or_default();
            let primary_id: String = row.get(4).unwrap_or_default();
            let display_name: String = row.get(5).unwrap_or_default();
            Ok((id, payload, arrival, tag, primary_id, display_name))
        });

        if let Ok(iter) = rows {
            let mut fetched: Vec<(i64, String, i64, String, String, String)> =
                iter.flatten().collect();
            // Process oldest -> newest so the newest notification ends up at the top of Inbox.
            fetched.reverse();

            let was_init = self.initialized_snapshot.load(Ordering::SeqCst);
            let Ok(mut seen) = self.seen_signatures.lock() else {
                return;
            };
            for (wpn_id, xml, arrival_ft, wpn_tag, primary_id, display_name) in fetched {
                let payload_hash = fnv1a_hash_str(&xml);
                let sig = (wpn_id, arrival_ft, payload_hash);
                if !seen.insert(sig) {
                    continue;
                }
                if seed_only || !was_init {
                    continue;
                }

                // Rely on startup seed_only + seen_wpn_ids instead of dropping timezone-skewed ArrivalTime rows.
                let arrival_ms = filetime_to_epoch_ms(arrival_ft);

                // Auto-suppress Windows toast banners for brand-new AUMIDs in real time.
                if !primary_id.trim().is_empty() {
                    self.notif_suppressor
                        .ensure_aumid_banner_suppressed(&primary_id);
                }

                let parsed = parse_toast_xml(&xml);
                let (clean_body, trailing_body_domain) = strip_trailing_domain_suffix(&parsed.body);
                let (clean_title, trailing_title_domain) = strip_trailing_domain_suffix(&parsed.title);
                let inferred_domain = if !parsed.domain.is_empty() {
                    Some(parsed.domain.clone())
                } else {
                    trailing_body_domain.or(trailing_title_domain)
                };
                let is_chrome = is_chrome_handler(&primary_id, &display_name)
                    || inferred_domain
                        .as_deref()
                        .is_some_and(is_known_web_app_domain);
                let site_info = if is_chrome {
                    let dom_input = inferred_domain
                        .as_deref()
                        .unwrap_or(parsed.header_title.as_str());
                    Some(classify_chrome_domain(dom_input))
                } else {
                    None
                };

                let app_name = match &site_info {
                    Some(si) => si.display_name.clone(),
                    None => format_app_name(if !display_name.is_empty() {
                        &display_name
                    } else if !parsed.header_title.is_empty() {
                        &parsed.header_title
                    } else {
                        &primary_id
                    }),
                };

                let is_telegram_desktop = !is_chrome
                    && [&app_name, &primary_id]
                        .iter()
                        .any(|s| s.to_ascii_lowercase().contains("telegram"));
                let site_domain = site_info.as_ref().and_then(|s| s.site_domain.clone());
                let site_category = site_info
                    .as_ref()
                    .map(|s| s.site_category)
                    .unwrap_or(ChromeSiteCategory::System);

                let (mut title, mut body) = if site_category == ChromeSiteCategory::Instagram {
                    if let Some((ig_t, ig_b)) =
                        parse_instagram_toast_texts(&parsed.all_texts, &parsed.header_title)
                    {
                        (ig_t, ig_b)
                    } else {
                        log_notif_debug(&format!(
                            "wpn={wpn_id} FILTERED Instagram filler texts={:?} header={:?}",
                            parsed.all_texts, parsed.header_title
                        ));
                        continue;
                    }
                } else {
                    let t = if !clean_title.is_empty() {
                        clean_title
                    } else {
                        app_name.clone()
                    };
                    let b = if !clean_body.is_empty() {
                        clean_body
                    } else if let Some(ref si) = site_info {
                        if let Some(ref dom) = si.site_domain {
                            format!("From {dom}")
                        } else {
                            "New notification".to_string()
                        }
                    } else {
                        "New notification".to_string()
                    };
                    (t, b)
                };

                // Second safety pass: drop generic Instagram summary/filler pushes
                if site_category == ChromeSiteCategory::Instagram
                    && is_instagram_filler_notification(&title, &body)
                {
                    log_notif_debug(&format!(
                        "wpn={wpn_id} FILTERED Instagram summary title={:?} body={:?}",
                        title, body
                    ));
                    continue;
                }
                title = title.trim().to_string();
                body = body.trim().to_string();

                if site_category == ChromeSiteCategory::Gmail {
                    // Privacy-safe Gmail diagnostic (no subject or body text logged).
                    log_notif_debug(&format!(
                        "gmail-wpn id={wpn_id} arrivalTime={arrival_ft} tag={:?} bodyLen={}",
                        wpn_tag,
                        body.len()
                    ));
                } else if is_telegram_desktop {
                    log_notif_debug(&format!(
                        "wpn={wpn_id} handler={primary_id} app=telegram-desktop hasLaunch={}",
                        !parsed.launch.is_empty()
                    ));
                } else if is_chrome || site_category == ChromeSiteCategory::Instagram {
                    let launch_preview: String = parsed.launch.chars().take(120).collect();
                    log_notif_debug(&format!(
                        "wpn={wpn_id} handler={primary_id} disp={display_name} app={app_name} dom={:?} cat={:?} title={:?} body={:?} texts={:?} launch={:?}",
                        site_domain,
                        site_category,
                        title,
                        body.chars().take(80).collect::<String>(),
                        parsed.all_texts,
                        launch_preview,
                    ));
                }
                let is_generic_sender = title.eq_ignore_ascii_case(&app_name)
                    || matches!(
                        title.to_ascii_lowercase().as_str(),
                        "instagram" | "messages" | "notifications" | "whatsapp" | "telegram"
                    );
                let telegram_peer = (site_category == ChromeSiteCategory::Telegram)
                    .then(|| crate::chrome_bridge::telegram_peer_from_launch(&parsed.launch))
                    .flatten();
                let avatar_data_url = if is_generic_sender {
                    None
                } else if site_category == ChromeSiteCategory::Telegram {
                    let photo = parsed
                        .avatar_data_url
                        .filter(|a| !crate::icon_resolver::is_telegram_logo(a));
                    if let (Some(peer), Some(photo)) = (&telegram_peer, &photo) {
                        crate::icon_resolver::save_telegram_avatar(peer, photo);
                    }
                    photo.or_else(|| {
                        crate::icon_resolver::load_telegram_avatar(telegram_peer.as_deref()?)
                    })
                } else {
                    parsed.avatar_data_url
                };
                let (can_reply, reply_meta) = compute_reply_capability(
                    site_category,
                    site_domain.as_deref(),
                    &title,
                    &app_name,
                    None,
                );
                let mut action_target = build_windows_action_target(
                    is_chrome,
                    site_domain.as_deref(),
                    &primary_id,
                    &app_name,
                );

                let (email_subject, email_snippet) = if site_category == ChromeSiteCategory::Gmail {
                    parse_gmail_notification(&title, &body)
                } else {
                    (None, None)
                };
                let click_url = action_target.url.clone();
                let thread_id = if site_category == ChromeSiteCategory::Telegram {
                    telegram_peer
                } else {
                    reply_meta.as_ref().and_then(|rm| rm.thread_id.clone())
                };
                if is_telegram_desktop && !parsed.launch.is_empty() {
                    // Replayed to Telegram on click (see window_focus::focus_telegram_desktop).
                    action_target.url = Some(parsed.launch.clone());
                }
                let sender_name = Some(title.clone()).filter(|s| !s.trim().is_empty());

                incoming.push(NotificationItem {
                    id: format!("win:{wpn_id}:{arrival_ft}:{payload_hash:x}"),
                    wpn_id: Some(wpn_id.max(0) as u64),
                    app_name,
                    title,
                    body,
                    timestamp: arrival_ms,
                    read: false,
                    source: "windows".to_string(),
                    is_chrome,
                    site_domain,
                    site_icon_url: parsed.site_icon_url,
                    site_category,
                    thumbnail_base64: parsed.thumbnail_base64.clone(),
                    image_data_url: parsed.thumbnail_base64,
                    avatar_data_url,
                    app_icon_data_url: None,
                    sender_icon_data_url: None,
                    email_subject,
                    email_snippet,
                    click_url,
                    thread_id,
                    account_index: None,
                    sender_name,
                    can_reply,
                    reply_meta,
                    action_target: Some(action_target),
                });
            }
        }

        self.initialized_snapshot.store(true, Ordering::SeqCst);
        if !incoming.is_empty() {
            self.emit_deduplicated(incoming);
        }
    }
}

#[cfg(windows)]
#[implement(IUIAutomationEventHandler)]
struct ToastEventHandler {
    uia: IUIAutomation,
    watcher: Arc<NotificationWatcher>,
}

#[cfg(windows)]
impl IUIAutomationEventHandler_Impl for ToastEventHandler_Impl {
    fn HandleAutomationEvent(
        &self,
        sender: Ref<'_, IUIAutomationElement>,
        _event_id: UIA_EVENT_ID,
    ) -> windows_core::Result<()> {
        if self.watcher.is_quitting.load(Ordering::Relaxed) {
            return Ok(());
        }
        let Some(el) = sender.as_ref() else {
            return Ok(());
        };

        // Fast pre-check before brief hydration sleep.
        let class_name = unsafe { el.CurrentClassName() }
            .map(|s| s.to_string())
            .unwrap_or_default();
        let name = unsafe { el.CurrentName() }
            .map(|s| s.to_string())
            .unwrap_or_default();
        let aid = unsafe { el.CurrentAutomationId() }
            .map(|s| s.to_string())
            .unwrap_or_default();

        let looks_like_toast = aid.eq_ignore_ascii_case("NormalToastView")
            || (class_name.eq_ignore_ascii_case("Windows.UI.Core.CoreWindow")
                && (name.to_ascii_lowercase().contains("notification")
                    || name.to_ascii_lowercase().contains("toast")));

        if !looks_like_toast {
            return Ok(());
        }

        // Allow XAML toast visual tree to finish hydrating text nodes.
        thread::sleep(Duration::from_millis(85));

        let Ok(text_var) = make_i4_variant(UIA_TextControlTypeId.0) else {
            return Ok(());
        };
        let Ok(text_cond) = (unsafe {
            self.uia
                .CreatePropertyCondition(UIA_ControlTypePropertyId, &text_var)
        }) else {
            return Ok(());
        };

        let Ok(nodes) = (unsafe { el.FindAll(TreeScope_Descendants, &text_cond) }) else {
            return Ok(());
        };
        let count = unsafe { nodes.Length() }.unwrap_or(0);
        if count <= 0 {
            return Ok(());
        }

        let mut items: Vec<String> = Vec::new();
        for i in 0..count {
            let Ok(node) = (unsafe { nodes.GetElement(i) }) else {
                continue;
            };
            let val = unsafe { node.CurrentName() }
                .map(|s| s.to_string().trim().to_string())
                .unwrap_or_default();
            if val.is_empty() {
                continue;
            }
            let lower = val.to_ascii_lowercase();
            if NOISE_TEXTS.iter().any(|&n| n == lower) || is_lone_timestamp(&val) {
                continue;
            }
            if items
                .last()
                .is_none_or(|prev| !prev.eq_ignore_ascii_case(&val))
            {
                items.push(val);
            }
        }

        if items.is_empty() {
            return Ok(());
        }

        let (raw_app, raw_title, raw_body) = if items.len() >= 3 {
            let body = items[2..items.len().min(4)].join(" · ");
            (items[0].clone(), items[1].clone(), body)
        } else if items.len() == 2 {
            (items[0].clone(), items[1].clone(), String::new())
        } else {
            ("Windows".to_string(), items[0].clone(), String::new())
        };

        let ts = now_ms();
        if ts < self.watcher.app_started_at - 2000 {
            return Ok(());
        }

        let (clean_body, trailing_body_domain) = strip_trailing_domain_suffix(&raw_body);
        let (clean_title, trailing_title_domain) = strip_trailing_domain_suffix(&raw_title);
        let trailing_dom = trailing_body_domain.or(trailing_title_domain);
        let is_chrome = is_chrome_handler(&raw_app, &raw_app)
            || trailing_dom.as_deref().is_some_and(is_known_web_app_domain);
        let site_info = if is_chrome {
            let candidate = trailing_dom
                .as_deref()
                .or_else(|| {
                    if !clean_body.is_empty() {
                        Some(clean_body.as_str())
                    } else {
                        Some(raw_app.as_str())
                    }
                })
                .unwrap_or("");
            Some(classify_chrome_domain(candidate))
        } else {
            None
        };
        let app_name = match &site_info {
            Some(si) => si.display_name.clone(),
            None => format_app_name(&raw_app),
        };
        let title = if clean_title.is_empty() {
            app_name.clone()
        } else {
            clean_title
        };
        let body = if clean_body.is_empty() {
            "New notification".to_string()
        } else {
            clean_body
        };

        let site_domain = site_info.as_ref().and_then(|s| s.site_domain.clone());
        let site_category = site_info
            .as_ref()
            .map(|s| s.site_category)
            .unwrap_or(ChromeSiteCategory::System);
        let (can_reply, reply_meta) = compute_reply_capability(
            site_category,
            site_domain.as_deref(),
            &title,
            &app_name,
            None,
        );
        let action_target =
            build_windows_action_target(is_chrome, site_domain.as_deref(), "", &app_name);

        let (email_subject, email_snippet) = if site_category == ChromeSiteCategory::Gmail {
            parse_gmail_notification(&title, &body)
        } else {
            (None, None)
        };
        let click_url = action_target.url.clone();
        let thread_id = reply_meta.as_ref().and_then(|rm| rm.thread_id.clone());
        let sender_name = Some(title.clone()).filter(|s| !s.trim().is_empty());

        let notif = NotificationItem {
            id: format!("uia:{}", Uuid::new_v4()),
            wpn_id: None,
            app_name,
            title,
            body,
            timestamp: ts,
            read: false,
            source: "windows".to_string(),
            is_chrome,
            site_domain,
            site_icon_url: None,
            site_category,
            thumbnail_base64: None,
            image_data_url: None,
            avatar_data_url: None,
            app_icon_data_url: None,
            sender_icon_data_url: None,
            email_subject,
            email_snippet,
            click_url,
            thread_id,
            account_index: None,
            sender_name,
            can_reply,
            reply_meta,
            action_target: Some(action_target),
        };

        if self.watcher.windai_only.load(Ordering::Relaxed) {
            hide_toast_window_if_safe(&self.uia, el);
        }

        self.watcher.emit_deduplicated(vec![notif]);
        Ok(())
    }
}

#[cfg(windows)]
fn hide_toast_window_if_safe(uia: &IUIAutomation, el: &IUIAutomationElement) {
    unsafe {
        let mut target_hwnd = el
            .CurrentNativeWindowHandle()
            .unwrap_or(HWND(std::ptr::null_mut()));
        if target_hwnd.0.is_null() {
            if let Ok(walker) = uia.ControlViewWalker() {
                let mut cur = el.clone();
                for _ in 0..8 {
                    let Ok(parent) = walker.GetParentElement(&cur) else {
                        break;
                    };
                    let h = parent
                        .CurrentNativeWindowHandle()
                        .unwrap_or(HWND(std::ptr::null_mut()));
                    if !h.0.is_null() {
                        target_hwnd = h;
                        break;
                    }
                    cur = parent;
                }
            }
        }
        if target_hwnd.0.is_null() {
            return;
        }
        let mut cls_buf = [0u16; 128];
        let cls_len = GetClassNameW(target_hwnd, &mut cls_buf);
        let cls = String::from_utf16_lossy(&cls_buf[..cls_len.max(0) as usize]);
        let mut title_buf = [0u16; 256];
        let title_len = GetWindowTextW(target_hwnd, &mut title_buf);
        let title = String::from_utf16_lossy(&title_buf[..title_len.max(0) as usize])
            .to_ascii_lowercase();
        if cls.eq_ignore_ascii_case("Windows.UI.Core.CoreWindow")
            && (title.contains("notification") || title.contains("toast"))
        {
            let _ = ShowWindow(target_hwnd, SW_HIDE);
        }
    }
}

#[cfg(windows)]
fn make_i4_variant(val: i32) -> windows_core::Result<VARIANT> {
    Ok(VARIANT::from(val))
}

#[cfg(windows)]
fn run_uia_sta_thread(watcher: Arc<NotificationWatcher>, tid_out: Arc<AtomicU32>) {
    unsafe {
        let tid = GetCurrentThreadId();
        tid_out.store(tid, Ordering::SeqCst);

        let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let uia_res: windows_core::Result<IUIAutomation> =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER);

        let Ok(uia) = uia_res else {
            if com_ok {
                CoUninitialize();
            }
            return;
        };

        let Ok(root) = uia.GetRootElement() else {
            if com_ok {
                CoUninitialize();
            }
            return;
        };

        // Keep AutomationId property alive reference for parity checks.
        let _ = UIA_AutomationIdPropertyId;
        let _ = BSTR::new();

        let handler: IUIAutomationEventHandler = ToastEventHandler {
            uia: uia.clone(),
            watcher: Arc::clone(&watcher),
        }
        .into();

        let _ = uia.AddAutomationEventHandler(
            UIA_Window_WindowOpenedEventId,
            &root,
            TreeScope_Subtree,
            None,
            &handler,
        );

        let mut msg = MSG::default();
        while !watcher.is_quitting.load(Ordering::Relaxed) {
            let ret = GetMessageW(&mut msg, None, 0, 0);
            if ret.0 <= 0 {
                break;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = uia.RemoveAutomationEventHandler(UIA_Window_WindowOpenedEventId, &root, &handler);
        if com_ok {
            CoUninitialize();
        }
        tid_out.store(0, Ordering::SeqCst);
    }
}

fn is_lone_timestamp(s: &str) -> bool {
    let trimmed = s.trim();
    let base = trimmed
        .strip_suffix("AM")
        .or_else(|| trimmed.strip_suffix("PM"))
        .or_else(|| trimmed.strip_suffix("am"))
        .or_else(|| trimmed.strip_suffix("pm"))
        .unwrap_or(trimmed)
        .trim();
    let Some((h, m)) = base.split_once(':') else {
        return false;
    };
    (1..=2).contains(&h.len())
        && m.len() == 2
        && h.chars().all(|c| c.is_ascii_digit())
        && m.chars().all(|c| c.is_ascii_digit())
}

fn decode_payload_bytes(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if bytes.len() >= 4 && bytes[1] == 0 && bytes[3] == 0 {
        let u16s: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    String::from_utf8_lossy(bytes).to_string()
}

fn filetime_to_epoch_ms(ft: i64) -> i64 {
    if ft <= 0 {
        return now_ms();
    }
    let ms = (ft / 10_000) - FILETIME_EPOCH_DIFF_MS;
    if !(946_684_800_000..=4_102_444_800_000).contains(&ms) {
        now_ms()
    } else {
        ms
    }
}

struct ParsedToastXml {
    title: String,
    body: String,
    all_texts: Vec<String>,
    header_title: String,
    domain: String,
    launch: String,
    thumbnail_base64: Option<String>,
    site_icon_url: Option<String>,
    avatar_data_url: Option<String>,
}

pub fn is_instagram_filler_notification(title: &str, body: &str) -> bool {
    let t = title.trim().to_ascii_lowercase();
    let b = body.trim().to_ascii_lowercase();
    if b.is_empty() {
        return true;
    }
    if b.contains("you have unseen notifications")
        || b.contains("you have unseen messages")
        || b.contains("you have new notifications")
        || b.contains("you have new messages")
    {
        return true;
    }
    let generic_title = matches!(t.as_str(), "messages" | "instagram" | "notifications");
    if generic_title
        && (b.contains("unseen")
            || b.ends_with("new message")
            || b.ends_with("new messages")
            || b.ends_with("new notification")
            || b.ends_with("new notifications")
            || b == "new notification")
    {
        return true;
    }
    false
}

fn strip_instagram_app_suffix(raw: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with("(instagram)") {
        trimmed[..trimmed.len() - "(instagram)".len()]
            .trim()
            .to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_instagram_toast_texts(raw_texts: &[String], header_title: &str) -> Option<(String, String)> {
    // Strip attribution/domain strings and trailing ` · instagram.com`
    let mut texts: Vec<String> = Vec::new();
    for raw in raw_texts {
        let (clean, _) = strip_trailing_domain_suffix(raw);
        let t = clean.trim();
        let tl = t.to_ascii_lowercase();
        if t.is_empty() || tl == "instagram.com" || tl == "www.instagram.com" {
            continue;
        }
        texts.push(t.to_string());
    }
    if texts.is_empty() {
        return None;
    }

    // Format 1: ["Instagram" | "Messages", "sender_name", "message text"]
    let first_l = texts[0].to_ascii_lowercase();
    let (title, body) = if (first_l == "instagram" || first_l == "messages") && texts.len() >= 3 {
        let sender = strip_instagram_app_suffix(&texts[1]);
        let msg = texts[2..].join(" · ");
        (sender, msg)
    } else if (first_l == "instagram" || first_l == "messages") && texts.len() == 2 {
        let second = texts[1].trim();
        let second_l = second.to_ascii_lowercase();
        if let Some(pos) = second_l.find(" sent you a message") {
            let sender = strip_instagram_app_suffix(&second[..pos]);
            (sender, "Sent you a message".to_string())
        } else if let Some(idx) = second.find(':') {
            let left = second[..idx].trim();
            let right = second[idx + 1..].trim();
            if !left.is_empty() && !right.is_empty() && !left.eq_ignore_ascii_case("http") && !left.eq_ignore_ascii_case("https") {
                (strip_instagram_app_suffix(left), right.to_string())
            } else {
                let fallback_t = if !header_title.trim().is_empty() && !header_title.trim().eq_ignore_ascii_case("instagram") {
                    strip_instagram_app_suffix(header_title)
                } else {
                    "Instagram".to_string()
                };
                (fallback_t, second.to_string())
            }
        } else {
            let fallback_t = if !header_title.trim().is_empty() && !header_title.trim().eq_ignore_ascii_case("instagram") {
                strip_instagram_app_suffix(header_title)
            } else {
                "Instagram".to_string()
            };
            (fallback_t, second.to_string())
        }
    } else if texts.len() >= 2 {
        // Format 4: ["sender_name (Instagram)", "message text"]
        let sender = strip_instagram_app_suffix(&texts[0]);
        let msg = texts[1..].join(" · ");
        (sender, msg)
    } else {
        // Format 2 single line: ["sender_name: message text"] or ["sender_name sent you a message"]
        let only = texts[0].trim();
        let only_l = only.to_ascii_lowercase();
        if let Some(pos) = only_l.find(" sent you a message") {
            (strip_instagram_app_suffix(&only[..pos]), "Sent you a message".to_string())
        } else if let Some(idx) = only.find(':') {
            let left = only[..idx].trim();
            let right = only[idx + 1..].trim();
            if !left.is_empty() && !right.is_empty() && !left.eq_ignore_ascii_case("http") && !left.eq_ignore_ascii_case("https") {
                (strip_instagram_app_suffix(left), right.to_string())
            } else {
                return None;
            }
        } else {
            return None;
        }
    };

    if is_instagram_filler_notification(&title, &body) {
        return None;
    }
    Some((title, body))
}

fn extract_known_domain_from_text(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    for known in [
        "web.whatsapp.com",
        "whatsapp.com",
        "www.instagram.com",
        "instagram.com",
        "web.telegram.org",
        "telegram.org",
        "music.youtube.com",
        "www.youtube.com",
        "youtube.com",
        "web.snapchat.com",
        "snapchat.com",
        "mail.google.com",
        "calendar.google.com",
        "discord.com",
        "github.com",
        "x.com",
        "twitter.com",
    ] {
        if lower.contains(known) {
            return known.strip_prefix("www.").unwrap_or(known).to_string();
        }
    }
    String::new()
}

fn parse_toast_xml(xml: &str) -> ParsedToastXml {
    if xml.is_empty() {
        return ParsedToastXml {
            title: String::new(),
            body: String::new(),
            all_texts: Vec::new(),
            header_title: String::new(),
            domain: String::new(),
            launch: String::new(),
            thumbnail_base64: None,
            site_icon_url: None,
            avatar_data_url: None,
        };
    }

    let launch = find_tag_attr(xml, "toast", "launch")
        .map(|s| decode_xml_entities(&s).trim().to_string())
        .unwrap_or_default();

    let header_title = find_tag_attr(xml, "header", "title")
        .map(|s| decode_xml_entities(&s).trim().to_string())
        .unwrap_or_default();

    let mut content_texts: Vec<String> = Vec::new();
    let mut attribution_domain = String::new();
    let lower_xml = xml.to_ascii_lowercase();
    let mut cursor = 0usize;

    while let Some(rel_start) = lower_xml[cursor..].find("<text") {
        let start = cursor + rel_start;
        let Some(rel_gt) = lower_xml[start..].find('>') else {
            break;
        };
        let open_end = start + rel_gt;
        let attrs = &xml[start + 5..open_end];
        if attrs.ends_with('/') {
            cursor = open_end + 1;
            continue;
        }
        let Some(rel_close) = lower_xml[open_end + 1..].find("</text>") else {
            break;
        };
        let close_start = open_end + 1 + rel_close;
        let inner = &xml[open_end + 1..close_start];
        cursor = close_start + 7;

        let cleaned = decode_xml_entities(&strip_tags(inner))
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if cleaned.is_empty() {
            continue;
        }

        if attrs
            .to_ascii_lowercase()
            .contains("placement=\"attribution\"")
            || attrs
                .to_ascii_lowercase()
                .contains("placement='attribution'")
        {
            let cand = extract_clean_domain(&cleaned);
            if !cand.is_empty() {
                attribution_domain = cand;
            }
            continue;
        }
        content_texts.push(cleaned);
    }

    if attribution_domain.is_empty() && content_texts.len() >= 2 {
        if let Some(last) = content_texts.last() {
            let cand = extract_clean_domain(last);
            if !cand.is_empty() {
                attribution_domain = cand;
                content_texts.pop();
            }
        }
    }
    if attribution_domain.is_empty() && !launch.is_empty() {
        let from_launch = extract_known_domain_from_text(&launch);
        if !from_launch.is_empty() {
            attribution_domain = from_launch;
        }
    }
    if attribution_domain.is_empty() {
        for t in &content_texts {
            let from_text = extract_known_domain_from_text(t);
            if !from_text.is_empty() {
                attribution_domain = from_text;
                break;
            }
        }
    }
    if attribution_domain.is_empty() && !header_title.is_empty() {
        let from_header = extract_known_domain_from_text(&header_title);
        if !from_header.is_empty() {
            attribution_domain = from_header;
        }
    }

    let (thumbnail_base64, site_icon_url, avatar_data_url) = extract_toast_images(xml);
    let title = content_texts.first().cloned().unwrap_or_default();
    let body = if content_texts.len() > 1 {
        content_texts[1..].join(" · ")
    } else {
        String::new()
    };

    ParsedToastXml {
        title,
        body,
        all_texts: content_texts,
        header_title,
        domain: attribution_domain,
        launch,
        thumbnail_base64,
        site_icon_url,
        avatar_data_url,
    }
}

fn find_tag_attr(xml: &str, tag: &str, attr: &str) -> Option<String> {
    let lower = xml.to_ascii_lowercase();
    let needle = format!("<{tag}");
    let start = lower.find(&needle)?;
    let end = lower[start..].find('>')? + start;
    extract_attr_value(&xml[start..end], attr)
}

fn extract_attr_value(attrs: &str, attr: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let key = format!("{attr}=");
    let pos = lower.find(&key)? + key.len();
    let rest = &attrs[pos..];
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let val_rest = &rest[1..];
    let end = val_rest.find(quote)?;
    Some(val_rest[..end].to_string())
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_xml_entities(s: &str) -> String {
    let mut out = s
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");

    // Numeric entities (&#123; and &#x1F;)
    let mut decoded = String::with_capacity(out.len());
    let mut rest = out.as_str();
    while let Some(pos) = rest.find("&#") {
        decoded.push_str(&rest[..pos]);
        let after = &rest[pos + 2..];
        if let Some(semi) = after.find(';') {
            let num_str = &after[..semi];
            let cp = if let Some(hex) = num_str.strip_prefix('x').or_else(|| num_str.strip_prefix('X')) {
                u32::from_str_radix(hex, 16).ok()
            } else {
                num_str.parse::<u32>().ok()
            };
            if let Some(ch) = cp.and_then(char::from_u32) {
                decoded.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        decoded.push_str("&#");
        rest = after;
    }
    decoded.push_str(rest);
    out = decoded;
    out
}

fn extract_toast_images(xml: &str) -> (Option<String>, Option<String>, Option<String>) {
    let lower = xml.to_ascii_lowercase();
    let mut cursor = 0usize;
    let mut candidates: Vec<(u8, String, String)> = Vec::new();

    while let Some(rel) = lower[cursor..].find("<image") {
        let start = cursor + rel;
        let Some(rel_end) = lower[start..].find('>') else {
            break;
        };
        let end = start + rel_end;
        let attrs = &xml[start + 6..end];
        cursor = end + 1;

        let Some(raw_src) = extract_attr_value(attrs, "src") else {
            continue;
        };
        let src = decode_xml_entities(&raw_src).trim().to_string();
        if src.is_empty() || src.len() > 600 {
            continue;
        }
        let placement = extract_attr_value(attrs, "placement")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let prio = match placement.as_str() {
            "hero" => 0,
            "" => 1,
            "applogooverride" => 2,
            _ => 3,
        };
        candidates.push((prio, placement, src));
    }

    candidates.sort_by_key(|(p, _, _)| *p);
    let mut hero_thumb: Option<String> = None;
    let mut site_icon: Option<String> = None;
    let mut avatar_data_url: Option<String> = None;

    for (_, placement, src) in candidates {
        let src_lower = src.to_ascii_lowercase();
        if placement == "applogooverride" {
            if src_lower.starts_with("https://") || src_lower.starts_with("http://") {
                if site_icon.is_none() {
                    site_icon = Some(src);
                }
            } else if avatar_data_url.is_none() {
                if let Some(path) = resolve_local_toast_image_path(&src) {
                    if let Some(url) = read_small_image_as_data_url(&path) {
                        avatar_data_url = Some(url);
                    }
                }
            }
            continue;
        }
        if placement.is_empty() {
            // Unplaced <image src="..."> in Windows Chrome/desktop toasts often holds the contact avatar.
            if let Some(path) = resolve_local_toast_image_path(&src) {
                if let Some(url) = read_small_image_as_data_url(&path) {
                    if avatar_data_url.is_none() {
                        avatar_data_url = Some(url.clone());
                    }
                    if hero_thumb.is_none() {
                        hero_thumb = Some(url);
                    }
                }
            }
            continue;
        }
        if hero_thumb.is_none() {
            if let Some(path) = resolve_local_toast_image_path(&src) {
                if let Some(url) = read_small_image_as_data_url(&path) {
                    hero_thumb = Some(url);
                }
            }
        }
    }
    (hero_thumb, site_icon, avatar_data_url)
}

fn resolve_local_toast_image_path(raw: &str) -> Option<PathBuf> {
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ms-appx:")
        || lower.starts_with("data:")
    {
        return None;
    }
    if let Some(rest) = lower
        .strip_prefix("ms-appdata:///local/")
        .or_else(|| lower.strip_prefix("ms-appdata://local/"))
    {
        let offset = raw.len() - rest.len();
        let rel = percent_decode(&raw[offset..]).replace('/', "\\");
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let pkgs_dir = PathBuf::from(local).join("Packages");
            if let Ok(entries) = fs::read_dir(&pkgs_dir) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                    if name.starts_with("microsoft.screensketch") {
                        let cand = entry.path().join("LocalState").join(&rel);
                        if cand.is_file() {
                            return Some(cand);
                        }
                    }
                }
            }
        }
        return None;
    }
    let mut s = raw.to_string();
    if lower.starts_with("file://localhost/") {
        s = s[17..].to_string();
    } else if lower.starts_with("file:///") {
        s = s[8..].to_string();
    }
    s = percent_decode(&s).replace('/', "\\").trim().to_string();
    if s.len() >= 3 && s.as_bytes()[1] == b':' && s.as_bytes()[2] == b'\\' {
        Some(PathBuf::from(s))
    } else if s.starts_with("\\\\") {
        Some(PathBuf::from(s))
    } else {
        None
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn read_small_image_as_data_url(path: &Path) -> Option<String> {
    let mut meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    // Snipping Tool occasionally flushes screenshot bytes slightly after inserting the toast row.
    if meta.len() == 0 {
        thread::sleep(Duration::from_millis(120));
        meta = fs::metadata(path).ok()?;
    }
    if meta.len() == 0 || meta.len() as usize >= MAX_TOAST_THUMB_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let mime = detect_image_mime(&bytes).or_else(|| {
        match path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => Some("image/png"),
            "jpg" | "jpeg" => Some("image/jpeg"),
            "webp" => Some("image/webp"),
            "gif" => Some("image/gif"),
            _ => None,
        }
    })?;
    Some(format!("data:{mime};base64,{}", BASE64.encode(&bytes)))
}

struct SiteInfo {
    site_domain: Option<String>,
    site_category: ChromeSiteCategory,
    display_name: String,
}

pub fn strip_trailing_domain_suffix(text: &str) -> (String, Option<String>) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return (String::new(), None);
    }
    let mut best_cut: Option<(usize, String)> = None;
    for sep in [" · ", " • ", " - ", "·", "•"] {
        if let Some(idx) = trimmed.rfind(sep) {
            let tail = trimmed[idx + sep.len()..].trim();
            let dom = extract_clean_domain(tail);
            if !dom.is_empty() {
                let prefix = trimmed[..idx].trim();
                best_cut = Some((prefix.len(), dom));
                break;
            }
        }
    }
    if let Some((prefix_len, dom)) = best_cut {
        (trimmed[..prefix_len].trim().to_string(), Some(dom))
    } else {
        (trimmed.to_string(), None)
    }
}

fn is_known_web_app_domain(domain: &str) -> bool {
    let d = extract_clean_domain(domain);
    matches!(
        d.as_str(),
        "web.whatsapp.com"
            | "whatsapp.com"
            | "instagram.com"
            | "web.telegram.org"
            | "telegram.org"
            | "youtube.com"
            | "music.youtube.com"
            | "web.snapchat.com"
            | "snapchat.com"
            | "mail.google.com"
            | "calendar.google.com"
            | "github.com"
            | "discord.com"
            | "x.com"
            | "twitter.com"
    ) || d.ends_with(".whatsapp.com")
        || d.ends_with(".instagram.com")
        || d.ends_with(".telegram.org")
        || d.ends_with(".youtube.com")
        || d.ends_with(".snapchat.com")
}

pub fn canonical_origin_for_domain(domain: &str) -> String {
    let d = extract_clean_domain(domain);
    if d == "whatsapp.com" || d.ends_with(".whatsapp.com") {
        "https://web.whatsapp.com".to_string()
    } else if d == "instagram.com" || d.ends_with(".instagram.com") {
        "https://www.instagram.com".to_string()
    } else if d == "telegram.org" || d.ends_with(".telegram.org") {
        "https://web.telegram.org".to_string()
    } else if d == "youtube.com" {
        "https://www.youtube.com".to_string()
    } else if d == "snapchat.com" || d.ends_with(".snapchat.com") {
        "https://web.snapchat.com".to_string()
    } else {
        format!("https://{d}")
    }
}

pub fn compute_reply_capability(
    site_category: ChromeSiteCategory,
    site_domain: Option<&str>,
    title: &str,
    app_name: &str,
    tab_id: Option<i64>,
) -> (Option<bool>, Option<NotificationReplyMeta>) {
    let dom_lower = site_domain.unwrap_or("").to_ascii_lowercase();
    let (platform, default_origin) = if site_category == ChromeSiteCategory::Whatsapp
        || dom_lower.contains("whatsapp")
    {
        (ReplyPlatform::Whatsapp, "https://web.whatsapp.com")
    } else if site_category == ChromeSiteCategory::Instagram || dom_lower.contains("instagram") {
        (ReplyPlatform::Instagram, "https://www.instagram.com")
    } else if site_category == ChromeSiteCategory::Telegram || dom_lower.contains("telegram") {
        (ReplyPlatform::Telegram, "https://web.telegram.org")
    } else {
        return (None, None);
    };

    let sender = title.trim();
    if sender.is_empty() {
        return (None, None);
    }
    let sender_l = sender.to_ascii_lowercase();
    let app_l = app_name.trim().to_ascii_lowercase();
    if sender_l == app_l
        || matches!(
            sender_l.as_str(),
            "whatsapp"
                | "instagram"
                | "messages"
                | "notifications"
                | "telegram"
                | "chrome"
                | "google chrome"
                | "new notification"
                | "notification"
        )
    {
        return (None, None);
    }

    let origin = site_domain
        .map(canonical_origin_for_domain)
        .unwrap_or_else(|| default_origin.to_string());
    (
        Some(true),
        Some(NotificationReplyMeta {
            platform,
            sender_name: sender.to_string(),
            origin,
            tab_id,
            thread_id: None,
            tag: None,
        }),
    )
}

fn is_chrome_handler(primary_id: &str, display_name: &str) -> bool {
    let pid = primary_id.trim();
    if pid.starts_with("Chrome._crx_") {
        return true;
    }
    let pid_l = pid.to_ascii_lowercase();
    let dn_l = display_name.to_ascii_lowercase();
    pid_l.contains("chrome")
        || pid_l.contains("chromium")
        || dn_l.contains("google chrome")
        || dn_l.contains("chromium")
}

fn extract_clean_domain(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    for prefix in ["via ", "from ", "https://", "http://"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.to_string();
        }
    }
    let host = s
        .split(['/', '?', ':'])
        .next()
        .unwrap_or("")
        .strip_prefix("www.")
        .unwrap_or_else(|| s.split(['/', '?', ':']).next().unwrap_or(""));
    if host.is_empty() || host.contains(' ') || !host.contains('.') {
        return String::new();
    }
    let valid = host
        .split('.')
        .all(|label| !label.is_empty() && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    if valid {
        host.to_string()
    } else {
        String::new()
    }
}

fn classify_chrome_domain(raw: &str) -> SiteInfo {
    let domain = extract_clean_domain(raw);
    if domain.is_empty() {
        return SiteInfo {
            site_domain: None,
            site_category: ChromeSiteCategory::Chrome,
            display_name: "Chrome".to_string(),
        };
    }
    let (cat, label) = if domain == "youtube.com"
        || domain == "music.youtube.com"
        || domain.ends_with(".youtube.com")
    {
        (ChromeSiteCategory::Youtube, "YouTube")
    } else if domain == "mail.google.com" {
        (ChromeSiteCategory::Gmail, "Gmail")
    } else if domain == "calendar.google.com" {
        (ChromeSiteCategory::Calendar, "Calendar")
    } else if domain == "github.com" || domain.ends_with(".github.com") {
        (ChromeSiteCategory::Github, "GitHub")
    } else if domain == "web.whatsapp.com" || domain == "whatsapp.com" || domain.ends_with(".whatsapp.com") {
        (ChromeSiteCategory::Whatsapp, "WhatsApp")
    } else if domain == "web.telegram.org" || domain == "telegram.org" || domain.ends_with(".telegram.org") {
        (ChromeSiteCategory::Telegram, "Telegram")
    } else if domain == "instagram.com" || domain.ends_with(".instagram.com") {
        (ChromeSiteCategory::Instagram, "Instagram")
    } else if domain == "web.snapchat.com" || domain == "snapchat.com" || domain.ends_with(".snapchat.com") {
        (ChromeSiteCategory::Snapchat, "Snapchat")
    } else if domain == "discord.com"
        || domain == "ptb.discord.com"
        || domain == "canary.discord.com"
    {
        (ChromeSiteCategory::Discord, "Discord")
    } else if domain == "x.com" || domain == "twitter.com" {
        (ChromeSiteCategory::X, "X")
    } else if domain == "twitch.tv" || domain.ends_with(".twitch.tv") {
        (ChromeSiteCategory::Chrome, "Twitch")
    } else if domain == "reddit.com" || domain.ends_with(".reddit.com") {
        (ChromeSiteCategory::Chrome, "Reddit")
    } else if domain == "app.slack.com" || domain.ends_with(".slack.com") {
        (ChromeSiteCategory::Chrome, "Slack")
    } else {
        let pretty = domain
            .split('.')
            .next()
            .filter(|s| !s.is_empty())
            .map(|s| {
                let mut ch = s.chars();
                match ch.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + ch.as_str(),
                    None => domain.clone(),
                }
            })
            .unwrap_or_else(|| domain.clone());
        return SiteInfo {
            site_domain: Some(domain),
            site_category: ChromeSiteCategory::Chrome,
            display_name: pretty,
        };
    };

    SiteInfo {
        site_domain: Some(domain),
        site_category: cat,
        display_name: label.to_string(),
    }
}

fn build_windows_action_target(
    is_chrome: bool,
    site_domain: Option<&str>,
    primary_id: &str,
    app_name: &str,
) -> NotificationActionTarget {
    if is_chrome {
        if let Some(dom) = site_domain.filter(|d| !d.trim().is_empty()) {
            let origin = canonical_origin_for_domain(dom);
            return NotificationActionTarget {
                kind: Some(NotificationActionKind::ChromeWeb),
                tab_id: None,
                url: Some(origin.clone()),
                origin: Some(origin),
                aumid: if primary_id.is_empty() {
                    None
                } else {
                    Some(primary_id.to_string())
                },
                process_name: Some("chrome.exe".to_string()),
                exe_path: None,
            };
        }
        return NotificationActionTarget {
            kind: Some(NotificationActionKind::DesktopApp),
            tab_id: None,
            url: None,
            origin: None,
            aumid: if primary_id.is_empty() {
                None
            } else {
                Some(primary_id.to_string())
            },
            process_name: Some("chrome.exe".to_string()),
            exe_path: None,
        };
    }

    let pid_trim = primary_id.trim();
    if pid_trim.contains('!') {
        return NotificationActionTarget {
            kind: Some(NotificationActionKind::UwpApp),
            tab_id: None,
            url: None,
            origin: None,
            aumid: Some(pid_trim.to_string()),
            process_name: infer_process_name_from_app(app_name),
            exe_path: None,
        };
    }

    let exe_path = (pid_trim.contains('\\') || pid_trim.contains('/'))
        .then(|| pid_trim.to_string());
    let proc_name = infer_process_name_from_app(app_name).or_else(|| {
        exe_path.as_deref().and_then(|p| {
            Path::new(p)
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_ascii_lowercase())
        })
    });

    NotificationActionTarget {
        kind: Some(NotificationActionKind::DesktopApp),
        tab_id: None,
        url: None,
        origin: None,
        aumid: if pid_trim.is_empty() {
            None
        } else {
            Some(pid_trim.to_string())
        },
        process_name: proc_name,
        exe_path,
    }
}

fn infer_process_name_from_app(app_name: &str) -> Option<String> {
    let lower = app_name.trim().to_ascii_lowercase();
    let name = if lower.contains("snipping") {
        "snippingtool.exe"
    } else if lower.contains("explorer") {
        "explorer.exe"
    } else if lower.contains("discord") {
        "discord.exe"
    } else if lower.contains("spotify") {
        "spotify.exe"
    } else if lower.contains("whatsapp") {
        "whatsapp.exe"
    } else if lower.contains("telegram") {
        "telegram.exe"
    } else if lower.contains("security") || lower.contains("defender") {
        "sechealthui.exe"
    } else if lower.contains("settings") {
        "systemsettings.exe"
    } else if lower.contains("chrome") {
        "chrome.exe"
    } else if lower.contains("edge") {
        "msedge.exe"
    } else if lower.contains("code") {
        "code.exe"
    } else if lower.contains("antigravity") {
        "antigravity.exe"
    } else {
        return None;
    };
    Some(name.to_string())
}

fn format_app_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Windows".to_string();
    }
    let lower = trimmed.to_ascii_lowercase();
    let known: &[(&[&str], &str)] = &[
        (&["screensketch", "snipping"], "Snipping Tool"),
        (
            &["securityandmaintenance", "windowsdefender", "sechealthui"],
            "Windows Security",
        ),
        (&["microsoft.windows.explorer"], "File Explorer"),
        (
            &[
                "windows.systemtoast.wifi",
                "immersivecontrolpanel",
                "systemsettings",
            ],
            "Settings",
        ),
        (&["microsoft.windowsstore"], "Microsoft Store"),
        (&["shellexperiencehost"], "Windows"),
        (&["discord"], "Discord"),
        (&["whatsapp"], "WhatsApp"),
        (&["spotify"], "Spotify"),
        (&["msedge"], "Edge"),
        (&["chrome"], "Chrome"),
    ];
    for (needles, name) in known {
        if needles.iter().any(|n| lower.contains(n)) {
            return (*name).to_string();
        }
    }

    if let Some((pkg, _)) = trimmed.split_once('!') {
        let base = pkg.split('_').next().unwrap_or(pkg);
        let cand = base.rsplit('.').next().unwrap_or(base);
        let mut spaced = String::new();
        let chars: Vec<char> = cand.chars().collect();
        for (i, ch) in chars.iter().enumerate() {
            if i > 0 && ch.is_ascii_uppercase() && chars[i - 1].is_ascii_lowercase() {
                spaced.push(' ');
            }
            spaced.push(*ch);
        }
        let s = spaced.trim();
        if !s.is_empty() {
            return s.to_string();
        }
    }

    if trimmed.contains('\\') || trimmed.contains('/') {
        let file = trimmed.rsplit(['\\', '/']).next().unwrap_or(trimmed);
        let stem = file
            .strip_suffix(".exe")
            .or_else(|| file.strip_suffix(".EXE"))
            .unwrap_or(file)
            .trim();
        if !stem.is_empty() {
            return stem.to_string();
        }
    }

    if let Some(last) = trimmed.rsplit('.').next() {
        if !last.is_empty() && trimmed.contains('.') {
            return last.to_string();
        }
    }

    trimmed.to_string()
}
