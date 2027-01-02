//! The control center's tiles beyond Wi-Fi, Bluetooth, brightness and sound: more switches, and
//! buttons that open a tool of Windows, an app, or lock, sleep and shut down the PC.

use std::collections::HashMap;
use std::os::windows::process::CommandExt;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_opener::open_url;
use windows::core::{w, Error, IUnknown, IUnknown_Vtbl, Result, GUID, HRESULT, PCWSTR, PWSTR};
use windows::Networking::Connectivity::NetworkInformation;
use windows::Networking::NetworkOperators::{
    NetworkOperatorTetheringManager, TetheringOperationStatus, TetheringOperationalState,
};
use windows::Win32::Foundation::{CloseHandle, E_FAIL, HANDLE, LPARAM, WPARAM};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCapture, eCommunications, eConsole, ERole, IMMDeviceEnumerator, MMDeviceEnumerator,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER,
};
use windows::Win32::System::Power::{
    GetPwrCapabilities, PowerCreateRequest, PowerRequestDisplayRequired,
    PowerRequestSystemRequired, PowerSetRequest, SetSuspendState, SYSTEM_POWER_CAPABILITIES,
};
use windows::Win32::System::Registry::{
    RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_BINARY, REG_DWORD, REG_VALUE_TYPE,
    RRF_RT_ANY,
};
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::System::SystemServices::POWER_REQUEST_CONTEXT_VERSION;
use windows::Win32::System::Threading::{
    CREATE_NO_WINDOW, POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
    TreeScope_Children, TreeScope_Descendants, UIA_AutomationIdPropertyId, UIA_InvokePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetLastInputInfo, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, LASTINPUTINFO, VIRTUAL_KEY, VK_CONTROL, VK_D, VK_ESCAPE, VK_H, VK_K, VK_L,
    VK_LWIN, VK_O, VK_OEM_PERIOD, VK_P,
};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, SHAppBarMessage,
    SHEmptyRecycleBinW, SHGetKnownFolderItem, SHQueryRecycleBinW, ABM_GETSTATE, ABM_SETSTATE,
    ABS_AUTOHIDE, APPBARDATA, KF_FLAG_DEFAULT, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI,
    SHERB_NOSOUND, SHQUERYRBINFO, SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowW, PostMessageW, SendMessageTimeoutW, HWND_BROADCAST, SC_MONITORPOWER,
    SMTO_ABORTIFHUNG, WM_CLOSE, WM_SETTINGCHANGE, WM_SYSCOMMAND,
};

use crate::desktop_media_fallback::query_process_exe_path;
use crate::focus_timer;
use crate::music_pulse::default_speakers;
use crate::paths::now_ms;
use crate::quick_controls::{off_main, Switch};
use crate::window_physics::return_focus;

/// The island has to be out of the picture before the screen is captured.
const ISLAND_CLOSES: Duration = Duration::from_millis(600);
/// How long the Snipping Tool may take to show its buttons.
const TOOL_OPENS: Duration = Duration::from_secs(6);

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MoreControl {
    NightLight,
    DarkMode,
    Quiet,
    Mic,
    StayAwake,
    Hotspot,
    Airplane,
    HideTaskbar,
    Mute,
    Captions,
    Magnifier,
    Keyboard,
    /// Not a switch: on while something is in it, and its name is the size in bytes.
    EmptyBin,
}

/// Looks only at what is asked for. Anything this PC cannot do right now is `None`.
#[tauri::command]
pub async fn get_more_controls(
    kinds: Vec<MoreControl>,
) -> std::result::Result<HashMap<MoreControl, Option<Switch>>, String> {
    off_main(move || kinds.into_iter().map(|kind| (kind, read(kind))).collect()).await
}

