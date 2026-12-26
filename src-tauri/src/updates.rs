//! Finds new releases on GitHub and installs them by running their setup program with /UPDATE.
//! The updater plugin refuses any download that was not signed with our key.

use std::time::Duration;

use base64::Engine;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

use crate::paths::now_ms;
use crate::types::{ChromeSiteCategory, NotificationItem};
use crate::AppState;

/// Notifications with this id open Settings, where the update button is.
pub const NOTIFICATION_ID: &str = "windai-update";

const FIRST_CHECK: Duration = Duration::from_secs(20);
const NEXT_CHECK: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK_LIMIT: Duration = Duration::from_secs(30);

/// The newest release, once found. Locked while it is being installed.
#[derive(Default)]
pub struct FoundUpdate(Mutex<Option<Update>>);

/// The version as people see it: 1.1 for 1.1.0, but 1.1.4 in full.
pub fn shown_version(version: &str) -> &str {
    version.strip_suffix(".0").unwrap_or(version)
}

async fn find(app: &AppHandle) -> Result<Option<Update>, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("no install folder")?;
    app.updater_builder()
        // The setup program must update this copy, wherever it was installed.
        .installer_args(["--target".to_string(), format!("\"{}\"", dir.display())])
        // The default removes the tray icon and windows before Windows asks for permission,
        // so declining would leave WindAI running but invisible.
        .on_before_exit(|| {})
        // For the check only; the plugin does not pass it on to the download.
        .timeout(CHECK_LIMIT)
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())
}

/// The version of a newer release, or nothing when this one is the latest.
#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    found: State<'_, FoundUpdate>,
) -> Result<Option<String>, String> {
    let update = find(&app).await?;
    let version = update
        .as_ref()
        .map(|u| shown_version(&u.version).to_string());
    *found.0.lock().await = update;
    Ok(version)
}

/// Downloads the found release and hands over to its setup program, which starts WindAI again.
/// Returns only when that failed, for example because the Windows permission prompt was declined.
#[tauri::command]
pub async fn install_update(app: AppHandle, found: State<'_, FoundUpdate>) -> Result<(), String> {
    let found = found.0.try_lock().map_err(|_| "already updating")?;
    let update = found.as_ref().ok_or("no update found")?;
    let mut done = 0;
    let mut shown = 0;
    update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                let percent = total.map_or(0, |t| done * 100 / t.max(1));
                if percent != shown {
                    shown = percent;
                    let _ = app.emit("update:progress", percent);
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())
}

/// Looks for a release now and then, and tells the user once about each new version.
pub fn watch(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut announced = String::new();
        let mut wait = FIRST_CHECK;
        loop {
            tokio::time::sleep(wait).await;
            wait = NEXT_CHECK;
            // Offline or GitHub unreachable: the next round tries again.
            if let Ok(Some(update)) = find(&app).await {
                if update.version != announced {
                    announced = update.version;
                    app.state::<AppState>()
                        .notification_watcher
                        .emit_external(notification(&announced));
                }
            }
        }
    });
}

fn notification(version: &str) -> NotificationItem {
    let icon = base64::engine::general_purpose::STANDARD
        .encode(include_bytes!("../../resources/icon.png"));
    NotificationItem {
        id: format!("{NOTIFICATION_ID}:{version}"),
        wpn_id: None,
        app_name: "WindAI".to_string(),
        title: format!("WindAI {} is ready", shown_version(version)),
        body: "Click to update".to_string(),
        timestamp: now_ms(),
        read: false,
        source: "windai".to_string(),
        is_chrome: false,
        site_domain: None,
        site_icon_url: None,
        site_category: ChromeSiteCategory::System,
        thumbnail_base64: None,
        image_data_url: None,
        avatar_data_url: None,
        app_icon_data_url: Some(format!("data:image/png;base64,{icon}")),
        sender_icon_data_url: None,
        email_subject: None,
        email_snippet: None,
        mail_code: None,
        mail_link: None,
        click_url: None,
        thread_id: None,
        account_index: None,
        sender_name: None,
        can_reply: None,
        reply_meta: None,
        action_target: None,
    }
}

#[cfg(test)]
mod tests {
    use super::shown_version;

    #[test]
    fn only_a_zero_third_number_is_left_out() {
        for (version, shown) in [("1.1.0", "1.1"), ("1.1.4", "1.1.4"), ("1.1.10", "1.1.10"), ("2.0.0", "2.0")] {
            assert_eq!(shown_version(version), shown);
        }
    }
}
