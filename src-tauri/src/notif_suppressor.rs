use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use crate::paths::{atomic_write_json, windai_appdata_dir};

const DEFAULT_WINDAI_ONLY: bool = true;
const DND_OFF: u32 = 0;

#[cfg(all(windows, not(test)))]
const NOTIF_SETTINGS_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings";
/// Tests must not touch the real notification settings.
#[cfg(all(windows, test))]
const NOTIF_SETTINGS_SUBKEY: &str = r"Software\WindAI-Test\Notifications";

#[cfg(windows)]
use windows::core::{HSTRING, PCWSTR};
#[cfg(windows)]
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW,
    RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_ENUMERATE_SUB_KEYS, KEY_READ, KEY_SET_VALUE,
    REG_DWORD, REG_VALUE_TYPE,
};

#[cfg(windows)]
#[repr(C)]
#[derive(Clone, Copy)]
struct WnfStateName {
    data: [u32; 2],
}

// WNF_SHEL_QUIET_HOURS_ACTIVE_PROFILE_CHANGED (0x0D83063EA3BF1C75, little-endian u32 pair)
#[cfg(windows)]
const WNF_SHEL_QUIET_HOURS_ACTIVE_PROFILE_CHANGED: WnfStateName = WnfStateName {
    data: [0xA3BF1C75, 0x0D83063E],
};

#[cfg(windows)]
#[link(name = "ntdll")]
extern "system" {
    fn NtUpdateWnfStateData(
        state_name: *const WnfStateName,
        buffer: *const u8,
        length: u32,
        type_id: *const u8,
        explicit_scope: *const u8,
        matching_change_stamp: u32,
        check_stamp: u32,
    ) -> i32;
}

#[derive(Debug, Clone)]
struct PersistedNotifState {
    windai_only: bool,
    dnd_owned: bool,
    dnd_previous_state: Option<u32>,
    show_banner_owned: bool,
    saved_show_banner: Map<String, Value>,
    saved_chrome_flags: Map<String, Value>,
}

pub struct NotifSuppressor {
    /// "Only in WindAI", the user's own choice.
    enabled: AtomicBool,
    /// The focus timer runs, the Quiet button is on or something is in fullscreen. Never saved, so after a crash the next start puts everything back.
    quiet: AtomicBool,
    /// Banners are off for one of these two reasons.
    hiding: Arc<AtomicBool>,
    suppressed_aumids: Mutex<HashSet<String>>,
    lock: Mutex<()>,
}

