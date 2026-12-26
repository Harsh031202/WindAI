//! Wi-Fi networks in range, and joining them.
//!
//! Windows gives a program the list only if the user lets it use their location. Without that it is
//! read from Windows' own Wi-Fi panel, which is opened off screen for a moment and closed again.

use std::cmp::Reverse;
use std::ffi::c_void;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, TryLockError};
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde::Serialize;
use windows::core::{h, BOOL, GUID, HSTRING, PCWSTR};
use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
use windows::Security::Authorization::AppCapabilityAccess::{
    AppCapability, AppCapabilityAccessStatus,
};
use windows::Win32::Foundation::{HANDLE, HWND, LPARAM};
use windows::Win32::NetworkManagement::WiFi::{
    dot11_BSS_type_infrastructure, wlan_connection_mode_profile,
    wlan_connection_mode_temporary_profile, wlan_interface_state_not_ready,
    wlan_notification_acm_connection_attempt_fail, wlan_notification_acm_connection_complete,
    wlan_notification_acm_scan_complete, wlan_notification_acm_scan_fail, WlanCloseHandle,
    WlanConnect, WlanEnumInterfaces, WlanFreeMemory, WlanGetAvailableNetworkList,
    WlanGetProfileList, WlanOpenHandle, WlanRegisterNotification, WlanScan, WlanSetProfile,
    L2_NOTIFICATION_DATA, WLAN_AVAILABLE_NETWORK, WLAN_CONNECTION_MODE,
    WLAN_CONNECTION_NOTIFICATION_DATA, WLAN_CONNECTION_PARAMETERS, WLAN_INTERFACE_INFO,
    WLAN_NOTIFICATION_ACM, WLAN_NOTIFICATION_SOURCE_ACM, WLAN_NOTIFICATION_SOURCE_NONE,
    WLAN_PROFILE_INFO, WLAN_REASON_CODE_KEY_MISMATCH, WLAN_REASON_CODE_MSMSEC_CONNECT_BASE,
    WLAN_REASON_CODE_SUCCESS,
};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationCondition,
    TreeScope_Descendants, UIA_AutomationIdPropertyId, UIA_ControlTypePropertyId,
    UIA_ListItemControlTypeId, UIA_NamePropertyId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VK_ESCAPE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, GetClassNameW, GetForegroundWindow, SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE,
    SWP_NOZORDER,
};

use crate::quick_controls::off_main;
use crate::window_focus::shell_open;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Network {
    name: String,
    /// 1 to 4, the way Windows draws it.
    bars: Option<u8>,
    secured: bool,
    saved: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    Windows,
    Panel,
    /// Neither way worked, so these are only the networks this PC remembers.
    Saved,
}

#[derive(Debug, Serialize)]
pub struct Networks {
    source: Source,
    networks: Vec<Network>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Connected,
    /// The password is wrong.
    Password,
    Failed,
}

/// The networks around, best first. `search` looks again instead of using what Windows already knows.
#[tauri::command]
pub async fn get_wifi_networks(search: bool) -> Result<Networks, String> {
    off_main(move || unsafe { networks(search) }).await
}

/// Joins a saved or open network, or one that needs `password`, and remembers it if that worked.
#[tauri::command]
pub async fn connect_wifi(name: String, password: Option<String>) -> Result<Outcome, String> {
    off_main(move || unsafe { connect(&name, password.as_deref()) }).await
}

/// Shows Windows' own list, for when ours cannot be read.
#[tauri::command]
pub async fn open_windows_wifi() -> Result<bool, String> {
    off_main(|| shell_open("ms-availablenetworks:")).await
}

/// The network in use. Works with Location off.
pub fn connected_name() -> Option<String> {
    NetworkInformation::GetConnectionProfiles()
        .ok()?
        .into_iter()
        .filter(|p| p.IsWlanConnectionProfile() == Ok(true))
        .filter(|p| {
            p.GetNetworkConnectivityLevel().is_ok_and(|l| l != NetworkConnectivityLevel::None)
        })
        .find_map(|p| p.WlanConnectionProfileDetails().and_then(|d| d.GetConnectedSsid()).ok())
        .map(|name| name.to_string_lossy())
        .filter(|name| !name.is_empty())
}

