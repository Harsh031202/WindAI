//! Messages of a chat that was read, in its tab or on the phone, leave the inbox. The extension says
//! when that happens.
//!
//! "Quiet while I chat on my phone": once a WhatsApp or Instagram chat was read on the phone, its
//! next messages wait a moment and only pop up if they are not read there.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::chrome_bridge::log_notif_debug_ext;
use crate::paths::now_ms;
use crate::types::{ChromeSiteCategory, NotificationItem};
use crate::{pop_up, AppState};

/// How long after reading a chat on the phone its messages are still likely to be read there.
const ON_PHONE_MS: i64 = 5 * 60_000;
const WAIT: Duration = Duration::from_secs(10);
/// With the chat open on the phone, the page can show a message as read before it announces it.
const READ_AHEAD_MS: i64 = 2_000;
/// How old a message may be to tell by its words alone which chat was just read.
const RECENT_MS: i64 = 10 * 60_000;
/// A message can get here before the page marks its chat as unread.
const TOO_NEW_MS: i64 = 5_000;
/// Opening or answering a chat from the island marks it read in the tab as well.
const USED_HERE_MS: i64 = 15_000;
/// Chrome can hold notifications back for minutes and then deliver them all at once.
const LATE_MS: i64 = 60 * 60_000;
/// Instagram's notifications name nobody; the extension usually says who it is within 30 ms.
const NAME_WAIT_MS: u64 = 1_000;

static CHATS: LazyLock<Mutex<Chats>> = LazyLock::new(Mutex::default);

#[derive(Default)]
struct Chats {
    on_phone_until: HashMap<String, i64>,
    used_here: HashMap<String, i64>,
    /// Up to when a chat's messages are read on the phone.
    read_at: HashMap<String, i64>,
    /// When a message was really sent, by the id of its notification.
    sent_at: HashMap<String, i64>,
    /// What the chat list showed lately: the names of a chat and its last message.
    shown: VecDeque<(Vec<String>, String)>,
    /// The chat list can call somebody by another name (a nickname) than the message does.
    listed_as: HashMap<String, Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
struct ReadReport {
    site: String,
    name: String,
    thread_id: String,
    /// The chat's last message, to recognise it where the message names the sender differently.
    texts: Vec<String>,
    /// Nothing is unread any more, without saying which chats that were.
    all: bool,
    /// Read in the tab on this computer, not on the phone.
    here: bool,
    /// Every chat the list shows as read, in place of one that was just read.
    chats: Vec<ListedChat>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ListedChat {
    name: String,
    thread_id: String,
}

/// The extension saw a chat become read, or lists the chats that are read.
pub fn was_read(app: &AppHandle, msg: &serde_json::Map<String, serde_json::Value>) {
    let state = app.state::<AppState>();
    let Ok(report) = ReadReport::deserialize(msg) else {
        return;
    };
    let (read, list) = {
        let (Ok(mut list), Ok(mut chats)) = (state.notifications.lock(), CHATS.lock()) else {
            return;
        };
        let read = if report.chats.is_empty() {
            chats.read(&report, &list, now_ms())
        } else {
            chats.listed_as_read(&report, &list, now_ms())
        };
        list.retain(|n| !read.contains(&n.id));
        (read, list.clone())
    };
    if report.chats.is_empty() || !read.is_empty() {
        log_notif_debug_ext(&format!(
            "chat-read site={} all={} here={} listed={} messages={}",
            report.site,
            report.all,
            report.here,
            report.chats.len(),
            read.len()
        ));
    }
    if !read.is_empty() {
        let _ = app.emit("notifications:updated", &list);
        let _ = app.emit("notifications:read-elsewhere", &read);
    }
}

/// The extension saw a chat become unread.
pub fn became_unread(app: &AppHandle, msg: &serde_json::Map<String, serde_json::Value>) {
    let state = app.state::<AppState>();
    let Ok(report) = ReadReport::deserialize(msg) else {
        return;
    };
    if let (Ok(list), Ok(mut chats)) = (state.notifications.lock(), CHATS.lock()) {
        chats.became_unread(&report, &list, now_ms());
    };
}

/// Shows a new message, or waits first when its chat is being read on the phone.
pub fn show(app: &AppHandle, item: NotificationItem) {
    let quiet = app.state::<AppState>().settings_store.get().quiet_phone_chats;
    let nameless = item.site_category == ChromeSiteCategory::Instagram && keys_of(&item).is_empty();
    if !quiet || (nameless && !CHATS.lock().is_ok_and(|chats| chats.any_on_instagram())) {
        return pop_up(app, item);
    }
    if !nameless {
        return show_named(app, item);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut item = item;
        for _ in 0..NAME_WAIT_MS / 25 {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let now = {
                let state = app.state::<AppState>();
                let Ok(list) = state.notifications.lock() else { return };
                list.iter().find(|n| n.id == item.id && !n.read).cloned()
            };
            let Some(now) = now else { return }; // read or removed meanwhile
            item = now;
            if !keys_of(&item).is_empty() {
                break;
            }
        }
        show_named(&app, item);
    });
}

fn show_named(app: &AppHandle, item: NotificationItem) {
    let waits = CHATS.lock().is_ok_and(|mut chats| {
        chats.learn_name(&item);
        chats.is_on_phone(&item, now_ms()) || chats.was_read(&item)
    });
    if waits {
        wait_for_phone(app, item.id);
    } else {
        pop_up(app, item);
    }
}

/// The page knows when a message was sent; its notification may come much later.
pub fn sent(notification_id: &str, at: i64) {
    if let Ok(mut chats) = CHATS.lock() {
        let now = now_ms();
        chats.sent_at.retain(|_, sent| now - *sent < LATE_MS);
        chats.sent_at.insert(notification_id.to_string(), at);
    }
}

/// Pops the message up after all when it is still unread in a moment.
fn wait_for_phone(app: &AppHandle, id: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(WAIT).await;
        let state = app.state::<AppState>();
        let (item, list) = {
            let (Ok(mut list), Ok(mut chats)) = (state.notifications.lock(), CHATS.lock()) else {
                return;
            };
            let Some(i) = list.iter().position(|n| n.id == id && !n.read) else {
                log_notif_debug_ext("chat-wait over: read or removed");
                return;
            };
            if chats.was_read(&list[i]) {
                list.remove(i);
                (None, list.clone())
            } else {
                chats.left_phone(&list[i]); // the phone was put away: the next message pops up at once
                (Some(list[i].clone()), Vec::new())
            }
        };
        log_notif_debug_ext(&format!("chat-wait over: read ahead={}", item.is_none()));
        let Some(item) = item else {
            let _ = app.emit("notifications:updated", &list);
            return;
        };
        if !state.notif_suppressor.is_quiet() {
            pop_up(&app, item);
        }
    });
}