fn read(kind: MoreControl) -> Option<Switch> {
    let on = match kind {
        MoreControl::NightLight => is_night_light_on(&read_value(NIGHT_LIGHT, w!("Data"))?),
        MoreControl::DarkMode => is_dark(),
        MoreControl::Quiet => focus_timer::is_silent(),
        MoreControl::Mic => unsafe { is_mic_on() }.ok()?,
        MoreControl::StayAwake => AWAKE.lock().is_ok_and(|awake| awake.is_some()),
        MoreControl::Hotspot => return hotspot().and_then(|hotspot| read_hotspot(&hotspot)).ok(),
        MoreControl::Airplane => unsafe { is_airplane_on() }.ok()?,
        MoreControl::HideTaskbar => is_taskbar_hidden(),
        MoreControl::Mute => unsafe { speakers()?.GetMute() }.ok()?.as_bool(),
        MoreControl::Captions => is_open(CAPTIONS),
        MoreControl::Magnifier => is_open(MAGNIFIER),
        MoreControl::Keyboard => is_open(KEYBOARD),
        MoreControl::EmptyBin => {
            let mut bin = SHQUERYRBINFO { cbSize: size_of::<SHQUERYRBINFO>() as u32, ..Default::default() };
            unsafe { SHQueryRecycleBinW(None, &mut bin) }.ok()?;
            return Some(Switch { on: bin.i64NumItems > 0, name: Some(bin.i64Size.to_string()) });
        }
    };
    Some(Switch { on, name: None })
}

#[tauri::command]
pub async fn set_more_control(
    app: AppHandle,
    kind: MoreControl,
    on: bool,
) -> std::result::Result<(), String> {
    off_main(move || match kind {
        MoreControl::Quiet => {
            focus_timer::set_silent(&app, on);
            Ok(())
        }
        _ => set(kind, on),
    })
    .await?
    .map_err(|e| e.message())
}

fn set(kind: MoreControl, on: bool) -> Result<()> {
    match kind {
        MoreControl::NightLight => set_night_light(on)?,
        MoreControl::DarkMode => set_dark(on)?,
        MoreControl::Quiet => {}
        MoreControl::Mic => unsafe { set_mic(on) }?,
        MoreControl::StayAwake => unsafe { stay_awake(on) }?,
        MoreControl::Hotspot => set_hotspot(on)?,
        MoreControl::Airplane => unsafe { set_airplane(on) }?,
        MoreControl::HideTaskbar => hide_taskbar(on),
        MoreControl::Mute => unsafe {
            speakers().ok_or(Error::from(E_FAIL))?.SetMute(on, std::ptr::null())
        }?,
        MoreControl::Captions if on && !is_open(CAPTIONS) => press(&[VK_LWIN, VK_CONTROL, VK_L]),
        MoreControl::Captions if !on => unsafe {
            // The shortcut does not end them, and they are gone already if there is no window.
            let _ = FindWindowW(CAPTIONS, None)
                .and_then(|window| PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)));
        },
        MoreControl::Magnifier if on => open("magnify.exe")?,
        MoreControl::Magnifier if is_open(MAGNIFIER) => press(&[VK_LWIN, VK_ESCAPE]),
        MoreControl::Keyboard if on != is_open(KEYBOARD) => press(&[VK_LWIN, VK_CONTROL, VK_O]),
        MoreControl::Captions | MoreControl::Magnifier | MoreControl::Keyboard => {}
        MoreControl::EmptyBin if !on => unsafe {
            let quietly = SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND;
            SHEmptyRecycleBinW(None, None, quietly)
        }?,
        MoreControl::EmptyBin => {}
    }
    Ok(())
}

/// Tiles that do something once. The island gets out of the way first.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum TileAction {
    Screenshot,
    Record,
    Colour,
    CopyText,
    Cast,
    Project,
    Desktop,
    Dictate,
    Emoji,
    Calculator,
    TaskManager,
    Files,
    ScreenOff,
    Lock,
    Sleep,
    Restart,
    ShutDown,
}

#[tauri::command]
pub async fn run_tile_action(app: AppHandle, action: TileAction) -> std::result::Result<(), String> {
    let _ = app.emit("island:collapse", ());
    tokio::time::sleep(ISLAND_CLOSES).await;
    off_main(move || run(action)).await?.map_err(|e| e.message())
}

