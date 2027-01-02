mod bluetooth;
mod build_server;
mod calendar;
mod chat_quiet;
mod chrome_bridge;
mod claude_code;
mod dictate;
mod desktop_media_fallback;
mod file_preview;
mod file_search;
mod focus_timer;
mod fullscreen;
mod gemma;
mod glass_capture;
mod greetings;
mod icon_resolver;
mod listen;
mod lyrics;
mod media_hub;
mod microphone;
mod music_pulse;
mod more_controls;
mod notif_actions;
mod notif_history;
mod notif_suppressor;
mod notif_watcher;
mod paths;
mod pc_stats;
mod power_monitor;
mod progress_watcher;
mod quick_controls;
mod screen_ripple;
mod settings;
mod settings_window;
mod shelf;
mod startup;
mod store;
mod tray;
mod types;
mod updates;
mod voice;
mod voice_actions;
mod voice_answer;
mod voice_daily;
mod voice_daily_actions;
mod voice_guess;
mod voice_page;
mod voice_match;
mod voice_missed;
mod voice_model;
mod voice_more;
mod voice_more_actions;
mod voice_numbers;
mod voice_press;
mod voice_screen;
mod voice_scroll;
mod voice_touch;
mod voice_translate;
mod weather;
mod wifi;
mod window_focus;
mod window_physics;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Emitter, Manager, State, WebviewWindow, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;

use build_server::BuildServer;
use chrome_bridge::ChromeBridge;
use desktop_media_fallback::DesktopMediaFallback;
use greetings::GreetingState;
use icon_resolver::IconResolver;
use media_hub::MediaHub;
use notif_suppressor::NotifSuppressor;
use notif_watcher::NotificationWatcher;
use paths::{now_ms, windai_appdata_dir};
use power_monitor::PowerMonitor;
use progress_watcher::ProgressWatcher;
use settings::{AppSettings, IntegrationsStatus, SettingsStore};
use store::TodoStore;
use types::{
    AddTodoInput, AlertPayload, BuildSession, DownloadCommand, InitialIslandState, MediaCommand,
    NativeProgressItem, NotificationActionKind, NotificationItem, NotificationReplyResult,
    TodoItem, UpdateTodoInput,
};
use window_physics::SharedHitbox;

const MAX_NOTIFICATIONS: usize = 50;
const CROSS_LAYER_DEDUP_MS: i64 = 8000;
const GMAIL_DOM_DEDUP_MS: i64 = 180_000;

pub struct AppState {
    pub is_quitting: Arc<AtomicBool>,
    pub hitbox: SharedHitbox,
    pub greeting: Mutex<GreetingState>,
    pub todo_store: Arc<TodoStore>,
    pub notifications: Arc<Mutex<Vec<NotificationItem>>>,
    pub notif_history: Arc<notif_history::NotifHistory>,
    pub notif_suppressor: Arc<NotifSuppressor>,
    pub notification_watcher: Arc<NotificationWatcher>,
    pub progress_watcher: Arc<ProgressWatcher>,
    pub icon_resolver: Arc<IconResolver>,
    pub media_hub: Arc<MediaHub>,
    pub desktop_fallback: Arc<DesktopMediaFallback>,
    pub chrome_bridge: Arc<ChromeBridge>,
    pub build_server: Arc<BuildServer>,
    pub settings_store: Arc<SettingsStore>,
    pub power_monitor: PowerMonitor,
}

fn fnv1a_payload_hash(data_url: &str) -> u64 {
    let bytes = data_url
        .split_once(',')
        .map(|(_, rest)| rest.as_bytes())
        .unwrap_or_else(|| data_url.as_bytes());
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn clear_duplicate_avatar(item: &mut NotificationItem) {
    if item.title.trim().eq_ignore_ascii_case(item.app_name.trim()) {
        item.avatar_data_url = None;
        return;
    }
    if let (Some(ref avatar), Some(ref app_icon)) = (&item.avatar_data_url, &item.app_icon_data_url)
    {
        if avatar == app_icon || fnv1a_payload_hash(avatar) == fnv1a_payload_hash(app_icon) {
            item.avatar_data_url = None;
        }
    }
}

fn enrich_notification(
    resolver: &Arc<IconResolver>,
    bridge: &Arc<ChromeBridge>,
    mut item: NotificationItem,
) -> NotificationItem {
    // Permanently lock Gmail notifications to WindAI's official Gmail "M" logo
    // so they never fall back to Google's generic "G" favicon.
    if item.site_category == types::ChromeSiteCategory::Gmail
        || item.app_name.trim().eq_ignore_ascii_case("gmail")
    {
        if let Some(gmail_icon) = resolver.get_brand_icon_data_url("gmail") {
            item.app_icon_data_url = Some(gmail_icon);
        }
        clear_duplicate_avatar(&mut item);
        return item;
    }

    if item.is_chrome {
        let domain = item.site_domain.clone().or_else(|| {
            item.action_target
                .as_ref()
                .and_then(|t| t.origin.as_deref().or(t.url.as_deref()))
                .and_then(icon_resolver::normalize_domain_host)
        });

        if let Some(ref dom) = domain {
            // Priority 0: Permanent static official brand icon for messaging/major platforms
            // (never uses dynamic unread-count tab favicons like WhatsApp's green "1" badge).
            if let Some(brand) = icon_resolver::brand_key_for_domain(dom) {
                if let Some(brand_icon) = resolver.get_brand_icon_data_url(brand) {
                    item.app_icon_data_url = Some(brand_icon);
                    clear_duplicate_avatar(&mut item);
                    return item;
                }
            }

            // Priority 1: Open Chrome tab favicon matching this domain/origin (non-dynamic hosts only)
            if !icon_resolver::is_dynamic_badge_favicon_host(dom) {
                if let Some(tab_fav) = bridge.get_origin_favicon(dom) {
                    if tab_fav.starts_with("data:image/") {
                        item.app_icon_data_url = Some(tab_fav);
                        clear_duplicate_avatar(&mut item);
                        return item;
                    }
                    if let Some(cached) = resolver.get_cached_image_url(&tab_fav) {
                        item.app_icon_data_url = Some(cached);
                        clear_duplicate_avatar(&mut item);
                        return item;
                    }
                    resolver.request_tab_icon(&tab_fav);
                }

                // Priority 2: Notification's own site icon URL
                if let Some(ref site_icon) = item.site_icon_url {
                    if site_icon.starts_with("data:image/") {
                        item.app_icon_data_url = Some(site_icon.clone());
                        clear_duplicate_avatar(&mut item);
                        return item;
                    }
                    if let Some(cached) = resolver.get_cached_image_url(site_icon) {
                        item.app_icon_data_url = Some(cached);
                        clear_duplicate_avatar(&mut item);
                        return item;
                    }
                    resolver.request_tab_icon(site_icon);
                }
            }

            // Priority 3: Permanent domain high-res favicon cache (%APPDATA%/WindAI/icon-cache/domains)
            if let Some(cached_dom) = resolver.get_cached_domain_icon(dom) {
                item.app_icon_data_url = Some(cached_dom);
                clear_duplicate_avatar(&mut item);
                return item;
            }
            resolver.request_domain_icon(dom, item.site_icon_url.clone());
            clear_duplicate_avatar(&mut item);
            return item;
        }

        // Priority 4: Chrome official icon ONLY if no website domain can be identified
        let cached = resolver.get_cached_app_icon("chrome");
        if cached.is_none() {
            resolver.request_app_icon("chrome");
        }
        if cached.is_some() {
            item.app_icon_data_url = cached;
        }
        clear_duplicate_avatar(&mut item);
        return item;
    }

    let app_id = item.action_target.as_ref().and_then(|t| t.aumid.as_deref());
    let cached = match app_id {
        Some(id) => resolver.sender_icon(id, &item.app_name),
        None => {
            resolver.request_app_icon(&item.app_name);
            resolver.get_cached_app_icon(&item.app_name)
        }
    };
    if cached.is_some() {
        item.app_icon_data_url = cached;
    }
    clear_duplicate_avatar(&mut item);
    item
}

fn normalize_dedup_text(raw: &str) -> String {
    let (stripped, _) = notif_watcher::strip_trailing_domain_suffix(raw);
    stripped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_ascii_lowercase()
}

fn body_prefix_120(raw: &str) -> String {
    normalize_dedup_text(raw).chars().take(120).collect()
}

fn is_generic_app_label(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "" | "chrome" | "google chrome" | "chromium" | "windows" | "system"
    )
}

fn notification_dedup_keys(item: &NotificationItem) -> (String, String) {
    let entity = item
        .site_domain
        .as_deref()
        .map(|d| d.trim().to_ascii_lowercase())
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| item.app_name.trim().to_ascii_lowercase());
    let norm_title = normalize_dedup_text(&item.title);
    let norm_body = body_prefix_120(&item.body);
    let key_primary = format!("{entity}|{norm_title}|{norm_body}");
    let key_fallback = format!("{norm_title}|{norm_body}");
    (key_primary, key_fallback)
}

