//! "No interruptions in fullscreen": notices when a game, a film or anything else fills the whole
//! screen, so the island can stay out of the way.

use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, IsZoomed,
};

use crate::wifi::class_of;
use crate::{focus_timer, AppState};

const LOOK_EVERY: Duration = Duration::from_millis(500);

/// The desktop, the taskbar, Start, search and Alt+Tab fill the screen as well.
pub(crate) const SHELL: [&str; 6] = [
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow",
    "MultitaskingViewFrame",
];

static ON: AtomicBool = AtomicBool::new(false);

/// The setting is on and something is in fullscreen.
#[tauri::command]
pub fn is_fullscreen_quiet() -> bool {
    ON.load(Ordering::SeqCst)
}

pub fn watch(app: AppHandle) {
    let _ = thread::Builder::new().name("windai-fullscreen".to_string()).spawn(move || loop {
        thread::sleep(LOOK_EVERY);
        let state = app.state::<AppState>();
        if state.is_quitting.load(Ordering::Relaxed) {
            return;
        }
        let was = is_fullscreen_quiet();
        let on = state.settings_store.get().quiet_in_fullscreen
            && unsafe { front_is_fullscreen() }.unwrap_or(was);
        if on != was {
            ON.store(on, Ordering::SeqCst);
            // First, so nothing that waited is shown while Windows' banners are still held back.
            focus_timer::update_quiet(&app);
            let _ = app.emit("island:fullscreen", on);
        }
    });
}

/// None while nothing or WindAI itself is in front: opening the island over a game changes nothing.
pub(crate) unsafe fn front_is_fullscreen() -> Option<bool> {
    let front = GetForegroundWindow();
    let mut process = 0;
    GetWindowThreadProcessId(front, Some(&mut process));
    if front.is_invalid() || process == std::process::id() {
        return None;
    }
    if SHELL.contains(&class_of(front).as_str()) {
        return Some(false);
    }
    let mut window = RECT::default();
    let mut monitor = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    GetWindowRect(front, &mut window).ok()?;
    GetMonitorInfoW(MonitorFromWindow(front, MONITOR_DEFAULTTONEAREST), &mut monitor).ok().ok()?;
    Some(fills(window, monitor.rcMonitor, IsZoomed(front).as_bool()))
}

/// With a taskbar that hides itself, a maximized window covers the screen too. Its frame then
/// sticks out past the edges, while a fullscreen one ends exactly there.
fn fills(window: RECT, screen: RECT, maximized: bool) -> bool {
    window == screen
        || (!maximized
            && window.left <= screen.left
            && window.top <= screen.top
            && window.right >= screen.right
            && window.bottom >= screen.bottom)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_fullscreen_from_maximized() {
        let rect = |left, top, right, bottom| RECT { left, top, right, bottom };
        let screen = rect(0, 0, 1920, 1080);
        assert!(fills(screen, screen, false));
        assert!(fills(screen, screen, true)); // a browser that was maximized before F11
        assert!(fills(rect(-1, -1, 1921, 1081), screen, false)); // some borderless games
        assert!(!fills(rect(-8, -8, 1928, 1088), screen, true)); // the taskbar hides itself
        assert!(!fills(rect(-8, -8, 1928, 1040), screen, true));
        assert!(!fills(rect(100, 100, 900, 700), screen, false));
        let second = rect(1920, 0, 3840, 1080);
        assert!(fills(second, second, false) && !fills(screen, second, false));
    }

    #[test]
    #[ignore = "prints for 14 seconds whether the window in front is in fullscreen"]
    fn watch_the_front_window() {
        let mut last = String::new();
        for _ in 0..70 {
            let now = unsafe { format!("{:?} {}", front_is_fullscreen(), class_of(GetForegroundWindow())) };
            if now != last {
                println!("{now}");
                last = now;
            }
            thread::sleep(Duration::from_millis(200));
        }
    }
}
