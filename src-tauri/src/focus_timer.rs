//! What the focus timer needs beyond the page: quiet while it runs, and an end that also comes on
//! time while the island is hidden, when the page's own clock slows down.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::paths::now_ms;
use crate::quick_controls::off_main;
use crate::{fullscreen, tray, AppState};

/// Raised by every call, so an older countdown knows it is no longer wanted.
static RUN: AtomicU32 = AtomicU32::new(0);
static FOCUSING: AtomicBool = AtomicBool::new(false);
/// The Quiet button. Like the others it ends with WindAI.
static SILENT: AtomicBool = AtomicBool::new(false);

/// Running: quiet with an end (epoch milliseconds). Paused: quiet without one. Stopped: neither.
#[tauri::command]
pub async fn run_focus_timer(app: AppHandle, quiet: bool, ends_at: Option<f64>) -> Result<(), String> {
    let run = RUN.fetch_add(1, Ordering::SeqCst) + 1;
    set_quiet(&app, quiet).await?;
    if let Some(ends_at) = ends_at {
        tauri::async_runtime::spawn(async move {
            while RUN.load(Ordering::SeqCst) == run {
                let left = ends_at - now_ms() as f64;
                if left <= 0.0 {
                    let _ = set_quiet(&app, false).await;
                    if !fullscreen::is_fullscreen_quiet() {
                        tray::ensure_visible_and_wake(&app);
                    }
                    let _ = app.emit("focus:over", ());
                    return;
                }
                // Short steps, because the PC may sleep in between.
                tokio::time::sleep(Duration::from_millis(left.min(1000.0) as u64 + 1)).await;
            }
        });
    }
    Ok(())
}

async fn set_quiet(app: &AppHandle, quiet: bool) -> Result<(), String> {
    FOCUSING.store(quiet, Ordering::SeqCst);
    let app = app.clone();
    off_main(move || update_quiet(&app)).await
}

/// Running or paused.
pub fn is_on() -> bool {
    FOCUSING.load(Ordering::SeqCst)
}

pub fn is_silent() -> bool {
    SILENT.load(Ordering::SeqCst)
}

/// May block for a moment.
pub fn set_silent(app: &AppHandle, on: bool) {
    SILENT.store(on, Ordering::SeqCst);
    update_quiet(app);
}

/// Quiet while the timer runs, the Quiet button is on or something is in fullscreen.
pub fn update_quiet(app: &AppHandle) {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _guard = ONE_AT_A_TIME.lock();
    let quiet = FOCUSING.load(Ordering::SeqCst) || is_silent() || fullscreen::is_fullscreen_quiet();
    let state = app.state::<AppState>();
    if state.notif_suppressor.is_quiet() != quiet {
        state.notif_suppressor.set_quiet(quiet);
        let hide = quiet || state.notif_suppressor.is_enabled();
        state.chrome_bridge.broadcast_windai_status(hide);
    }
}