fn notifications_are_duplicate(a: &NotificationItem, b: &NotificationItem) -> bool {
    let is_gmail_pair = a.site_category == types::ChromeSiteCategory::Gmail
        && b.site_category == types::ChromeSiteCategory::Gmail;
    let max_window = if is_gmail_pair {
        GMAIL_DOM_DEDUP_MS
    } else {
        CROSS_LAYER_DEDUP_MS
    };
    if (a.timestamp - b.timestamp).abs() > max_window {
        return false;
    }
    let (a1, a2) = notification_dedup_keys(a);
    let (b1, b2) = notification_dedup_keys(b);
    let b_body = body_prefix_120(&b.body);
    let a_body = body_prefix_120(&a.body);
    let a_title = normalize_dedup_text(&a.title);
    let b_title = normalize_dedup_text(&b.title);
    // Gmail two-way dedup (180s window across gmail-atom / gmail-dom + wpndatabase.db toasts):
    // - If one side is gmail-atom/gmail-dom and the other is Windows/chrome-ext toast, match on (sender, subject)
    //   so the second event patches in place instead of creating a duplicate card.
    // - Consecutive emails from the same sender with different subjects remain separate cards.
    if is_gmail_pair {
        let a_subj = a
            .email_subject
            .as_deref()
            .map(normalize_dedup_text)
            .unwrap_or_default();
        let b_subj = b
            .email_subject
            .as_deref()
            .map(normalize_dedup_text)
            .unwrap_or_default();
        let cross_source = a.source != b.source;
        if cross_source && !a_title.is_empty() && a_title == b_title && !a_subj.is_empty() && a_subj == b_subj {
            return true;
        }
        let a_app = a.app_name.trim().to_ascii_lowercase();
        let b_app = b.app_name.trim().to_ascii_lowercase();
        let a_snip = a
            .email_snippet
            .as_deref()
            .map(body_prefix_120)
            .unwrap_or_else(|| a_body.clone());
        let b_snip = b
            .email_snippet
            .as_deref()
            .map(body_prefix_120)
            .unwrap_or_else(|| b_body.clone());
        let a_key = format!("{a_app}|{a_title}|{a_subj}|{a_snip}");
        let b_key = format!("{b_app}|{b_title}|{b_subj}|{b_snip}");
        return (!a_subj.is_empty() || !a_snip.is_empty()) && a_key == b_key;
    }
    if a1 == b1 {
        return true;
    }
    if !a_title.is_empty() && !b_body.is_empty() && a2 == b2 {
        return true;
    }
    // Aggressive Instagram dedup: collapse generic summary/app-titled push into the real sender push
    if a.site_category == types::ChromeSiteCategory::Instagram
        && b.site_category == types::ChromeSiteCategory::Instagram
        && !a_body.is_empty()
        && a_body == b_body
    {
        let a_generic = matches!(a_title.as_str(), "instagram" | "messages" | "notifications");
        let b_generic = matches!(b_title.as_str(), "instagram" | "messages" | "notifications");
        if a_generic || b_generic {
            return true;
        }
    }
    false
}

fn pop_up(app: &tauri::AppHandle, latest: NotificationItem) {
    tray::ensure_visible_and_wake(app);
    let _ = app.emit(
        "island:alert",
        AlertPayload::Notification {
            id: format!("notif:{}", latest.id),
            notification_id: latest.id,
            app_name: latest.app_name,
            title: latest.title,
            body: latest.body,
            timestamp: latest.timestamp,
            is_chrome: latest.is_chrome,
            site_domain: latest.site_domain,
            site_category: latest.site_category,
            thumbnail_base64: latest.thumbnail_base64,
            image_data_url: latest.image_data_url,
            avatar_data_url: latest.avatar_data_url,
            app_icon_data_url: latest.app_icon_data_url,
            sender_icon_data_url: latest.sender_icon_data_url,
            email_subject: latest.email_subject,
            email_snippet: latest.email_snippet,
            mail_code: latest.mail_code,
            mail_link: latest.mail_link,
            can_reply: latest.can_reply,
            reply_meta: latest.reply_meta,
        },
    );
}

fn merge_notification(existing: &mut NotificationItem, incoming: &NotificationItem) {
    if is_generic_app_label(&existing.app_name) && !is_generic_app_label(&incoming.app_name) {
        existing.app_name = incoming.app_name.clone();
        existing.site_category = incoming.site_category;
    }
    if existing.is_chrome || incoming.is_chrome {
        existing.is_chrome = true;
    }
    let (clean_ex_body, ex_dom) = notif_watcher::strip_trailing_domain_suffix(&existing.body);
    let (clean_in_body, in_dom) = notif_watcher::strip_trailing_domain_suffix(&incoming.body);
    existing.body = clean_ex_body;
    if existing.site_domain.is_none() {
        existing.site_domain = incoming.site_domain.clone().or(in_dom).or(ex_dom);
    }
    if existing.wpn_id.is_none() && incoming.wpn_id.is_some() {
        existing.wpn_id = incoming.wpn_id;
    }
    if existing.site_icon_url.is_none() && incoming.site_icon_url.is_some() {
        existing.site_icon_url = incoming.site_icon_url.clone();
    }
    if existing.thumbnail_base64.is_none() && incoming.thumbnail_base64.is_some() {
        existing.thumbnail_base64 = incoming.thumbnail_base64.clone();
    }
    if existing.image_data_url.is_none() && incoming.image_data_url.is_some() {
        existing.image_data_url = incoming.image_data_url.clone();
    }
    if existing.avatar_data_url.is_none() && incoming.avatar_data_url.is_some() {
        existing.avatar_data_url = incoming.avatar_data_url.clone();
    }
    if existing.app_icon_data_url.is_none() && incoming.app_icon_data_url.is_some() {
        existing.app_icon_data_url = incoming.app_icon_data_url.clone();
    }
    if existing.sender_icon_data_url.is_none() && incoming.sender_icon_data_url.is_some() {
        existing.sender_icon_data_url = incoming.sender_icon_data_url.clone();
    }
    if existing.email_subject.is_none() && incoming.email_subject.is_some() {
        existing.email_subject = incoming.email_subject.clone();
    }
    if existing.email_snippet.is_none() && incoming.email_snippet.is_some() {
        existing.email_snippet = incoming.email_snippet.clone();
    }
    if existing.mail_code.is_none() && existing.mail_link.is_none() {
        existing.mail_code = incoming.mail_code.clone();
        existing.mail_link = incoming.mail_link.clone();
    }
    if existing.click_url.is_none() && incoming.click_url.is_some() {
        existing.click_url = incoming.click_url.clone();
    } else if let (Some(ref cur_url), Some(ref new_url)) =
        (&existing.click_url, &incoming.click_url)
    {
        if (new_url.contains("message_id=") && !cur_url.contains("message_id="))
            || (new_url.contains("#all/") && !cur_url.contains("#all/"))
            || (new_url.contains("#inbox/") && !cur_url.contains("#inbox/"))
            || (new_url.contains("/direct/t/") && !cur_url.contains("/direct/t/"))
        {
            existing.click_url = Some(new_url.clone());
        }
    }
    if existing.thread_id.is_none() && incoming.thread_id.is_some() {
        existing.thread_id = incoming.thread_id.clone();
    }
    if existing.account_index.is_none() && incoming.account_index.is_some() {
        existing.account_index = incoming.account_index;
    }
    if existing.sender_name.is_none() && incoming.sender_name.is_some() {
        existing.sender_name = incoming.sender_name.clone();
    }
    if (existing.body.is_empty() || existing.body == "New notification")
        && !clean_in_body.is_empty()
        && clean_in_body != "New notification"
    {
        existing.body = clean_in_body;
    }
    if existing.can_reply != Some(true) && incoming.can_reply == Some(true) {
        existing.can_reply = incoming.can_reply;
        existing.reply_meta = incoming.reply_meta.clone();
    } else if let (Some(ref mut ex_rm), Some(ref in_rm)) =
        (&mut existing.reply_meta, &incoming.reply_meta)
    {
        if ex_rm.tab_id.is_none() && in_rm.tab_id.is_some() {
            ex_rm.tab_id = in_rm.tab_id;
        }
    }
    if let Some(ref inc_target) = incoming.action_target {
        let target = existing.action_target.get_or_insert_with(Default::default);
        if target.tab_id.is_none() && inc_target.tab_id.is_some() {
            target.tab_id = inc_target.tab_id;
            target.kind = Some(NotificationActionKind::ChromeWeb);
        }
        if target.url.is_none() && inc_target.url.is_some() {
            target.url = inc_target.url.clone();
        } else if let (Some(ref cur_url), Some(ref new_url)) = (&target.url, &inc_target.url) {
            if (new_url.contains("message_id=") && !cur_url.contains("message_id="))
                || (new_url.contains("#all/") && !cur_url.contains("#all/"))
                || (new_url.contains("#inbox/") && !cur_url.contains("#inbox/"))
                || (new_url.contains("/direct/t/") && !cur_url.contains("/direct/t/"))
                || (new_url.len() > cur_url.len() && inc_target.tab_id.is_some())
            {
                target.url = Some(new_url.clone());
            }
        }
        if target.origin.is_none() && inc_target.origin.is_some() {
            target.origin = inc_target.origin.clone();
        }
        if target.aumid.is_none() && inc_target.aumid.is_some() {
            target.aumid = inc_target.aumid.clone();
        }
        if target.process_name.is_none() && inc_target.process_name.is_some() {
            target.process_name = inc_target.process_name.clone();
        }
        if target.exe_path.is_none() && inc_target.exe_path.is_some() {
            target.exe_path = inc_target.exe_path.clone();
        }
        if target.kind.is_none() {
            target.kind = inc_target.kind;
        }
    }
}