/// The user opened or answered this chat from the island, so they are at the computer.
pub fn used_here(item: &NotificationItem) {
    if let Ok(mut chats) = CHATS.lock() {
        chats.use_here(item, now_ms());
    }
}

pub fn same_chat(a: &NotificationItem, b: &NotificationItem) -> bool {
    let of_b = keys_of(b);
    keys_of(a).iter().any(|k| of_b.contains(k))
}

impl Chats {
    fn any_on_instagram(&self) -> bool {
        let site = key(ChromeSiteCategory::Instagram, "");
        self.on_phone_until.keys().chain(self.read_at.keys()).any(|k| k.starts_with(&site))
    }

    /// Everything the chat of this message may be called, also in the chat list.
    fn names_of(&self, item: &NotificationItem) -> Vec<String> {
        let mut names = keys_of(item);
        let listed: Vec<String> =
            names.iter().filter_map(|k| self.listed_as.get(k)).flatten().cloned().collect();
        names.extend(listed);
        names
    }

    fn remember_shown(&mut self, report: &ReadReport) {
        let mut names: Vec<String> = report_keys(report).into_iter().collect();
        names.sort(); // the same chat has to compare as the same
        for text in report.texts.iter().map(|t| start_of(t)) {
            // Words like "ok" are written by too many people to tell a chat by.
            if names.is_empty() || text.chars().count() < 6 {
                continue;
            }
            let entry = (names.clone(), text);
            if !self.shown.contains(&entry) {
                self.shown.push_back(entry);
            }
        }
        while self.shown.len() > 100 {
            self.shown.pop_front();
        }
    }