impl NotifSuppressor {
    pub fn new() -> Arc<Self> {
        let persisted = read_persisted_state();
        Arc::new(Self {
            enabled: AtomicBool::new(persisted.windai_only),
            quiet: AtomicBool::new(false),
            hiding: Arc::new(AtomicBool::new(persisted.windai_only)),
            suppressed_aumids: Mutex::new(HashSet::new()),
            lock: Mutex::new(()),
        })
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn is_quiet(&self) -> bool {
        self.quiet.load(Ordering::Relaxed)
    }

    pub fn hiding_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.hiding)
    }

    fn is_hiding(&self) -> bool {
        self.hiding.load(Ordering::Relaxed)
    }

    pub fn apply_on_startup(&self) {
        let Ok(_guard) = self.lock.lock() else {
            return;
        };
        let persisted = read_persisted_state();
        self.enabled.store(persisted.windai_only, Ordering::SeqCst);
        self.hiding.store(persisted.windai_only, Ordering::SeqCst);

        if persisted.windai_only {
            self.engage_show_banner_locked(&persisted);
            // Rely strictly on per-app ShowBanner = 0 instead of forcing Windows Focus Assist/DND
            // so Chrome Service Worker pushes (e.g. Instagram Web) always write into wpndatabase.db-wal.
            if persisted.dnd_owned {
                self.restore_dnd_locked(&persisted);
            }
        } else {
            if persisted.show_banner_owned
                || !persisted.saved_show_banner.is_empty()
                || !persisted.saved_chrome_flags.is_empty()
            {
                self.restore_show_banner_locked(&persisted);
            }
            if persisted.dnd_owned {
                self.restore_dnd_locked(&persisted);
            }
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> bool {
        let Ok(_guard) = self.lock.lock() else {
            return self.is_enabled();
        };
        self.enabled.store(enabled, Ordering::SeqCst);
        write_state_patch(|obj| {
            obj.insert("windaiOnlyNotifications".to_string(), json!(enabled));
        });
        self.apply_locked();
        enabled
    }

    /// Hides every banner while it has to be quiet, whatever the user's own choice is.
    pub fn set_quiet(&self, quiet: bool) {
        let Ok(_guard) = self.lock.lock() else {
            return;
        };
        self.quiet.store(quiet, Ordering::SeqCst);
        self.apply_locked();
    }

    fn apply_locked(&self) {
        let hide = self.is_enabled() || self.is_quiet();
        self.hiding.store(hide, Ordering::SeqCst);
        let persisted = read_persisted_state();
        if hide {
            self.engage_show_banner_locked(&persisted);
            if persisted.dnd_owned {
                self.restore_dnd_locked(&persisted);
            }
        } else {
            self.restore_show_banner_locked(&persisted);
            if persisted.dnd_owned {
                self.restore_dnd_locked(&persisted);
            }
        }
    }

    /// Suppresses banners in real time for any brand-new AUMID discovered in wpndatabase.db
    /// while banners are hidden, snapshotting its original state first.
    pub fn ensure_aumid_banner_suppressed(&self, raw_aumid: &str) {
        if !self.is_hiding() {
            return;
        }
        let aumid = raw_aumid.trim();
        if aumid.is_empty() || aumid.len() > 260 {
            return;
        }
        {
            if let Ok(cache) = self.suppressed_aumids.lock() {
                if cache.contains(aumid) {
                    return;
                }
            }
        }
        let Ok(_guard) = self.lock.lock() else {
            return;
        };
        if !self.is_hiding() {
            return;
        }
        #[cfg(windows)]
        {
            let mut persisted = read_persisted_state();
            if !persisted.saved_show_banner.contains_key(aumid) {
                let prev = read_app_show_banner(aumid);
                persisted
                    .saved_show_banner
                    .insert(aumid.to_string(), match prev {
                        Some(v) => json!(v),
                        None => Value::Null,
                    });
                let snapshot = persisted.saved_show_banner.clone();
                write_state_patch(|obj| {
                    obj.insert("showBannerOwnedByWindai".to_string(), json!(true));
                    obj.insert("savedShowBannerStates".to_string(), Value::Object(snapshot));
                });
            }
            if write_app_show_banner(aumid, 0) {
                if let Ok(mut cache) = self.suppressed_aumids.lock() {
                    cache.insert(aumid.to_string());
                }
            }
            if aumid.to_ascii_lowercase().contains("chrome") {
                ensure_chrome_flags_enabled_and_snapshot(aumid, &mut persisted.saved_chrome_flags);
            }
        }
    }

    pub fn restore_if_owned(&self) {
        let Ok(_guard) = self.lock.lock() else {
            return;
        };
        let persisted = read_persisted_state();
        if persisted.show_banner_owned
            || !persisted.saved_show_banner.is_empty()
            || !persisted.saved_chrome_flags.is_empty()
        {
            self.restore_show_banner_locked(&persisted);
        }
        if persisted.dnd_owned {
            self.restore_dnd_locked(&persisted);
        }
    }

    fn engage_show_banner_locked(&self, persisted: &PersistedNotifState) {
        #[cfg(windows)]
        {
            let mut subkeys = enumerate_notification_setting_subkeys();
            if !subkeys.iter().any(|k| k.eq_ignore_ascii_case("Chrome")) {
                subkeys.push("Chrome".to_string());
            }

            // Preserve original snapshot if recovering from a crash; add any newly seen subkeys.
            let mut snapshot = if persisted.show_banner_owned {
                persisted.saved_show_banner.clone()
            } else {
                Map::new()
            };
            let mut chrome_flags = if persisted.show_banner_owned {
                persisted.saved_chrome_flags.clone()
            } else {
                Map::new()
            };

            for key in &subkeys {
                if !snapshot.contains_key(key) {
                    let prev = read_app_show_banner(key);
                    snapshot.insert(
                        key.clone(),
                        match prev {
                            Some(v) => json!(v),
                            None => Value::Null,
                        },
                    );
                }
                if key.to_ascii_lowercase().contains("chrome") {
                    for flag in ["Enabled", "ShowInActionCenter"] {
                        let map_key = format!("{key}|{flag}");
                        if !chrome_flags.contains_key(&map_key) {
                            let prev = read_app_dword(key, flag);
                            chrome_flags.insert(
                                map_key,
                                match prev {
                                    Some(v) => json!(v),
                                    None => Value::Null,
                                },
                            );
                        }
                    }
                }
            }

            // Persist original values BEFORE mutating registry so crashes remain recoverable.
            let snapshot_copy = snapshot.clone();
            let chrome_flags_copy = chrome_flags.clone();
            write_state_patch(|obj| {
                obj.insert("showBannerOwnedByWindai".to_string(), json!(true));
                obj.insert(
                    "savedShowBannerStates".to_string(),
                    Value::Object(snapshot_copy),
                );
                obj.insert(
                    "savedChromeNotifFlags".to_string(),
                    Value::Object(chrome_flags_copy),
                );
            });

            if let Ok(mut cache) = self.suppressed_aumids.lock() {
                cache.clear();
                for key in &subkeys {
                    if write_app_show_banner(key, 0) {
                        cache.insert(key.clone());
                    }
                    if key.to_ascii_lowercase().contains("chrome") {
                        let _ = write_app_dword(key, "Enabled", 1);
                        let _ = write_app_dword(key, "ShowInActionCenter", 1);
                    }
                }
            } else {
                for key in &subkeys {
                    let _ = write_app_show_banner(key, 0);
                    if key.to_ascii_lowercase().contains("chrome") {
                        let _ = write_app_dword(key, "Enabled", 1);
                        let _ = write_app_dword(key, "ShowInActionCenter", 1);
                    }
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = persisted;
        }
    }

    fn restore_show_banner_locked(&self, persisted: &PersistedNotifState) {
        #[cfg(windows)]
        {
            for (subkey, prev_val) in &persisted.saved_show_banner {
                match prev_val {
                    Value::Number(n) => {
                        if let Some(dw) = n.as_u64() {
                            let _ = write_app_show_banner(subkey, dw as u32);
                        }
                    }
                    Value::Null => {
                        delete_app_show_banner(subkey);
                    }
                    _ => {}
                }
            }
            for (map_key, prev_val) in &persisted.saved_chrome_flags {
                if let Some((subkey, flag)) = map_key.rsplit_once('|') {
                    match prev_val {
                        Value::Number(n) => {
                            if let Some(dw) = n.as_u64() {
                                let _ = write_app_dword(subkey, flag, dw as u32);
                            }
                        }
                        Value::Null => {
                            delete_app_value(subkey, flag);
                        }
                        _ => {}
                    }
                }
            }
            if let Ok(mut cache) = self.suppressed_aumids.lock() {
                cache.clear();
            }
            write_state_patch(|obj| {
                obj.insert("showBannerOwnedByWindai".to_string(), json!(false));
                obj.remove("savedShowBannerStates");
                obj.remove("savedChromeNotifFlags");
            });
        }
        #[cfg(not(windows))]
        {
            let _ = persisted;
        }
    }

    fn restore_dnd_locked(&self, persisted: &PersistedNotifState) {
        #[cfg(windows)]
        {
            let target = persisted.dnd_previous_state.unwrap_or(DND_OFF);
            let _ = set_quiet_hours_profile(target);
            write_state_patch(|obj| {
                obj.insert("dndOwnedByWindai".to_string(), json!(false));
                obj.remove("dndPreviousState");
            });
        }
        #[cfg(not(windows))]
        {
            let _ = persisted;
        }
    }
}

#[cfg(windows)]
fn enumerate_notification_setting_subkeys() -> Vec<String> {
    let mut keys = Vec::new();
    let path = HSTRING::from(NOTIF_SETTINGS_SUBKEY);
    let mut root = HKEY::default();
    let open_ok = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(path.as_ptr()),
            Some(0),
            KEY_READ | KEY_ENUMERATE_SUB_KEYS,
            &mut root,
        )
    };
    if open_ok.is_err() {
        return keys;
    }

    let mut idx: u32 = 0;
    loop {
        let mut buf = [0u16; 512];
        let mut len: u32 = buf.len() as u32;
        let res = unsafe {
            RegEnumKeyExW(
                root,
                idx,
                Some(windows::core::PWSTR(buf.as_mut_ptr())),
                &mut len,
                None,
                None,
                None,
                None,
            )
        };
        if res.is_err() {
            break;
        }
        let name = String::from_utf16_lossy(&buf[..len as usize]);
        if !name.trim().is_empty() {
            keys.push(name);
        }
        idx += 1;
    }
    unsafe {
        let _ = RegCloseKey(root);
    }
    keys
}

#[cfg(windows)]
fn read_app_dword(subkey: &str, value_name: &str) -> Option<u32> {
    let full_path = HSTRING::from(format!(r"{NOTIF_SETTINGS_SUBKEY}\{subkey}"));
    let val_name = HSTRING::from(value_name);
    let mut hkey = HKEY::default();
    let open_res = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(full_path.as_ptr()),
            Some(0),
            KEY_READ,
            &mut hkey,
        )
    };
    if open_res.is_err() {
        return None;
    }
    let mut val_type = REG_VALUE_TYPE(0);
    let mut data: u32 = 0;
    let mut data_len: u32 = std::mem::size_of::<u32>() as u32;
    let query_res = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(val_name.as_ptr()),
            None,
            Some(&mut val_type),
            Some(&mut data as *mut u32 as *mut u8),
            Some(&mut data_len),
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if query_res.is_ok() && val_type == REG_DWORD && data_len == 4 {
        Some(data)
    } else {
        None
    }
}

