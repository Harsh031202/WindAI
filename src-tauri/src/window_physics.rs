use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::fullscreen::is_fullscreen_quiet;
use crate::shelf::{is_drag_running, DragSpotter};

#[cfg(windows)]
use windows::Win32::Foundation::{HWND, POINT, RECT};
#[cfg(windows)]
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DONOTROUND, DWM_WINDOW_CORNER_PREFERENCE,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, SetForegroundWindow, SetWindowLongPtrW,
    SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, WS_EX_APPWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

/// Room for the island at its largest, so trying out a size never has to resize the window.
const LARGEST_ZOOM: f64 = 1.3;
pub const LOGICAL_WINDOW_WIDTH: f64 = 720.0 * LARGEST_ZOOM;
pub const LOGICAL_WINDOW_HEIGHT: f64 = 560.0 * LARGEST_ZOOM;
const TOP_OFFSET_PX: i32 = 0;
const TOP_WAKE_STRIP_PX: f64 = 6.0;
const TOP_WAKE_HALF_WIDTH: f64 = 110.0;
const POLL_INTERVAL_MS: u64 = 16;
/// Waking from it can drop a frame or two, so it waits until nobody keeps coming back.
const SAVE_MEMORY_AFTER: Duration = Duration::from_secs(30);
/// The settings and the see-through edge around them (settings_window.rs, SettingsApp.tsx).
pub const SETTINGS_EDGE: f64 = 28.0;
const SETTINGS_WIDTH: f64 = 640.0;
/// The Length shape at its largest.
const WIDEST_ISLAND: f64 = 664.0 * LARGEST_ZOOM;

#[derive(Debug, Clone, Copy, Default)]
pub struct IslandRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct HitboxState {
    pub bounds: IslandRect,
    /// The size picked in the settings; 1.0 is the normal one.
    pub zoom: f64,
    /// Beside the settings instead of at the top, with this point (in the page's pixels at 100 %) halfway down the screen.
    pub beside: Option<f64>,
    /// Screen pixels per pixel of the page: the monitor's scale times `zoom`.
    pub scale_factor: f64,
    pub sleeping: bool,
    pub is_inside: bool,
    pub visible: bool,
    pub focusable: bool,
    pub has_gained_focus: bool,
    pub hwnd_raw: isize,
    pub was_in_wake_zone: bool,
    pub last_wake_cursor: (i32, i32),
}

impl Default for HitboxState {
    fn default() -> Self {
        Self {
            // Seed with a sensible default idle pill box so hover works immediately on frame 0
            // before the first ResizeObserver/rAF bounds report arrives from the renderer.
            bounds: IslandRect {
                x: (LOGICAL_WINDOW_WIDTH - 148.0) / 2.0,
                y: 12.0,
                width: 148.0,
                height: 36.0,
            },
            zoom: 1.0,
            beside: None,
            scale_factor: 1.0,
            sleeping: false,
            is_inside: false,
            visible: true,
            focusable: false,
            has_gained_focus: false,
            hwnd_raw: 0,
            was_in_wake_zone: false,
            last_wake_cursor: (-1, -1),
        }
    }
}

pub type SharedHitbox = Arc<Mutex<HitboxState>>;

pub fn new_shared_hitbox() -> SharedHitbox {
    Arc::new(Mutex::new(HitboxState::default()))
}

#[cfg(windows)]
fn hwnd_from_raw(raw: isize) -> HWND {
    HWND(raw as *mut c_void)
}

#[cfg(windows)]
pub fn apply_borderless_window_styles(window: &WebviewWindow, hitbox: &SharedHitbox) {
    let Ok(tauri_hwnd) = window.hwnd() else {
        return;
    };
    let raw = tauri_hwnd.0 as isize;
    let hwnd = hwnd_from_raw(raw);

    if let Ok(mut state) = hitbox.lock() {
        state.hwnd_raw = raw;
        if let Ok(scale) = window.scale_factor() {
            state.scale_factor = scale.max(0.5);
        }
    }

    unsafe {
        // Prevent Windows 11 DWM rounded border artifact or clipping our CSS pill curves.
        let corner_pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner_pref as *const _ as *const c_void,
            std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
        );

        let border_none: u32 = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &border_none as *const _ as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );
    }

    restore_window_styles(hitbox);
    position_top_center(window, hitbox);
}

