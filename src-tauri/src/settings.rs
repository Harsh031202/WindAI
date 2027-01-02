use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::paths::{atomic_write_json, user_home_dir, windai_appdata_dir};
use crate::startup;

#[cfg(windows)]
use windows::core::{HSTRING, PCWSTR};
#[cfg(windows)]
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_SZ,
};

#[cfg(windows)]
const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const APPROVED_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
#[cfg(windows)]
const RUN_VALUE_NAME: &str = "WindAI";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct City {
    pub name: String,
    /// State or province; empty where there is none.
    pub region: String,
    pub country: String,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub user_name: String, // empty until the first-launch welcome is finished
    pub launch_at_startup: bool,
    pub startup_greeting_enabled: bool,
    pub smart_recency_expand: bool,
    // Replaces the inert "animationQuality" placeholder; its old values are mapped in normalize_settings.
    #[serde(alias = "animationQuality")]
    pub quality_preset: String, // "lite" | "balanced" | "extreme" | "custom"
    pub clock_format: String,      // "24h" | "12h"
    pub show_clock_seconds: bool,
    pub hover_peek_enabled: bool,
    pub glimpse_duration_preset: String, // "snappy" | "default" | "relaxed"
    pub windai_only_notifications: bool,
    pub quiet_in_fullscreen: bool,
    pub quiet_phone_chats: bool,
    pub inline_replies_enabled: bool,
    pub interactive_extra_hold: bool,
    pub collapse_on_outside_click: bool,
    pub native_progress_alerts: bool,
    pub detect_desktop_players_fallback: bool,
    pub ignore_feed_autoplay: bool,
    pub breathe_with_youtube: bool,
    pub music_effect: String, // "thump" | "waves" | "both"
    pub show_lyrics: bool,
    pub custom_graphics: Graphics,
    pub save_on_battery: bool,
    pub idle_hide: String, // seconds: "3" | "10" | "30" | "never"
    pub stay_for_music: bool,
    pub island_size: u32, // percent, 80 to 130
    pub island_shape: String, // "height" | "length"
    pub big_tile: String,         // "weather" | "calendar" | "timer" | "stats"
    pub temperature_unit: String, // "celsius" | "fahrenheit"
    pub weather_city: Option<City>,
    pub voice_enabled: bool,
}

/// The "custom" preset, one field per control. Starts out identical to "extreme".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Graphics {
    pub motion: String,     // "calm" | "springy" | "liquid"
    pub frame_rate: String, // "full" | "half" | "third"
    pub glass: bool,
    pub glass_tint: String, // "clear" | "normal" | "dark"
    pub glass_fps: String,  // "15" | "30" | "60"
    pub media_art: String,  // "card" | "background"
    pub thump: bool,
    pub thump_strength: String, // "soft" | "normal" | "strong"
    pub thump_cover: bool,
    pub thump_light: bool,
}