/// Checked first, because asking without permission makes Windows show a question about location.
fn may_ask_directly() -> bool {
    AppCapability::Create(h!("wiFiControl"))
        .and_then(|wifi| wifi.CheckAccess())
        .map_or(true, |access| access == AppCapabilityAccessStatus::Allowed) // no such check: old Windows
}

unsafe fn networks(search: bool) -> Networks {
    let wlan = Wlan::open();
    let saved = wlan.as_ref().map(|w| w.saved()).unwrap_or_default();
    let direct = wlan.as_ref().filter(|_| may_ask_directly());
    let (source, mut networks) = if let Some(found) = direct.and_then(|w| w.in_range(search)) {
        (Source::Windows, found)
    } else if let Some(found) = read_panel(search) {
        (Source::Panel, found)
    } else {
        let known = |name: &String| Network {
            name: name.clone(),
            bars: None,
            secured: true,
            saved: true,
        };
        (Source::Saved, saved.iter().map(known).collect())
    };
    for network in &mut networks {
        network.saved = saved.contains(&network.name);
    }
    let current = connected_name();
    networks.sort_by_key(|n| (Some(&n.name) != current.as_ref(), !n.saved, Reverse(n.bars)));
    Networks { source, networks }
}

unsafe fn connect(name: &str, password: Option<&str>) -> Outcome {
    let Some(wlan) = Wlan::open() else { return Outcome::Failed };
    // shortcut: a saved network is found by its profile name, which Windows makes equal to the
    // network's name; read the profiles themselves if renamed ones ever matter.
    if password.is_none() && wlan.saved().iter().any(|saved| saved == name) {
        return wlan.join(name, wlan_connection_mode_profile, name);
    }
    // The list says "needs a password" but not which kind, so the newer kind goes first.
    // shortcut: networks that also want a user name (work, school) are not supported.
    let kinds: &[&str] = if password.is_some() { &["WPA3SAE", "WPA2PSK"] } else { &["open"] };
    for kind in kinds {
        let profile = profile_xml(name, kind, password);
        match wlan.join(name, wlan_connection_mode_temporary_profile, &profile) {
            Outcome::Connected => {
                wlan.remember(&profile); // only now, so a wrong password is never saved
                return Outcome::Connected;
            }
            Outcome::Password => return Outcome::Password,
            Outcome::Failed => {}
        }
    }
    Outcome::Failed
}

fn profile_xml(name: &str, kind: &str, password: Option<&str>) -> String {
    let text = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let hex: String = name.bytes().map(|b| format!("{b:02X}")).collect();
    let name = text(name);
    let cipher = if password.is_some() { "AES" } else { "none" };
    let older_too = if kind == "WPA3SAE" {
        r#"<transitionMode xmlns="http://www.microsoft.com/networking/WLAN/profile/v4">true</transitionMode>"#
    } else {
        ""
    };
    let key = password.map_or(String::new(), |p| {
        format!(
            "<sharedKey><keyType>passPhrase</keyType><protected>false</protected>\
             <keyMaterial>{}</keyMaterial></sharedKey>",
            text(p)
        )
    });
    format!(
        "<?xml version=\"1.0\"?>\
         <WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\
         <name>{name}</name>\
         <SSIDConfig><SSID><hex>{hex}</hex><name>{name}</name></SSID></SSIDConfig>\
         <connectionType>ESS</connectionType><connectionMode>auto</connectionMode>\
         <MSM><security><authEncryption><authentication>{kind}</authentication>\
         <encryption>{cipher}</encryption><useOneX>false</useOneX>{older_too}</authEncryption>\
         {key}</security></MSM></WLANProfile>"
    )
}