#[cfg(windows)]
fn write_app_dword(subkey: &str, value_name: &str, value: u32) -> bool {
    write_dword(&format!(r"{NOTIF_SETTINGS_SUBKEY}\{subkey}"), value_name, value)
}

/// Under HKEY_CURRENT_USER.
#[cfg(windows)]
pub(crate) fn write_dword(path: &str, value_name: &str, value: u32) -> bool {
    let full_path = HSTRING::from(path);
    let val_name = HSTRING::from(value_name);
    let mut hkey = HKEY::default();
    let create_res = unsafe {
        RegCreateKeyW(
            HKEY_CURRENT_USER,
            PCWSTR(full_path.as_ptr()),
            &mut hkey,
        )
    };
    if create_res.is_err() {
        return false;
    }
    let bytes = value.to_le_bytes();
    let set_res = unsafe {
        RegSetValueExW(
            hkey,
            PCWSTR(val_name.as_ptr()),
            Some(0),
            REG_DWORD,
            Some(&bytes),
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    set_res.is_ok()
}

#[cfg(windows)]
fn delete_app_value(subkey: &str, value_name: &str) {
    let full_path = HSTRING::from(format!(r"{NOTIF_SETTINGS_SUBKEY}\{subkey}"));
    let val_name = HSTRING::from(value_name);
    let mut hkey = HKEY::default();
    let open_res = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(full_path.as_ptr()),
            Some(0),
            KEY_SET_VALUE,
            &mut hkey,
        )
    };
    if open_res.is_err() {
        return;
    }
    unsafe {
        let _ = RegDeleteValueW(hkey, PCWSTR(val_name.as_ptr()));
        let _ = RegCloseKey(hkey);
    }
}

