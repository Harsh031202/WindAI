//! The see-through window Extreme lays over the whole screen while its charging ripple plays.

use std::ffi::c_void;
use std::time::Duration;

use tauri::{AppHandle, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE};

/// Longer than the ripple plus loading its page. The window lets every click through meanwhile.
const LIFE: Duration = Duration::from_secs(4);

/// `island_size` is in percent. Async because building a window inside a plain command locks up on Windows.
#[tauri::command]
pub async fn play_screen_ripple(app: AppHandle, window: WebviewWindow, island_size: u32) {
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    let Ok(Some(monitor)) = window.primary_monitor() else { return };
    let (at, size, scale) = (*monitor.position(), *monitor.size(), monitor.scale_factor());
    // One pixel short: Windows takes a window as big as the screen for a full-screen app, and then
    // hides the taskbar and holds notifications back.
    let height = size.height as i32 - 1;

    // Fails while the last one is still open, which is fine: that ripple is playing.
    let page = WebviewUrl::App(format!("ripple.html?size={island_size}").into());
    let Ok(ripple) = WebviewWindowBuilder::new(&app, "ripple", page)
        .title("WindAI ripple")
        .position(f64::from(at.x) / scale, f64::from(at.y) / scale)
        .inner_size(f64::from(size.width) / scale, f64::from(height) / scale)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .focusable(false)
        .build()
    else {
        return;
    };
    let _ = ripple.set_ignore_cursor_events(true);
    if let (Ok(own), Ok(island)) = (ripple.hwnd(), window.hwnd()) {
        // Right behind the island, so the light comes out from under the pill.
        unsafe {
            let _ = SetWindowPos(
                HWND(own.0 as *mut c_void),
                Some(HWND(island.0 as *mut c_void)),
                at.x,
                at.y,
                size.width as i32,
                height,
                SWP_NOACTIVATE,
            );
        }
    }
    tokio::time::sleep(LIFE).await;
    let _ = ripple.destroy();
}
