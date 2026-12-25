//! Bluetooth devices around: finding, pairing and connecting them.

use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use windows::core::{h, Interface, Result, GUID, HSTRING, PCWSTR};
use windows::Devices::Bluetooth::{
    BluetoothConnectionStatus, BluetoothDevice, BluetoothLEDevice,
};
use windows::Devices::Enumeration::{
    DeviceInformation, DeviceInformationCustomPairing, DeviceInformationKind,
    DeviceInformationUpdate, DevicePairingKinds, DevicePairingRequestedEventArgs,
    DevicePairingResultStatus, DeviceWatcher,
};
use windows::Foundation::{Deferral, IPropertyValue, TypedEventHandler};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_ContainerId;
use windows::Win32::Media::Audio::{
    eAll, IDeviceTopology, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE,
    DEVICE_STATEMASK_ALL,
};
use windows::Win32::Media::KernelStreaming::{
    IKsControl, KSIDENTIFIER, KSIDENTIFIER_0, KSIDENTIFIER_0_0, KSPROPERTY_ONESHOT_DISCONNECT,
    KSPROPERTY_ONESHOT_RECONNECT, KSPROPERTY_TYPE_GET, KSPROPSETID_BtAudio,
};
use windows::Win32::System::Com::StructuredStorage::PropVariantToGUID;
use windows::Win32::System::Com::{
    CoCreateInstance, CoTaskMemFree, CLSCTX_INPROC_SERVER, STGM_READ,
};
use windows_collections::IIterable;
use windows_future::AsyncStatus;

use crate::quick_controls::off_main;

const CLASSIC: &str = "{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}";
const LOW_ENERGY: &str = "{bb7bb05e-5972-42b5-94fc-76eaa7084d49}";

const PROTOCOL: &str = "System.Devices.Aep.ProtocolId";
const ADDRESS: &str = "System.Devices.Aep.DeviceAddress";
const CONTAINER: &str = "System.Devices.Aep.ContainerId";
const CONNECTED: &str = "System.Devices.Aep.IsConnected";
const PAIRED: &str = "System.Devices.Aep.IsPaired";
const CAN_PAIR: &str = "System.Devices.Aep.CanPair";
const CLASS_MAJOR: &str = "System.Devices.Aep.Bluetooth.Cod.Major";
const CLASS_MINOR: &str = "System.Devices.Aep.Bluetooth.Cod.Minor";
const LOOKS_LIKE: &str = "System.Devices.Aep.Bluetooth.Le.Appearance.Category";