#[tauri::command]
fn set_island_bounds(state: State<'_, AppState>, x: f64, y: f64, width: f64, height: f64) {
    window_physics::set_island_bounds_impl(&state.hitbox, x, y, width, height);
}

#[tauri::command]
fn set_window_focusable(window: WebviewWindow, state: State<'_, AppState>, focusable: bool) {
    if focusable {
        if let Ok(mut g) = state.hitbox.lock() {
            g.visible = true;
        }
        let _ = window.show();
    }
    window_physics::set_window_focusable_impl(&window, &state.hitbox, focusable);
}

/// The island asks for this itself after a new size is saved, once it has faded out.
#[tauri::command]
fn resize_island(window: WebviewWindow, state: State<'_, AppState>, percent: u32) {
    window_physics::set_island_size(&window, &state.hitbox, percent.clamp(80, 130));
}

/// See `HitboxState::beside`.
#[tauri::command]
fn place_island(window: WebviewWindow, state: State<'_, AppState>, beside: Option<f64>) {
    window_physics::place_island(&window, &state.hitbox, beside);
}

#[tauri::command]
fn set_ignore_mouse_events(_ignore: bool) {
    // Hitbox poller (60 Hz) owns WS_EX_TRANSPARENT so DOM transitions can never drop clicks.
}

#[tauri::command]
fn set_idle_sleep(window: WebviewWindow, state: State<'_, AppState>, sleeping: bool) {
    window_physics::set_idle_sleep_impl(&state.hitbox, sleeping);
    window_physics::save_memory_while_asleep(window, sleeping);
}

#[tauri::command]
fn get_initial_state(state: State<'_, AppState>) -> InitialIslandState {
    let visible = state.hitbox.lock().map(|g| g.visible).unwrap_or(true);
    let notifications = state
        .notifications
        .lock()
        .map(|list| {
            list.iter()
                .cloned()
                .map(|n| enrich_notification(&state.icon_resolver, &state.chrome_bridge, n))
                .collect()
        })
        .unwrap_or_default();
    let media_sessions = state
        .media_hub
        .get_sessions()
        .into_iter()
        .map(|s| state.media_hub.enrich_session(s))
        .collect();
    InitialIslandState {
        todos: state.todo_store.get_all(),
        notifications,
        downloads: state.chrome_bridge.get_state(),
        native_progress: state.progress_watcher.get_items(),
        media_sessions,
        build: state.build_server.get_status(),
        visible,
        chrome_icon_data_url: state.icon_resolver.get_cached_app_icon("chrome"),
        antigravity_icon_data_url: state.icon_resolver.get_cached_app_icon("antigravity"),
    }
}

#[tauri::command]
fn get_startup_greeting(state: State<'_, AppState>) -> Option<String> {
    let settings = state.settings_store.get();
    // No name yet means the first-launch welcome plays instead.
    if !settings.startup_greeting_enabled || settings.user_name.is_empty() {
        let _ = state.greeting.lock().ok().map(|mut g| g.consume());
        return None;
    }
    state.greeting.lock().ok()?.consume()
}

#[tauri::command]
fn get_app_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings_store.get()
}

#[tauri::command]
fn update_app_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> AppSettings {
    let prev = state.settings_store.get();
    let updated = state.settings_store.update(settings);

    if prev.windai_only_notifications != updated.windai_only_notifications {
        state
            .notif_suppressor
            .set_enabled(updated.windai_only_notifications);
        state
            .chrome_bridge
            .broadcast_windai_status(updated.windai_only_notifications || state.notif_suppressor.is_quiet());
    }

    if prev.detect_desktop_players_fallback != updated.detect_desktop_players_fallback {
        state
            .desktop_fallback
            .set_enabled(updated.detect_desktop_players_fallback);
    }

    if prev.voice_enabled != updated.voice_enabled {
        if updated.voice_enabled {
            voice::turn_on(&app);
        } else {
            voice::turn_off(&app);
        }
    }

    let _ = app.emit("settings:updated", &updated);
    updated
}

#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle) {
    // Async, so the window is built from the event loop like the tray does it; building a window
    // inside a synchronous command freezes WebView2.
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        settings_window::open_or_focus_settings_window(&handle);
    });
}

#[tauri::command]
fn preview_startup_greeting(app: tauri::AppHandle, user_name: String) -> Option<String> {
    let line = GreetingState::pick(&app, &user_name)?;
    tray::ensure_visible_and_wake(&app);
    let _ = app.emit("island:preview-greeting", &line);
    Some(line)
}

#[tauri::command]
fn get_integrations_status(app: tauri::AppHandle, state: State<'_, AppState>) -> IntegrationsStatus {
    let downloads_state = state.chrome_bridge.get_state();
    IntegrationsStatus {
        app_version: updates::shown_version(&app.package_info().version.to_string()).to_string(),
        data_dir: windai_appdata_dir().to_string_lossy().to_string(),
        chrome_bridge_connected: downloads_state.bridge_connected,
        chrome_media_count: downloads_state.chrome_media_count,
        chrome_extension_path: settings::resolve_chrome_extension_dir()
            .to_string_lossy()
            .to_string(),
        antigravity_configured: settings::is_antigravity_mcp_configured(),
        claude_configured: claude_code::is_connected(),
        mcp_server_path: settings::resolve_mcp_script_path()
            .to_string_lossy()
            .to_string(),
    }
}

#[tauri::command]
fn open_path_in_explorer(app: tauri::AppHandle, kind: String) -> bool {
    let target = match kind.as_str() {
        "data" => {
            let dir = windai_appdata_dir();
            let _ = std::fs::create_dir_all(&dir);
            dir
        }
        "chrome-ext" => settings::resolve_chrome_extension_dir(),
        _ => return false,
    };
    app.opener()
        .open_path(target.to_string_lossy().to_string(), None::<&str>)
        .is_ok()
}

#[tauri::command]
fn sync_antigravity_mcp() -> bool {
    settings::sync_antigravity_mcp_config()
}

#[tauri::command]
fn set_claude_connected(enabled: bool) -> bool {
    claude_code::set_connected(enabled)
}

#[tauri::command]
fn log_perf_metric(line: String) {
    use std::io::Write;
    const MAX_PERF_LOG_BYTES: u64 = 64 * 1024;
    let dir = paths::windai_appdata_dir();
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("perf.log");
    let truncate = std::fs::metadata(&path)
        .map(|m| m.len() >= MAX_PERF_LOG_BYTES)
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
        let cleaned = line.replace(['\r', '\n'], " ");
        let _ = writeln!(f, "[{}] {cleaned}", now_ms());
    }
}

#[tauri::command]
fn add_todo(state: State<'_, AppState>, input: AddTodoInput) -> Vec<TodoItem> {
    state.todo_store.add(&input.title, input.remind_at)
}

#[tauri::command]
fn update_todo(state: State<'_, AppState>, input: UpdateTodoInput) -> Vec<TodoItem> {
    state
        .todo_store
        .update(&input.id, input.title, input.remind_at)
}

#[tauri::command]
fn toggle_todo(state: State<'_, AppState>, id: String) -> Vec<TodoItem> {
    state.todo_store.toggle(&id)
}

#[tauri::command]
fn delete_todo(state: State<'_, AppState>, id: String) -> Vec<TodoItem> {
    state.todo_store.delete(&id)
}

#[tauri::command]
fn clear_completed_todos(state: State<'_, AppState>) -> Vec<TodoItem> {
    state.todo_store.clear_completed()
}

#[tauri::command]
fn sort_todos_by_time(state: State<'_, AppState>) -> Vec<TodoItem> {
    state.todo_store.sort_by_time()
}

#[tauri::command]
fn snooze_todo(state: State<'_, AppState>, id: String, minutes: Option<f64>) -> Vec<TodoItem> {
    state.todo_store.snooze(&id, minutes.unwrap_or(5.0))
}

#[tauri::command]
fn dismiss_notification(state: State<'_, AppState>, id: String) -> Vec<NotificationItem> {
    let Ok(mut list) = state.notifications.lock() else {
        return Vec::new();
    };
    list.retain(|n| n.id != id);
    list.clone()
}

#[tauri::command]
fn clear_notifications(state: State<'_, AppState>) -> Vec<NotificationItem> {
    let Ok(mut list) = state.notifications.lock() else {
        return Vec::new();
    };
    list.clear();
    Vec::new()
}