impl Default for Graphics {
    fn default() -> Self {
        Self {
            motion: "liquid".to_string(),
            frame_rate: "full".to_string(),
            glass: true,
            glass_tint: "normal".to_string(),
            glass_fps: "30".to_string(),
            media_art: "card".to_string(),
            thump: true,
            thump_strength: "normal".to_string(),
            thump_cover: true,
            thump_light: true,
        }
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            user_name: String::new(),
            launch_at_startup: read_startup_registry_enabled(),
            startup_greeting_enabled: true,
            smart_recency_expand: true,
            quality_preset: "balanced".to_string(),
            clock_format: "24h".to_string(),
            show_clock_seconds: true,
            hover_peek_enabled: true,
            glimpse_duration_preset: "default".to_string(),
            windai_only_notifications: true,
            quiet_in_fullscreen: false,
            quiet_phone_chats: false,
            inline_replies_enabled: true,
            interactive_extra_hold: true,
            collapse_on_outside_click: true,
            native_progress_alerts: true,
            detect_desktop_players_fallback: true,
            ignore_feed_autoplay: true,
            breathe_with_youtube: false,
            music_effect: "thump".to_string(),
            show_lyrics: true,
            custom_graphics: Graphics::default(),
            save_on_battery: false,
            idle_hide: "3".to_string(),
            stay_for_music: false,
            island_size: 100,
            island_shape: "height".to_string(),
            big_tile: "weather".to_string(),
            temperature_unit: "celsius".to_string(),
            weather_city: None,
            voice_enabled: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationsStatus {
    pub app_version: String,
    pub data_dir: String,
    pub chrome_bridge_connected: bool,
    pub chrome_media_count: usize,
    pub chrome_extension_path: String,
    pub antigravity_configured: bool,
    pub claude_configured: bool,
    pub mcp_server_path: String,
}

pub struct SettingsStore {
    inner: Mutex<AppSettings>,
}

impl SettingsStore {
    pub fn new(windai_only_initial: bool) -> Arc<Self> {
        let mut settings = load_settings_from_disk();
        settings.windai_only_notifications = windai_only_initial;
        settings.launch_at_startup = read_startup_registry_enabled();
        normalize_settings(&mut settings);
        persist_settings_to_disk(&settings);
        Arc::new(Self {
            inner: Mutex::new(settings),
        })
    }

    pub fn get(&self) -> AppSettings {
        self.inner.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn update(&self, mut next: AppSettings) -> AppSettings {
        normalize_settings(&mut next);
        let prev_startup = self.inner.lock().map(|g| g.launch_at_startup).unwrap_or(false);
        if prev_startup != next.launch_at_startup {
            apply_startup_registry(next.launch_at_startup);
            startup::sync();
        }
        persist_settings_to_disk(&next);
        if let Ok(mut g) = self.inner.lock() {
            *g = next.clone();
        }
        next
    }
}

fn normalize_settings(s: &mut AppSettings) {
    s.user_name = s.user_name.trim().chars().take(24).collect();
    s.quality_preset = match s.quality_preset.as_str() {
        "lite" | "low" => "lite",
        "extreme" | "ultimate" => "extreme",
        "custom" => "custom",
        _ => "balanced",
    }
    .to_string();
    if !matches!(s.clock_format.as_str(), "24h" | "12h") {
        s.clock_format = "24h".to_string();
    }
    if !matches!(
        s.glimpse_duration_preset.as_str(),
        "snappy" | "default" | "relaxed"
    ) {
        s.glimpse_duration_preset = "default".to_string();
    }
    s.island_size = s.island_size.clamp(80, 130);
    let g = &mut s.custom_graphics;
    for (value, allowed) in [
        (&mut g.motion, ["liquid", "springy", "calm"].as_slice()),
        (&mut g.frame_rate, &["full", "half", "third"]),
        (&mut g.glass_tint, &["normal", "clear", "dark"]),
        (&mut g.glass_fps, &["30", "15", "60"]),
        (&mut g.media_art, &["card", "background"]),
        (&mut g.thump_strength, &["normal", "soft", "strong"]),
        (&mut s.music_effect, &["thump", "waves", "both"]),
        (&mut s.idle_hide, &["3", "10", "30", "never"]),
        (&mut s.island_shape, &["height", "length"]),
        (&mut s.big_tile, &["weather", "calendar", "timer", "stats"]),
        (&mut s.temperature_unit, &["celsius", "fahrenheit"]),
    ] {
        if !allowed.contains(&value.as_str()) {
            *value = allowed[0].to_string();
        }
    }
}

fn state_file_path() -> PathBuf {
    windai_appdata_dir().join("state.json")
}

fn read_state_object() -> Map<String, Value> {
    fs::read_to_string(state_file_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn load_settings_from_disk() -> AppSettings {
    let obj = read_state_object();
    if let Some(settings_val) = obj.get("settings") {
        if let Ok(parsed) = serde_json::from_value::<AppSettings>(settings_val.clone()) {
            return parsed;
        }
    }
    let mut defaults = AppSettings::default();
    if let Some(flag) = obj.get("windaiOnlyNotifications").and_then(|v| v.as_bool()) {
        defaults.windai_only_notifications = flag;
    }
    defaults
}

fn persist_settings_to_disk(settings: &AppSettings) {
    let path = state_file_path();
    let mut obj = read_state_object();
    if let Ok(val) = serde_json::to_value(settings) {
        obj.insert("settings".to_string(), val);
    }
    obj.insert(
        "windaiOnlyNotifications".to_string(),
        json!(settings.windai_only_notifications),
    );
    if let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(obj)) {
        let _ = atomic_write_json(&path, &serialized);
    }
}

#[cfg(windows)]
fn read_startup_value(subkey: &str) -> Option<Vec<u8>> {
    let subkey = HSTRING::from(subkey);
    let val_name = HSTRING::from(RUN_VALUE_NAME);
    let mut hkey = HKEY::default();
    unsafe {
        RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(subkey.as_ptr()), Some(0), KEY_READ, &mut hkey)
            .ok()
            .ok()?;
        let mut data = vec![0u8; 4096];
        let mut len = data.len() as u32;
        let res = RegQueryValueExW(
            hkey,
            PCWSTR(val_name.as_ptr()),
            None,
            None,
            Some(data.as_mut_ptr()),
            Some(&mut len),
        );
        let _ = RegCloseKey(hkey);
        res.ok().ok()?;
        data.truncate(len as usize);
        Some(data)
    }
}

#[cfg(windows)]
fn read_startup_registry_enabled() -> bool {
    read_startup_value(RUN_SUBKEY).is_some_and(|v| v.len() > 2)
}

/// Also switched on in Task Manager's list, which notes an odd number for "off".
pub fn starts_with_windows() -> bool {
    read_startup_registry_enabled()
        && !read_startup_value(APPROVED_SUBKEY).is_some_and(|v| v.first().is_some_and(|b| b % 2 == 1))
}

/// Brings an entry written by an older version up to date. Returns whether WindAI starts with Windows,
/// None if that is about a copy in another folder.
pub fn refresh_startup_entry() -> Option<bool> {
    let Some(value) = read_startup_value(RUN_SUBKEY).filter(|v| v.len() > 2) else {
        return Some(false);
    };
    let units: Vec<u16> = value.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let entry = String::from_utf16_lossy(&units);
    let exe = startup::exe_path()?;
    if !entry.to_lowercase().contains(&exe.to_lowercase()) {
        return None;
    }
    if !entry.contains(startup::BY_WINDOWS) {
        apply_startup_registry(true);
    }
    Some(true)
}

#[cfg(not(windows))]
fn read_startup_registry_enabled() -> bool {
    false
}

#[cfg(windows)]
fn apply_startup_registry(enabled: bool) {
    let subkey = HSTRING::from(RUN_SUBKEY);
    let val_name = HSTRING::from(RUN_VALUE_NAME);
    let mut hkey = HKEY::default();
    let open_res = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            Some(0),
            KEY_SET_VALUE,
            &mut hkey,
        )
    };
    if open_res.is_err() {
        return;
    }
    if enabled {
        if let Some(exe) = startup::exe_path() {
            let quoted = format!("\"{exe}\" {}", startup::BY_WINDOWS);
            let utf16: Vec<u16> = quoted.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes: &[u8] = unsafe {
                std::slice::from_raw_parts(utf16.as_ptr() as *const u8, utf16.len() * 2)
            };
            unsafe {
                let _ = RegSetValueExW(hkey, PCWSTR(val_name.as_ptr()), Some(0), REG_SZ, Some(bytes));
            }
        }
    } else {
        unsafe {
            let _ = RegDeleteValueW(hkey, PCWSTR(val_name.as_ptr()));
        }
    }
    unsafe {
        let _ = RegCloseKey(hkey);
    }
}

#[cfg(not(windows))]
fn apply_startup_registry(_enabled: bool) {}

pub fn resolve_chrome_extension_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let installed = dir.join("chrome-island-bridge");
            if installed.is_dir() {
                return installed;
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let dev = cwd.join("chrome-island-bridge");
        if dev.is_dir() {
            return dev;
        }
        let parent = cwd.join("..").join("chrome-island-bridge");
        if parent.is_dir() {
            return parent;
        }
    }
    windai_appdata_dir()
}

