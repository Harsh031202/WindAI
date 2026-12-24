use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::paths::now_ms;
use crate::settings_window;
use crate::types::{AlertPayload, GlimpseEvent};
use crate::window_physics;
use crate::AppState;

pub const TRAY_ID: &str = "windai-tray";

static WINDAI_ONLY_ITEM: OnceLock<Mutex<Option<CheckMenuItem<Wry>>>> = OnceLock::new();

pub fn sync_windai_only_checkmark(checked: bool) {
    if let Some(lock) = WINDAI_ONLY_ITEM.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(ref item) = *guard {
                let _ = item.set_checked(checked);
            }
        }
    }
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(app, "toggle", "Show / Toggle Island", true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", "Settings...", true, None::<&str>)?;
    let sep0 = PredefinedMenuItem::separator(app)?;
    let sim_download = MenuItem::with_id(
        app,
        "sim_download",
        "Simulate Chrome Download",
        true,
        None::<&str>,
    )?;
    let sim_build = MenuItem::with_id(
        app,
        "sim_build",
        "Simulate Antigravity Build",
        true,
        None::<&str>,
    )?;
    let preview_glimpses = MenuItem::with_id(
        app,
        "preview_glimpses",
        "Preview Live Glimpses",
        true,
        None::<&str>,
    )?;
    let sim_chrome_alert = MenuItem::with_id(
        app,
        "sim_chrome_alert",
        "Simulate YouTube / Gmail Alert",
        true,
        None::<&str>,
    )?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let windai_only_enabled = app.state::<AppState>().notif_suppressor.is_enabled();
    let windai_only_item = CheckMenuItem::with_id(
        app,
        "windai_only_notifs",
        "WindAI-Only Notifications",
        true,
        windai_only_enabled,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let restart_item = MenuItem::with_id(app, "restart", "Restart WindAI", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit WindAI", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_item,
            &settings_item,
            &sep0,
            &sim_download,
            &sim_build,
            &preview_glimpses,
            &sim_chrome_alert,
            &sep1,
            &windai_only_item,
            &sep2,
            &restart_item,
            &quit_item,
        ],
    )?;

    let icon = Image::from_bytes(include_bytes!("../../resources/tray@2x.png"))?;
    let windai_only_handle = windai_only_item.clone();
    let _ = WINDAI_ONLY_ITEM.set(Mutex::new(Some(windai_only_item)));

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("Dynamic Island · Chrome Bridge: Offline")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| {
            let state = app.state::<AppState>();
            if state.is_quitting.load(Ordering::Relaxed) {
                return;
            }
            match event.id().as_ref() {
                "toggle" => toggle_island_expand(app),
                "settings" => settings_window::open_or_focus_settings_window(app),
                "sim_download" => {
                    ensure_visible_and_wake(app);
                    state.chrome_bridge.simulate_download();
                }
                "sim_build" => {
                    ensure_visible_and_wake(app);
                    state.build_server.simulate_build();
                }
                "preview_glimpses" => preview_live_glimpses(app),
                "sim_chrome_alert" => simulate_chrome_alert(app),
                "windai_only_notifs" => {
                    let next = !state.notif_suppressor.is_enabled();
                    state.notif_suppressor.set_enabled(next);
                    let updated = state.settings_store.set_windai_only_only(next);
                    let _ = windai_only_handle.set_checked(next);
                    state.chrome_bridge.broadcast_windai_status(next);
                    let _ = app.emit("settings:updated", &updated);
                }
                "restart" => {
                    if stop_everything(app) {
                        app.request_restart();
                    }
                }
                "quit" => {
                    if stop_everything(app) {
                        app.exit(0);
                    }
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            let state = app.state::<AppState>();
            if state.is_quitting.load(Ordering::Relaxed) {
                return;
            }
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_island_visibility(app);
            }
        })
        .build(app)?;

    Ok(())
}

pub fn update_bridge_status(
    app: &AppHandle,
    connected: bool,
    chrome_media_count: usize,
    is_quitting: &Arc<AtomicBool>,
) {
    if is_quitting.load(Ordering::Relaxed) {
        return;
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tip = if connected {
            format!(
                "Dynamic Island · Chrome Bridge: {} {}",
                chrome_media_count,
                if chrome_media_count == 1 { "tab" } else { "tabs" }
            )
        } else {
            "Dynamic Island · Chrome Bridge: Offline".to_string()
        };
        let _ = tray.set_tooltip(Some(tip));
    }
}

pub fn ensure_visible_and_wake(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.is_quitting.load(Ordering::Relaxed) {
        return;
    }
    window_physics::set_idle_sleep_impl(&state.hitbox, false);
    if let Ok(mut g) = state.hitbox.lock() {
        g.visible = true;
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        window_physics::enforce_topmost(&state.hitbox);
    }
    let _ = app.emit("island:wake", ());
    let _ = app.emit("island:visibility-changed", true);
}

pub fn toggle_island_visibility(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.is_quitting.load(Ordering::Relaxed) {
        return;
    }
    let currently_visible = state.hitbox.lock().map(|g| g.visible).unwrap_or(true);
    if currently_visible {
        if let Ok(mut g) = state.hitbox.lock() {
            g.visible = false;
            g.is_inside = false;
        }
        window_physics::set_idle_sleep_impl(&state.hitbox, false);
        if let Some(win) = app.get_webview_window("main") {
            window_physics::set_window_focusable_impl(&win, &state.hitbox, false);
            let _ = app.emit("island:collapse", ());
            let _ = win.hide();
        }
        let _ = app.emit("island:visibility-changed", false);
    } else {
        ensure_visible_and_wake(app);
    }
}