/// What Windows' reason for ending an attempt means to the user.
fn outcome(reason: u32) -> Outcome {
    const KEY_EXCHANGE_END: u32 = WLAN_REASON_CODE_MSMSEC_CONNECT_BASE + 0x7FFF;
    match reason {
        WLAN_REASON_CODE_SUCCESS => Outcome::Connected,
        // The key exchange is the step a wrong password breaks.
        WLAN_REASON_CODE_KEY_MISMATCH
        | WLAN_REASON_CODE_MSMSEC_CONNECT_BASE..=KEY_EXCHANGE_END => Outcome::Password,
        _ => Outcome::Failed,
    }
}

type News = (WLAN_NOTIFICATION_ACM, u32);

/// Windows' Wi-Fi service, with its news about scans and connections.
struct Wlan {
    handle: HANDLE,
    adapter: GUID,
    news: Receiver<News>,
    /// Windows keeps a pointer to this until `drop`.
    _to: Box<Sender<News>>,
}

impl Drop for Wlan {
    fn drop(&mut self) {
        unsafe {
            // Waits for news that is just being delivered.
            WlanRegisterNotification(
                self.handle,
                WLAN_NOTIFICATION_SOURCE_NONE,
                false,
                None,
                None,
                None,
                None,
            );
            WlanCloseHandle(self.handle, None);
        }
    }
}

unsafe extern "system" fn pass_on(news: *mut L2_NOTIFICATION_DATA, to: *mut c_void) {
    let (Some(news), Some(to)) = (news.as_ref(), to.cast::<Sender<News>>().as_ref()) else { return };
    let code = WLAN_NOTIFICATION_ACM(news.NotificationCode as i32);
    let about_connection = code == wlan_notification_acm_connection_complete
        || code == wlan_notification_acm_connection_attempt_fail;
    let reason = if about_connection
        && news.dwDataSize as usize >= size_of::<WLAN_CONNECTION_NOTIFICATION_DATA>()
        && !news.pData.is_null()
    {
        (*news.pData.cast::<WLAN_CONNECTION_NOTIFICATION_DATA>()).wlanReasonCode
    } else {
        WLAN_REASON_CODE_SUCCESS
    };
    let _ = to.send((code, reason));
}

/// The items of one of Windows' "count, index, then the items" lists.
unsafe fn items<'a, T>(count: u32, first: *const T) -> &'a [T] {
    std::slice::from_raw_parts(first, count as usize)
}

fn from_wide(text: &[u16]) -> String {
    let end = text.iter().position(|c| *c == 0).unwrap_or(text.len());
    String::from_utf16_lossy(&text[..end])
}

impl Wlan {
    unsafe fn open() -> Option<Self> {
        let (mut version, mut handle) = (0, HANDLE::default());
        if WlanOpenHandle(2, None, &mut version, &mut handle) != 0 {
            return None;
        }
        let (to, news) = channel();
        let mut wlan = Self { handle, adapter: GUID::zeroed(), news, _to: Box::new(to) };
        let mut list = std::ptr::null_mut();
        if WlanEnumInterfaces(handle, None, &mut list) != 0 {
            return None;
        }
        let adapters: &[WLAN_INTERFACE_INFO] =
            items((*list).dwNumberOfItems, (&raw const (*list).InterfaceInfo).cast());
        let adapter = adapters
            .iter()
            .find(|a| a.isState != wlan_interface_state_not_ready)
            .or(adapters.first())
            .map(|a| a.InterfaceGuid);
        WlanFreeMemory(list.cast());
        wlan.adapter = adapter?;
        let to: *const Sender<News> = &*wlan._to;
        WlanRegisterNotification(
            handle,
            WLAN_NOTIFICATION_SOURCE_ACM,
            false,
            Some(pass_on),
            Some(to.cast()),
            None,
            None,
        );
        Some(wlan)
    }