    /// Finds the chat in the chat list by its words when the list has another name for it.
    fn learn_name(&mut self, item: &NotificationItem) {
        let own = keys_of(item);
        // The thread when it is known: a name alone can be shared.
        let Some(id) = own.last() else { return };
        if self.shown.iter().any(|(names, _)| names.iter().any(|n| own.contains(n))) {
            return;
        }
        let site = key(item.site_category, "");
        let text = start_of(&item.body);
        let mut found =
            self.shown.iter().filter(|(names, t)| *t == text && names[0].starts_with(&site));
        let Some((names, _)) = found.next() else { return };
        let unclear = found.any(|(other, _)| other != names)
            || self.listed_as.iter().any(|(other, listed)| other != id && listed == names);
        if !unclear {
            let names = names.clone();
            self.listed_as.insert(id.clone(), names);
        }
    }

    fn is_on_phone(&self, item: &NotificationItem, now: i64) -> bool {
        self.names_of(item).iter().any(|k| self.on_phone_until.get(k).is_some_and(|until| now < *until))
    }

    fn use_here(&mut self, item: &NotificationItem, now: i64) {
        self.left_phone(item);
        self.used_here.extend(self.names_of(item).into_iter().map(|key| (key, now)));
    }

    fn was_read(&self, item: &NotificationItem) -> bool {
        let sent = self.sent_at.get(&item.id).map_or(item.timestamp, |at| item.timestamp.min(*at));
        self.names_of(item)
            .iter()
            .any(|k| self.read_at.get(k).is_some_and(|at| *at >= sent - READ_AHEAD_MS))
    }

    fn became_unread(&mut self, report: &ReadReport, list: &[NotificationItem], now: i64) {
        self.remember_shown(report);
        let (mut keys, hits) = self.find_chat(report, list, now);
        keys.extend(hits.iter().flat_map(|&i| keys_of(&list[i])));
        // The new message is not read, but the ones before it still are.
        for (_, at) in self.read_at.iter_mut().filter(|(k, _)| keys.contains(*k)) {
            *at -= READ_AHEAD_MS;
        }
    }

    fn left_phone(&mut self, item: &NotificationItem) {
        for key in self.names_of(item) {
            self.on_phone_until.remove(&key);
        }
    }

    /// The names of the chat a report is about, and which recent messages are from it.
    fn find_chat(
        &self,
        report: &ReadReport,
        list: &[NotificationItem],
        now: i64,
    ) -> (HashSet<String>, Vec<usize>) {
        let Some(site) = site_of(report) else {
            return Default::default();
        };
        let keys = report_keys(report);
        let of_site = || (0..list.len()).filter(|&i| list[i].site_category == site);
        let mut hits: Vec<usize> = of_site()
            .filter(|&i| report.all || self.names_of(&list[i]).iter().any(|k| keys.contains(k)))
            .collect();
        if hits.is_empty() {
            let texts: Vec<String> =
                report.texts.iter().map(|t| start_of(t)).filter(|t| !t.is_empty()).collect();
            hits = of_site()
                .filter(|&i| now - list[i].timestamp < RECENT_MS)
                .filter(|&i| texts.contains(&start_of(&list[i].body)))
                .collect();
            // The same words from two people: no telling which chat it was.
            if hits.iter().any(|&i| list[i].title != list[hits[0]].title) {
                hits.clear();
            }
        }
        (keys, hits)
    }

    /// The messages from chats that the open chat list shows as read.
    fn listed_as_read(&self, report: &ReadReport, list: &[NotificationItem], now: i64) -> Vec<String> {
        let Some(site) = site_of(report) else {
            return Vec::new();
        };
        let read: HashSet<String> = report
            .chats
            .iter()
            .flat_map(|chat| [&chat.name, &chat.thread_id])
            .filter_map(|name| chat_name(name))
            .map(|name| key(site, &name))
            .collect();
        list.iter()
            .filter(|n| now - n.timestamp >= TOO_NEW_MS)
            .filter(|n| self.names_of(n).iter().any(|k| read.contains(k)))
            .map(|n| n.id.clone())
            .collect()
    }

