//! The buttons on a notification: mark a chat as read, copy an email's code, open an email's link.

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::chrome_bridge::log_notif_debug_ext;
use crate::types::{ChromeSiteCategory, NotificationItem, NotificationReplyResult, ReplyPlatform};
use crate::{chat_quiet, shelf, AppState};

/// Marks the chat as read in its open tab. Its messages then leave the island.
#[tauri::command]
pub async fn mark_chat_read(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<NotificationReplyResult, ()> {
    let failed = |reason: &str| NotificationReplyResult {
        ok: false,
        error: Some("Could not mark as read".to_string()),
        reason: Some(reason.to_string()),
    };
    // Only what is here now: a message that arrives meanwhile may not be read yet.
    let (meta, ids) = {
        let Ok(list) = state.notifications.lock() else {
            return Ok(failed("not-found"));
        };
        let Some(item) = list.iter().find(|n| n.id == id) else {
            return Ok(failed("not-found"));
        };
        let Some(meta) = item.reply_meta.clone().filter(|m| m.platform != ReplyPlatform::Telegram)
        else {
            return Ok(failed("unsupported"));
        };
        chat_quiet::used_here(item);
        let same = |n: &&NotificationItem| n.id == id || chat_quiet::same_chat(n, item);
        (meta, list.iter().filter(same).map(|n| n.id.clone()).collect::<Vec<_>>())
    };
    let result = state.chrome_bridge.send_mark_read(&meta).await;
    if result.ok {
        remove(&app, |n| ids.contains(&n.id));
    }
    Ok(result)
}

#[tauri::command(async)]
pub fn copy_mail_code(state: State<'_, AppState>, id: String) -> bool {
    let owner = state.hitbox.lock().map(|s| s.hwnd_raw).unwrap_or(0);
    find(&state, &id)
        .and_then(|item| item.mail_code)
        .is_some_and(|code| shelf::copy_private_text(owner, &code))
}

#[tauri::command]
pub fn open_mail_link(app: AppHandle, id: String) -> bool {
    let state = app.state::<AppState>();
    let opened = find(&state, &id)
        .and_then(|item| item.mail_link)
        .is_some_and(|link| app.opener().open_url(link, None::<&str>).is_ok());
    if opened {
        remove(&app, |n| n.id == id);
    }
    opened
}

/// These emails were read or deleted, on any device.
pub fn mail_read(app: &AppHandle, ids: &[String]) {
    let is_read = |n: &NotificationItem| {
        n.site_category == ChromeSiteCategory::Gmail && n.thread_id.as_ref().is_some_and(|id| ids.contains(id))
    };
    let count = remove(app, is_read);
    log_notif_debug_ext(&format!("mail-read emails={} messages={count}", ids.len()));
}

/// Takes notifications out of the inbox. The history keeps them.
fn remove(app: &AppHandle, done: impl Fn(&NotificationItem) -> bool) -> usize {
    let state = app.state::<AppState>();
    let Ok(mut list) = state.notifications.lock() else {
        return 0;
    };
    let before = list.len();
    list.retain(|n| !done(n));
    if list.len() < before {
        let _ = app.emit("notifications:updated", &*list);
    }
    before - list.len()
}

fn find(state: &AppState, id: &str) -> Option<NotificationItem> {
    state.notifications.lock().ok()?.iter().find(|n| n.id == id).cloned()
}

/// What the extension calls a code, if it can be one.
pub fn valid_code(raw: &str) -> Option<String> {
    let code = raw.trim();
    let fits = (4..=10).contains(&code.len())
        && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    fits.then(|| code.to_string())
}

/// Only secure web pages, and none that hides its real site behind a "name@".
pub fn valid_link(raw: &str) -> Option<String> {
    let url = tauri::Url::parse(raw.trim()).ok()?;
    let safe = url.scheme() == "https"
        && url.host_str().is_some_and(|h| h.contains('.'))
        && url.username().is_empty()
        && url.password().is_none();
    (safe && url.as_str().len() <= 4096).then(|| url.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_codes_and_safe_links_get_through() {
        assert_eq!(valid_code(" HT34Y2 ").as_deref(), Some("HT34Y2"));
        assert_eq!(valid_code("ABC-12D").as_deref(), Some("ABC-12D"));
        for bad in ["", "123", "12345678901", "12 34", "a\nb12", "<b>12"] {
            assert_eq!(valid_code(bad), None, "{bad:?}");
        }
        assert!(valid_link("https://github.com/verify?a=1").is_some());
        for bad in [
            "http://github.com/",
            "javascript:alert(1)",
            "file:///C:/Windows",
            "ms-settings:about",
            "https://github.com@evil.example/",
            "https://localhost/",
            "github.com",
        ] {
            assert_eq!(valid_link(bad), None, "{bad}");
        }
    }
}