    unsafe fn saved(&self) -> Vec<String> {
        let mut list = std::ptr::null_mut();
        if WlanGetProfileList(self.handle, &self.adapter, None, &mut list) != 0 {
            return Vec::new();
        }
        let profiles: &[WLAN_PROFILE_INFO] =
            items((*list).dwNumberOfItems, (&raw const (*list).ProfileInfo).cast());
        let names = profiles.iter().map(|p| from_wide(&p.strProfileName)).collect();
        WlanFreeMemory(list.cast());
        names
    }

    /// None if Windows refuses.
    unsafe fn in_range(&self, search: bool) -> Option<Vec<Network>> {
        if search {
            if WlanScan(self.handle, &self.adapter, None, None, None) != 0 {
                return None;
            }
            let until = Instant::now() + Duration::from_secs(5);
            while let Ok((code, _)) = self.news.recv_timeout(until - Instant::now()) {
                if code == wlan_notification_acm_scan_complete
                    || code == wlan_notification_acm_scan_fail
                {
                    break;
                }
            }
        }
        let mut list = std::ptr::null_mut();
        if WlanGetAvailableNetworkList(self.handle, &self.adapter, 0, None, &mut list) != 0 {
            return None;
        }
        let entries: &[WLAN_AVAILABLE_NETWORK] =
            items((*list).dwNumberOfItems, (&raw const (*list).Network).cast());
        let mut found: Vec<Network> = Vec::new();
        for entry in entries {
            let length = entry.dot11Ssid.uSSIDLength.min(32) as usize;
            let name = String::from_utf8_lossy(&entry.dot11Ssid.ucSSID[..length]).into_owned();
            if name.is_empty() {
                continue; // hidden
            }
            let bars = Some((entry.wlanSignalQuality / 25 + 1).min(4) as u8);
            match found.iter_mut().find(|known| known.name == name) {
                Some(known) => known.bars = known.bars.max(bars),
                None => {
                    let secured = entry.bSecurityEnabled.as_bool();
                    found.push(Network { name, bars, secured, saved: false });
                }
            }
        }
        WlanFreeMemory(list.cast());
        Some(found)
    }

    /// Starts connecting and waits until it is clear how that went.
    unsafe fn join(&self, name: &str, mode: WLAN_CONNECTION_MODE, profile: &str) -> Outcome {
        let profile = HSTRING::from(profile);
        let wanted = WLAN_CONNECTION_PARAMETERS {
            wlanConnectionMode: mode,
            strProfile: PCWSTR(profile.as_ptr()),
            pDot11Ssid: std::ptr::null_mut(),
            pDesiredBssidList: std::ptr::null_mut(),
            dot11BssType: dot11_BSS_type_infrastructure,
            dwFlags: 0,
        };
        while self.news.try_recv().is_ok() {} // about an earlier attempt
        if WlanConnect(self.handle, &self.adapter, &wanted, None) != 0 {
            return Outcome::Failed;
        }
        let until = Instant::now() + Duration::from_secs(20);
        let mut joined: Option<Instant> = None;
        while Instant::now() < until {
            if let Ok((code, reason)) = self.news.recv_timeout(Duration::from_millis(200)) {
                let over = code == wlan_notification_acm_connection_complete;
                if over || code == wlan_notification_acm_connection_attempt_fail {
                    match outcome(reason) {
                        Outcome::Connected if over => joined = Some(Instant::now()),
                        Outcome::Password => return Outcome::Password,
                        Outcome::Failed if over => return Outcome::Failed,
                        _ => {} // Windows is still trying
                    }
                }
            }
            let current = connected_name();
            if current.as_deref() == Some(name) {
                return Outcome::Connected;
            }
            // Joined, but the network has not handed out an address. If another network is in use by
            // now, the news was about that one: Windows went back to it.
            if joined.is_some_and(|at| at.elapsed() > Duration::from_secs(5)) {
                return if current.is_none() { Outcome::Connected } else { Outcome::Failed };
            }
        }
        Outcome::Failed
    }

    unsafe fn remember(&self, profile: &str) {
        let mut reason = 0;
        let profile = HSTRING::from(profile);
        WlanSetProfile(
            self.handle,
            &self.adapter,
            0,
            &profile,
            PCWSTR::null(),
            true,
            None,
            &mut reason,
        );
    }
}