    /// Returns the messages that are read now, and remembers a chat read on the phone as one there.
    fn read(&mut self, report: &ReadReport, list: &[NotificationItem], now: i64) -> Vec<String> {
        self.on_phone_until.retain(|_, until| now < *until);
        self.used_here.retain(|_, at| now - *at < USED_HERE_MS);
        self.read_at.retain(|_, at| now - *at < LATE_MS);

        self.remember_shown(report);
        let (mut keys, hits) = self.find_chat(report, list, now);
        let read = hits.iter().map(|&i| list[i].id.clone()).collect();
        if report.here {
            return read;
        }
        for i in hits {
            let own = self.names_of(&list[i]);
            if own.iter().any(|k| self.used_here.contains_key(k)) {
                if !report.all {
                    return read;
                }
                continue;
            }
            keys.extend(own);
        }
        for key in keys {
            if !self.used_here.contains_key(&key) {
                self.on_phone_until.insert(key.clone(), now + ON_PHONE_MS);
                self.read_at.insert(key, now);
            }
        }
        read
    }
}

/// The names the chat list gives the chat a report is about.
fn report_keys(report: &ReadReport) -> HashSet<String> {
    match site_of(report) {
        Some(site) if !report.all => [&report.name, &report.thread_id]
            .into_iter()
            .filter_map(|name| chat_name(name))
            .map(|name| key(site, &name))
            .collect(),
        _ => HashSet::new(),
    }
}

fn site_of(report: &ReadReport) -> Option<ChromeSiteCategory> {
    match report.site.as_str() {
        "whatsapp" => Some(ChromeSiteCategory::Whatsapp),
        "instagram" => Some(ChromeSiteCategory::Instagram),
        "telegram" => Some(ChromeSiteCategory::Telegram),
        _ => None,
    }
}

fn key(site: ChromeSiteCategory, name: &str) -> String {
    format!("{site:?}|{name}")
}