/// Tool-window, topmost and layered, and non-activating and click-through unless the island is in use.
/// Showing a hidden window through Tauri drops these, so it has to run again after that.
#[cfg(windows)]
pub fn restore_window_styles(hitbox: &SharedHitbox) {
    let Ok(state) = hitbox.lock().map(|s| s.clone()) else {
        return;
    };
    if state.hwnd_raw == 0 {
        return;
    }
    let hwnd = hwnd_from_raw(state.hwnd_raw);
    let mut wanted = WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_LAYERED;
    if !state.focusable {
        wanted |= WS_EX_NOACTIVATE;
    }
    if !state.is_inside {
        wanted |= WS_EX_TRANSPARENT;
    }
    let cleared = WS_EX_APPWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT;
    unsafe {
        let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let desired = (current & !(cleared.0 as isize)) | wanted.0 as isize;
        if desired != current {
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
        }
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

#[cfg(not(windows))]
pub fn restore_window_styles(_hitbox: &SharedHitbox) {}

#[cfg(not(windows))]
pub fn apply_borderless_window_styles(_window: &WebviewWindow, _hitbox: &SharedHitbox) {}

/// The page keeps its own pixels; the web view draws them larger or smaller, and the window follows.
pub fn set_island_size(window: &WebviewWindow, hitbox: &SharedHitbox, percent: u32) {
    let zoom = f64::from(percent) / 100.0;
    if let Ok(mut state) = hitbox.lock() {
        state.zoom = zoom;
    }
    let _ = window.set_zoom(zoom);
    position_top_center(window, hitbox);
}

/// Puts the island beside the settings, or back at the top.
pub fn place_island(window: &WebviewWindow, hitbox: &SharedHitbox, beside: Option<f64>) {
    if let Ok(mut state) = hitbox.lock() {
        state.beside = beside.filter(|y| y.is_finite());
    }
    position_top_center(window, hitbox);
}

/// Left edge of the settings and middle of the island on a screen this wide, side by side.
pub fn side_by_side(screen: f64) -> (f64, f64) {
    let gap = ((screen - SETTINGS_WIDTH - WIDEST_ISLAND) / 3.0).max(8.0);
    (gap, (gap + SETTINGS_WIDTH + screen) / 2.0)
}

pub fn position_top_center(window: &WebviewWindow, hitbox: &SharedHitbox) {
    let monitor = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());

    let Some(monitor) = monitor else {
        return;
    };

    let (zoom, beside) = hitbox.lock().map(|s| (s.zoom, s.beside)).unwrap_or((1.0, None));
    let scale = monitor.scale_factor().max(0.5);
    let phys_w = (LOGICAL_WINDOW_WIDTH * scale).round() as u32;
    let phys_h = (LOGICAL_WINDOW_HEIGHT * scale).round() as u32;
    let mon_pos = monitor.position();
    let mon_size = monitor.size();

    let (middle, top) = match beside {
        Some(halfway) => (
            side_by_side(f64::from(mon_size.width) / scale).1 * scale,
            f64::from(mon_size.height) / 2.0 - halfway * scale,
        ),
        None => (f64::from(mon_size.width) / 2.0, f64::from(TOP_OFFSET_PX)),
    };
    let x = mon_pos.x + (middle - f64::from(phys_w) / 2.0) as i32;
    let y = mon_pos.y + top as i32;

    let _ = window.set_size(PhysicalSize::new(phys_w, phys_h));
    let _ = window.set_position(PhysicalPosition::new(x, y));

    if let Ok(mut state) = hitbox.lock() {
        state.scale_factor = scale * zoom;
    }

    #[cfg(windows)]
    enforce_topmost(hitbox);
}

#[cfg(windows)]
pub fn enforce_topmost(hitbox: &SharedHitbox) {
    let raw = hitbox.lock().map(|s| s.hwnd_raw).unwrap_or(0);
    if raw == 0 {
        return;
    }
    unsafe {
        let _ = SetWindowPos(
            hwnd_from_raw(raw),
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
}

#[cfg(windows)]
pub fn set_click_through_raw(raw: isize, ignore: bool) {
    if raw == 0 {
        return;
    }
    let hwnd = hwnd_from_raw(raw);
    unsafe {
        let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next = if ignore {
            current | (WS_EX_TRANSPARENT.0 as isize)
        } else {
            current & !(WS_EX_TRANSPARENT.0 as isize)
        };
        if next != current {
            let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        }
    }
}

#[cfg(not(windows))]
pub fn set_click_through_raw(_raw: isize, _ignore: bool) {}

/// The window that was in front before the island took the keyboard.
static BEFORE_ISLAND: AtomicIsize = AtomicIsize::new(0);

/// Puts the window from before back in front, unless another one is there by now.
pub fn return_focus() {
    let mut owner = 0;
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut owner)) };
    if owner == std::process::id() {
        crate::window_focus::focus_window_by_hwnd(BEFORE_ISLAND.load(Ordering::Relaxed) as i64);
    }
}

