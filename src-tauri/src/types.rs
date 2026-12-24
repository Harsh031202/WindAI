use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub title: String,
    pub completed: bool,
    pub created_at: i64,
    pub completed_at: Option<i64>,
    pub remind_at: Option<i64>,
    pub reminded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddTodoInput {
    pub title: String,
    pub remind_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTodoInput {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    /// Distinguishes omitted field from explicit `null` (clearing reminder).
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub remind_at: Option<Option<i64>>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChromeSiteCategory {
    Youtube,
    Gmail,
    Github,
    Whatsapp,
    Telegram,
    Instagram,
    Snapchat,
    Discord,
    X,
    Calendar,
    Chrome,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NotificationActionKind {
    ChromeWeb,
    DesktopApp,
    UwpApp,
    Url,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NotificationActionTarget {
    pub kind: Option<NotificationActionKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aumid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exe_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReplyPlatform {
    Whatsapp,
    Instagram,
    Telegram,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationReplyMeta {
    pub platform: ReplyPlatform,
    pub sender_name: String,
    pub origin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationReplyResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationItem {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wpn_id: Option<u64>,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: i64,
    pub read: bool,
    pub source: String,
    pub is_chrome: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_domain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_icon_url: Option<String>,
    pub site_category: ChromeSiteCategory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_icon_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_icon_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_snippet: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub click_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_index: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_reply: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_meta: Option<NotificationReplyMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_target: Option<NotificationActionTarget>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeProgressState {
    InProgress,
    Paused,
    Complete,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeProgressItem {
    pub id: String,
    pub hwnd: i64,
    pub app_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_icon_data_url: Option<String>,
    pub title: String,
    pub subtitle: String,
    pub percent: f64,
    pub state: NativeProgressState,
    pub started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadState {
    InProgress,
    Complete,
    Interrupted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeDownloadItem {
    pub id: i64,
    pub filename: String,
    pub full_path: String,
    pub url: String,
    pub state: DownloadState,
    pub paused: bool,
    pub bytes_received: f64,
    pub total_bytes: f64,
    pub progress: f64,
    pub speed_bps: f64,
    pub eta_sec: Option<i64>,
    pub started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_icon_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeDownloadsState {
    pub items: Vec<ChromeDownloadItem>,
    pub bridge_connected: bool,
    pub chrome_media_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadCommandAction {
    Pause,
    Resume,
    Cancel,
    Open,
    ShowInFolder,
    Dismiss,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadCommand {
    pub action: DownloadCommandAction,
    pub download_id: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaPlaybackStatus {
    Playing,
    Paused,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaSourceType {
    Youtube,
    Ytmusic,
    Spotify,
    Twitch,
    Vlc,
    Edge,
    Web,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSessionItem {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_type: Option<MediaSourceType>,
    pub source_label: String,
    pub title: String,
    pub artist: String,
    pub status: MediaPlaybackStatus,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub last_updated_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_icon_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_next: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_prev: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_seek: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_timeline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_live: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_at_live_edge: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_edge_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_short_form: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_like: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_liked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_muted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlimpseEvent {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    pub accent_color: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    pub target_tab: String,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notification_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_progress_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_category: Option<ChromeSiteCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build_step_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_icon_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_icon_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email_snippet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_reply: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_meta: Option<NotificationReplyMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MediaCommand {
    PauseOthers {
        action: String,
        #[serde(rename = "keepSessionId")]
        keep_session_id: String,
    },
    Session {
        #[serde(rename = "sessionId")]
        session_id: String,
        action: String,
        #[serde(rename = "seekSec", default)]
        seek_sec: Option<f64>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskItemStatus {
    Pending,
    InProgress,
    Done,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildTaskItem {
    pub id: String,
    pub label: String,
    pub status: TaskItemStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BuildSessionState {
    Running,
    Done,
    Error,
    Idle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BuildSessionSource {
    Mcp,
    Http,
    TaskMd,
    Simulator,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildSession {
    pub active: bool,
    pub session_title: String,
    pub tasks: Vec<BuildTaskItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_activity: Option<String>,
    pub state: BuildSessionState,
    pub started_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub source: BuildSessionSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub antigravity_icon_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AlertPayload {
    #[serde(rename_all = "camelCase")]
    Reminder {
        id: String,
        todo_id: String,
        title: String,
        subtitle: String,
        timestamp: i64,
    },
    #[serde(rename_all = "camelCase")]
    Notification {
        id: String,
        notification_id: String,
        app_name: String,
        title: String,
        body: String,
        timestamp: i64,
        is_chrome: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        site_domain: Option<String>,
        site_category: ChromeSiteCategory,
        #[serde(skip_serializing_if = "Option::is_none")]
        thumbnail_base64: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        image_data_url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        avatar_data_url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        app_icon_data_url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sender_icon_data_url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        email_subject: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        email_snippet: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        can_reply: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reply_meta: Option<NotificationReplyMeta>,
    },
    #[serde(rename_all = "camelCase")]
    Download {
        id: String,
        download_id: i64,
        filename: String,
        full_path: String,
        total_bytes: f64,
        state: DownloadState,
        timestamp: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        app_icon_data_url: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Build {
        id: String,
        title: String,
        session_title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        state: BuildSessionState,
        timestamp: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        antigravity_icon_data_url: Option<String>,
    },
    #[serde(rename = "native_progress", rename_all = "camelCase")]
    NativeProgress {
        id: String,
        progress_id: String,
        hwnd: i64,
        app_name: String,
        title: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        subtitle: Option<String>,
        timestamp: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        app_icon_data_url: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialIslandState {
    pub todos: Vec<TodoItem>,
    pub notifications: Vec<NotificationItem>,
    pub downloads: ChromeDownloadsState,
    pub native_progress: Vec<NativeProgressItem>,
    pub media_sessions: Vec<MediaSessionItem>,
    pub build: Option<BuildSession>,
    pub visible: bool,
    pub chrome_icon_data_url: Option<String>,
    pub antigravity_icon_data_url: Option<String>,
}