fn run(action: TileAction) -> Result<()> {
    match action {
        // "type=snapshot" is documented too, but opens nothing in current versions.
        TileAction::Screenshot => open("ms-screenclip:"),
        TileAction::Record => open("ms-screenclip:?type=recording"),
        TileAction::Colour => open("ms-screenclip:").and_then(|()| press_snipping_button(0)),
        TileAction::CopyText => open("ms-screenclip:").and_then(|()| press_snipping_button(1)),
        TileAction::Calculator => open("calc.exe"),
        TileAction::TaskManager => open("taskmgr.exe"),
        TileAction::Files => open("explorer.exe"),
        TileAction::Cast => Ok(press(&[VK_LWIN, VK_K])),
        TileAction::Project => Ok(press(&[VK_LWIN, VK_P])),
        TileAction::Desktop => Ok(press(&[VK_LWIN, VK_D])),
        // These two write where the cursor is, so the window it was in has to be in front again.
        TileAction::Dictate => {
            return_focus();
            Ok(press(&[VK_LWIN, VK_H]))
        }
        TileAction::Emoji => {
            return_focus();
            Ok(press(&[VK_LWIN, VK_OEM_PERIOD]))
        }
        TileAction::Lock => unsafe { LockWorkStation() },
        TileAction::ScreenOff => screen_off(),
        TileAction::Sleep => {
            sleep();
            Ok(())
        }
        TileAction::Restart => shut_down("/r"),
        TileAction::ShutDown => shut_down("/s"),
    }
}

fn open(what: &str) -> Result<()> {
    open_url(what, None::<&str>).map_err(|_| E_FAIL.into())
}

/// Presses the keys together, like a shortcut.
fn press(keys: &[VIRTUAL_KEY]) {
    let key = |&key: &VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key, dwFlags: flags, ..Default::default() } },
    };
    let down = keys.iter().map(|k| key(k, KEYBD_EVENT_FLAGS(0)));
    let up = keys.iter().rev().map(|k| key(k, KEYEVENTF_KEYUP));
    let inputs: Vec<INPUT> = down.chain(up).collect();
    unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
}

// ---------- Windows' own tools ----------

const CAPTIONS: PCWSTR = w!("LiveCaptionsDesktopWindow");
const MAGNIFIER: PCWSTR = w!("MagUIClass");
const KEYBOARD: PCWSTR = w!("OSKMainClass");

fn is_open(class: PCWSTR) -> bool {
    unsafe { FindWindowW(class, None) }.is_ok()
}