static PANEL: Mutex<()> = Mutex::new(());

/// Windows' panel has the focus while it is read. The island must not take that for a click elsewhere.
pub fn is_reading_panel() -> bool {
    matches!(PANEL.try_lock(), Err(TryLockError::WouldBlock))
}

/// Windows' Wi-Fi panel, open but off screen. Dropping it closes it.
struct Panel {
    window: HWND,
    _opener: Opener,
}

/// Has Windows open its panel, and is done after about 30 ms. It must never outlive the reading:
/// a stuck one keeps Windows from restarting its panel, so quick settings would stay shut for good.
struct Opener(Child);

impl Opener {
    fn start() -> Option<Self> {
        let windows = PathBuf::from(std::env::var_os("SystemRoot")?);
        let mut opener = Command::new(windows.join(r"System32\ShellHost.exe"));
        opener.arg("url=ms-controlcenter:wifi").spawn().ok().map(Self)
    }
}

impl Drop for Opener {
    fn drop(&mut self) {
        let _ = self.0.kill(); // does nothing if it has ended, as it normally has
    }
}

impl Panel {
    unsafe fn open() -> Option<Self> {
        let opener = Opener::start()?;
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            let front = GetForegroundWindow();
            // Only the window in front can be found: Windows leaves this one out of its window lists.
            if class_of(front) == "ControlCenterWindow" {
                // Moved before it has drawn anything. Never make it transparent instead: that sticks,
                // and Windows' own quick settings would stay invisible.
                let flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
                let _ = SetWindowPos(front, None, -20_000, 0, 0, 0, flags);
                return Some(Self { window: front, _opener: opener });
            }
            sleep(Duration::from_millis(2));
        }
        None
    }

    unsafe fn in_front(&self) -> bool {
        GetForegroundWindow() == self.window
    }

    /// The part that holds the content; asking the panel itself finds nothing.
    unsafe fn content(&self) -> HWND {
        unsafe extern "system" fn check(child: HWND, found: LPARAM) -> BOOL {
            if class_of(child) == "Windows.UI.Input.InputSite.WindowClass" {
                *(found.0 as *mut HWND) = child;
            }
            true.into()
        }
        let mut found = HWND::default();
        let _ = EnumChildWindows(Some(self.window), Some(check), LPARAM(&raw mut found as isize));
        found
    }
}

impl Drop for Panel {
    fn drop(&mut self) {
        // Escape closes it and gives the focus back. If anything else is in front, it closed itself.
        for _ in 0..4 {
            unsafe {
                if !self.in_front() {
                    return;
                }
                keybd_event(VK_ESCAPE.0 as u8, 1, KEYBD_EVENT_FLAGS(0), 0);
                keybd_event(VK_ESCAPE.0 as u8, 1, KEYEVENTF_KEYUP, 0);
                for _ in 0..50 {
                    if !self.in_front() {
                        return;
                    }
                    sleep(Duration::from_millis(10));
                }
            }
        }
    }
}

pub unsafe fn class_of(window: HWND) -> String {
    let mut name = [0u16; 64];
    let length = GetClassNameW(window, &mut name);
    String::from_utf16_lossy(&name[..length.max(0) as usize])
}

struct PanelReader {
    uia: IUIAutomation,
    is_row: IUIAutomationCondition,
    anything: IUIAutomationCondition,
    texts: IUIAutomationCacheRequest,
}

