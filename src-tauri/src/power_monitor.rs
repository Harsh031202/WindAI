use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::thread;

use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use windows::core::w;
#[cfg(windows)]
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
#[cfg(windows)]
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
#[cfg(windows)]
use windows::Win32::System::Power::{
    GetSystemPowerStatus, RegisterPowerSettingNotification, UnregisterPowerSettingNotification,
    POWERBROADCAST_SETTING, SYSTEM_POWER_STATUS,
};
#[cfg(windows)]
use windows::Win32::System::SystemServices::GUID_ACDC_POWER_SOURCE;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, PostMessageW,
    RegisterClassW, TranslateMessage, MSG, PBT_APMPOWERSTATUSCHANGE, PBT_POWERSETTINGCHANGE,
    WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLOSE, WM_DESTROY, WM_ENDSESSION, WM_POWERBROADCAST,
    WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

type EndSessionCb = Arc<dyn Fn() + Send + Sync>;

#[cfg(windows)]
static POWER_APP: OnceLock<AppHandle> = OnceLock::new();
#[cfg(windows)]
static END_SESSION_CB: OnceLock<EndSessionCb> = OnceLock::new();
#[cfg(windows)]
static LAST_IS_AC: AtomicIsize = AtomicIsize::new(-1); // -1 = uninitialized, 0 = battery, 1 = ac

pub struct PowerMonitor {
    #[cfg(windows)]
    hwnd_raw: Arc<AtomicIsize>,
}

impl PowerMonitor {
    pub fn start(
        app: AppHandle,
        is_quitting: Arc<AtomicBool>,
        on_end_session: Option<EndSessionCb>,
    ) -> Self {
        #[cfg(windows)]
        {
            let _ = POWER_APP.set(app);
            if let Some(cb) = on_end_session {
                let _ = END_SESSION_CB.set(cb);
            }
            let hwnd_raw = Arc::new(AtomicIsize::new(0));
            let hwnd_out = Arc::clone(&hwnd_raw);

            // Seed current AC status so the initial registration event does not trigger a false glimpse.
            if let Some(ac) = read_is_ac() {
                LAST_IS_AC.store(if ac { 1 } else { 0 }, Ordering::Relaxed);
            }

            thread::Builder::new()
                .name("windai-power-monitor".to_string())
                .spawn(move || unsafe {
                    let class_name = w!("WindAIPowerMonitorWindow");
                    let hinstance = GetModuleHandleW(None).unwrap_or_default();
                    let wc = WNDCLASSW {
                        lpfnWndProc: Some(power_wndproc),
                        hInstance: hinstance.into(),
                        lpszClassName: class_name,
                        ..Default::default()
                    };
                    let _ = RegisterClassW(&wc);

                    // Hidden top-level tool window (never shown) so Windows delivers both
                    // WM_POWERBROADCAST and WM_ENDSESSION cleanly.
                    let Ok(hwnd) = CreateWindowExW(
                        WINDOW_EX_STYLE(WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0),
                        class_name,
                        w!("WindAIPower"),
                        WINDOW_STYLE(WS_POPUP.0),
                        0,
                        0,
                        0,
                        0,
                        None,
                        None,
                        Some(hinstance.into()),
                        None,
                    ) else {
                        return;
                    };

                    hwnd_out.store(hwnd.0 as isize, Ordering::SeqCst);

                    let notif_handle = RegisterPowerSettingNotification(
                        windows::Win32::Foundation::HANDLE(hwnd.0),
                        &GUID_ACDC_POWER_SOURCE,
                        windows::Win32::UI::WindowsAndMessaging::DEVICE_NOTIFY_WINDOW_HANDLE,
                    )
                    .ok();

                    let mut msg = MSG::default();
                    while !is_quitting.load(Ordering::Relaxed) {
                        let ret = GetMessageW(&mut msg, None, 0, 0);
                        if ret.0 <= 0 {
                            break;
                        }
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }

                    if let Some(h) = notif_handle {
                        let _ = UnregisterPowerSettingNotification(h);
                    }
                    let _ = DestroyWindow(hwnd);
                    hwnd_out.store(0, Ordering::SeqCst);
                })
                .ok();

            Self { hwnd_raw }
        }
        #[cfg(not(windows))]
        {
            let _ = (app, is_quitting, on_end_session);
            Self {}
        }
    }

    pub fn stop(&self) {
        #[cfg(windows)]
        {
            let raw = self.hwnd_raw.swap(0, Ordering::SeqCst);
            if raw != 0 {
                unsafe {
                    let _ = PostMessageW(
                        Some(HWND(raw as *mut std::ffi::c_void)),
                        WM_CLOSE,
                        WPARAM(0),
                        LPARAM(0),
                    );
                }
            }
        }
    }
}

#[cfg(windows)]
fn read_is_ac() -> Option<bool> {
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.ok()?;
    match status.ACLineStatus {
        1 => Some(true),
        0 => Some(false),
        _ => None,
    }
}

#[cfg(windows)]
fn emit_if_changed(is_ac: bool) {
    let next = if is_ac { 1 } else { 0 };
    let prev = LAST_IS_AC.swap(next, Ordering::SeqCst);
    if prev == -1 || prev == next {
        return;
    }
    if let Some(app) = POWER_APP.get() {
        let state = if is_ac { "ac" } else { "battery" };
        let _ = app.emit("system:power-change", state);
    }
}

#[cfg(windows)]
unsafe extern "system" fn power_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_POWERBROADCAST => {
            if wparam.0 as u32 == PBT_POWERSETTINGCHANGE && lparam.0 != 0 {
                let pbs = &*(lparam.0 as *const POWERBROADCAST_SETTING);
                if pbs.PowerSetting == GUID_ACDC_POWER_SOURCE && pbs.DataLength >= 4 {
                    let val = std::ptr::read_unaligned(pbs.Data.as_ptr() as *const u32);
                    // PoAc = 0, PoDc = 1, PoHot = 2 (treat AC as ac, DC/Hot as battery)
                    emit_if_changed(val == 0);
                }
            } else if wparam.0 as u32 == PBT_APMPOWERSTATUSCHANGE {
                if let Some(ac) = read_is_ac() {
                    emit_if_changed(ac);
                }
            }
            LRESULT(1)
        }
        WM_ENDSESSION => {
            if wparam.0 != 0 {
                if let Some(cb) = END_SESSION_CB.get() {
                    cb();
                }
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            let _ = DestroyWindow(hwnd);
            LRESULT(0)
        }
        WM_DESTROY => {
            windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}
