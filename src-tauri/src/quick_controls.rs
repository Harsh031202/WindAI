//! The control center's switches and sliders: Wi-Fi and Bluetooth power, brightness and sound.

use std::collections::BTreeMap;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Once};
use std::time::Duration;

use serde::Serialize;
use tauri::State;
use windows::core::{w, IUnknown, IUnknown_Vtbl, Interface, Result, GUID, HRESULT, HSTRING, PCWSTR, PWSTR};
use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Devices::Display::{
    DISPLAYPOLICY_AC, DISPLAYPOLICY_DC, DISPLAY_BRIGHTNESS, IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS,
    IOCTL_VIDEO_QUERY_SUPPORTED_BRIGHTNESS, IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS,
};
use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL, S_OK};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{
    eCommunications, eConsole, eMultimedia, eRender, AudioSessionStateExpired,
    DigitalAudioDisplayDevice, ERole, EndpointFormFactor, Headphones, Headset,
    IAudioSessionControl2, IAudioSessionManager2, IMMDevice, IMMDeviceEnumerator,
    ISimpleAudioVolume, MMDeviceEnumerator, PKEY_AudioEndpoint_FormFactor, DEVICE_STATE_ACTIVE,
};
use windows::Win32::Storage::EnhancedStorage::PKEY_FileDescription;
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Com::StructuredStorage::{PropVariantToStringAlloc, PropVariantToUInt32};
use windows::Win32::System::Com::{
    CoCreateInstance, CoIncrementMTAUsage, CoTaskMemFree, CLSCTX_INPROC_SERVER, STGM_READ,
};
use windows::Win32::System::Power::{
    PowerGetActiveScheme, PowerSetActiveScheme, PowerWriteACValueIndex, PowerWriteDCValueIndex,
};
use windows::Win32::System::SystemServices::{
    GUID_DEVICE_POWER_POLICY_VIDEO_BRIGHTNESS, GUID_VIDEO_SUBGROUP,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};

use crate::desktop_media_fallback::query_process_exe_path;
use crate::icon_resolver::IconResolver;
use crate::music_pulse::default_speakers;
use crate::{bluetooth, wifi, AppState};

type Reply<T> = std::result::Result<T, String>;

const NO_SCREEN: &str = "This screen's brightness can't be changed";