/// The colour picker and the text reader have no address of their own, only a button each in the
/// Snipping Tool: the colour first, then the text.
fn press_snipping_button(which: i32) -> Result<()> {
    unsafe {
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let id = VARIANT::from("AuxiliaryModeToolbarItemsButton");
        let is_button = uia.CreatePropertyCondition(UIA_AutomationIdPropertyId, &id)?;
        let anything = uia.CreateTrueCondition()?;
        let button = || -> Result<IUIAutomationElement> {
            let windows = uia.GetRootElement()?.FindAll(TreeScope_Children, &anything)?;
            for i in 0..windows.Length()? {
                let window = windows.GetElement(i)?;
                let path = query_process_exe_path(window.CurrentProcessId()? as u32);
                if path.is_some_and(|path| path.ends_with("SnippingTool.exe")) {
                    return window.FindAll(TreeScope_Descendants, &is_button)?.GetElement(which);
                }
            }
            Err(E_FAIL.into())
        };
        let began = Instant::now();
        loop {
            match button() {
                Ok(button) => {
                    let button: IUIAutomationInvokePattern =
                        button.GetCurrentPatternAs(UIA_InvokePatternId)?;
                    return button.Invoke();
                }
                Err(e) if began.elapsed() > TOOL_OPENS => return Err(e),
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
    }
}

// ---------- Any app ----------

#[derive(Debug, Serialize)]
pub struct InstalledApp {
    /// What Windows' own list of apps calls it.
    id: String,
    name: String,
}

const APPS: &str = r"shell:AppsFolder\";

/// Everything in the Start menu, by name.
#[tauri::command]
pub async fn get_installed_apps() -> std::result::Result<Vec<InstalledApp>, String> {
    off_main(|| unsafe { installed_apps() }).await?.map_err(|e| e.message())
}

unsafe fn installed_apps() -> Result<Vec<InstalledApp>> {
    let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
    let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
    let mut apps = Vec::new();
    loop {
        let mut item = [None];
        items.Next(&mut item, None)?;
        let [Some(item)] = item else { break };
        let text = |kind: SIGDN| -> Result<String> {
            let text = item.GetDisplayName(kind)?;
            let copy = text.to_string();
            CoTaskMemFree(Some(text.0.cast()));
            Ok(copy?)
        };
        if let (Ok(id), Ok(name)) = (text(SIGDN_PARENTRELATIVEPARSING), text(SIGDN_NORMALDISPLAY)) {
            apps.push(InstalledApp { id, name });
        }
    }
    apps.sort_by_cached_key(|app| app.name.to_lowercase());
    Ok(apps)
}

#[tauri::command]
pub async fn open_installed_app(app: AppHandle, id: String) -> std::result::Result<(), String> {
    let _ = app.emit("island:collapse", ());
    off_main(move || open(&format!("{APPS}{id}"))).await?.map_err(|e| e.message())
}

// ---------- Power ----------

fn monitor_off() {
    unsafe {
        let off = WPARAM(SC_MONITORPOWER as usize);
        SendMessageTimeoutW(HWND_BROADCAST, WM_SYSCOMMAND, off, LPARAM(2), SMTO_ABORTIFHUNG, 200, None);
    }
}

fn last_input() -> u32 {
    let mut last = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    let _ = unsafe { GetLastInputInfo(&mut last) };
    last.dwTime
}

/// On many laptops a dark screen means sleep, so the PC is held awake until somebody is back.
fn screen_off() -> Result<()> {
    let request = unsafe { power_request(w!("The screen was turned off in WindAI"))? };
    unsafe { PowerSetRequest(request.0, PowerRequestSystemRequired)? };
    monitor_off();
    std::thread::spawn(move || {
        let _request = request;
        let before = last_input();
        while last_input() == before {
            std::thread::sleep(Duration::from_secs(2));
        }
    });
    Ok(())
}

fn sleep() {
    let mut can = SYSTEM_POWER_CAPABILITIES::default();
    // Newer laptops have no other sleep than the one that begins with a dark screen.
    if unsafe { GetPwrCapabilities(&mut can) } && can.AoAc {
        monitor_off();
    } else {
        unsafe { SetSuspendState(false, false, false) };
    }
}

/// Without force, so an app with unsaved work can still hold it up.
fn shut_down(how: &str) -> Result<()> {
    std::process::Command::new("shutdown.exe")
        .args([how, "/t", "0"])
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn()
        .map(|_| ())
        .map_err(|_| E_FAIL.into())
}

// ---------- Airplane mode ----------

/// What Windows' own switch uses. Not documented, unchanged since Windows 8. Only the methods up to
/// the one needed here are listed.
#[windows_core::interface("db3afbfb-08e6-46c6-aa70-bf9a34c30ab7")]
unsafe trait IRadioManager: IUnknown {
    unsafe fn is_supported(&self) -> HRESULT;
    unsafe fn get_radios(&self) -> HRESULT;
    unsafe fn get_state(&self, on: *mut i32, other: *mut i32, reason: *mut i32) -> HRESULT;
    unsafe fn set_state(&self, on: i32) -> HRESULT;
}

const RADIO_MANAGER: GUID = GUID::from_u128(0x581333f6_28db_41be_bc7a_ff201f12f3f6);

unsafe fn radio_manager() -> Result<IRadioManager> {
    CoCreateInstance(&RADIO_MANAGER, None, CLSCTX_LOCAL_SERVER)
}

unsafe fn is_airplane_on() -> Result<bool> {
    let (mut radios, mut other, mut reason) = (1, 0, 0);
    radio_manager()?.get_state(&mut radios, &mut other, &mut reason).ok()?;
    Ok(radios == 0)
}

unsafe fn set_airplane(on: bool) -> Result<()> {
    radio_manager()?.set_state(i32::from(!on)).ok()
}

// ---------- Taskbar ----------

fn taskbar() -> APPBARDATA {
    APPBARDATA {
        cbSize: size_of::<APPBARDATA>() as u32,
        hWnd: unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.unwrap_or_default(),
        ..Default::default()
    }
}

fn is_taskbar_hidden() -> bool {
    unsafe { SHAppBarMessage(ABM_GETSTATE, &mut taskbar()) as u32 & ABS_AUTOHIDE != 0 }
}

fn hide_taskbar(on: bool) {
    let mut bar = taskbar();
    bar.lParam = LPARAM(if on { ABS_AUTOHIDE as isize } else { 0 });
    unsafe { SHAppBarMessage(ABM_SETSTATE, &mut bar) };
}

// ---------- Registry ----------

fn read_value(key: PCWSTR, name: PCWSTR) -> Option<Vec<u8>> {
    let mut data = vec![0u8; 1024];
    let mut size = data.len() as u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            name,
            RRF_RT_ANY,
            None,
            Some(data.as_mut_ptr().cast()),
            Some(&mut size),
        )
    }
    .ok()
    .ok()?;
    data.truncate(size as usize);
    Some(data)
}