pub fn toggle_island_expand(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.is_quitting.load(Ordering::Relaxed) {
        return;
    }
    ensure_visible_and_wake(app);
    let _ = app.emit("island:toggle-expand", ());
}

fn simulate_chrome_alert(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut mock = state.notification_watcher.create_mock_chrome_notification();
    if let Some(ref dom) = mock.site_domain {
        if let Some(cached) = state.icon_resolver.get_cached_domain_icon(dom) {
            mock.app_icon_data_url = Some(cached);
        } else {
            state.icon_resolver.request_domain_icon(dom, None);
        }
    } else {
        mock.app_icon_data_url = state.icon_resolver.get_cached_app_icon("chrome");
    }
    let updated = {
        let Ok(mut list) = state.notifications.lock() else {
            return;
        };
        list.insert(0, mock.clone());
        list.truncate(50);
        list.clone()
    };
    ensure_visible_and_wake(app);
    let _ = app.emit("notifications:updated", &updated);
    let _ = app.emit(
        "island:alert",
        AlertPayload::Notification {
            id: format!("notif:{}", mock.id),
            notification_id: mock.id,
            app_name: mock.app_name,
            title: mock.title,
            body: mock.body,
            timestamp: mock.timestamp,
            is_chrome: mock.is_chrome,
            site_domain: mock.site_domain,
            site_category: mock.site_category,
            thumbnail_base64: mock.thumbnail_base64,
            image_data_url: mock.image_data_url,
            avatar_data_url: mock.avatar_data_url,
            app_icon_data_url: mock.app_icon_data_url,
            sender_icon_data_url: mock.sender_icon_data_url,
            email_subject: mock.email_subject,
            email_snippet: mock.email_snippet,
            can_reply: mock.can_reply,
            reply_meta: mock.reply_meta,
        },
    );
}

fn preview_live_glimpses(app: &AppHandle) {
    ensure_visible_and_wake(app);
    let base_id = now_ms();
    let samples = vec![
        GlimpseEvent {
            id: format!("preview:download:{base_id}"),
            kind: "download_start".to_string(),
            title: "Downloading".to_string(),
            subtitle: Some("WindAI-Installer-v2.exe".to_string()),
            accent_color: "#0A84FF".to_string(),
            thumbnail_url: None,
            target_tab: "inbox".to_string(),
            duration_ms: 3000,
            media_session_id: None,
            notification_id: None,
            native_progress_id: None,
            playing: None,
            app_name: None,
            site_category: None,
            build_step_label: None,
            avatar_data_url: None,
            image_data_url: None,
            app_icon_data_url: None,
            sender_icon_data_url: None,
            email_subject: None,
            email_snippet: None,
            can_reply: None,
            reply_meta: None,
        },
        GlimpseEvent {
            id: format!("preview:youtube:{base_id}"),
            kind: "media_youtube".to_string(),
            title: "Building a Minimal Dynamic Island".to_string(),
            subtitle: Some("Apple Design Lab".to_string()),
            accent_color: "#FF453A".to_string(),
            thumbnail_url: None,
            target_tab: "media".to_string(),
            duration_ms: 3000,
            media_session_id: None,
            notification_id: None,
            native_progress_id: None,
            playing: Some(true),
            app_name: None,
            site_category: None,
            build_step_label: None,
            avatar_data_url: None,
            image_data_url: None,
            app_icon_data_url: None,
            sender_icon_data_url: None,
            email_subject: None,
            email_snippet: None,
            can_reply: None,
            reply_meta: None,
        },
        GlimpseEvent {
            id: format!("preview:ytmusic:{base_id}"),
            kind: "media_ytmusic".to_string(),
            title: "Midnight City (Instrumental)".to_string(),
            subtitle: Some("M83 · YT Music".to_string()),
            accent_color: "#FF375F".to_string(),
            thumbnail_url: None,
            target_tab: "media".to_string(),
            duration_ms: 3000,
            media_session_id: None,
            notification_id: None,
            native_progress_id: None,
            playing: Some(true),
            app_name: None,
            site_category: None,
            build_step_label: None,
            avatar_data_url: None,
            image_data_url: None,
            app_icon_data_url: None,
            sender_icon_data_url: None,
            email_subject: None,
            email_snippet: None,
            can_reply: None,
            reply_meta: None,
        },
    ];

    let app_handle = app.clone();
    let is_quitting = Arc::clone(&app.state::<AppState>().is_quitting);
    tauri::async_runtime::spawn(async move {
        for (idx, sample) in samples.into_iter().enumerate() {
            if idx > 0 {
                tokio::time::sleep(Duration::from_millis(3500)).await;
            }
            if is_quitting.load(Ordering::Relaxed) {
                break;
            }
            let _ = app_handle.emit("glimpse:preview", &sample);
        }
    });
}

/// False when WindAI is already on its way out.
fn stop_everything(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if state.is_quitting.swap(true, Ordering::SeqCst) {
        return false;
    }
    state.media_hub.stop();
    state.notification_watcher.stop();
    state.progress_watcher.stop();
    state.power_monitor.stop();
    state.notif_suppressor.restore_if_owned();
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
    true
}