fn details() -> IIterable<HSTRING> {
    [
        PROTOCOL, ADDRESS, CONTAINER, CONNECTED, PAIRED, CAN_PAIR, CLASS_MAJOR, CLASS_MINOR,
        LOOKS_LIKE,
    ]
    .map(HSTRING::from)
    .to_vec()
    .into()
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Audio,
    Phone,
    Computer,
    Tv,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Device {
    id: String,
    name: String,
    kind: Kind,
    paired: bool,
    connected: bool,
}

/// Windows lists a device twice if it speaks both kinds of Bluetooth.
#[derive(Debug)]
struct Entry {
    device: Device,
    /// The same for both entries of one device.
    owner: String,
    classic: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
struct Around {
    devices: Vec<Device>,
    searching: bool,
}

#[derive(Debug, Clone, Serialize)]
struct Code {
    code: String,
    /// The user has to say whether the device shows the same code. Otherwise it is typed there.
    compare: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome {
    Connected,
    /// Paired, but not connected yet.
    Paired,
    Failed,
}

struct Found {
    app: AppHandle,
    /// Devices in the order they turned up, and whether Windows is still looking. None once stopped.
    state: Mutex<Option<(Vec<DeviceInformation>, bool)>>,
}

struct Search {
    watcher: DeviceWatcher,
    found: Arc<Found>,
}

static SEARCH: Mutex<Option<Search>> = Mutex::new(None);
/// Leads to the pairing or connecting that is going on.
static ANSWERS: Mutex<Option<Sender<bool>>> = Mutex::new(None);

fn lock<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Starts (or restarts) looking for devices, or stops. Sends `bluetooth:devices` whenever the list changes.
#[tauri::command]
pub async fn watch_bluetooth(app: AppHandle, on: bool) -> std::result::Result<(), String> {
    off_main(move || {
        stop_search();
        if on {
            *lock(&SEARCH) = Some(start_search(app)?);
        }
        Ok(())
    })
    .await?
    .map_err(|e: windows::core::Error| e.message())
}

/// Connects a device, after pairing with it if that has not happened yet.
#[tauri::command]
pub async fn connect_bluetooth(
    app: AppHandle,
    id: String,
) -> std::result::Result<Outcome, String> {
    let (to, answers) = channel();
    *lock(&ANSWERS) = Some(to); // an earlier attempt loses its end of the line and stops
    off_main(move || connect(&app, &id, &answers)).await?.map_err(|e| e.message())
}

/// Says whether the device shows the same code. "No" also ends whatever is going on.
#[tauri::command]
pub fn answer_bluetooth(yes: bool) {
    if let Some(to) = lock(&ANSWERS).as_ref() {
        let _ = to.send(yes);
    }
}

/// Only sound devices can be disconnected from this side.
#[tauri::command]
pub async fn disconnect_bluetooth(id: String) -> std::result::Result<bool, String> {
    off_main(move || unsafe { switch_sound(&look_up(&id)?, false) })
        .await?
        .map_err(|e| e.message())
}

/// The device in use, headphones and speakers first.
pub fn connected_name() -> Option<String> {
    let connected = BluetoothConnectionStatus::Connected;
    let mut entries = Vec::new();
    for selector in [
        BluetoothDevice::GetDeviceSelectorFromConnectionStatus(connected),
        BluetoothLEDevice::GetDeviceSelectorFromConnectionStatus(connected),
    ] {
        let found = selector
            .and_then(|s| {
                DeviceInformation::FindAllAsyncAqsFilterAndAdditionalProperties(&s, &details())
            })
            .and_then(|search| search.get());
        entries.extend(found.into_iter().flatten().filter_map(|info| read(&info)));
    }
    let devices = merge(entries);
    let mut in_use = devices.iter().filter(|d| d.connected);
    let sound = in_use.clone().find(|d| d.kind == Kind::Audio);
    sound.or_else(|| in_use.next()).map(|d| d.name.clone())
}

fn start_search(app: AppHandle) -> Result<Search> {
    let filter = format!("{PROTOCOL}:=\"{CLASSIC}\" OR {PROTOCOL}:=\"{LOW_ENERGY}\"");
    let watcher = DeviceInformation::CreateWatcherWithKindAqsFilterAndAdditionalProperties(
        &HSTRING::from(filter),
        &details(),
        DeviceInformationKind::AssociationEndpoint,
    )?;
    let found = Arc::new(Found { app, state: Mutex::new(Some((Vec::new(), true))) });

    let to = Arc::clone(&found);
    watcher.Added(&TypedEventHandler::<DeviceWatcher, DeviceInformation>::new(move |_, info| {
        let info = info.ok()?.clone();
        to.change(|devices, _| devices.push(info));
        Ok(())
    }))?;
    let to = Arc::clone(&found);
    let updated = move |_: windows::core::Ref<DeviceWatcher>,
                        news: windows::core::Ref<DeviceInformationUpdate>| {
        let news = news.ok()?;
        let id = news.Id()?;
        to.change(|devices, _| {
            if let Some(device) = devices.iter().find(|d| d.Id().is_ok_and(|known| known == id)) {
                let _ = device.Update(news);
            }
        });
        Ok(())
    };
    watcher.Updated(&TypedEventHandler::new(updated))?;
    let to = Arc::clone(&found);
    let removed = move |_: windows::core::Ref<DeviceWatcher>,
                        news: windows::core::Ref<DeviceInformationUpdate>| {
        let id = news.ok()?.Id()?;
        to.change(|devices, _| devices.retain(|d| !d.Id().is_ok_and(|known| known == id)));
        Ok(())
    };
    watcher.Removed(&TypedEventHandler::new(removed))?;
    let to = Arc::clone(&found);
    watcher.EnumerationCompleted(&TypedEventHandler::new(move |_, _| {
        to.change(|_, searching| *searching = false);
        Ok(())
    }))?;

    watcher.Start()?;
    Ok(Search { watcher, found })
}

fn stop_search() {
    if let Some(search) = lock(&SEARCH).take() {
        *lock(&search.found.state) = None;
        let _ = search.watcher.Stop();
    }
}

impl Found {
    fn change(&self, edit: impl FnOnce(&mut Vec<DeviceInformation>, &mut bool)) {
        let mut state = lock(&self.state);
        let Some((devices, searching)) = state.as_mut() else { return };
        let before = around(devices, *searching);
        edit(devices, searching);
        let now = around(devices, *searching);
        if now != before {
            let _ = self.app.emit_to("main", "bluetooth:devices", now);
        }
    }
}

fn around(devices: &[DeviceInformation], searching: bool) -> Around {
    Around { devices: merge(devices.iter().filter_map(read).collect()), searching }
}

/// None for devices without a name and for those that cannot be paired.
fn read(info: &DeviceInformation) -> Option<Entry> {
    let name = info.Name().ok()?.to_string_lossy().trim().to_string();
    let id = info.Id().ok()?.to_string_lossy();
    let details = info.Properties().ok()?;
    let value = |name: &str| {
        details.Lookup(&HSTRING::from(name)).and_then(|v| v.cast::<IPropertyValue>()).ok()
    };
    let yes = |name: &str| value(name).is_some_and(|v| v.GetBoolean() == Ok(true));
    let number = |name: &str| value(name).and_then(|v| v.GetUInt32().ok());

    let paired = yes(PAIRED);
    if name.is_empty() || !(paired || yes(CAN_PAIR)) {
        return None;
    }
    let owner = container(info)
        .map(|guid| format!("{guid:?}"))
        .or_else(|| Some(value(ADDRESS)?.GetString().ok()?.to_string_lossy()))
        .unwrap_or_else(|| id.clone());
    let kind = kind_of(number(CLASS_MAJOR), number(CLASS_MINOR), number(LOOKS_LIKE));
    let classic = value(CLASS_MAJOR).is_some();
    Some(Entry { device: Device { id, name, kind, paired, connected: yes(CONNECTED) }, owner, classic })
}

fn container(info: &DeviceInformation) -> Option<GUID> {
    let id = info.Properties().ok()?.Lookup(&HSTRING::from(CONTAINER)).ok()?;
    id.cast::<IPropertyValue>().ok()?.GetGuid().ok().filter(|guid| *guid != GUID::zeroed())
}

/// From the numbers every device announces: its class, or its appearance for low energy ones.
fn kind_of(major: Option<u32>, minor: Option<u32>, appearance: Option<u32>) -> Kind {
    match (major, minor.unwrap_or(0)) {
        (Some(1), _) => return Kind::Computer,
        (Some(2), _) => return Kind::Phone,
        (Some(4), 9 | 11 | 14 | 15) => return Kind::Tv, // set-top box, recorder, screens
        (Some(4), 12 | 13 | 16 | 18) => return Kind::Other, // cameras, toys
        (Some(4), _) => return Kind::Audio,
        _ => {}
    }
    match appearance {
        Some(1) => Kind::Phone,
        Some(2) => Kind::Computer,
        Some(5 | 0x28) => Kind::Tv,
        Some(0x21 | 0x22 | 0x25 | 0x27 | 0x29) => Kind::Audio,
        _ => Kind::Other,
    }
}

/// One row per device: connected ones first, then paired ones, otherwise in the order they came.
fn merge(entries: Vec<Entry>) -> Vec<Device> {
    let rank = |e: &Entry| (e.device.paired, e.classic);
    let mut merged: Vec<Entry> = Vec::new();
    for mut entry in entries {
        let Some(known) = merged.iter_mut().find(|k| k.owner == entry.owner) else {
            merged.push(entry);
            continue;
        };
        if rank(&entry) > rank(known) {
            std::mem::swap(known, &mut entry);
        }
        known.device.connected |= entry.device.connected;
        if known.device.kind == Kind::Other {
            known.device.kind = entry.device.kind;
        }
    }
    let extra: Vec<bool> = merged.iter().map(|e| is_extra_signal(e, &merged)).collect();
    let mut devices: Vec<Device> =
        merged.into_iter().zip(extra).filter(|(_, extra)| !extra).map(|(e, _)| e.device).collect();
    devices.sort_by_key(|d| (!d.connected, !d.paired));
    devices
}

/// Earbuds also send low energy signals under other addresses: one from the second bud, and one
/// for Google Fast Pair. Only names tell that they belong to a device that is listed anyway.
fn is_extra_signal(entry: &Entry, all: &[Entry]) -> bool {
    if entry.device.paired || entry.classic {
        return false;
    }
    let name = &entry.device.name;
    match name.strip_suffix("-GFP") {
        Some(owner) => all.iter().any(|other| other.device.name == owner),
        // Two low energy devices with one name can be two real ones, such as two mice.
        None => all.iter().any(|other| other.classic && other.device.name == *name),
    }
}

fn look_up(id: &str) -> Result<DeviceInformation> {
    DeviceInformation::CreateFromIdAsyncWithKindAndAdditionalProperties(
        &HSTRING::from(id),
        &details(),
        DeviceInformationKind::AssociationEndpoint,
    )?
    .get()
}

fn connect(app: &AppHandle, id: &str, answers: &Receiver<bool>) -> Result<Outcome> {
    let known = lock(&SEARCH).as_ref().and_then(|search| {
        let state = lock(&search.found.state);
        let (devices, _) = state.as_ref()?;
        devices.iter().find(|d| d.Id().is_ok_and(|known| known == id)).cloned()
    });
    stop_search(); // looking around makes connecting slow
    let info = known.map_or_else(|| look_up(id), Ok)?;

    let new = !info.Pairing()?.IsPaired()?;
    if new {
        if !pair(app, &info, answers)? {
            return Ok(Outcome::Failed);
        }
        // Most devices connect by themselves right after pairing.
        if wait_until_connected(id, answers, Duration::from_secs(10)) {
            return Ok(Outcome::Connected);
        }
    }
    // Windows can call a sound device. Any other one has to come to us.
    let called = unsafe { switch_sound(&look_up(id)?, true) }.unwrap_or(false);
    let patience = match (called, new) {
        (true, _) => 20,
        (false, false) => 60,
        (false, true) => 0,
    };
    Ok(if wait_until_connected(id, answers, Duration::from_secs(patience)) {
        Outcome::Connected
    } else if new {
        Outcome::Paired
    } else {
        Outcome::Failed
    })
}

/// False if it took too long or the user gave up.
fn wait_until_connected(id: &str, answers: &Receiver<bool>, patience: Duration) -> bool {
    let until = Instant::now() + patience;
    while Instant::now() < until {
        if look_up(id).ok().as_ref().and_then(read).is_some_and(|entry| entry.device.connected) {
            return true;
        }
        match answers.recv_timeout(Duration::from_millis(500)) {
            Ok(false) | Err(RecvTimeoutError::Disconnected) => return false,
            Ok(true) | Err(RecvTimeoutError::Timeout) => {}
        }
    }
    false
}

fn pair(app: &AppHandle, info: &DeviceInformation, answers: &Receiver<bool>) -> Result<bool> {
    let pairing = info.Pairing()?.Custom()?;
    let question: Arc<Mutex<Option<(DevicePairingRequestedEventArgs, Deferral)>>> = Arc::default();
    let (screen, asked) = (app.clone(), Arc::clone(&question));
    let on_request = move |_: windows::core::Ref<DeviceInformationCustomPairing>,
                           request: windows::core::Ref<DevicePairingRequestedEventArgs>| {
        let request = request.ok()?;
        let show = |compare: bool| -> Result<()> {
            let code = Code { code: request.Pin()?.to_string_lossy(), compare };
            let _ = screen.emit_to("main", "bluetooth:code", code);
            Ok(())
        };
        match request.PairingKind()? {
            DevicePairingKinds::ConfirmPinMatch => {
                *lock(&asked) = Some((request.clone(), request.GetDeferral()?));
                show(true)
            }
            DevicePairingKinds::DisplayPin => {
                show(false)?;
                request.Accept()
            }
            // shortcut: old headsets and speakers all use 0000; ask the user if one ever needs another.
            DevicePairingKinds::ProvidePin => request.AcceptWithPin(h!("0000")),
            _ => request.Accept(),
        }
    };
    let token = pairing.PairingRequested(&TypedEventHandler::new(on_request))?;
    let work = pairing.PairAsync(
        DevicePairingKinds::ConfirmOnly
            | DevicePairingKinds::ConfirmPinMatch
            | DevicePairingKinds::DisplayPin
            | DevicePairingKinds::ProvidePin,
    )?;
    while work.Status()? == AsyncStatus::Started {
        match answers.recv_timeout(Duration::from_millis(100)) {
            Ok(true) => {
                if let Some((request, done)) = lock(&question).take() {
                    request.Accept()?;
                    done.Complete()?;
                }
            }
            Ok(false) | Err(RecvTimeoutError::Disconnected) => {
                if let Some((_, done)) = lock(&question).take() {
                    done.Complete()?; // not accepted
                }
                work.Cancel()?;
                break;
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
    let _ = pairing.RemovePairingRequested(token);
    if work.Status()? != AsyncStatus::Completed {
        return Ok(false);
    }
    let result = work.GetResults()?.Status()?;
    Ok(matches!(result, DevicePairingResultStatus::Paired | DevicePairingResultStatus::AlreadyPaired))
}

/// Asks Windows' Bluetooth sound driver to connect or disconnect. False if the device has no sound.
unsafe fn switch_sound(info: &DeviceInformation, on: bool) -> Result<bool> {
    let Some(owner) = container(info) else { return Ok(false) };
    let devices: IMMDeviceEnumerator =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
    let ends = devices.EnumAudioEndpoints(eAll, DEVICE_STATE(DEVICE_STATEMASK_ALL))?;
    let mut asked = false;
    for i in 0..ends.GetCount()? {
        let end = ends.Item(i)?;
        if belongs_to(&end, owner) {
            asked |= switch_end(&devices, &end, on).is_ok();
        }
    }
    Ok(asked)
}

unsafe fn belongs_to(end: &IMMDevice, owner: GUID) -> bool {
    end.OpenPropertyStore(STGM_READ)
        .and_then(|store| store.GetValue(&PKEY_Device_ContainerId))
        .and_then(|value| PropVariantToGUID(&value))
        .is_ok_and(|guid| guid == owner)
}

unsafe fn switch_end(devices: &IMMDeviceEnumerator, end: &IMMDevice, on: bool) -> Result<()> {
    let topology: IDeviceTopology = end.Activate(CLSCTX_INPROC_SERVER, None)?;
    let driver_id = topology.GetConnector(0)?.GetDeviceIdConnectedTo()?;
    let driver = devices.GetDevice(PCWSTR(driver_id.0));
    CoTaskMemFree(Some(driver_id.0.cast()));
    let driver: IKsControl = driver?.Activate(CLSCTX_INPROC_SERVER, None)?;
    let action = if on { KSPROPERTY_ONESHOT_RECONNECT } else { KSPROPERTY_ONESHOT_DISCONNECT };
    let request = KSIDENTIFIER {
        Anonymous: KSIDENTIFIER_0 {
            Anonymous: KSIDENTIFIER_0_0 {
                Set: KSPROPSETID_BtAudio,
                Id: action.0 as u32,
                Flags: KSPROPERTY_TYPE_GET,
            },
        },
    };
    let mut filled = 0;
    let size = size_of_val(&request) as u32;
    driver.KsProperty(&request, size, std::ptr::null_mut(), 0, &mut filled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devices_get_the_right_picture() {
        let classic = |major, minor| kind_of(Some(major), Some(minor), None);
        assert_eq!(classic(4, 1), Kind::Audio); // headset
        assert_eq!(classic(4, 8), Kind::Audio); // car
        assert_eq!(classic(4, 15), Kind::Tv);
        assert_eq!(classic(4, 18), Kind::Other); // toy
        assert_eq!(classic(2, 3), Kind::Phone);
        assert_eq!(classic(1, 3), Kind::Computer);
        assert_eq!(classic(5, 16), Kind::Other); // keyboard
        let low_energy = |category| kind_of(None, None, Some(category));
        assert_eq!(low_energy(1), Kind::Phone);
        assert_eq!(low_energy(2), Kind::Computer);
        assert_eq!(low_energy(0x25), Kind::Audio); // earbuds
        assert_eq!(low_energy(0x28), Kind::Tv);
        assert_eq!(low_energy(15), Kind::Other); // mouse
        assert_eq!(kind_of(None, None, None), Kind::Other);
    }

    #[test]
    fn a_device_shows_up_once_and_connected_ones_come_first() {
        let entry = |id: &str, owner: &str, classic, kind, paired, connected| Entry {
            device: Device { id: id.into(), name: id.into(), kind, paired, connected },
            owner: owner.into(),
            classic,
        };
        let list = merge(vec![
            entry("new", "a", true, Kind::Tv, false, false),
            entry("buds-le", "b", false, Kind::Other, true, true),
            entry("buds", "b", true, Kind::Audio, true, false),
            entry("mouse", "c", false, Kind::Other, true, false),
            entry("mouse-classic", "c", true, Kind::Other, false, false),
        ]);
        let ids: Vec<&str> = list.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["buds", "mouse", "new"]);
        assert_eq!((list[0].kind, list[0].connected), (Kind::Audio, true));
    }

    #[test]
    fn extra_signals_of_earbuds_are_left_out() {
        let entry = |name: &str, id: &str, classic, paired| Entry {
            device: Device {
                id: id.into(),
                name: name.into(),
                kind: Kind::Other,
                paired,
                connected: false,
            },
            owner: id.into(),
            classic,
        };
        let ids = |entries| merge(entries).into_iter().map(|d| d.id).collect::<Vec<_>>();
        let found = vec![
            entry("Buds-GFP", "fast pair", false, false),
            entry("Buds", "second bud", false, false),
            entry("Buds", "mine", true, true),
            entry("Buds", "a friend's", true, false),
        ];
        assert_eq!(ids(found), ["mine", "a friend's"]);
        let mice = vec![entry("Mouse", "old", false, true), entry("Mouse", "new", false, false)];
        assert_eq!(ids(mice), ["old", "new"]);
        assert_eq!(ids(vec![entry("Buds-GFP", "alone", false, false)]), ["alone"]);
    }

    /// Manual: what this PC knows about its paired devices. Prints no names and changes nothing.
    #[test]
    #[ignore]
    fn reads_paired_devices() {
        tauri::async_runtime::block_on(off_main(|| {
            let began = Instant::now();
            let name = connected_name();
            println!("connected device: {} in {:?}", name.is_some(), began.elapsed());
            for (what, selector) in [
                ("classic", BluetoothDevice::GetDeviceSelectorFromPairingState(true)),
                ("low energy", BluetoothLEDevice::GetDeviceSelectorFromPairingState(true)),
            ] {
                let found = DeviceInformation::FindAllAsyncAqsFilterAndAdditionalProperties(
                    &selector.unwrap(),
                    &details(),
                )
                .and_then(|search| search.get())
                .unwrap();
                for info in found {
                    let entry = read(&info).expect("paired, so listed");
                    let began = Instant::now();
                    let again = look_up(&entry.device.id).ok().as_ref().and_then(read);
                    let looked_up = began.elapsed();
                    let ends = unsafe { sound_ends(&info) };
                    println!(
                        "{what}: {:?}, paired {}, connected {}, own container {}, {ends} sound ends, \
                         looked up again {} in {looked_up:?}",
                        entry.device.kind,
                        entry.device.paired,
                        entry.device.connected,
                        container(&info).is_some(),
                        again.is_some_and(|e| e.device == entry.device),
                    );
                }
            }
        }))
        .unwrap();
    }

    unsafe fn sound_ends(info: &DeviceInformation) -> usize {
        let owner = container(info).unwrap_or_default();
        let devices: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER).unwrap();
        let ends = devices.EnumAudioEndpoints(eAll, DEVICE_STATE(DEVICE_STATEMASK_ALL)).unwrap();
        (0..ends.GetCount().unwrap()).filter(|i| belongs_to(&ends.Item(*i).unwrap(), owner)).count()
    }
}