impl PanelReader {
    unsafe fn new() -> windows::core::Result<Self> {
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let texts = uia.CreateCacheRequest()?;
        texts.AddProperty(UIA_NamePropertyId)?;
        texts.AddProperty(UIA_AutomationIdPropertyId)?;
        texts.SetTreeFilter(&uia.RawViewCondition()?)?; // the signal symbols are only in the raw tree
        let list_item = VARIANT::from(UIA_ListItemControlTypeId.0);
        Ok(Self {
            is_row: uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &list_item)?,
            anything: uia.CreateTrueCondition()?,
            texts,
            uia,
        })
    }

    // shortcut: sees only the rows Windows has drawn, which are the strongest ones; scroll the list
    // if someone with a very long one misses a network.
    unsafe fn rows(&self, panel: &Panel) -> windows::core::Result<Vec<Network>> {
        let rows = self
            .uia
            .ElementFromHandle(panel.content())?
            .FindAll(TreeScope_Descendants, &self.is_row)?;
        let mut found = Vec::new();
        for i in 0..rows.Length()? {
            let parts = rows.GetElement(i)?.FindAllBuildCache(
                TreeScope_Descendants,
                &self.anything,
                &self.texts,
            )?;
            let (mut name, mut symbols) = (None, String::new());
            for p in 0..parts.Length()? {
                let part = parts.GetElement(p)?;
                let text = part.CachedName()?.to_string();
                if part.CachedAutomationId()?.to_string().ends_with("_TitleTextBlock") {
                    name = Some(text);
                } else {
                    symbols.push_str(&text);
                }
            }
            if let Some(name) = name.filter(|name| !name.is_empty()) {
                let (bars, secured) = signal(&symbols);
                found.push(Network { name, bars, secured, saved: false });
            }
        }
        Ok(found)
    }
}

/// Bars and lock from the symbols Windows draws. Its words are translated, these are not.
/// Without a known symbol the network counts as locked, so the user is asked for a password.
fn signal(symbols: &str) -> (Option<u8>, bool) {
    let bars = |first: char, last: char| {
        let found = symbols.chars().filter(|c| (first..=last).contains(c)).min();
        found.map(|c| (c as u32 - first as u32 + 1) as u8)
    };
    if let Some(locked) = bars('\u{E670}', '\u{E673}') {
        return (Some(locked), true);
    }
    match bars('\u{E872}', '\u{E874}') {
        Some(open) => (Some(open), false),
        None if symbols.contains('\u{E701}') => (Some(4), false),
        None => (None, true),
    }
}