#[tauri::command]
fn mark_notifications_read(state: State<'_, AppState>) -> Vec<NotificationItem> {
    let Ok(mut list) = state.notifications.lock() else {
        return Vec::new();
    };
    for item in list.iter_mut() {
        item.read = true;
    }
    list.clone()
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn activate_notification(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    id: String,
    #[allow(unused_variables)] app_name: Option<String>,
    domain: Option<String>,
    launch_url: Option<String>,
    click_url: Option<String>,
    thread_id: Option<String>,
    account_index: Option<u8>,
    sender_name: Option<String>,
    email_subject: Option<String>,
) -> Result<(), ()> {
    let (target_item, updated_list) = {
        let Ok(mut list) = state.notifications.lock() else {
            return Ok(());
        };
        let found =
            list.iter().find(|n| n.id == id).cloned().or_else(|| state.notif_history.find(&id));
        // Opened, so it is done, and so is the rest of its chat.
        if let Some(item) = &found {
            list.retain(|n| n.id != id && !chat_quiet::same_chat(n, item));
        }
        (found, list.clone())
    };
    let _ = app.emit("notifications:updated", &updated_list);

    let Some(item) = target_item else {
        return Ok(());
    };
    chat_quiet::used_here(&item);
    if item.id.starts_with(updates::NOTIFICATION_ID) {
        open_settings_window(app).await;
        return Ok(());
    }

    let target = item.action_target.clone().unwrap_or_default();
    let kind = target.kind.unwrap_or(if item.is_chrome && item.site_domain.is_some() {
        NotificationActionKind::ChromeWeb
    } else {
        NotificationActionKind::DesktopApp
    });

    // Resolve deep-link metadata (preferring stored fields when frontend args are absent).
    let resolved_app = app_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| item.app_name.clone());
    let resolved_domain = domain
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| item.site_domain.clone());
    let resolved_launch_url = launch_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| target.url.clone())
        .or_else(|| item.click_url.clone());
    let resolved_click_url = click_url
        .or_else(|| item.click_url.clone())
        .or_else(|| resolved_launch_url.clone());
    let resolved_thread_id = thread_id
        .or_else(|| item.thread_id.clone())
        .or_else(|| item.reply_meta.as_ref().and_then(|rm| rm.thread_id.clone()))
        .or_else(|| {
            resolved_click_url.as_deref().and_then(|u| match item.site_category {
                types::ChromeSiteCategory::Gmail => chrome_bridge::extract_gmail_message_id(u),
                types::ChromeSiteCategory::Instagram => chrome_bridge::extract_ig_thread_id(u),
                _ => None,
            })
        });
    let resolved_account_index = account_index
        .or(item.account_index)
        .or_else(|| {
            if item.site_category == types::ChromeSiteCategory::Gmail {
                resolved_click_url
                    .as_deref()
                    .and_then(chrome_bridge::extract_gmail_account_index)
            } else {
                None
            }
        });
    let resolved_sender_name = sender_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            item.sender_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        })
        .or_else(|| {
            item.reply_meta
                .as_ref()
                .map(|rm| rm.sender_name.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            let trimmed = item.title.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
    let resolved_email_subject = email_subject.or_else(|| item.email_subject.clone());

    // Telegram Desktop toasts never go to the browser, even when a Telegram Web tab is open.
    if !item.is_chrome
        && [Some(item.app_name.as_str()), target.aumid.as_deref()]
            .into_iter()
            .flatten()
            .any(|s| s.to_ascii_lowercase().contains("telegram"))
    {
        let launch = target.url.unwrap_or_default();
        let has_peer = window_focus::toast_arg(&launch, "peer").is_some();
        let has_sender = resolved_sender_name.is_some();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let (method, ok) = window_focus::focus_telegram_desktop(
                target.aumid.as_deref(),
                target.exe_path.as_deref(),
                &launch,
            );
            chrome_bridge::log_notif_debug_ext(&format!(
                "notif-click target=tg client=desktop hasPeerId={has_peer} hasSender={has_sender} method={method} ok={ok}"
            ));
        })
        .await;
        return Ok(());
    }

    let app_lower = resolved_app.to_ascii_lowercase();
    let domain_lower = resolved_domain
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    let url_lower = resolved_click_url
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    let deep_link_app = if item.site_category == types::ChromeSiteCategory::Gmail
        || app_lower.contains("gmail")
        || domain_lower.contains("mail.google.com")
        || url_lower.contains("mail.google.com")
    {
        Some(("Gmail", "gmail"))
    } else if item.site_category == types::ChromeSiteCategory::Instagram
        || app_lower.contains("instagram")
        || domain_lower.contains("instagram.com")
        || url_lower.contains("instagram.com")
    {
        Some(("Instagram", "ig"))
    } else if item.site_category == types::ChromeSiteCategory::Whatsapp
        || app_lower.contains("whatsapp")
        || domain_lower.contains("whatsapp.com")
        || url_lower.contains("whatsapp.com")
    {
        Some(("WhatsApp", "wp"))
    } else if item.site_category == types::ChromeSiteCategory::Telegram
        || app_lower.contains("telegram")
        || domain_lower.contains("telegram.org")
        || url_lower.contains("telegram.org")
    {
        Some(("Telegram", "tg"))
    } else {
        None
    };

    if let Some((canonical_app, target_code)) = deep_link_app {
        if target_code == "tg" {
            window_focus::allow_foreground_handoff();
        }
        let ack = if state.chrome_bridge.is_connected() {
            state
                .chrome_bridge
                .open_notif_target(
                    canonical_app,
                    Some(item.id.as_str()),
                    resolved_domain.as_deref(),
                    resolved_launch_url.as_deref(),
                    resolved_click_url.as_deref(),
                    resolved_thread_id.as_deref(),
                    resolved_account_index,
                    resolved_sender_name.as_deref(),
                    Some(item.body.as_str()),
                    resolved_email_subject.as_deref(),
                )
                .await
        } else {
            chrome_bridge::OpenNotifAck::unhandled("bridge-offline")
        };
        let has_sender = resolved_sender_name
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        let has_thread_id = resolved_thread_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
        if target_code != "tg" {
            chrome_bridge::log_notif_debug_ext(&format!(
                "notif-click app={canonical_app} target={target_code} hasSender={has_sender} hasThreadId={has_thread_id} tabFound={} matched={} method={}",
                ack.tab_found, ack.matched, ack.method
            ));
        } else if !ack.handled {
            // When handled, the extension logs the outcome once the chat switch is done.
            chrome_bridge::log_notif_debug_ext(&format!(
                "notif-click target=tg client=web hasPeerId={has_thread_id} hasSender={has_sender} method={} ok=false",
                ack.method
            ));
        }
        if ack.handled {
            let _ = tauri::async_runtime::spawn_blocking(|| {
                std::thread::sleep(Duration::from_millis(60));
                window_focus::focus_chrome_window();
            })
            .await;
            return Ok(());
        }
    }

    match kind {
        NotificationActionKind::ChromeWeb | NotificationActionKind::Url => {
            // If a native WhatsApp toast wasn't handled by the browser, try focusing the native app first.
            if matches!(deep_link_app, Some(("WhatsApp", _))) {
                let aumid = target.aumid.clone();
                let process_name = target.process_name.clone();
                let exe_path = target.exe_path.clone();
                let app_n = item.app_name.clone();
                let focused = tauri::async_runtime::spawn_blocking(move || {
                    window_focus::focus_or_launch_app(
                        aumid.as_deref(),
                        process_name.as_deref(),
                        exe_path.as_deref(),
                        &app_n,
                    )
                })
                .await
                .unwrap_or(false);
                if focused {
                    return Ok(());
                }
            }

            let fallback_url = item
                .site_domain
                .as_deref()
                .map(|d| format!("https://{d}"));
            let url_opt = if matches!(deep_link_app, Some(("Telegram", _))) {
                // Not click_url: its hash is whichever chat was open when the notification fired.
                Some(match resolved_thread_id.as_deref() {
                    // " ➜ " marks a Web K multi-account title: the peer's account is unknown.
                    Some(_) if item.title.contains(" ➜ ") => "https://web.telegram.org/k/".to_string(),
                    Some(peer) => format!("https://web.telegram.org/k/#{peer}"),
                    None => "https://web.telegram.org/".to_string(),
                })
            } else {
                resolved_click_url.or(target.url).or(fallback_url)
            };
            let origin_opt = target.origin.clone().or_else(|| {
                item.site_domain
                    .as_deref()
                    .map(|d| format!("https://{d}"))
            });

            if state.chrome_bridge.is_connected() {
                state.chrome_bridge.focus_or_open_url(
                    target.tab_id,
                    url_opt.as_deref(),
                    origin_opt.as_deref(),
                );
                tauri::async_runtime::spawn_blocking(|| {
                    std::thread::sleep(Duration::from_millis(75));
                    window_focus::focus_chrome_window();
                });
            } else if let Some(url) = url_opt.or(origin_opt) {
                let _ = app.opener().open_url(url, None::<&str>);
            }
        }
        NotificationActionKind::DesktopApp | NotificationActionKind::UwpApp => {
            let aumid = target.aumid;
            let process_name = target.process_name;
            let exe_path = target.exe_path;
            let app_name = item.app_name;
            tauri::async_runtime::spawn_blocking(move || {
                window_focus::focus_or_launch_app(
                    aumid.as_deref(),
                    process_name.as_deref(),
                    exe_path.as_deref(),
                    &app_name,
                );
            });
        }
    }
    Ok(())
}