#[cfg(windows)]
fn ensure_chrome_flags_enabled_and_snapshot(subkey: &str, chrome_flags: &mut Map<String, Value>) {
    let mut dirty = false;
    for flag in ["Enabled", "ShowInActionCenter"] {
        let map_key = format!("{subkey}|{flag}");
        if !chrome_flags.contains_key(&map_key) {
            let prev = read_app_dword(subkey, flag);
            chrome_flags.insert(
                map_key,
                match prev {
                    Some(v) => json!(v),
                    None => Value::Null,
                },
            );
            dirty = true;
        }
        let _ = write_app_dword(subkey, flag, 1);
    }
    if dirty {
        let copy = chrome_flags.clone();
        write_state_patch(|obj| {
            obj.insert("savedChromeNotifFlags".to_string(), Value::Object(copy));
        });
    }
}

#[cfg(windows)]
fn read_app_show_banner(subkey: &str) -> Option<u32> {
    read_app_dword(subkey, "ShowBanner")
}

#[cfg(windows)]
fn write_app_show_banner(subkey: &str, value: u32) -> bool {
    write_app_dword(subkey, "ShowBanner", value)
}

#[cfg(windows)]
fn delete_app_show_banner(subkey: &str) {
    delete_app_value(subkey, "ShowBanner");
}