/// None if the panel did not open or did not look the way it did when this was written.
unsafe fn read_panel(search: bool) -> Option<Vec<Network>> {
    let _reading = PANEL.lock().ok()?;
    let reader = PanelReader::new().ok()?;
    let panel = Panel::open()?;
    let opened = Instant::now();
    // Opening it already makes Windows look around, so a search only waits longer for the result.
    let (least, most) = if search { (3000, 8000) } else { (0, 5000) };
    let (least, most) = (Duration::from_millis(least), Duration::from_millis(most));
    let mut found = Vec::new();
    let mut changed = Instant::now();
    while panel.in_front() && opened.elapsed() < most {
        if let Ok(now) = reader.rows(&panel) {
            if now.len() != found.len() {
                changed = Instant::now();
            }
            if !now.is_empty() {
                found = now;
            }
        }
        let settled = !found.is_empty() && changed.elapsed() > Duration::from_millis(250);
        if settled && opened.elapsed() > least {
            break;
        }
        sleep(Duration::from_millis(50));
    }
    (!found.is_empty()).then_some(found)
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::process::Stdio;

    use super::*;

    #[test]
    fn symbols_give_bars_and_lock() {
        // E674 is the grey background Windows draws under every signal.
        assert_eq!(signal("\u{E674}\u{E673}"), (Some(4), true));
        assert_eq!(signal("\u{E670}\u{E674}"), (Some(1), true));
        assert_eq!(signal("\u{E674}\u{E872}"), (Some(1), false));
        assert_eq!(signal("\u{E701}\u{E874}"), (Some(3), false));
        assert_eq!(signal("\u{E674}\u{E701}"), (Some(4), false));
        assert_eq!(signal("\u{E674}"), (None, true));
    }

    #[test]
    fn profile_survives_special_characters_and_fits_the_kind_of_network() {
        let locked = profile_xml("R&D <5>", "WPA3SAE", Some("a<b>&c\"d'"));
        assert!(locked.contains("<name>R&amp;D &lt;5&gt;</name>"));
        assert!(locked.contains("<hex>522644203C353E</hex>"));
        assert!(locked.contains("<keyMaterial>a&lt;b&gt;&amp;c\"d'</keyMaterial>"));
        assert!(locked.contains(">true</transitionMode></authEncryption>"));
        assert!(!profile_xml("x", "WPA2PSK", Some("12345678")).contains("transitionMode"));
        let open = profile_xml("Café", "open", None);
        assert!(open.contains("<encryption>none</encryption>") && !open.contains("sharedKey"));
        assert!(open.contains("<hex>436166C3A9</hex>"));
    }

    #[test]
    fn only_a_broken_key_exchange_blames_the_password() {
        assert_eq!(outcome(0), Outcome::Connected);
        assert_eq!(outcome(294_932), Outcome::Password); // PSK_MISMATCH_SUSPECTED
        assert_eq!(outcome(294_914), Outcome::Password); // AUTH_START_TIMEOUT
        assert_eq!(outcome(163_851), Outcome::Failed); // NETWORK_NOT_AVAILABLE
        assert_eq!(outcome(131_073), Outcome::Failed); // NETWORK_NOT_COMPATIBLE
        assert_eq!(outcome(262_145), Outcome::Failed); // a bad profile, not a bad password
    }

    #[test]
    fn a_stuck_opener_ends_with_the_reading() {
        let mut stuck = Command::new("ping");
        let mut stuck = stuck.args(["-n", "10", "127.0.0.1"]).stdout(Stdio::piped()).spawn().unwrap();
        let mut output = stuck.stdout.take().unwrap();
        let began = Instant::now();
        drop(Opener(stuck));
        output.read_to_end(&mut Vec::new()).unwrap(); // returns once the program is gone
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    /// Manual: reads the list the way the island does. Prints no names. WINDAI_SEARCH=1 looks again.
    /// Windows asks its location question once per program: copy the test program to see if it does.
    #[test]
    #[ignore]
    fn lists_real_networks() {
        let search = std::env::var("WINDAI_SEARCH").is_ok();
        let watching = std::thread::spawn(|| {
            let until = Instant::now() + Duration::from_secs(1);
            while Instant::now() < until && !is_reading_panel() {
                sleep(Duration::from_millis(5));
            }
            is_reading_panel()
        });
        let began = Instant::now();
        let list = tauri::async_runtime::block_on(get_wifi_networks(search)).unwrap();
        println!("{:?}, {} networks in {:?}", list.source, list.networks.len(), began.elapsed());
        println!("panel seen as being read: {}", watching.join().unwrap());
        for n in &list.networks {
            let letters = n.name.chars().count();
            println!("{letters} letters, bars {:?}, locked {}, saved {}", n.bars, n.secured, n.saved);
        }
        println!("panel left in front: {}", unsafe {
            class_of(GetForegroundWindow()) == "ControlCenterWindow"
        });
    }

    /// Manual: Windows accepts both kinds of profile. Uses a made-up name and removes it again.
    #[test]
    #[ignore]
    fn windows_accepts_the_profiles() {
        use windows::Win32::NetworkManagement::WiFi::WlanDeleteProfile;
        const NAME: &str = "WindAI <test> & remove";
        unsafe {
            let wlan = Wlan::open().expect("no Wi-Fi here");
            for (kind, password) in
                [("WPA3SAE", Some("12345678&<>")), ("WPA2PSK", Some("12345678")), ("open", None)]
            {
                wlan.remember(&profile_xml(NAME, kind, password));
                let there = wlan.saved().iter().any(|n| n == NAME);
                let removed = WlanDeleteProfile(wlan.handle, &wlan.adapter, &HSTRING::from(NAME), None);
                println!("{kind}: accepted {there}, removed {}", removed == 0);
                assert!(there && !wlan.saved().iter().any(|n| n == NAME));
            }
        }
    }
}