fn write_value(key: PCWSTR, name: PCWSTR, kind: REG_VALUE_TYPE, data: &[u8]) -> Result<()> {
    let bytes = Some(data.as_ptr().cast());
    unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key, name, kind.0, bytes, data.len() as u32) }.ok()
}

// ---------- Night light ----------

/// Windows has no official way to switch it. This is where its own settings page keeps the state,
/// and Windows follows changes to it right away.
const NIGHT_LIGHT: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate");
/// How the state inside the saved value begins.
const STATE: [u8; 4] = [0x43, 0x42, 0x01, 0x00];
/// Follows it while the light is on.
const ON: [u8; 2] = [0x10, 0x00];

fn is_night_light_on(data: &[u8]) -> bool {
    let inner = data.windows(4).skip(1).position(|part| part == STATE);
    inner.is_some_and(|at| data[at + 5..].starts_with(&ON))
}

/// The state as Windows itself saves it; it only takes one with a newer time.
fn night_light_state(on: bool, now_ms: u64) -> Vec<u8> {
    let seconds = now_ms / 1000;
    let mut inner = STATE.to_vec();
    if on {
        inner.extend(ON);
    }
    inner.extend([0xD0, 0x0A, 0x02, 0xC6, 0x14]);
    inner.extend(varint((seconds + 11_644_473_600) * 10_000_000)); // since 1601, in 100 ns
    inner.push(0);
    let mut data = STATE.to_vec();
    data.extend([0x0A, 0x02, 0x01, 0x00, 0x2A, 0x06]);
    data.extend(varint(seconds));
    data.extend([0x2A, 0x2B, 0x0E, inner.len() as u8]);
    data.extend(inner);
    data.extend([0, 0, 0]);
    data
}

fn varint(mut value: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    while value >= 0x80 {
        bytes.push(value as u8 | 0x80);
        value >>= 7;
    }
    bytes.push(value as u8);
    bytes
}

fn set_night_light(on: bool) -> Result<()> {
    write_value(NIGHT_LIGHT, w!("Data"), REG_BINARY, &night_light_state(on, now_ms() as u64))
}

// ---------- Dark mode ----------

const COLOURS: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");

fn is_dark() -> bool {
    read_value(COLOURS, w!("AppsUseLightTheme")).is_some_and(|light| light == [0; 4])
}

fn set_dark(on: bool) -> Result<()> {
    let light = u32::from(!on).to_le_bytes();
    write_value(COLOURS, w!("AppsUseLightTheme"), REG_DWORD, &light)?;
    write_value(COLOURS, w!("SystemUsesLightTheme"), REG_DWORD, &light)?;
    let what = LPARAM(w!("ImmersiveColorSet").as_ptr() as isize);
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            what,
            SMTO_ABORTIFHUNG,
            200,
            None,
        );
    }
    Ok(())
}

// ---------- Speakers and microphone ----------

