use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::settings_window;
use crate::window_physics;
use crate::AppState;

pub const TRAY_ID: &str = "windai-tray";

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let settings_item = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let restart_item = MenuItem::with_id(app, "restart", "Restart WindAI", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit WindAI", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&settings_item, &restart_item, &quit_item])?;
    let icon = Image::from_bytes(include_bytes!("../../resources/tray@2x.png"))?;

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
                "settings" => settings_window::open_or_focus_settings_window(app),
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
        // On the main thread, because show() only takes effect there.
        let hitbox = Arc::clone(&state.hitbox);
        let _ = win.run_on_main_thread(move || window_physics::restore_window_styles(&hitbox));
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