#[cfg(windows)]
fn set_quiet_hours_profile(profile: u32) -> bool {
    unsafe {
        let bytes = profile.to_le_bytes();
        let status = NtUpdateWnfStateData(
            &WNF_SHEL_QUIET_HOURS_ACTIVE_PROFILE_CHANGED,
            bytes.as_ptr(),
            bytes.len() as u32,
            std::ptr::null(),
            std::ptr::null(),
            0,
            0,
        );
        if status != 0 {
            eprintln!(
                "NtUpdateWnfStateData({profile}) failed with NTSTATUS 0x{:08X}",
                status as u32
            );
            return false;
        }
        true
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

fn read_persisted_state() -> PersistedNotifState {
    let obj = read_state_object();
    let windai_only = obj
        .get("windaiOnlyNotifications")
        .and_then(|v| v.as_bool())
        .unwrap_or(DEFAULT_WINDAI_ONLY);
    let dnd_owned = obj
        .get("dndOwnedByWindai")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let dnd_previous_state = obj
        .get("dndPreviousState")
        .and_then(|v| v.as_u64())
        .map(|n| n as u32);
    let show_banner_owned = obj
        .get("showBannerOwnedByWindai")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let saved_show_banner = obj
        .get("savedShowBannerStates")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let saved_chrome_flags = obj
        .get("savedChromeNotifFlags")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    PersistedNotifState {
        windai_only,
        dnd_owned,
        dnd_previous_state,
        show_banner_owned,
        saved_show_banner,
        saved_chrome_flags,
    }
}

fn write_state_patch<F: FnOnce(&mut Map<String, Value>)>(mutate: F) {
    let path = state_file_path();
    let mut obj = read_state_object();
    mutate(&mut obj);
    if let Ok(serialized) = serde_json::to_string_pretty(&Value::Object(obj)) {
        let _ = atomic_write_json(&path, &serialized);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_focus_timer_hides_banners_and_puts_them_back() {
        let data = std::env::temp_dir().join(format!("windai-quiet-{}", std::process::id()));
        std::env::set_var("APPDATA", &data);
        write_state_patch(|obj| {
            obj.insert("windaiOnlyNotifications".to_string(), json!(false));
        });
        write_app_show_banner("On", 1);
        write_app_show_banner("Off", 0);
        write_app_dword("Untouched", "Enabled", 1);
        let banners = || ["On", "Off", "Untouched"].map(read_app_show_banner);
        let before = banners();
        assert_eq!(before, [Some(1), Some(0), None]);

        let s = NotifSuppressor::new();
        s.set_quiet(true);
        assert_eq!(banners(), [Some(0); 3]);
        assert!(s.hiding_flag().load(Ordering::Relaxed) && !s.is_enabled());
        s.set_quiet(false);
        assert_eq!(banners(), before);

        // With "Only in WindAI" on, the end of the timer must not bring banners back,
        // and switching that off must not end the quiet.
        s.set_enabled(true);
        s.set_quiet(true);
        s.set_quiet(false);
        assert_eq!(banners(), [Some(0); 3]);
        s.set_quiet(true);
        s.set_enabled(false);
        assert_eq!(banners(), [Some(0); 3]);
        s.set_quiet(false);
        assert_eq!(banners(), before);

        // After a crash in the middle of it, the next start puts everything back.
        s.set_quiet(true);
        NotifSuppressor::new().apply_on_startup();
        assert_eq!(banners(), before);

        let root = HSTRING::from(r"Software\WindAI-Test");
        let _ = unsafe {
            windows::Win32::System::Registry::RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(root.as_ptr()))
        };
        let _ = fs::remove_dir_all(data);
    }
}