#[cfg(windows)]
pub fn set_window_focusable_impl(
    window: &WebviewWindow,
    hitbox: &SharedHitbox,
    focusable: bool,
) {
    let raw = {
        let Ok(mut state) = hitbox.lock() else {
            return;
        };
        state.focusable = focusable;
        if !focusable {
            state.has_gained_focus = false;
        }
        if state.hwnd_raw == 0 {
            if let Ok(h) = window.hwnd() {
                state.hwnd_raw = h.0 as isize;
            }
        }
        state.hwnd_raw
    };

    if raw == 0 {
        return;
    }
    let hwnd = hwnd_from_raw(raw);

    unsafe {
        let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if focusable {
            let next = (current & !(WS_EX_NOACTIVATE.0 as isize) & !(WS_EX_APPWINDOW.0 as isize))
                | (WS_EX_TOOLWINDOW.0 as isize)
                | (WS_EX_TOPMOST.0 as isize)
                | (WS_EX_LAYERED.0 as isize);
            if next != current {
                let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            }
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED,
            );
            let front = GetForegroundWindow();
            if front != hwnd {
                BEFORE_ISLAND.store(front.0 as isize, Ordering::Relaxed);
            }
            let _ = SetForegroundWindow(hwnd);
        } else {
            let next = (current & !(WS_EX_APPWINDOW.0 as isize))
                | (WS_EX_TOOLWINDOW.0 as isize)
                | (WS_EX_NOACTIVATE.0 as isize)
                | (WS_EX_TOPMOST.0 as isize)
                | (WS_EX_LAYERED.0 as isize);
            if next != current {
                let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            }
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    if focusable {
        let _ = window.set_focus();
    }
}

#[cfg(not(windows))]
pub fn set_window_focusable_impl(
    _window: &WebviewWindow,
    _hitbox: &SharedHitbox,
    _focusable: bool,
) {
}

pub fn set_island_bounds_impl(hitbox: &SharedHitbox, x: f64, y: f64, width: f64, height: f64) {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return;
    }
    if let Ok(mut state) = hitbox.lock() {
        state.bounds = IslandRect {
            x,
            y,
            width: width.max(0.0),
            height: height.max(0.0),
        };
    }
}

pub fn set_idle_sleep_impl(hitbox: &SharedHitbox, sleeping: bool) {
    let mut raw_to_ignore = 0;
    let mut emit_leave = false;
    if let Ok(mut state) = hitbox.lock() {
        state.sleeping = sleeping;
        if sleeping {
            raw_to_ignore = state.hwnd_raw;
            if state.is_inside {
                state.is_inside = false;
                emit_leave = true;
            }
            #[cfg(windows)]
            {
                let mut pt = POINT::default();
                if unsafe { GetCursorPos(&mut pt) }.is_ok() {
                    state.last_wake_cursor = (pt.x, pt.y);
                    state.was_in_wake_zone = true;
                } else {
                    state.was_in_wake_zone = false;
                    state.last_wake_cursor = (-1, -1);
                }
            }
        } else {
            state.was_in_wake_zone = false;
            state.last_wake_cursor = (-1, -1);
        }
    }
    let _ = emit_leave;
    if sleeping && raw_to_ignore != 0 {
        set_click_through_raw(raw_to_ignore, true);
    }
}

