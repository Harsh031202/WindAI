//! Battery, memory, processor and graphics use for the control center's big tile.

use std::collections::HashMap;
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};

use serde::Serialize;
use windows::core::{Result, HSTRING, PCWSTR};
use windows::Win32::Foundation::LUID;
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_DESC1, DXGI_ADAPTER_FLAG_SOFTWARE,
};
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhOpenQueryW, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
    PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

use crate::quick_controls::off_main;

/// All in percent. Anything this PC does not have is `None`.
#[derive(Debug, Serialize)]
pub struct PcStats {
    battery: Option<u8>,
    charging: bool,
    memory: Option<u8>,
    pub cpu: Option<u8>,
    gpu: Option<u8>,
    #[serde(rename = "gpuName")]
    gpu_name: Option<String>,
}

#[tauri::command]
pub async fn get_pc_stats() -> std::result::Result<PcStats, String> {
    off_main(read_stats).await
}

/// Level in percent, and whether it is taking charge.
#[tauri::command]
pub fn get_battery() -> (Option<u8>, bool) {
    battery()
}

fn read_stats() -> PcStats {
    static METER: Mutex<Option<Meter>> = Mutex::new(None);
    /// Older than this, the last look is no use for "right now".
    const STALE: Duration = Duration::from_secs(5);

    let mut kept = METER.lock().unwrap_or_else(|e| e.into_inner());
    if kept.as_ref().is_none_or(|m| m.looked.elapsed() > STALE) {
        *kept = Meter::open();
        // Use is measured between two looks.
        sleep(Duration::from_millis(250));
    }
    let (cpu, gpu) = kept.as_mut().map(Meter::look).unwrap_or_default();
    let (battery, charging) = battery();
    PcStats {
        battery,
        charging,
        memory: memory(),
        cpu,
        gpu,
        gpu_name: kept.as_ref().and_then(|m| m.gpu.as_ref()).map(|g| g.name.clone()),
    }
}

fn battery() -> (Option<u8>, bool) {
    const CHARGING: u8 = 8;
    const NO_BATTERY: u8 = 128;
    const UNKNOWN: u8 = 255;
    let mut status = SYSTEM_POWER_STATUS::default();
    if unsafe { GetSystemPowerStatus(&mut status) }.is_err() || status.BatteryFlag == UNKNOWN {
        return (None, false);
    }
    let there = status.BatteryFlag & NO_BATTERY == 0 && status.BatteryLifePercent <= 100;
    (there.then_some(status.BatteryLifePercent), there && status.BatteryFlag & CHARGING != 0)
}

fn memory() -> Option<u8> {
    let mut status =
        MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
    Some(status.dwMemoryLoad as u8)
}

struct Gpu {
    name: String,
    /// How the counters below call it.
    luid: String,
}

/// The dedicated graphics card if there is one, else the integrated one: whichever has more memory
/// of its own.
fn main_gpu() -> Result<Option<Gpu>> {
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }?;
    let mut best: Option<DXGI_ADAPTER_DESC1> = None;
    for i in 0.. {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(i) }) else { break };
        let desc = unsafe { adapter.GetDesc1() }?;
        let software = desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0;
        if !software && best.is_none_or(|b| desc.DedicatedVideoMemory > b.DedicatedVideoMemory) {
            best = Some(desc);
        }
    }
    Ok(best.map(|desc| Gpu {
        name: String::from_utf16_lossy(&desc.Description).trim_end_matches('\0').to_string(),
        luid: luid_text(desc.AdapterLuid),
    }))
}

fn luid_text(luid: LUID) -> String {
    format!("luid_0x{:08x}_0x{:08x}_", luid.HighPart, luid.LowPart)
}

/// Windows' own performance counters, the ones Task Manager shows.
struct Meter {
    query: PDH_HQUERY,
    cpu: PDH_HCOUNTER,
    /// Missing on PCs without a graphics driver that counts.
    gpu_engines: Option<PDH_HCOUNTER>,
    gpu: Option<Gpu>,
    looked: Instant,
}