/// Runs Windows calls that can block on a worker thread where COM is ready to use.
pub async fn off_main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Reply<T> {
    static COM: Once = Once::new();
    COM.call_once(|| {
        let _ = unsafe { CoIncrementMTAUsage() };
    });
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
pub struct Switch {
    pub on: bool,
    /// The network or device in use.
    pub name: Option<String>,
}

/// Anything this PC does not have is `None`.
#[derive(Debug, Serialize)]
pub struct ControlState {
    wifi: Option<Switch>,
    bluetooth: Option<Switch>,
    brightness: Option<u8>,
    volume: Option<u8>,
}

#[tauri::command]
pub async fn get_control_state() -> Reply<ControlState> {
    off_main(read_state).await
}

fn read_state() -> ControlState {
    let radios = radios();
    let switch = |kind: RadioKind, name: fn() -> Option<String>| {
        let radio = radios.iter().find(|r| r.Kind() == Ok(kind))?;
        let on = radio.State() == Ok(RadioState::On);
        Some(Switch { on, name: if on { name() } else { None } })
    };
    ControlState {
        wifi: switch(RadioKind::WiFi, wifi::connected_name),
        bluetooth: switch(RadioKind::Bluetooth, bluetooth::connected_name),
        brightness: brightness().ok(),
        volume: unsafe { speaker_volume() }.ok(),
    }
}

fn radios() -> Vec<Radio> {
    Radio::GetRadiosAsync()
        .and_then(|found| found.get())
        .map(|found| found.into_iter().collect())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn set_radio(kind: String, on: bool) -> Reply<()> {
    let kind = match kind.as_str() {
        "wifi" => RadioKind::WiFi,
        "bluetooth" => RadioKind::Bluetooth,
        _ => return Err("unknown switch".into()),
    };
    off_main(move || switch_radios(kind, on)).await?
}

fn switch_radios(kind: RadioKind, on: bool) -> Reply<()> {
    // Windows wants to be asked before, and may ask the user the first time.
    allowed(Radio::RequestAccessAsync().and_then(|asked| asked.get()))?;
    let mut found = radios();
    found.retain(|radio| radio.Kind() == Ok(kind));
    if found.is_empty() {
        return Err("not on this PC".into());
    }
    let to = if on { RadioState::On } else { RadioState::Off };
    // A PC can have a second one on USB.
    found.iter().try_for_each(|radio| allowed(radio.SetStateAsync(to).and_then(|set| set.get())))
}

fn allowed(answer: Result<RadioAccessStatus>) -> Reply<()> {
    match answer {
        Ok(RadioAccessStatus::Allowed) => Ok(()),
        Ok(_) => Err("not allowed. See Privacy, Radios in Windows’ settings".into()),
        Err(e) => Err(e.message()),
    }
}

/// The built-in screen. Monitors on a cable do not answer here.
struct Screen(HANDLE);

impl Drop for Screen {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

impl Screen {
    fn open() -> Result<Self> {
        unsafe {
            CreateFileW(
                w!(r"\\.\LCD"),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        }
        .map(Self)
    }

    /// Returns how many bytes of `answer` were filled.
    fn ask<T: Copy>(&self, code: u32, question: &[DISPLAY_BRIGHTNESS], answer: &mut [T]) -> Result<usize> {
        let mut filled = 0;
        unsafe {
            DeviceIoControl(
                self.0,
                code,
                Some(question.as_ptr().cast::<c_void>()),
                size_of_val(question) as u32,
                Some(answer.as_mut_ptr().cast::<c_void>()),
                size_of_val(answer) as u32,
                Some(&mut filled),
                None,
            )?;
        }
        Ok(filled as usize)
    }
}

fn brightness() -> Result<u8> {
    let mut now = [DISPLAY_BRIGHTNESS::default()];
    Screen::open()?.ask(IOCTL_VIDEO_QUERY_DISPLAY_BRIGHTNESS, &[], &mut now)?;
    let on_battery = u32::from(now[0].ucDisplayPolicy) == DISPLAYPOLICY_DC;
    Ok(if on_battery { now[0].ucDCBrightness } else { now[0].ucACBrightness })
}

#[tauri::command]
pub async fn set_brightness(percent: u8) -> Reply<()> {
    static NEWEST: AtomicU32 = AtomicU32::new(0);
    let me = NEWEST.fetch_add(1, Ordering::SeqCst) + 1;
    let level = off_main(move || set_level(percent)).await?.map_err(|e| e.message())?;
    // Windows copies every change into its power plan and back, a moment late, so during a quick
    // slide an older one can win. The plan itself has the last word, but takes about 0.3 s to
    // change: it gets only the value the slide ended on.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        if NEWEST.load(Ordering::SeqCst) == me {
            let _ = off_main(move || unsafe { keep_level(level) }).await;
        }
    });
    Ok(())
}

/// Returns the level it took, the closest one this screen has.
fn set_level(percent: u8) -> Result<u8> {
    let screen = Screen::open()?;
    let mut levels = [0u8; 256];
    let count = screen.ask(IOCTL_VIDEO_QUERY_SUPPORTED_BRIGHTNESS, &[], &mut levels)?;
    let level = nearest(&levels[..count], percent);
    // Plugged in and on battery together, like Windows' own slider.
    let wanted = DISPLAY_BRIGHTNESS {
        ucDisplayPolicy: (DISPLAYPOLICY_AC | DISPLAYPOLICY_DC) as u8,
        ucACBrightness: level,
        ucDCBrightness: level,
    };
    screen.ask::<u8>(IOCTL_VIDEO_SET_DISPLAY_BRIGHTNESS, &[wanted], &mut [])?;
    Ok(level)
}

unsafe fn keep_level(level: u8) {
    let group: Option<*const GUID> = Some(&GUID_VIDEO_SUBGROUP);
    let setting: Option<*const GUID> = Some(&GUID_DEVICE_POWER_POLICY_VIDEO_BRIGHTNESS);
    let mut plan = std::ptr::null_mut();
    if PowerGetActiveScheme(None, &mut plan).is_ok() {
        let _ = PowerWriteACValueIndex(None, plan, group, setting, level.into());
        let _ = PowerWriteDCValueIndex(None, plan, group, setting, level.into());
        let _ = PowerSetActiveScheme(None, Some(plan));
        LocalFree(Some(HLOCAL(plan.cast())));
    }
}

/// Screens support anything from about ten to a hundred levels.
fn nearest(levels: &[u8], percent: u8) -> u8 {
    levels.iter().copied().min_by_key(|level| level.abs_diff(percent)).unwrap_or(percent)
}

fn to_percent(scalar: f32) -> u8 {
    (scalar.clamp(0.0, 1.0) * 100.0).round() as u8
}

/// Muted counts as 0.
unsafe fn speaker_volume() -> Result<u8> {
    let speakers: IAudioEndpointVolume = default_speakers()?.Activate(CLSCTX_INPROC_SERVER, None)?;
    if speakers.GetMute()?.as_bool() {
        return Ok(0);
    }
    speakers.GetMasterVolumeLevelScalar().map(to_percent)
}

#[tauri::command]
pub async fn set_volume(percent: u8) -> Reply<()> {
    off_main(move || unsafe {
        let speakers: IAudioEndpointVolume =
            default_speakers()?.Activate(CLSCTX_INPROC_SERVER, None)?;
        let scalar = f32::from(percent.min(100)) / 100.0;
        speakers.SetMasterVolumeLevelScalar(scalar, std::ptr::null())?;
        if percent > 0 {
            speakers.SetMute(false, std::ptr::null())?;
        }
        Ok(())
    })
    .await?
    .map_err(|e: windows::core::Error| e.message())
}

fn step(from: u8, by: i8) -> u8 {
    from.saturating_add_signed(by).min(100)
}

/// Returns the new volume.
pub async fn step_volume(by: i8) -> Reply<u8> {
    let now = off_main(|| unsafe {
        let speakers: IAudioEndpointVolume = default_speakers()?.Activate(CLSCTX_INPROC_SERVER, None)?;
        speakers.GetMasterVolumeLevelScalar().map(to_percent)
    })
    .await?
    .map_err(|e: windows::core::Error| e.message())?;
    let next = step(now, by);
    set_volume(next).await.map(|()| next)
}

/// Returns the new brightness.
pub async fn step_brightness(by: i8) -> Reply<u8> {
    let next = step(off_main(brightness).await?.map_err(|_| NO_SCREEN)?, by);
    set_brightness(next).await.map(|()| next)
}

pub async fn set_mute(on: bool) -> Reply<()> {
    off_main(move || unsafe {
        let speakers: IAudioEndpointVolume = default_speakers()?.Activate(CLSCTX_INPROC_SERVER, None)?;
        speakers.SetMute(on, std::ptr::null())
    })
    .await?
    .map_err(|e| e.message())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundOutput {
    id: String,
    name: String,
    kind: &'static str,
    in_use: bool,
}

/// Everything that can play sound right now, under the names Windows shows.
#[tauri::command]
pub async fn get_sound_outputs() -> Reply<Vec<SoundOutput>> {
    off_main(|| unsafe { sound_outputs() }).await?.map_err(|e| e.message())
}

unsafe fn sound_outputs() -> Result<Vec<SoundOutput>> {
    let id_of = |device: &IMMDevice| device.GetId().ok().and_then(|id| take_text(id));
    let in_use = default_speakers().ok().and_then(|device| id_of(&device));
    let devices: IMMDeviceEnumerator =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
    let found = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
    let mut outputs = Vec::new();
    for i in 0..found.GetCount()? {
        let device = found.Item(i)?;
        let Some(id) = id_of(&device) else { continue };
        let about = device.OpenPropertyStore(STGM_READ)?;
        let name = PropVariantToStringAlloc(&about.GetValue(&PKEY_Device_FriendlyName)?)?;
        let form = about
            .GetValue(&PKEY_AudioEndpoint_FormFactor)
            .and_then(|form| PropVariantToUInt32(&form))
            .map(|form| EndpointFormFactor(form as i32));
        let kind = match form {
            Ok(form) if form == Headphones || form == Headset => "headphones",
            Ok(form) if form == DigitalAudioDisplayDevice => "screen",
            _ => "speakers",
        };
        let in_use = in_use.as_ref() == Some(&id);
        outputs.push(SoundOutput { id, name: take_text(name).unwrap_or_default(), kind, in_use });
    }
    Ok(outputs)
}

/// The part of Windows its own sound settings use. Microsoft does not document it, but it has not
/// changed since Windows 7. Only the methods up to the one needed here are listed.
#[windows_core::interface("f8679f50-850a-41cf-9c72-430f290290c8")]
unsafe trait IPolicyConfig: IUnknown {
    unsafe fn get_mix_format(&self) -> HRESULT;
    unsafe fn get_device_format(&self) -> HRESULT;
    unsafe fn reset_device_format(&self) -> HRESULT;
    unsafe fn set_device_format(&self) -> HRESULT;
    unsafe fn get_processing_period(&self) -> HRESULT;
    unsafe fn set_processing_period(&self) -> HRESULT;
    unsafe fn get_share_mode(&self) -> HRESULT;
    unsafe fn set_share_mode(&self) -> HRESULT;
    unsafe fn get_property_value(&self) -> HRESULT;
    unsafe fn set_property_value(&self) -> HRESULT;
    unsafe fn set_default_endpoint(&self, id: PCWSTR, role: ERole) -> HRESULT;
}

const POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

/// Sends all sound there, calls included.
#[tauri::command]
pub async fn set_sound_output(id: String) -> Reply<()> {
    off_main(move || unsafe {
        let policy: IPolicyConfig = CoCreateInstance(&POLICY_CONFIG, None, CLSCTX_INPROC_SERVER)?;
        let id = HSTRING::from(id);
        for role in [eConsole, eMultimedia, eCommunications] {
            policy.set_default_endpoint(PCWSTR(id.as_ptr()), role).ok()?;
        }
        Ok(())
    })
    .await?
    .map_err(|e: windows::core::Error| e.message())
}

const SYSTEM_SOUNDS: &str = "system-sounds";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVolume {
    /// The program's path, or `system-sounds`.
    id: String,
    name: String,
    icon_data_url: Option<String>,
    volume: u8,
}

/// Every open sound stream with the id of its app. One app can have several.
unsafe fn sound_streams() -> Result<Vec<(String, ISimpleAudioVolume)>> {
    let manager: IAudioSessionManager2 = default_speakers()?.Activate(CLSCTX_INPROC_SERVER, None)?;
    let sessions = manager.GetSessionEnumerator()?;
    let mut streams = Vec::new();
    for i in 0..sessions.GetCount()? {
        let Ok(session) = sessions.GetSession(i) else { continue };
        if session.GetState().ok() == Some(AudioSessionStateExpired) {
            continue;
        }
        let Ok(control) = session.cast::<IAudioSessionControl2>() else { continue };
        let app = if control.IsSystemSoundsSession() == S_OK {
            Some(SYSTEM_SOUNDS.to_string())
        } else {
            control.GetProcessId().ok().and_then(query_process_exe_path)
        };
        if let (Some(app), Ok(volume)) = (app, session.cast()) {
            streams.push((app, volume));
        }
    }
    Ok(streams)
}

/// Every app with an open sound stream, system sounds first.
#[tauri::command]
pub async fn get_app_volumes(state: State<'_, AppState>) -> Reply<Vec<AppVolume>> {
    let icons = Arc::clone(&state.icon_resolver);
    off_main(move || unsafe { app_volumes(&icons) }).await
}

unsafe fn app_volumes(icons: &Arc<IconResolver>) -> Vec<AppVolume> {
    let mut loudest = BTreeMap::<String, u8>::new();
    for (app, stream) in sound_streams().unwrap_or_default() {
        let muted = stream.GetMute().is_ok_and(|m| m.as_bool());
        let volume = if muted { 0 } else { stream.GetMasterVolume().map(to_percent).unwrap_or(0) };
        let known = loudest.entry(app).or_default();
        *known = volume.max(*known);
    }
    let mut apps: Vec<AppVolume> = loudest
        .into_iter()
        .map(|(id, volume)| {
            if id == SYSTEM_SOUNDS {
                return AppVolume { id, name: "System sounds".into(), icon_data_url: None, volume };
            }
            let exe = PathBuf::from(&id);
            let icon_data_url = icons.get_cached_exe_icon(&exe);
            let name = program_name(&exe);
            if icon_data_url.is_none() {
                icons.request_exe_icon(exe); // ready for one of the next readings
            }
            AppVolume { id, name, icon_data_url, volume }
        })
        .collect();
    apps.sort_by_key(|app| (app.id != SYSTEM_SOUNDS, app.name.to_lowercase()));
    apps
}

/// For text that Windows leaves for us to free.
unsafe fn take_text(text: PWSTR) -> Option<String> {
    let copy = text.to_string().ok();
    CoTaskMemFree(Some(text.0.cast()));
    copy
}

/// "Google Chrome" for `chrome.exe`; the file's own name if it has no description.
unsafe fn program_name(exe: &Path) -> String {
    let described = SHCreateItemFromParsingName::<_, _, IShellItem2>(&HSTRING::from(exe), None)
        .and_then(|item| item.GetString(&PKEY_FileDescription))
        .ok()
        .and_then(|text| take_text(text));
    described
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| exe.file_stem().unwrap_or_default().to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn set_app_volume(id: String, percent: u8) -> Reply<()> {
    off_main(move || unsafe {
        let scalar = f32::from(percent.min(100)) / 100.0;
        for (app, stream) in sound_streams()? {
            if app == id {
                stream.SetMasterVolume(scalar, std::ptr::null())?;
                if percent > 0 {
                    stream.SetMute(false, std::ptr::null())?;
                }
            }
        }
        Ok(())
    })
    .await?
    .map_err(|e: windows::core::Error| e.message())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Changes nothing: switches on what is on already.
    #[test]
    #[ignore = "depends on the PC"]
    fn radios_can_be_switched() {
        for radio in radios() {
            println!("{:?} {:?} {:?}", radio.Name(), radio.Kind(), radio.State());
        }
        println!("{:?}", Radio::RequestAccessAsync().unwrap().get());
        for kind in [RadioKind::WiFi, RadioKind::Bluetooth] {
            if radios().iter().any(|radio| radio.Kind() == Ok(kind) && radio.State() == Ok(RadioState::On)) {
                assert_eq!(switch_radios(kind, true), Ok(()));
            }
        }
    }

    #[test]
    fn steps_stay_between_0_and_100() {
        assert_eq!((step(95, 10), step(5, -10), step(40, 10)), (100, 0, 50));
    }

    #[test]
    fn brightness_goes_to_the_closest_level_the_screen_has() {
        assert_eq!(nearest(&[0, 25, 50, 75, 100], 60), 50);
        assert_eq!(nearest(&[0, 25, 50, 75, 100], 90), 100);
        assert_eq!(nearest(&[], 42), 42);
        assert_eq!(to_percent(0.456), 46);
        assert_eq!(to_percent(1.2), 100);
    }

    /// Manual: prints what this PC reports and how long it takes. Changes nothing.
    #[test]
    #[ignore]
    fn reads_this_pc() {
        tauri::async_runtime::block_on(async {
            for _ in 0..3 {
                let began = std::time::Instant::now();
                let state = off_main(read_state).await.unwrap();
                let hidden = |s: &Option<Switch>| {
                    s.as_ref().map(|s| (s.on, s.name.as_ref().map(|n| n.chars().count())))
                };
                println!(
                    "wifi {:?}, bluetooth {:?}, brightness {:?}, volume {:?} in {:?}",
                    hidden(&state.wifi),
                    hidden(&state.bluetooth),
                    state.brightness,
                    state.volume,
                    began.elapsed()
                );
            }
            let icons = IconResolver::new();
            for _ in 0..3 {
                let icons = Arc::clone(&icons);
                let began = std::time::Instant::now();
                let apps = off_main(move || unsafe { app_volumes(&icons) }).await.unwrap();
                let took = began.elapsed();
                let icon_count = apps.iter().filter(|app| app.icon_data_url.is_some()).count();
                println!("{} apps, {icon_count} icons in {took:?}", apps.len());
                std::thread::sleep(std::time::Duration::from_millis(700));
            }
        });
    }

    /// Manual: picks the output that is in use anyway, so nothing changes, and one that is not there.
    #[test]
    #[ignore]
    fn picks_the_sound_output_in_use() {
        tauri::async_runtime::block_on(async {
            let before = get_sound_outputs().await.unwrap();
            for output in &before {
                println!("{} {}: {}", if output.in_use { "->" } else { "  " }, output.kind, output.name);
            }
            let used = before.iter().find(|o| o.in_use).expect("one is in use").id.clone();
            set_sound_output(used.clone()).await.unwrap();
            assert!(set_sound_output("not there".into()).await.is_err());
            let after = get_sound_outputs().await.unwrap();
            assert_eq!(after.iter().find(|o| o.in_use).map(|o| &o.id), Some(&used));
        });
    }

    /// Manual: slides brightness and sound quickly and checks that Windows ends on the last value.
    /// Everything is back where it was afterwards.
    #[test]
    #[ignore]
    fn quick_slides_end_on_the_last_value() {
        tauri::async_runtime::block_on(async {
            let before = off_main(read_state).await.unwrap();
            let settle = || tokio::time::sleep(Duration::from_millis(1200));
            if let Some(was) = before.brightness {
                for round in 0..4 {
                    for step in [1, 3, 5, 3, 6, 2, 4, 0] {
                        set_brightness(was.saturating_sub(step)).await.unwrap();
                        tokio::time::sleep(Duration::from_millis(round * 12)).await;
                    }
                    settle().await;
                    let now = off_main(brightness).await.unwrap().unwrap();
                    println!("brightness ended on {now}, wanted {was}");
                    assert_eq!(now, was);
                }
            }
            if let Some(was) = before.volume.filter(|v| *v > 0) {
                for step in [1, 3, 2, 0] {
                    set_volume(was.saturating_sub(step).max(1)).await.unwrap();
                }
                let now = off_main(|| unsafe { speaker_volume() }).await.unwrap().unwrap();
                println!("volume ended on {now}, wanted {was}");
                assert_eq!(now, was);
            }
        });
    }
}
