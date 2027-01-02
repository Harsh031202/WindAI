//! Every notification of the past 48 hours, for the History view of the inbox. Messages are
//! private, so the file is encrypted by Windows and older ones are deleted from it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::State;
use tokio::sync::Notify;

use crate::paths::{load_private, now_ms, save_private};
use crate::types::NotificationItem;
use crate::{enrich_notification, AppState};

const KEEP_MS: i64 = 48 * 3_600_000;
/// shortcut: beyond this the oldest are dropped early; raise it if somebody gets more in 48 hours.
const MOST: usize = 3_000;
/// Names and texts are often completed right after a notification arrives.
const SETTLE: Duration = Duration::from_secs(5);
const CLEAN_UP: Duration = Duration::from_secs(3_600);

pub struct NotifHistory {
    path: PathBuf,
    items: Mutex<Vec<NotificationItem>>,
    arrived: Notify,
}

#[derive(Serialize)]
pub struct History {
    items: Vec<NotificationItem>,
    /// By app name, as most notifications share a few icons.
    icons: HashMap<String, String>,
}

impl NotifHistory {
    pub fn open(path: PathBuf) -> Arc<Self> {
        let items = Mutex::new(load_private(&path).unwrap_or_default());
        Arc::new(Self { path, items, arrived: Notify::new() })
    }

    pub fn arrived(&self) {
        self.arrived.notify_one();
    }

    pub fn find(&self, id: &str) -> Option<NotificationItem> {
        self.items.lock().ok()?.iter().find(|n| n.id == id).cloned()
    }

    /// Takes in what is in the inbox and lets go of what is too old. Newest first.
    fn update(&self, inbox: &[NotificationItem], now: i64) -> Vec<NotificationItem> {
        let Ok(mut items) = self.items.lock() else {
            return Vec::new();
        };
        for item in inbox.iter().map(without_pictures) {
            match items.iter_mut().find(|n| n.id == item.id) {
                Some(known) => *known = item,
                None => items.push(item),
            }
        }
        items.retain(|n| now - n.timestamp < KEEP_MS);
        items.sort_by_key(|n| std::cmp::Reverse(n.timestamp));
        items.truncate(MOST);
        items.clone()
    }

    pub fn save(&self, inbox: &Mutex<Vec<NotificationItem>>) {
        let now_there = inbox.lock().map(|list| list.clone()).unwrap_or_default();
        save_private(&self.path, &self.update(&now_there, now_ms()));
    }

    pub fn start(self: &Arc<Self>, inbox: Arc<Mutex<Vec<NotificationItem>>>) {
        let history = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                history.save(&inbox);
                tokio::select! {
                    _ = history.arrived.notified() => tokio::time::sleep(SETTLE).await,
                    _ = tokio::time::sleep(CLEAN_UP) => {}
                }
            }
        });
    }
}

/// Pictures would make the file and the memory many times larger, and codes are not kept around.
fn without_pictures(item: &NotificationItem) -> NotificationItem {
    NotificationItem {
        site_icon_url: item.site_icon_url.clone().filter(|url| !url.starts_with("data:")),
        thumbnail_base64: None,
        image_data_url: None,
        avatar_data_url: None,
        app_icon_data_url: None,
        sender_icon_data_url: None,
        mail_code: None,
        mail_link: None,
        ..item.clone()
    }
}

#[tauri::command(async)]
pub fn get_notification_history(state: State<'_, AppState>) -> History {
    let inbox = state.notifications.lock().map(|list| list.clone()).unwrap_or_default();
    let items = state.notif_history.update(&inbox, now_ms());
    let mut icons = HashMap::new();
    for item in inbox.iter().chain(&items) {
        if icons.contains_key(&item.app_name) {
            continue;
        }
        let shown = enrich_notification(&state.icon_resolver, &state.chrome_bridge, item.clone());
        if let Some(icon) = shown.app_icon_data_url {
            icons.insert(shown.app_name, icon);
        }
    }
    History { items, icons }
}

/// Only the history: what is in the inbox stays there.
#[tauri::command(async)]
pub fn clear_notification_history(state: State<'_, AppState>) {
    if let Ok(mut items) = state.notif_history.items.lock() {
        items.clear();
    }
    state.notif_history.save(&state.notifications);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HOUR: i64 = 3_600_000;

    fn item(id: &str, at: i64) -> NotificationItem {
        serde_json::from_value(json!({
            "id": id, "appName": "WhatsApp", "title": "Asha", "body": "see you at 8", "timestamp": at,
            "read": false, "source": "windows", "isChrome": true, "siteCategory": "whatsapp",
            "avatarDataUrl": "data:image/png;base64,AAAA", "mailCode": "123456",
        }))
        .unwrap()
    }

    #[test]
    fn keeps_what_left_the_inbox_for_48_hours() {
        let path = std::env::temp_dir().join(format!("windai-history-{}.dat", uuid::Uuid::new_v4()));
        let now = now_ms();
        let ids = |list: Vec<NotificationItem>| list.into_iter().map(|n| n.id).collect::<Vec<_>>();
        let history = NotifHistory::open(path.clone());
        history.update(&[item("old", now - 47 * HOUR), item("new", now)], now);
        let mut named = item("new", now);
        named.title = "Asha K".into();
        assert_eq!(ids(history.update(&[named], now)), ["new", "old"]);
        assert_eq!(history.find("new").unwrap().title, "Asha K");

        // It is there after a restart, unreadable to others and without pictures or codes.
        history.save(&Mutex::new(Vec::new()));
        assert!(!std::fs::read_to_string(&path).unwrap().contains("Asha"));
        let again = NotifHistory::open(path.clone());
        let old = again.find("old").unwrap();
        assert!(old.avatar_data_url.is_none() && old.mail_code.is_none());
        assert_eq!(ids(again.update(&[], now + HOUR)), ["new"]);
        std::fs::remove_file(path).unwrap();
    }
}