#[tauri::command]
async fn reply_to_notification(
    state: State<'_, AppState>,
    id: String,
    text: String,
) -> Result<NotificationReplyResult, ()> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(NotificationReplyResult {
            ok: false,
            error: Some("Reply cannot be empty".to_string()),
            reason: Some("empty".to_string()),
        });
    }
    let meta = {
        let Ok(list) = state.notifications.lock() else {
            return Ok(NotificationReplyResult {
                ok: false,
                error: Some("Notification unavailable".to_string()),
                reason: Some("not-found".to_string()),
            });
        };
        let item = list.iter().find(|n| n.id == id);
        if let Some(item) = item {
            chat_quiet::used_here(item);
        }
        item.and_then(|n| n.reply_meta.clone())
    };
    let Some(reply_meta) = meta else {
        return Ok(NotificationReplyResult {
            ok: false,
            error: Some("Reply not supported for this notification".to_string()),
            reason: Some("unsupported".to_string()),
        });
    };
    Ok(state.chrome_bridge.send_quick_reply(&reply_meta, trimmed).await)
}

#[tauri::command]
fn dismiss_native_progress(state: State<'_, AppState>, id: String) -> Vec<NativeProgressItem> {
    state.progress_watcher.dismiss(&id)
}

#[tauri::command]
fn focus_window(hwnd: i64) {
    tauri::async_runtime::spawn_blocking(move || {
        window_focus::focus_window_by_hwnd(hwnd);
    });
}

#[tauri::command]
fn send_media_command(state: State<'_, AppState>, command: MediaCommand) {
    state
        .media_hub
        .send_command_with_fallback(&state.chrome_bridge, &state.desktop_fallback, &command);
}

#[tauri::command]
async fn fetch_thumbnail_data_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<Option<String>, ()> {
    Ok(state.icon_resolver.fetch_image_data_url(&url).await)
}

#[tauri::command]
async fn fetch_image_data_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<Option<String>, ()> {
    Ok(state.icon_resolver.fetch_image_data_url(&url).await)
}

#[tauri::command]
fn send_download_command(state: State<'_, AppState>, command: DownloadCommand) {
    state.chrome_bridge.send_command(&command);
}

#[tauri::command]
fn dismiss_build(state: State<'_, AppState>) -> Option<BuildSession> {
    state.build_server.dismiss()
}