/// Has the web view give back most of its memory once the island has been hidden for a while.
/// The page keeps running, and gets its memory back when it wakes.
#[cfg(windows)]
pub fn save_memory_while_asleep(window: WebviewWindow, sleeping: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use webview2_core::Interface;

    static TURN: AtomicU32 = AtomicU32::new(0);
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        if sleeping {
            tokio::time::sleep(SAVE_MEMORY_AFTER).await;
        }
        let _ = window.with_webview(move |view| {
            // Checked on the main thread, so that this never lands after a newer wake-up.
            if TURN.load(Ordering::SeqCst) != turn {
                return;
            }
            let level = if sleeping {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            // Fails on an old WebView2, which then simply keeps its memory.
            let _ = unsafe {
                view.controller()
                    .CoreWebView2()
                    .and_then(|page| page.cast::<ICoreWebView2_19>())
                    .and_then(|page| page.SetMemoryUsageTargetLevel(level))
            };
        });
    });
}

#[cfg(not(windows))]
pub fn save_memory_while_asleep(_window: WebviewWindow, _sleeping: bool) {}

fn cursor_in_bounds(
    cursor_x: i32,
    cursor_y: i32,
    win_left: i32,
    win_top: i32,
    bounds: IslandRect,
    scale_factor: f64,
) -> bool {
    if bounds.width <= 0.0 || bounds.height <= 0.0 {
        return false;
    }
    let rel_x = (cursor_x - win_left) as f64 / scale_factor;
    let rel_y = (cursor_y - win_top) as f64 / scale_factor;
    rel_x >= bounds.x
        && rel_x <= bounds.x + bounds.width
        && rel_y >= bounds.y
        && rel_y <= bounds.y + bounds.height
}

fn cursor_in_wake_zone(
    cursor_x: i32,
    cursor_y: i32,
    win_left: i32,
    win_top: i32,
    win_width_phys: i32,
    scale_factor: f64,
) -> bool {
    let rel_x = (cursor_x - win_left) as f64 / scale_factor;
    let rel_y = (cursor_y - win_top) as f64 / scale_factor;
    let center_x = (win_width_phys as f64 / scale_factor) / 2.0;
    rel_y >= 0.0 && rel_y <= TOP_WAKE_STRIP_PX && (rel_x - center_x).abs() <= TOP_WAKE_HALF_WIDTH
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn GetAsyncKeyState(vkey: i32) -> i16;
}

#[cfg(windows)]
const VK_LBUTTON_CODE: i32 = 0x01;
#[cfg(windows)]
const VK_RBUTTON_CODE: i32 = 0x02;