/// Everything the chat of this message may be called.
fn keys_of(item: &NotificationItem) -> Vec<String> {
    let site = item.site_category;
    if site == ChromeSiteCategory::Telegram {
        // By number only: Telegram's titles can also name the account.
        return item.thread_id.iter().map(|id| key(site, id)).collect();
    }
    if !matches!(site, ChromeSiteCategory::Whatsapp | ChromeSiteCategory::Instagram) {
        return Vec::new();
    }
    // A group's message is titled "Group: Sender" or "Sender @ Group"; the sender alone is another chat.
    let title = item.title.as_str();
    let group = title.split_once(" @ ").map(|(_, g)| g).or(title.split_once(':').map(|(g, _)| g));
    [Some(title), group, item.thread_id.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(chat_name)
        .map(|n| key(site, &n))
        .collect()
}

/// None for the app's own name, which stands for no chat in particular.
fn chat_name(raw: &str) -> Option<String> {
    let name = tidy(raw);
    let name = match name.rsplit_once(" (") {
        Some((start, count)) if count.ends_with(" messages)") || count.ends_with(" message)") => start,
        _ => &name,
    };
    let generic = ["", "whatsapp", "instagram", "messages", "notifications", "new notification"];
    (!generic.contains(&name)).then(|| name.to_string())
}

/// Long messages are cut at different lengths in the chat list and in the notification.
fn start_of(text: &str) -> String {
    tidy(text).chars().take(40).collect()
}

fn tidy(raw: &str) -> String {
    let visible: String = raw
        .chars()
        .filter(|c| !matches!(c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        .collect();
    visible.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_000_000_000;

    fn message(site: &str, title: &str, body: &str) -> NotificationItem {
        serde_json::from_value(json!({
            "id": format!("{title}|{body}"), "appName": site, "title": title, "body": body,
            "timestamp": NOW, "read": false, "source": "test", "isChrome": true, "siteCategory": site,
        }))
        .unwrap()
    }

    fn report(value: serde_json::Value) -> ReadReport {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn only_the_chat_read_on_the_phone_waits() {
        let mut chats = Chats::default();
        let list = [message("whatsapp", "Asha", "hi"), message("whatsapp", "Ben", "hi")];
        let asha = report(json!({ "site": "whatsapp", "name": "\u{200E}Asha", "texts": ["hi"] }));
        assert_eq!(chats.read(&asha, &list, NOW), ["Asha|hi"]);

        let next = message("whatsapp", "Asha (2 messages)", "are you there");
        assert!(chats.is_on_phone(&next, NOW + ON_PHONE_MS - 1));
        assert!(!chats.is_on_phone(&next, NOW + ON_PHONE_MS));
        assert!(!chats.is_on_phone(&list[1], NOW));
        assert!(!chats.is_on_phone(&message("instagram", "Asha", "hi"), NOW));

        // Left unread: the phone was put away.
        chats.left_phone(&next);
        assert!(!chats.is_on_phone(&next, NOW));
        assert_eq!(chats.read(&asha, &list, NOW).len(), 1);
        assert!(chats.is_on_phone(&next, NOW));

        // Answering on the computer brings the pop-ups back, also when the tab then reports the read.
        chats.use_here(&next, NOW);
        assert!(!chats.is_on_phone(&next, NOW));
        assert_eq!(chats.read(&asha, &list, NOW + 1000).len(), 1);
        assert!(!chats.is_on_phone(&next, NOW + 1000));
    }

    #[test]
    fn a_chat_read_in_its_tab_leaves_but_is_not_on_the_phone() {
        let mut chats = Chats::default();
        let mut old = message("whatsapp", "Asha", "hi");
        old.timestamp = NOW - 5 * 3_600_000; // long ago, and still in the inbox
        let list = [old, message("whatsapp", "Ben", "hi")];
        let asha = report(json!({ "site": "whatsapp", "name": "Asha", "texts": ["hi"], "here": true }));
        assert_eq!(chats.read(&asha, &list, NOW), ["Asha|hi"]);
        assert!(!chats.is_on_phone(&list[0], NOW) && !chats.was_read(&message("whatsapp", "Asha", "x")));
    }

    #[test]
    fn what_the_chat_list_shows_as_read_leaves() {
        let from = |site: &str, title: &str, thread: &str, age: i64| {
            let mut item = message(site, title, "hi");
            item.thread_id = Some(thread.to_string());
            item.timestamp = NOW - age;
            item
        };
        let list = [
            from("telegram", "Deals", "-100", 60_000),
            from("telegram", "Deals", "-200", 60_000), // another chat with the same name
            from("telegram", "Deals", "-100", 1_000),  // the page may not know it yet
            from("whatsapp", "Asha", "", 60_000),
        ];
        let shown = report(json!({ "site": "telegram", "chats": [
            { "name": "-100", "threadId": "-100" }, { "name": "Asha", "threadId": "" }] }));
        assert_eq!(Chats::default().listed_as_read(&shown, &list, NOW), ["Deals|hi"]);
        let whatsapp = report(json!({ "site": "whatsapp", "chats": [{ "name": "Asha" }] }));
        assert_eq!(Chats::default().listed_as_read(&whatsapp, &list, NOW), ["Asha|hi"]);
    }

    #[test]
    fn a_message_read_before_it_arrives_counts_as_read() {
        let mut chats = Chats::default();
        let asha = report(json!({ "site": "whatsapp", "name": "Asha", "texts": ["hi"] }));
        chats.read(&asha, &[], NOW - 500);
        let late = message("whatsapp", "Asha", "hi");
        assert!(chats.is_on_phone(&late, NOW) && chats.was_read(&late));
        // Another one right after it that stays unread has to pop up.
        chats.became_unread(&asha, &[], NOW);
        assert!(chats.is_on_phone(&late, NOW) && !chats.was_read(&late));
        // An old read says nothing about a new message.
        chats.read(&asha, &[], NOW - READ_AHEAD_MS - 1);
        assert!(!chats.was_read(&late));
    }

    #[test]
    fn a_group_is_not_its_sender() {
        let mut chats = Chats::default();
        let asha = report(json!({ "site": "whatsapp", "name": "Asha" }));
        chats.read(&asha, &[], NOW);
        assert!(!chats.is_on_phone(&message("whatsapp", "Asha @ Family", "hi"), NOW));
        let family = report(json!({ "site": "whatsapp", "name": "Family" }));
        chats.read(&family, &[], NOW);
        assert!(chats.is_on_phone(&message("whatsapp", "Asha @ Family", "hi"), NOW));
        assert!(chats.is_on_phone(&message("whatsapp", "Family: Ben", "hi"), NOW));

        let in_family = message("whatsapp", "Asha @ Family", "hi");
        assert!(same_chat(&in_family, &message("whatsapp", "Family: Ben", "hi")));
        assert!(!same_chat(&in_family, &message("whatsapp", "Asha", "hi")));
    }

    #[test]
    fn a_chat_with_another_name_is_found_by_its_message() {
        let mut chats = Chats::default();
        let list = [message("instagram", "asha_01", "see you at 8")];
        let read = report(json!({ "site": "instagram", "name": "Asha K", "texts": ["", "See you at 8"] }));
        assert_eq!(chats.read(&read, &list, NOW).len(), 1);
        assert!(chats.is_on_phone(&message("instagram", "asha_01", "ok"), NOW));

        let two = [message("instagram", "cara", "ok"), message("instagram", "dev", "ok")];
        let unclear = report(json!({ "site": "instagram", "name": "Cara P", "texts": ["ok"] }));
        assert!(chats.read(&unclear, &two, NOW).is_empty());
        assert!(!chats.is_on_phone(&two[0], NOW));
    }

    #[test]
    fn a_nickname_in_the_chat_list_is_the_same_chat() {
        let list_shows = |text: &str| {
            report(json!({ "site": "instagram", "name": "Minnie", "texts": [text] }))
        };
        let from = |title: &str, thread: &str, body: &str| {
            let mut item = message("instagram", title, body);
            item.thread_id = Some(thread.to_string());
            item
        };
        // Read on the phone before the notification arrives.
        let mut chats = Chats::default();
        chats.became_unread(&list_shows("are you home"), &[], NOW - 900);
        chats.read(&list_shows("are you home"), &[], NOW - 500);
        let first = from("Mina", "893", "Are you home");
        chats.learn_name(&first);
        assert!(chats.is_on_phone(&first, NOW) && chats.was_read(&first));

        // From then on every message of theirs is recognised, whatever it says.
        let next = from("Mina", "893", "ok");
        assert!(chats.is_on_phone(&next, NOW));
        let list = [next];
        assert_eq!(chats.read(&list_shows("ok"), &list, NOW).len(), 1);

        // Somebody else with the same words is not taken for them.
        let other = from("Ben", "77", "are you home");
        chats.learn_name(&other);
        assert!(!chats.is_on_phone(&other, NOW));
        chats.became_unread(
            &report(json!({ "site": "instagram", "name": "Cara P", "texts": ["see you there"] })),
            &[],
            NOW,
        );
        chats.became_unread(
            &report(json!({ "site": "instagram", "name": "Dev", "texts": ["see you there"] })),
            &[],
            NOW,
        );
        chats.learn_name(&from("cara", "55", "see you there"));
        assert!(!chats.listed_as.contains_key("Instagram|55"));
    }

    #[test]
    fn late_notifications_of_read_messages_stay_quiet() {
        let mut chats = Chats::default();
        let asha = report(json!({ "site": "instagram", "name": "Asha", "texts": ["and now?"] }));
        // Chrome delivers now what was read eight and one minutes ago.
        let minute = 60_000;
        for ago in [8 * minute, minute] {
            chats.became_unread(&asha, &[], NOW - ago - 400);
            chats.read(&asha, &[], NOW - ago);
        }
        let mut late = message("instagram", "Asha", "where are you");
        assert!(!chats.was_read(&late)); // without the time it was sent nobody can tell
        chats.sent_at.insert(late.id.clone(), NOW - 8 * minute - 500);
        assert!(chats.was_read(&late));

        // A new message does not make the old ones unread, and is not read itself.
        chats.became_unread(&asha, &[], NOW - 300);
        assert!(chats.was_read(&late));
        late.id = "new".into();
        chats.sent_at.insert("new".into(), NOW - 500);
        assert!(!chats.was_read(&late));
    }

    #[test]
    fn all_read_covers_recent_chats_but_never_the_whole_app() {
        let mut chats = Chats::default();
        let list = [message("instagram", "Instagram", "x"), message("instagram", "cara", "ok")];
        let all = report(json!({ "site": "instagram", "all": true }));
        assert_eq!(chats.read(&all, &list, NOW).len(), 2);
        assert!(chats.is_on_phone(&list[1], NOW));
        assert!(!chats.is_on_phone(&message("instagram", "Instagram", "y"), NOW));
        assert!(!chats.is_on_phone(&message("instagram", "dev", "y"), NOW));
    }
}