unsafe fn speakers() -> Option<IAudioEndpointVolume> {
    default_speakers().ok()?.Activate(CLSCTX_INPROC_SERVER, None).ok()
}

unsafe fn mic(role: ERole) -> Result<IAudioEndpointVolume> {
    let devices: IMMDeviceEnumerator =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
    devices.GetDefaultAudioEndpoint(eCapture, role)?.Activate(CLSCTX_INPROC_SERVER, None)
}

/// Calls can use another microphone than everything else, so it is off only when both are.
unsafe fn is_mic_on() -> Result<bool> {
    let on = |role| mic(role).and_then(|mic| mic.GetMute()).map(|muted| !muted.as_bool());
    Ok(on(eConsole)? || on(eCommunications)?)
}

unsafe fn set_mic(on: bool) -> Result<()> {
    mic(eConsole)?.SetMute(!on, std::ptr::null())?;
    mic(eCommunications)?.SetMute(!on, std::ptr::null())
}

// ---------- Staying awake ----------

/// Windows forgets the request when WindAI ends, so nothing stays switched on by accident.
struct Awake(HANDLE);

unsafe impl Send for Awake {}

impl Drop for Awake {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

static AWAKE: Mutex<Option<Awake>> = Mutex::new(None);

unsafe fn power_request(why: PCWSTR) -> Result<Awake> {
    let reason = REASON_CONTEXT {
        Version: POWER_REQUEST_CONTEXT_VERSION,
        Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
        Reason: REASON_CONTEXT_0 { SimpleReasonString: PWSTR(why.as_ptr().cast_mut()) },
    };
    Ok(Awake(PowerCreateRequest(&reason)?))
}

unsafe fn stay_awake(on: bool) -> Result<()> {
    let mut awake = AWAKE.lock().map_err(|_| Error::from(E_FAIL))?;
    if on == awake.is_some() {
        return Ok(());
    }
    if !on {
        *awake = None;
        return Ok(());
    }
    let request = power_request(w!("Stay awake is on in WindAI"))?;
    PowerSetRequest(request.0, PowerRequestDisplayRequired)?;
    PowerSetRequest(request.0, PowerRequestSystemRequired)?;
    *awake = Some(request);
    Ok(())
}

// ---------- Hotspot ----------

/// Shares the connection in use, so there is none while the PC is offline.
fn hotspot() -> Result<NetworkOperatorTetheringManager> {
    let connection = NetworkInformation::GetInternetConnectionProfile()?;
    NetworkOperatorTetheringManager::CreateFromConnectionProfile(&connection)
}

fn read_hotspot(hotspot: &NetworkOperatorTetheringManager) -> Result<Switch> {
    let on = hotspot.TetheringOperationalState()? == TetheringOperationalState::On;
    let name = || hotspot.GetCurrentAccessPointConfiguration().and_then(|now| now.Ssid());
    Ok(Switch { on, name: if on { name().ok().map(|name| name.to_string()) } else { None } })
}

fn set_hotspot(on: bool) -> Result<()> {
    let hotspot = hotspot()?;
    let change = if on { hotspot.StartTetheringAsync() } else { hotspot.StopTetheringAsync() };
    if change?.get()?.Status()? == TetheringOperationStatus::Success {
        Ok(())
    } else {
        Err(E_FAIL.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn night_light_is_saved_the_way_windows_does() {
        // What Windows 10 and 11 save themselves, only the times differ.
        let on = night_light_state(true, 1_604_172_800_000);
        assert_eq!(on.len(), 43);
        assert_eq!(on[..10], [0x43, 0x42, 1, 0, 0x0A, 2, 1, 0, 0x2A, 6]);
        assert_eq!(on[15..30], [0x2A, 0x2B, 0x0E, 0x15, 0x43, 0x42, 1, 0, 0x10, 0, 0xD0, 0x0A, 2, 0xC6, 0x14]);
        assert_eq!(on[39..], [0, 0, 0, 0]);
        let off = night_light_state(false, 1_604_172_800_000);
        assert_eq!((off.len(), off[18]), (41, 0x13));
        assert!(is_night_light_on(&on) && !is_night_light_on(&off));
        // Never used on this PC.
        assert!(!is_night_light_on(&[0x43, 0x42, 1, 0, 0x0A, 2, 1, 0, 0x2A, 0x2A, 0, 0, 0]));
        assert_eq!(varint(300), [0xAC, 0x02]);
    }

    /// Manual: switches each one over for a moment and back. Name them in WINDAI_TRY, like
    /// "Mic,DarkMode"; without it, it only reads.
    #[test]
    #[ignore]
    fn switches_over_and_back() {
        use MoreControl::*;
        let wanted = std::env::var("WINDAI_TRY").unwrap_or_default();
        tauri::async_runtime::block_on(off_main(move || {
            let on = |kind| read(kind).map(|switch| switch.on);
            for kind in [
                NightLight, DarkMode, Mic, StayAwake, Hotspot, Airplane, HideTaskbar, Mute,
                Captions, Keyboard, EmptyBin,
            ] {
                let name = format!("{kind:?}");
                let began = Instant::now();
                let before = on(kind);
                println!("{name}: {before:?}, read in {:?}", began.elapsed());
                let asked = kind != EmptyBin && wanted.split(',').any(|w| w == name);
                let Some(before) = before.filter(|_| asked) else { continue };
                let began = Instant::now();
                println!("  over: {:?} in {:?}", set(kind, !before), began.elapsed());
                std::thread::sleep(Duration::from_secs(3));
                println!("  now {:?}", on(kind));
                println!("  back: {:?}", set(kind, before));
                std::thread::sleep(Duration::from_secs(2));
                println!("  now {:?}", on(kind));
            }
        }))
        .unwrap();
    }

    /// Manual: does what WINDAI_TRY names, like "Colour,Cast", says what came to the front, and
    /// closes it again. Never name Lock, Sleep, Restart or ShutDown here by accident.
    #[test]
    #[ignore]
    fn does_what_a_tile_says() {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
        use TileAction::*;
        let wanted = std::env::var("WINDAI_TRY").unwrap_or_default();
        let front = || unsafe {
            let window = GetForegroundWindow();
            let mut owner = 0;
            GetWindowThreadProcessId(window, Some(&mut owner));
            let path = query_process_exe_path(owner).unwrap_or_default();
            (window, path.rsplit('\\').next().unwrap_or_default().to_string())
        };
        tauri::async_runtime::block_on(off_main(move || {
            for action in [Screenshot, Colour, CopyText, Cast, Project, Desktop, Calculator, TaskManager, Files] {
                let name = format!("{action:?}");
                if !wanted.split(',').any(|w| w == name) {
                    continue;
                }
                let before = front();
                let done = run(action);
                std::thread::sleep(Duration::from_millis(2500));
                let after = front();
                println!("{name}: {done:?}, in front: {} (before: {})", after.1, before.1);
                match action {
                    Desktop => press(&[VK_LWIN, VK_D]),
                    Calculator | TaskManager | Files if after.0 != before.0 => {
                        let _ = unsafe { PostMessageW(Some(after.0), WM_CLOSE, WPARAM(0), LPARAM(0)) };
                    }
                    _ => press(&[VK_ESCAPE]),
                }
                std::thread::sleep(Duration::from_millis(1200));
                println!("  afterwards: {}", front().1);
            }
        }))
        .unwrap();
    }

    /// Manual: the list behind "Any app", and whether its icons can be drawn.
    #[test]
    #[ignore]
    fn lists_the_apps_of_this_pc() {
        tauri::async_runtime::block_on(off_main(|| {
            let began = Instant::now();
            let apps = unsafe { installed_apps() }.unwrap();
            println!("{} apps in {:?}", apps.len(), began.elapsed());
            let began = Instant::now();
            let icons = apps.iter().take(20).filter(|app| {
                crate::shelf::thumbnail(&format!("{APPS}{}", app.id), 64, true).is_some()
            });
            println!("{} of 20 icons in {:?}", icons.count(), began.elapsed());
            assert!(apps.iter().all(|app| !app.id.is_empty() && !app.name.is_empty()));
        }))
        .unwrap();
    }
}