pub fn resolve_mcp_script_path() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let installed = dir.join("resources").join("island-mcp.mjs");
            if installed.is_file() {
                return installed;
            }
            let flat = dir.join("island-mcp.mjs");
            if flat.is_file() {
                return flat;
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let dev = cwd.join("resources").join("island-mcp.mjs");
        if dev.is_file() {
            return dev;
        }
        let parent = cwd.join("..").join("resources").join("island-mcp.mjs");
        if parent.is_file() {
            return parent;
        }
    }
    windai_appdata_dir().join("island-mcp.mjs")
}

pub fn is_antigravity_mcp_configured() -> bool {
    let cfg_path = user_home_dir()
        .join(".gemini")
        .join("antigravity")
        .join("mcp_config.json");
    let Ok(raw) = fs::read_to_string(cfg_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    val.get("mcpServers")
        .and_then(|s| s.as_object())
        .is_some_and(|servers| servers.contains_key("windai") || servers.contains_key("dynamic-island"))
}

pub fn sync_antigravity_mcp_config() -> bool {
    let mcp_path = resolve_mcp_script_path();
    let cfg_dir = user_home_dir().join(".gemini").join("antigravity");
    let cfg_path = cfg_dir.join("mcp_config.json");
    let mut root: Map<String, Value> = fs::read_to_string(&cfg_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    let mut servers = root
        .get("mcpServers")
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    servers.insert(
        "windai".to_string(),
        json!({
            "command": "node",
            "args": [mcp_path.to_string_lossy().to_string()]
        }),
    );
    root.insert("mcpServers".to_string(), Value::Object(servers));

    let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(root)) else {
        return false;
    };
    atomic_write_json(&cfg_path, &serialized).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_preset_migrates_without_losing_other_keys() {
        for (raw, want) in [
            (r#"{"animationQuality":"low","clockFormat":"12h"}"#, "lite"),
            (r#"{"animationQuality":"normal","clockFormat":"12h"}"#, "balanced"),
            (r#"{"animationQuality":"ultimate","clockFormat":"12h"}"#, "extreme"),
            (r#"{"qualityPreset":"extreme","clockFormat":"12h"}"#, "extreme"),
            (r#"{"qualityPreset":"bogus","clockFormat":"12h"}"#, "balanced"),
            (r#"{"clockFormat":"12h"}"#, "balanced"),
        ] {
            let mut s: AppSettings = serde_json::from_str(raw).unwrap();
            normalize_settings(&mut s);
            assert_eq!((s.quality_preset.as_str(), s.clock_format.as_str()), (want, "12h"), "{raw}");
        }
    }

    #[test]
    fn user_name_starts_empty_and_is_trimmed_and_capped() {
        for (raw, want) in [
            (r#"{"clockFormat":"12h"}"#, String::new()),
            (r#"{"userName":"  Sam "}"#, "Sam".to_string()),
            (r#"{"userName":"ééééééééééééééééééééééééééé"}"#, "é".repeat(24)),
        ] {
            let mut s: AppSettings = serde_json::from_str(raw).unwrap();
            normalize_settings(&mut s);
            assert_eq!(s.user_name, want, "{raw}");
        }
    }

    #[test]
    fn music_effect_keeps_known_values_and_defaults_to_thump() {
        for (raw, want) in [
            ("{}", "thump"),
            (r#"{"musicEffect":"waves"}"#, "waves"),
            (r#"{"musicEffect":"both"}"#, "both"),
            (r#"{"musicEffect":"lasers"}"#, "thump"),
        ] {
            let mut s: AppSettings = serde_json::from_str(raw).unwrap();
            normalize_settings(&mut s);
            assert_eq!(s.music_effect, want, "{raw}");
        }
    }

    #[test]
    fn island_size_and_shape_default_to_the_old_look_and_stay_in_range() {
        for (raw, size, shape) in [
            ("{}", 100, "height"),
            (r#"{"islandSize":110,"islandShape":"length"}"#, 110, "length"),
            (r#"{"islandSize":20,"islandShape":"round"}"#, 80, "height"),
            (r#"{"islandSize":500}"#, 130, "height"),
        ] {
            let mut s: AppSettings = serde_json::from_str(raw).unwrap();
            normalize_settings(&mut s);
            assert_eq!((s.island_size, s.island_shape.as_str()), (size, shape), "{raw}");
        }
    }

    #[test]
    fn custom_graphics_survive_saving_and_bad_values_fall_back() {
        let raw = r#"{"qualityPreset":"custom","idleHide":"never","customGraphics":{"glass":false,"glassFps":"60","motion":"warp"}}"#;
        let mut s: AppSettings = serde_json::from_str(raw).unwrap();
        normalize_settings(&mut s);
        let want = Graphics { glass: false, glass_fps: "60".into(), ..Graphics::default() };
        assert_eq!((s.quality_preset.as_str(), s.idle_hide.as_str()), ("custom", "never"));
        assert_eq!(s.custom_graphics, want);
        let saved = serde_json::to_string(&s).unwrap();
        assert!(saved.contains(r#""thumpStrength":"normal""#));
        assert_eq!(serde_json::from_str::<AppSettings>(&saved).unwrap(), s);
    }
}