#[tauri::command]
fn show_next_build(state: State<'_, AppState>) {
    state.build_server.show_next();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Setup and uninstall change Claude Code's settings through these, then the exe is done.
    let connect = match std::env::args().nth(1).as_deref() {
        Some("--connect-claude") => Some(true),
        Some("--disconnect-claude") => Some(false),
        _ => None,
    };
    if let Some(enabled) = connect {
        std::process::exit(i32::from(!claude_code::set_connected(enabled)));
    }

    if !startup::begin() {
        return;
    }

    let app_started_at = now_ms();

    let mut restarting = false;
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::FoundUpdate::default())
        .manage(voice::Voice::default())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let alt_space = Shortcut::new(Some(Modifiers::ALT), Code::Space);
                        if shortcut == &alt_space {
                            tray::toggle_island_expand(app);
                        } else if shortcut == &voice::shortcut() {
                            voice::start(app);
                        }
                    }
                })
                .build(),
        )
        .setup(move |app| {
            let handle = app.handle().clone();
            let is_quitting = Arc::new(AtomicBool::new(false));
            let hitbox = window_physics::new_shared_hitbox();

            let todo_store = TodoStore::new();
            let icon_resolver = IconResolver::new();
            let notif_suppressor = NotifSuppressor::new();
            notif_suppressor.apply_on_startup();
            let settings_store = SettingsStore::new(notif_suppressor.is_enabled());
            let greeting = GreetingState::init(&handle, &settings_store.get().user_name);
            let notifications = Arc::new(Mutex::new(Vec::<NotificationItem>::new()));

            let media_emit_handle = handle.clone();
            let media_hub = MediaHub::new(
                Arc::clone(&icon_resolver),
                Arc::clone(&is_quitting),
                Arc::new(move |sessions| {
                    let _ = media_emit_handle.emit("media:sessions-updated", &sessions);
                }),
            );

            let hub_for_labels = Arc::clone(&media_hub);
            let hub_for_fallback = Arc::clone(&media_hub);
            let desktop_fallback = DesktopMediaFallback::new(
                settings_store.get().detect_desktop_players_fallback,
                Arc::clone(&is_quitting),
                Arc::new(move || hub_for_labels.get_gsmtc_labels()),
                Arc::new(move |sessions| {
                    hub_for_fallback.update_desktop_fallback_sessions(sessions);
                }),
            );

            let chrome_bridge = ChromeBridge::new(
                handle.clone(),
                Arc::clone(&media_hub),
                Arc::clone(&icon_resolver),
                Arc::clone(&is_quitting),
                notif_suppressor.hiding_flag(),
                app_started_at,
            );

            let build_server = BuildServer::new(
                handle.clone(),
                Arc::clone(&icon_resolver),
                Arc::clone(&is_quitting),
                app_started_at,
            );

            let notif_handle = handle.clone();
            let notif_store = Arc::clone(&notifications);
            let notif_history = notif_history::NotifHistory::open(
                paths::windai_appdata_dir().join("notifications.dat"),
            );
            notif_history.start(Arc::clone(&notifications));
            let history = Arc::clone(&notif_history);
            let notif_resolver = Arc::clone(&icon_resolver);
            let notif_bridge = Arc::clone(&chrome_bridge);
            let notif_quitting = Arc::clone(&is_quitting);
            let notification_watcher = NotificationWatcher::new(
                app_started_at,
                Arc::clone(&is_quitting),
                Arc::clone(&notif_suppressor),
                Arc::new(move |incoming| {
                    if notif_quitting.load(Ordering::Relaxed) || incoming.is_empty() {
                        return;
                    }
                    for item in incoming.iter().filter(|n| !n.is_chrome) {
                        if let Some(id) = item.action_target.as_ref().and_then(|t| t.aumid.as_deref()) {
                            notif_resolver.await_sender_icon(id, &item.app_name);
                        }
                    }
                    // Emails that were shown before their code or link was known.
                    let mut got_buttons: Vec<NotificationItem> = Vec::new();
                    let (all_notifs, latest_new_opt, changed) = {
                        let Ok(mut list) = notif_store.lock() else {
                            return;
                        };
                        let mut any_changed = false;
                        let mut latest_new: Option<NotificationItem> = None;

                        for raw in incoming {
                            let enriched =
                                enrich_notification(&notif_resolver, &notif_bridge, raw);
                            if list.iter().any(|ex| ex.id == enriched.id) {
                                continue;
                            }
                            let dup_idx = list
                                .iter()
                                .position(|ex| notifications_are_duplicate(ex, &enriched));
                            if enriched.site_category == types::ChromeSiteCategory::Gmail {
                                chrome_bridge::log_notif_debug_ext(&format!(
                                    "gmail-central id={} src={} hasDuplicateHit={} bodyLen={}",
                                    enriched.id,
                                    enriched.source,
                                    dup_idx.is_some(),
                                    enriched.body.len()
                                ));
                            }
                            if let Some(idx) = dup_idx {
                                let had_buttons =
                                    list[idx].mail_code.is_some() || list[idx].mail_link.is_some();
                                merge_notification(&mut list[idx], &enriched);
                                let refreshed = enrich_notification(
                                    &notif_resolver,
                                    &notif_bridge,
                                    list[idx].clone(),
                                );
                                if !had_buttons
                                    && (refreshed.mail_code.is_some() || refreshed.mail_link.is_some())
                                {
                                    got_buttons.push(refreshed.clone());
                                }
                                list[idx] = refreshed;
                                any_changed = true;
                            } else {
                                latest_new = Some(enriched.clone());
                                list.insert(0, enriched);
                                any_changed = true;
                            }
                        }

                        if !any_changed {
                            return;
                        }
                        list.truncate(MAX_NOTIFICATIONS);
                        history.arrived();
                        (list.clone(), latest_new, any_changed)
                    };

                    if changed {
                        let _ = notif_handle.emit("notifications:updated", &all_notifs);
                    }
                    for item in &got_buttons {
                        let _ = notif_handle.emit("notification:enriched", item);
                    }
                    if let Some(latest) = latest_new_opt {
                        // Ask open WhatsApp Web / Instagram Web tabs (or IG Direct API) for real sender, avatar, and threadId.
                        if latest.site_category == types::ChromeSiteCategory::Instagram {
                            let is_generic = latest.title.trim().eq_ignore_ascii_case(&latest.app_name)
                                || matches!(
                                    latest.title.trim().to_ascii_lowercase().as_str(),
                                    "instagram" | "messages" | "notifications"
                                );
                            if is_generic
                                || latest.avatar_data_url.is_none()
                                || latest
                                    .reply_meta
                                    .as_ref()
                                    .is_none_or(|rm| rm.thread_id.is_none())
                            {
                                notif_bridge.request_enrich_instagram_notif(
                                    &latest.id,
                                    &latest.title,
                                    &latest.body,
                                    latest.action_target.as_ref().and_then(|t| t.url.as_deref()),
                                    latest.action_target.as_ref().and_then(|t| t.tab_id),
                                );
                            }
                        } else if latest.site_category == types::ChromeSiteCategory::Whatsapp {
                            if latest.avatar_data_url.is_none()
                                || latest.title.trim().eq_ignore_ascii_case(&latest.app_name)
                            {
                                notif_bridge.request_enrich_web_notification(
                                    &latest.id,
                                    "whatsapp",
                                    &latest.title,
                                    &latest.body,
                                    latest.action_target.as_ref().and_then(|t| t.tab_id),
                                );
                            }
                        } else if latest.site_category == types::ChromeSiteCategory::Gmail {
                            if latest.sender_icon_data_url.is_none() {
                                let bridge_bg = Arc::clone(&notif_bridge);
                                let resolver_bg = Arc::clone(&notif_resolver);
                                let store_bg = Arc::clone(&notif_store);
                                let handle_bg = notif_handle.clone();
                                let notif_id_bg = latest.id.clone();
                                let title_bg = latest.title.clone();
                                let subj_bg = latest
                                    .email_subject
                                    .clone()
                                    .unwrap_or_default();
                                let body_bg = latest.body.clone();
                                let tab_id_bg = latest.action_target.as_ref().and_then(|t| t.tab_id);
                                tauri::async_runtime::spawn(async move {
                                    // Fire Chrome extension enrichment immediately (handles personal avatars & tr.zA email extraction).
                                    bridge_bg.request_enrich_gmail_notif(
                                        &notif_id_bg,
                                        &title_bg,
                                        &subj_bg,
                                        &body_bg,
                                        tab_id_bg,
                                    );
                                    // Direct Rust brand logo fallback (zero dependency on an open Gmail tab).
                                    if let Some(brand_dom) = icon_resolver::sender_brand_domain_hint(&title_bg) {
                                        if let Some(icon_url) = resolver_bg.fetch_or_get_sender_domain_icon(&brand_dom).await {
                                            let patched_opt = {
                                                let Ok(mut list) = store_bg.lock() else {
                                                    return;
                                                };
                                                let Some(item) = list.iter_mut().find(|n| n.id == notif_id_bg) else {
                                                    return;
                                                };
                                                if item.sender_icon_data_url.is_none() {
                                                    item.sender_icon_data_url = Some(icon_url);
                                                    let cloned = item.clone();
                                                    Some((list.clone(), cloned))
                                                } else {
                                                    None
                                                }
                                            };
                                            let was_patched = patched_opt.is_some();
                                            chrome_bridge::log_notif_debug_ext(&format!(
                                                "gmail-enrich sender={:?} emailFound=false domain={:?} source=rust-brand hasDataUrl=true patched={}",
                                                title_bg, brand_dom, was_patched
                                            ));
                                            if let Some((updated_list, patched_item)) = patched_opt {
                                                let _ = handle_bg.emit("notifications:updated", &updated_list);
                                                let _ = handle_bg.emit("notification:enriched", &patched_item);
                                            }
                                        } else {
                                            chrome_bridge::log_notif_debug_ext(&format!(
                                                "gmail-enrich sender={:?} emailFound=false domain={:?} source=rust-brand hasDataUrl=false patched=false",
                                                title_bg, brand_dom
                                            ));
                                        }
                                    }
                                });
                            }
                        }

                        if notif_handle.state::<AppState>().notif_suppressor.is_quiet() {
                            return; // the focus timer runs or a game is on: it waits in the inbox
                        }
                        chat_quiet::show(&notif_handle, latest);
                    }
                }),
            );

            // Pipe open-tab Chrome extension notifications into the unified dedup/merge pipeline.
            let nw_for_chrome = Arc::clone(&notification_watcher);
            chrome_bridge.set_web_notification_handler(Arc::new(move |item| {
                nw_for_chrome.emit_external(item);
            }));

            // Pipe live Gmail Atom / DOM / IMAP notifications into the unified two-way dedup/patch pipeline.
            let nw_for_gmail_ingest = Arc::clone(&notification_watcher);
            let dom_store = Arc::clone(&notifications);
            let dom_handle = handle.clone();
            let dom_resolver = Arc::clone(&icon_resolver);
            let gmail_ingest_cb: Arc<dyn Fn(NotificationItem, Option<String>) + Send + Sync> =
                Arc::new(move |item, sender_email| {
                    let root_domain = sender_email
                        .as_deref()
                        .and_then(icon_resolver::sender_domain_from_email)
                        .or_else(|| icon_resolver::sender_brand_domain_hint(&item.title));
                    let deduped = dom_store
                        .lock()
                        .map(|list| list.iter().any(|ex| notifications_are_duplicate(ex, &item)))
                        .unwrap_or(false);
                    let has_initial_icon = item.sender_icon_data_url.is_some();
                    let sender_log = item.title.clone();
                    let notif_id_for_icon = item.id.clone();
                    let subj_for_match = item.email_subject.clone();
                    chrome_bridge::log_notif_debug_ext(&format!(
                        "gmail-ingest src={} deduped={} hasIcon={}",
                        item.source, deduped, has_initial_icon
                    ));
                    nw_for_gmail_ingest.emit_external(item);
                    // Resolve subdomain-stripped brand favicon asynchronously (zero delay to notification display).
                    if !has_initial_icon {
                        if let Some(dom) = root_domain {
                            let store_bg = Arc::clone(&dom_store);
                            let handle_bg = dom_handle.clone();
                            let resolver_bg = Arc::clone(&dom_resolver);
                            tauri::async_runtime::spawn(async move {
                                if let Some(icon_url) =
                                    resolver_bg.fetch_or_get_sender_domain_icon(&dom).await
                                {
                                    let patched_opt = {
                                        let Ok(mut list) = store_bg.lock() else {
                                            return;
                                        };
                                        let target_idx = list
                                            .iter()
                                            .position(|n| n.id == notif_id_for_icon)
                                            .or_else(|| {
                                                // If merged into an existing Windows toast, patch that matching row
                                                let s_norm = normalize_dedup_text(&sender_log);
                                                let subj_norm = subj_for_match
                                                    .as_deref()
                                                    .map(normalize_dedup_text)
                                                    .unwrap_or_default();
                                                list.iter().position(|n| {
                                                    n.site_category
                                                        == types::ChromeSiteCategory::Gmail
                                                        && n.sender_icon_data_url.is_none()
                                                        && normalize_dedup_text(&n.title) == s_norm
                                                        && (subj_norm.is_empty()
                                                            || n.email_subject
                                                                .as_deref()
                                                                .map(normalize_dedup_text)
                                                                .unwrap_or_default()
                                                                == subj_norm)
                                                })
                                            });
                                        if let Some(idx) = target_idx {
                                            if list[idx].sender_icon_data_url.is_none() {
                                                list[idx].sender_icon_data_url = Some(icon_url);
                                                let cloned = list[idx].clone();
                                                Some((list.clone(), cloned))
                                            } else {
                                                None
                                            }
                                        } else {
                                            None
                                        }
                                    };
                                    if let Some((ul, pi)) = patched_opt {
                                        let _ = handle_bg.emit("notifications:updated", &ul);
                                        let _ = handle_bg.emit("notification:enriched", &pi);
                                    }
                                }
                            });
                        }
                    }
                });
            chrome_bridge.set_gmail_dom_notif_handler(gmail_ingest_cb);

            // Patch live Gmail notifications when sender email/domain/icon enrichment returns.
            let gmail_store = Arc::clone(&notifications);
            let gmail_handle = handle.clone();
            let gmail_resolver = Arc::clone(&icon_resolver);
            chrome_bridge.set_gmail_enrich_result_handler(Arc::new(
                move |notif_id,
                      sender_email,
                      sender_domain,
                      sender_icon_data_url,
                      email_subject,
                      email_snippet| {
                    let email_found = sender_email.is_some();
                    let has_ext_data_url = sender_icon_data_url.is_some();
                    let fallback_dom_for_fetch = if sender_icon_data_url.is_none() {
                        sender_domain.clone()
                    } else {
                        None
                    };
                    let sender_for_log = {
                        let Ok(list) = gmail_store.lock() else {
                            return;
                        };
                        list.iter()
                            .find(|n| n.id == notif_id)
                            .map(|n| n.title.clone())
                            .unwrap_or_default()
                    };
                    let (updated_list, patched_item) = {
                        let Ok(mut list) = gmail_store.lock() else {
                            return;
                        };
                        let Some(item) = list.iter_mut().find(|n| n.id == notif_id) else {
                            return;
                        };
                        let mut changed = false;
                        if item.sender_icon_data_url.is_none() {
                            if let Some(icon) = sender_icon_data_url {
                                item.sender_icon_data_url = Some(icon);
                                changed = true;
                            }
                        }
                        if let Some(subj) = email_subject {
                            let clean = subj.trim();
                            if !clean.is_empty()
                                && !clean.eq_ignore_ascii_case("(no subject)")
                                && item.email_subject.as_deref() != Some(clean)
                            {
                                item.email_subject = Some(clean.to_string());
                                changed = true;
                            }
                        }
                        if let Some(snip) = email_snippet {
                            let cleaned = notif_watcher::strip_leading_subject_from_snippet(
                                item.email_subject.as_deref(),
                                Some(snip.as_str()),
                            );
                            if cleaned != item.email_snippet {
                                item.email_snippet = cleaned;
                                changed = true;
                            }
                        }
                        if !changed {
                            (Vec::new(), None)
                        } else {
                            let cloned = item.clone();
                            (list.clone(), Some(cloned))
                        }
                    };
                    chrome_bridge::log_notif_debug_ext(&format!(
                        "gmail-enrich sender={:?} emailFound={} domain={:?} source=chrome-ext hasDataUrl={} patched={}",
                        sender_for_log,
                        email_found,
                        sender_domain,
                        has_ext_data_url,
                        patched_item.is_some()
                    ));
                    if let Some(patched) = patched_item {
                        let _ = gmail_handle.emit("notifications:updated", &updated_list);
                        let _ = gmail_handle.emit("notification:enriched", &patched);
                    }
                    if let Some(dom) = fallback_dom_for_fetch.or_else(|| icon_resolver::sender_brand_domain_hint(&sender_for_log)) {
                        let store_bg = Arc::clone(&gmail_store);
                        let handle_bg = gmail_handle.clone();
                        let resolver_bg = Arc::clone(&gmail_resolver);
                        let nid = notif_id.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Some(icon_url) = resolver_bg.fetch_or_get_sender_domain_icon(&dom).await {
                                let patched_opt = {
                                    let Ok(mut list) = store_bg.lock() else {
                                        return;
                                    };
                                    let Some(item) = list.iter_mut().find(|n| n.id == nid) else {
                                        return;
                                    };
                                    if item.sender_icon_data_url.is_none() {
                                        item.sender_icon_data_url = Some(icon_url);
                                        let cloned = item.clone();
                                        Some((list.clone(), cloned))
                                    } else {
                                        None
                                    }
                                };
                                if let Some((ul, pi)) = patched_opt {
                                    let _ = handle_bg.emit("notifications:updated", &ul);
                                    let _ = handle_bg.emit("notification:enriched", &pi);
                                }
                            }
                        });
                    }
                },
            ));

            // Patch live WhatsApp/Instagram notifications when background DOM avatar/sender enrichment returns.
            let enrich_store = Arc::clone(&notifications);
            let enrich_handle = handle.clone();
            let enrich_resolver = Arc::clone(&icon_resolver);
            let enrich_bridge = Arc::clone(&chrome_bridge);
            chrome_bridge.set_enrich_result_handler(Arc::new(
                move |notif_id, sender_name, enriched_body, avatar_data_url, tab_id, thread_id| {
                    let (updated_list, patched_item) = {
                        let Ok(mut list) = enrich_store.lock() else {
                            return;
                        };
                        let Some(item) = list.iter_mut().find(|n| n.id == notif_id) else {
                            return;
                        };
                        let mut changed = false;
                        if let Some(name) = sender_name {
                            let is_generic = item.title.trim().eq_ignore_ascii_case(&item.app_name)
                                || matches!(
                                    item.title.trim().to_ascii_lowercase().as_str(),
                                    "instagram" | "messages" | "notifications" | "whatsapp" | "telegram"
                                );
                            let incoming_generic = matches!(
                                name.trim().to_ascii_lowercase().as_str(),
                                "" | "instagram" | "messages" | "notifications" | "whatsapp" | "telegram"
                            );
                            if is_generic && !incoming_generic {
                                item.title = name.trim().to_string();
                                item.sender_name = Some(name.trim().to_string());
                                changed = true;
                            }
                        }
                        if let Some(real_body) = enriched_body {
                            if item.body.trim().is_empty()
                                || item.body.eq_ignore_ascii_case("new notification")
                                || item.body.to_ascii_lowercase().starts_with("from ")
                            {
                                item.body = real_body;
                                changed = true;
                            }
                        }
                        if item.avatar_data_url.is_none() && avatar_data_url.is_some() {
                            item.avatar_data_url = avatar_data_url;
                            changed = true;
                        }
                        if let Some(tid) = tab_id {
                            let target = item.action_target.get_or_insert_with(Default::default);
                            if target.tab_id.is_none() {
                                target.tab_id = Some(tid);
                            }
                        }
                        if let Some(ref th_id) = thread_id {
                            item.thread_id = Some(th_id.clone());
                            if item.site_category == types::ChromeSiteCategory::Instagram {
                                let target = item.action_target.get_or_insert_with(Default::default);
                                let direct_url = format!("https://www.instagram.com/direct/t/{th_id}/");
                                target.url = Some(direct_url.clone());
                                target.kind = Some(NotificationActionKind::ChromeWeb);
                                item.click_url = Some(direct_url);
                                changed = true;
                            }
                        }
                        // Recompute reply capability cleanly whenever title or threadId was enriched
                        if changed || thread_id.is_some() {
                            let existing_tag = item.reply_meta.as_ref().and_then(|rm| rm.tag.clone());
                            let existing_thread = thread_id
                                .clone()
                                .or_else(|| item.reply_meta.as_ref().and_then(|rm| rm.thread_id.clone()));
                            let (can_reply, mut reply_meta) =
                                notif_watcher::compute_reply_capability(
                                    item.site_category,
                                    item.site_domain.as_deref(),
                                    &item.title,
                                    &item.app_name,
                                    tab_id.or_else(|| {
                                        item.action_target.as_ref().and_then(|t| t.tab_id)
                                    }),
                                );
                            if let Some(ref mut rm) = reply_meta {
                                rm.thread_id = existing_thread;
                                rm.tag = existing_tag;
                            }
                            item.can_reply = can_reply;
                            item.reply_meta = reply_meta;
                        }
                        if !changed {
                            return;
                        }
                        let refreshed =
                            enrich_notification(&enrich_resolver, &enrich_bridge, item.clone());
                        *item = refreshed.clone();
                        (list.clone(), refreshed)
                    };
                    let _ = enrich_handle.emit("notifications:updated", &updated_list);
                    let _ = enrich_handle.emit("notification:enriched", &patched_item);
                },
            ));

            let prog_handle = handle.clone();
            let prog_quitting = Arc::clone(&is_quitting);
            let prog_settings = Arc::clone(&settings_store);
            let progress_watcher = ProgressWatcher::new(
                Arc::clone(&icon_resolver),
                Arc::clone(&is_quitting),
                Arc::new(move |items, newly_completed| {
                    if prog_quitting.load(Ordering::Relaxed) {
                        return;
                    }
                    if !prog_settings.get().native_progress_alerts {
                        let _ = prog_handle.emit("system:progress-update", &Vec::<NativeProgressItem>::new());
                        return;
                    }
                    let _ = prog_handle.emit("system:progress-update", &items);
                    if prog_handle.state::<AppState>().notif_suppressor.is_quiet() {
                        return;
                    }
                    for done in newly_completed {
                        tray::ensure_visible_and_wake(&prog_handle);
                        let _ = prog_handle.emit(
                            "island:alert",
                            AlertPayload::NativeProgress {
                                id: format!("native-done:{}:{}", done.id, done.finished_at.unwrap_or_else(now_ms)),
                                progress_id: done.id,
                                hwnd: done.hwnd,
                                app_name: done.app_name,
                                title: done.title,
                                subtitle: if done.subtitle.is_empty() {
                                    None
                                } else {
                                    Some(done.subtitle)
                                },
                                timestamp: done.finished_at.unwrap_or_else(now_ms),
                                app_icon_data_url: done.app_icon_data_url,
                            },
                        );
                    }
                }),
            );

            // Debounced re-broadcast when async Win32/UWP/domain/tab icons finish resolving.
            let refresh_scheduled = Arc::new(AtomicBool::new(false));
            let refresh_handle = handle.clone();
            let refresh_quitting = Arc::clone(&is_quitting);
            let refresh_notifs = Arc::clone(&notifications);
            let refresh_resolver = Arc::clone(&icon_resolver);
            let refresh_bridge = Arc::clone(&chrome_bridge);
            let refresh_progress = Arc::clone(&progress_watcher);
            icon_resolver.on_icon_ready(Arc::new(move || {
                if refresh_quitting.load(Ordering::Relaxed) {
                    return;
                }
                if refresh_scheduled.swap(true, Ordering::SeqCst) {
                    return;
                }
                let flag = Arc::clone(&refresh_scheduled);
                let h = refresh_handle.clone();
                let q = Arc::clone(&refresh_quitting);
                let notifs = Arc::clone(&refresh_notifs);
                let res = Arc::clone(&refresh_resolver);
                let br = Arc::clone(&refresh_bridge);
                let pw = Arc::clone(&refresh_progress);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    flag.store(false, Ordering::SeqCst);
                    if q.load(Ordering::Relaxed) {
                        return;
                    }
                    let state = h.state::<AppState>();
                    let _ = h.emit("downloads:updated", state.chrome_bridge.get_state());
                    let enriched_notifs: Vec<NotificationItem> = notifs
                        .lock()
                        .map(|list| {
                            list.iter()
                                .cloned()
                                .map(|n| enrich_notification(&res, &br, n))
                                .collect()
                        })
                        .unwrap_or_default();
                    if !enriched_notifs.is_empty() {
                        let _ = h.emit("notifications:updated", &enriched_notifs);
                    }
                    let prog_items = pw.get_items();
                    if !prog_items.is_empty() {
                        let _ = h.emit("system:progress-update", &prog_items);
                    }
                    let media_sessions: Vec<_> = state
                        .media_hub
                        .get_sessions()
                        .into_iter()
                        .map(|s| state.media_hub.enrich_session(s))
                        .collect();
                    if !media_sessions.is_empty() {
                        let _ = h.emit("media:sessions-updated", &media_sessions);
                    }
                    if let Some(build) = state.build_server.get_status() {
                        let _ = h.emit("build:updated", &build);
                    }
                });
            }));

            let suppressor_for_end = Arc::clone(&notif_suppressor);
            let power_monitor = PowerMonitor::start(
                handle.clone(),
                Arc::clone(&is_quitting),
                Some(Arc::new(move || {
                    suppressor_for_end.restore_if_owned();
                })),
            );

            app.manage(AppState {
                is_quitting: Arc::clone(&is_quitting),
                hitbox: Arc::clone(&hitbox),
                greeting: Mutex::new(greeting),
                todo_store: Arc::clone(&todo_store),
                notif_history,
                notifications: Arc::clone(&notifications),
                notif_suppressor: Arc::clone(&notif_suppressor),
                notification_watcher: Arc::clone(&notification_watcher),
                progress_watcher: Arc::clone(&progress_watcher),
                icon_resolver: Arc::clone(&icon_resolver),
                media_hub: Arc::clone(&media_hub),
                desktop_fallback: Arc::clone(&desktop_fallback),
                chrome_bridge: Arc::clone(&chrome_bridge),
                build_server: Arc::clone(&build_server),
                settings_store: Arc::clone(&settings_store),
                power_monitor,
            });
            updates::watch(handle.clone());

            if let Some(window) = app.get_webview_window("main") {
                window_physics::apply_borderless_window_styles(&window, &hitbox);
                window_physics::set_island_size(&window, &hitbox, settings_store.get().island_size);

                let win_clone = window.clone();
                let hb_clone = Arc::clone(&hitbox);
                let quit_clone = Arc::clone(&is_quitting);
                window.on_window_event(move |event| {
                    if quit_clone.load(Ordering::Relaxed) {
                        return;
                    }
                    match event {
                        WindowEvent::Focused(true) => {
                            if let Ok(mut g) = hb_clone.lock() {
                                g.has_gained_focus = true;
                            }
                        }
                        WindowEvent::Focused(false) => {
                            let should_collapse = hb_clone
                                .lock()
                                .map(|g| g.focusable && g.has_gained_focus)
                                .unwrap_or(false)
                                && !wifi::is_reading_panel();
                            if should_collapse {
                                window_physics::set_window_focusable_impl(
                                    &win_clone,
                                    &hb_clone,
                                    false,
                                );
                                let _ = win_clone.emit("island:collapse", ());
                            }
                        }
                        WindowEvent::ScaleFactorChanged { .. } => {
                            window_physics::position_top_center(&win_clone, &hb_clone);
                        }
                        WindowEvent::CloseRequested { api, .. } => {
                            if !quit_clone.load(Ordering::Relaxed) {
                                api.prevent_close();
                                tray::toggle_island_visibility(win_clone.app_handle());
                            }
                        }
                        _ => {}
                    }
                });
            }

            let shelf = shelf::Shelf::new();
            shelf::accept_drops(&handle, &shelf, &hitbox);
            shelf::watch_clipboard(&handle, &shelf);
            app.manage(shelf);
            app.manage(file_search::FileSearch::start());

            window_physics::start_cursor_hitbox_poller(
                handle.clone(),
                Arc::clone(&hitbox),
                Arc::clone(&is_quitting),
            );
            fullscreen::watch(handle.clone());

            icon_resolver.prewarm();
            todo_store.start_scheduler(handle.clone());
            media_hub.start_gsmtc();
            desktop_fallback.start();
            chrome_bridge.start();
            build_server.start();
            notification_watcher.start();
            progress_watcher.start();

            tray::setup_tray(&handle)?;
            startup::open_when_started_again(&handle);
            startup::sync();

            let alt_space = Shortcut::new(Some(Modifiers::ALT), Code::Space);
            if let Err(err) = app.global_shortcut().register(alt_space) {
                eprintln!("Global shortcut Alt+Space could not be registered: {err}");
            }
            if app.state::<AppState>().settings_store.get().voice_enabled {
                voice::turn_on(&handle);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_island_bounds,
            set_window_focusable,
            resize_island,
            place_island,
            set_ignore_mouse_events,
            set_idle_sleep,
            get_initial_state,
            get_startup_greeting,
            startup::wait_until_signed_in,
            add_todo,
            update_todo,
            toggle_todo,
            delete_todo,
            clear_completed_todos,
            sort_todos_by_time,
            snooze_todo,
            dismiss_notification,
            clear_notifications,
            mark_notifications_read,
            activate_notification,
            reply_to_notification,
            notif_actions::mark_chat_read,
            notif_actions::copy_mail_code,
            notif_actions::open_mail_link,
            notif_history::get_notification_history,
            notif_history::clear_notification_history,
            dismiss_native_progress,
            focus_window,
            send_media_command,
            fetch_thumbnail_data_url,
            fetch_image_data_url,
            send_download_command,
            dismiss_build,
            show_next_build,
            get_app_settings,
            update_app_settings,
            open_settings_window,
            preview_startup_greeting,
            get_integrations_status,
            open_path_in_explorer,
            sync_antigravity_mcp,
            set_claude_connected,
            log_perf_metric,
            glass_capture::set_extreme_glass_capture,
            glass_capture::capture_pill_backdrop,
            music_pulse::set_music_pulse,
            updates::check_for_update,
            updates::install_update,
            quick_controls::get_control_state,
            more_controls::get_more_controls,
            more_controls::set_more_control,
            more_controls::run_tile_action,
            more_controls::get_installed_apps,
            more_controls::open_installed_app,
            quick_controls::set_radio,
            quick_controls::set_brightness,
            quick_controls::set_volume,
            quick_controls::get_sound_outputs,
            quick_controls::set_sound_output,
            quick_controls::get_app_volumes,
            quick_controls::set_app_volume,
            wifi::get_wifi_networks,
            wifi::connect_wifi,
            wifi::open_windows_wifi,
            bluetooth::watch_bluetooth,
            bluetooth::connect_bluetooth,
            bluetooth::disconnect_bluetooth,
            bluetooth::answer_bluetooth,
            focus_timer::run_focus_timer,
            fullscreen::is_fullscreen_quiet,
            pc_stats::get_pc_stats,
            pc_stats::get_battery,
            screen_ripple::play_screen_ripple,
            weather::search_cities,
            weather::get_weather,
            calendar::get_calendar,
            calendar::get_calendar_days,
            calendar::sync_calendar,
            calendar::add_calendar,
            calendar::remove_calendar,
            calendar::open_google_calendar,
            lyrics::get_lyrics,
            shelf::get_shelf,
            shelf::add_shelf_text,
            shelf::pin_shelf_item,
            shelf::remove_shelf_item,
            shelf::copy_shelf_item,
            shelf::copy_file,
            file_search::search_files,
            file_search::open_found_file,
            file_search::show_found_file,
            file_preview::get_file_thumb,
            file_preview::get_file_preview,
            file_preview::get_pdf_page,
            voice::get_voice_status,
            voice::voice_files_shown,
            voice::get_voice_model,
            voice::open_microphone_settings,
        ])
        .build(tauri::generate_context!())
        .expect("error while building WindAI Dynamic Island")
        .run(move |app, event| match event {
            tauri::RunEvent::ExitRequested { code, .. } => {
                restarting = code == Some(tauri::RESTART_EXIT_CODE);
            }
            tauri::RunEvent::Exit => {
                let state = app.state::<AppState>();
                state.notif_suppressor.restore_if_owned();
                state.notif_history.save(&state.notifications);
                glass_capture::set_extreme_glass_capture(app.clone(), false);
                app.cleanup_before_exit();
                if restarting {
                    if let Ok(exe) = std::env::current_exe() {
                        let _ = std::process::Command::new(exe).args(std::env::args_os().skip(1)).spawn();
                    }
                }
                end_process();
            }
            _ => {}
        });
}

/// Once a PDF was drawn, AMD's graphics driver crashes while a process unloads it on a normal exit, and
/// Windows notes that as a crash of WindAI. This way it is not asked to unload.
fn end_process() {
    use windows::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
    let _ = unsafe { TerminateProcess(GetCurrentProcess(), 0) };
}