// Handles may move between threads as long as only one uses them, which the lock takes care of.
unsafe impl Send for Meter {}

impl Drop for Meter {
    fn drop(&mut self) {
        unsafe { PdhCloseQuery(self.query) };
    }
}

impl Meter {
    fn open() -> Option<Self> {
        let mut query = PDH_HQUERY::default();
        if unsafe { PdhOpenQueryW(PCWSTR::null(), 0, &mut query) } != 0 {
            return None;
        }
        let add = |path: &HSTRING| {
            let mut counter = PDH_HCOUNTER::default();
            (unsafe { PdhAddEnglishCounterW(query, path, 0, &mut counter) } == 0).then_some(counter)
        };
        let cpu = add(&HSTRING::from(r"\Processor Information(_Total)\% Processor Time"));
        let gpu = main_gpu().ok().flatten();
        let gpu_engines = gpu.as_ref().and_then(|g| {
            add(&HSTRING::from(format!(r"\GPU Engine(*{}*)\Utilization Percentage", g.luid)))
        });
        let meter = Self { query, cpu: cpu.unwrap_or_default(), gpu_engines, gpu, looked: Instant::now() };
        unsafe { PdhCollectQueryData(query) };
        Some(meter)
    }

    fn look(&mut self) -> (Option<u8>, Option<u8>) {
        unsafe { PdhCollectQueryData(self.query) };
        self.looked = Instant::now();
        let percent = |v: f64| v.round().clamp(0.0, 100.0) as u8;
        let cpu = unsafe { read_all(self.cpu) }.first().map(|(_, v)| percent(*v));
        let gpu = self.gpu_engines.map(|engines| percent(busiest(&unsafe { read_all(engines) })));
        (cpu, gpu)
    }
}

/// Every program counts for itself on every engine (3D, video, copy …). Like Task Manager: add up
/// the programs, then take the busiest engine.
fn busiest(uses: &[(String, f64)]) -> f64 {
    let mut engines: HashMap<&str, f64> = HashMap::new();
    for (name, value) in uses {
        let engine = name.find("_luid_").map_or(name.as_str(), |at| &name[at..]);
        *engines.entry(engine).or_default() += value;
    }
    engines.into_values().fold(0.0, f64::max)
}

unsafe fn read_all(counter: PDH_HCOUNTER) -> Vec<(String, f64)> {
    let (mut bytes, mut count) = (0, 0);
    let sized = PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, None);
    if sized != PDH_MORE_DATA {
        return Vec::new();
    }
    // The names follow the items in the same buffer.
    let items = bytes as usize / size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>() + 1;
    let mut buffer = vec![PDH_FMT_COUNTERVALUE_ITEM_W::default(); items];
    let into = Some(buffer.as_mut_ptr());
    if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, into) != 0 {
        return Vec::new();
    }
    buffer[..count as usize]
        .iter()
        .filter(|item| item.FmtValue.CStatus <= PDH_CSTATUS_VALID_DATA + 1) // valid or new
        .map(|item| (item.szName.to_string().unwrap_or_default(), item.FmtValue.Anonymous.doubleValue))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graphics_use_is_the_busiest_engine_over_all_programs() {
        let use_of = |name: &str, v| (name.to_string(), v);
        let uses = [
            use_of("pid_1_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 20.0),
            use_of("pid_2_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 15.0),
            use_of("pid_2_luid_0x0_0x1_phys_0_eng_5_engtype_VideoDecode", 30.0),
        ];
        assert_eq!(busiest(&uses), 35.0);
        assert_eq!(busiest(&[]), 0.0);
        assert_eq!(luid_text(LUID { LowPart: 0xdbc8, HighPart: 0 }), "luid_0x00000000_0x0000dbc8_");
    }

    /// What this PC says: `cargo test --lib real_stats -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_stats() {
        for _ in 0..4 {
            println!("{:?}", read_stats());
            sleep(Duration::from_secs(1));
        }
    }
}