#[cfg(windows)]
pub fn start_cursor_hitbox_poller(
    app: AppHandle,
    hitbox: SharedHitbox,
    is_quitting: Arc<AtomicBool>,
) {
    thread::Builder::new()
        .name("windai-hitbox-poller".to_string())
        .spawn(move || {
            let mut last_applied_ignore: Option<bool> = Some(true);
            let mut was_lbutton_down = false;
            let mut was_rbutton_down = false;
            let mut drag = DragSpotter::default();

            while !is_quitting.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
                if is_quitting.load(Ordering::Relaxed) {
                    break;
                }

                let snapshot = match hitbox.lock() {
                    Ok(s) => s.clone(),
                    Err(_) => continue,
                };

                if snapshot.hwnd_raw == 0 || !snapshot.visible {
                    was_lbutton_down = false;
                    was_rbutton_down = false;
                    continue;
                }

                let l_down = (unsafe { GetAsyncKeyState(VK_LBUTTON_CODE) } as u16 & 0x8000) != 0;
                let r_down = (unsafe { GetAsyncKeyState(VK_RBUTTON_CODE) } as u16 & 0x8000) != 0;
                // Also while the island is hidden, because a drag brings it out.
                if let Some(on) = drag.step(l_down || r_down, snapshot.is_inside, is_drag_running) {
                    let _ = app.emit("shelf:drag", on);
                }

                let hwnd = hwnd_from_raw(snapshot.hwnd_raw);
                let mut pt = POINT::default();
                let mut rect = RECT::default();

                let ok = unsafe { GetCursorPos(&mut pt).is_ok() && GetWindowRect(hwnd, &mut rect).is_ok() };
                if !ok {
                    continue;
                }

                let scale = snapshot.scale_factor.max(0.5);

                if snapshot.sleeping {
                    was_lbutton_down = false;
                    was_rbutton_down = false;
                    let in_zone = cursor_in_wake_zone(
                        pt.x,
                        pt.y,
                        rect.left,
                        rect.top,
                        rect.right - rect.left,
                        scale,
                    );
                    let moved = !snapshot.was_in_wake_zone
                        || (pt.x - snapshot.last_wake_cursor.0).abs() > 1
                        || (pt.y - snapshot.last_wake_cursor.1).abs() > 1;

                    let mut should_wake = false;
                    if let Ok(mut s) = hitbox.lock() {
                        if s.sleeping {
                            if in_zone && moved && !is_fullscreen_quiet() {
                                s.sleeping = false;
                                s.was_in_wake_zone = false;
                                s.last_wake_cursor = (-1, -1);
                                should_wake = true;
                            } else {
                                s.was_in_wake_zone = in_zone;
                                s.last_wake_cursor = (pt.x, pt.y);
                            }
                        }
                    }

                    if last_applied_ignore != Some(true) {
                        set_click_through_raw(snapshot.hwnd_raw, true);
                        last_applied_ignore = Some(true);
                    }

                    if should_wake {
                        let _ = app.emit("island:wake", ());
                    }
                    continue;
                }

                let is_inside =
                    cursor_in_bounds(pt.x, pt.y, rect.left, rect.top, snapshot.bounds, scale);

                let changed = {
                    let Ok(mut s) = hitbox.lock() else {
                        continue;
                    };
                    if s.is_inside != is_inside {
                        s.is_inside = is_inside;
                        true
                    } else {
                        false
                    }
                };

                // Strictly only mutate Win32 extended styles and emit when hover state flips.
                if changed || last_applied_ignore != Some(!is_inside) {
                    set_click_through_raw(snapshot.hwnd_raw, !is_inside);
                    last_applied_ignore = Some(!is_inside);
                }
                if changed {
                    let _ = app.emit("island:hover-state", is_inside);
                }

                // Detect new left/right mouse button-down edge while cursor is strictly outside the pill.
                let new_down_edge = (!was_lbutton_down && l_down) || (!was_rbutton_down && r_down);
                was_lbutton_down = l_down;
                was_rbutton_down = r_down;
                if new_down_edge && !is_inside {
                    let _ = app.emit("island:outside-click", ());
                }
            }
        })
        .ok();
}

#[cfg(not(windows))]
pub fn start_cursor_hitbox_poller(
    _app: AppHandle,
    _hitbox: SharedHitbox,
    _is_quitting: Arc<AtomicBool>,
) {
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_and_island_fit_beside_each_other() {
        for screen in [1536.0, 1920.0, 2560.0] {
            let (left, middle) = side_by_side(screen);
            assert!(left + SETTINGS_WIDTH < middle - WIDEST_ISLAND / 2.0, "{screen}");
            assert!(middle + WIDEST_ISLAND / 2.0 < screen, "{screen}");
        }
        // Too narrow for the widest one: still on the screen, and right of the settings' middle.
        let (left, middle) = side_by_side(1280.0);
        assert!(left == 8.0 && middle > 960.0 && middle < 970.0);
    }
}
