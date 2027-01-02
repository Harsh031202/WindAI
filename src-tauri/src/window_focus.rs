#[cfg(windows)]
use std::path::Path;

#[cfg(windows)]
use windows::core::{HSTRING, PCWSTR, PWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, MAX_PATH};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED,
};
#[cfg(windows)]
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
#[cfg(windows)]
use windows::Win32::UI::Shell::ShellExecuteW;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindowLongPtrW, GetWindowTextLengthW,
    GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
    SetForegroundWindow, ShowWindow, GWL_EXSTYLE, SW_RESTORE, SW_SHOW, WS_EX_TOOLWINDOW,
};
#[cfg(windows)]
use windows_core::BOOL;

#[cfg(windows)]
pub fn force_focus_hwnd(hwnd: HWND) -> bool {
    unsafe {
        if hwnd.0.is_null() || !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        } else {
            let _ = ShowWindow(hwnd, SW_SHOW);
        }

        let fg = GetForegroundWindow();
        let cur_tid = GetCurrentThreadId();
        let fg_tid = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, None)
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, None);

        let attached_fg = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
        let attached_target = target_tid != 0
            && target_tid != cur_tid
            && target_tid != fg_tid
            && AttachThreadInput(cur_tid, target_tid, true).as_bool();

        let _ = BringWindowToTop(hwnd);
        let ok = SetForegroundWindow(hwnd).as_bool();

        if attached_target {
            let _ = AttachThreadInput(cur_tid, target_tid, false);
        }
        if attached_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }
        ok
    }
}

pub fn focus_window_by_hwnd(hwnd_val: i64) -> bool {
    #[cfg(windows)]
    {
        if hwnd_val == 0 {
            return false;
        }
        let hwnd = HWND(hwnd_val as *mut std::ffi::c_void);
        force_focus_hwnd(hwnd)
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd_val;
        false
    }
}

pub fn focus_chrome_window() -> bool {
    #[cfg(windows)]
    {
        let found = find_matching_window("", "chrome.exe", "");
        if let Some(hwnd) = found {
            return force_focus_hwnd(hwnd);
        }
        false
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn focus_or_launch_app(
    aumid: Option<&str>,
    process_name: Option<&str>,
    exe_path: Option<&str>,
    app_name: &str,
) -> bool {
    #[cfg(windows)]
    {
        let exe_str = exe_path.unwrap_or("").trim();
        let proc_str = process_name.unwrap_or("").trim();
        let app_str = app_name.trim();

        if let Some(hwnd) = find_matching_window(exe_str, proc_str, app_str) {
            if force_focus_hwnd(hwnd) {
                return true;
            }
        }

        // Launch cleanly via UWP AppsFolder or Win32 executable path.
        if let Some(id) = aumid.map(str::trim).filter(|s| s.contains('!')) {
            let target = format!("shell:AppsFolder\\{id}");
            if shell_open(&target) {
                return true;
            }
        }

        if !exe_str.is_empty() && Path::new(exe_str).exists() {
            if shell_open(exe_str) {
                return true;
            }
        }

        if let Some(id) = aumid.map(str::trim).filter(|s| !s.is_empty()) {
            let target = format!("shell:AppsFolder\\{id}");
            if shell_open(&target) {
                return true;
            }
        }

        if !proc_str.is_empty() && shell_open(proc_str) {
            return true;
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = (aumid, process_name, exe_path, app_name);
        false
    }
}

/// Lets the app we hand the click to (Chrome / Telegram) raise its own window.
pub fn allow_foreground_handoff() {
    #[cfg(windows)]
    unsafe {
        let _ = AllowSetForegroundWindow(u32::MAX); // ASFW_ANY
    }
}

/// Non-empty, non-zero value of `key` in a Telegram Desktop toast launch string (`action=open&peer=…&msg=…`).
pub fn toast_arg<'a>(launch: &'a str, key: &str) -> Option<&'a str> {
    launch
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, v)| *k == key && !v.is_empty() && *v != "0")
        .map(|(_, v)| v)
}

/// Telegram Desktop has no tg:// link for private chats or basic groups, only for channels/supergroups.
/// `peer` packs the peer type in bits 48..56 (2 = channel) above the bare id.
fn telegram_channel_uri(launch: &str) -> Option<String> {
    let peer: u64 = toast_arg(launch, "peer")?.parse().ok()?;
    let msg: u32 = toast_arg(launch, "msg")?.parse().ok()?;
    ((peer >> 48) & 0xFF == 2).then(|| {
        format!("tg://privatepost?channel={}&post={msg}", peer & 0xFFFF_FFFF_FFFF)
    })
}

/// Opens the toast's chat in Telegram Desktop; returns (method, focused).
pub fn focus_telegram_desktop(
    aumid: Option<&str>,
    exe_path: Option<&str>,
    launch: &str,
) -> (&'static str, bool) {
    #[cfg(windows)]
    {
        const EXE: &str = "telegram.exe";
        allow_foreground_handoff();
        let method = if activate_telegram_toast(aumid.unwrap_or(""), launch) {
            Some("toast-activate")
        } else if telegram_channel_uri(launch).is_some_and(|uri| shell_open(&uri)) {
            Some("tg-uri")
        } else {
            None
        };
        if let Some(method) = method {
            // From the tray, Telegram needs a moment to show its window.
            for _ in 0..10 {
                if let Some(hwnd) = find_matching_window("", EXE, "") {
                    return (method, force_focus_hwnd(hwnd));
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
        }
        // Hidden Qt windows are not force-shown (they come up blank): relaunching the single-instance
        // app un-trays it. No app_name, or a Chrome tab titled "Telegram Web" would match.
        if aumid.is_none() && exe_path.is_none() && find_matching_window("", EXE, "").is_none() {
            return ("tg-uri", shell_open("tg://"));
        }
        ("win-focus", focus_or_launch_app(aumid, Some(EXE), exe_path, ""))
    }
    #[cfg(not(windows))]
    {
        let _ = (aumid, exe_path, launch);
        ("win-focus", false)
    }
}

/// INotificationActivationCallback: what Windows itself calls when a toast is clicked.
#[cfg(windows)]
#[windows_core::interface("53e31837-6600-4a81-9395-75cffe746f94")]
unsafe trait IToastActivationCallback: windows_core::IUnknown {
    unsafe fn activate(
        &self,
        aumid: PCWSTR,
        args: PCWSTR,
        data: *const std::ffi::c_void,
        count: u32,
    ) -> windows_core::HRESULT;
}

/// Replays the toast click into the running Telegram Desktop, which opens the exact chat.
#[cfg(windows)]
fn activate_telegram_toast(aumid: &str, launch: &str) -> bool {
    // Telegram Desktop's ToastActivator (windows_toast_activator.h).
    const CLSID: windows::core::GUID =
        windows::core::GUID::from_u128(0xF11932D3_6110_4BBC_9B02_B2EC07A1BD19);
    if !launch.starts_with("action=open&") || toast_arg(launch, "peer").is_none() {
        return false;
    }
    let (aumid, args) = (HSTRING::from(aumid), HSTRING::from(launch));
    unsafe {
        let com = CoInitializeEx(None, COINIT_MULTITHREADED);
        let ok = CoCreateInstance::<_, IToastActivationCallback>(&CLSID, None, CLSCTX_LOCAL_SERVER)
            .is_ok_and(|cb| {
                cb.activate(
                    PCWSTR(aumid.as_ptr()),
                    PCWSTR(args.as_ptr()),
                    std::ptr::null(),
                    0,
                )
                .is_ok()
            });
        if com.is_ok() {
            CoUninitialize();
        }
        ok
    }
}

#[cfg(windows)]
pub(crate) fn shell_open(target: &str) -> bool {
    let op = HSTRING::from("open");
    let file = HSTRING::from(target);
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(op.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOW,
        )
    };
    (ret.0 as isize) > 32
}

#[cfg(windows)]
struct FindWindowCtx {
    exe_lower: String,
    proc_lower: String,
    app_lower: String,
    self_pid: u32,
    best_hwnd: Option<HWND>,
    best_score: i32,
}

#[cfg(windows)]
pub(crate) fn find_matching_window(exe_path: &str, process_name: &str, app_name: &str) -> Option<HWND> {
    let mut ctx = FindWindowCtx {
        exe_lower: exe_path.trim().to_ascii_lowercase(),
        proc_lower: process_name.trim().to_ascii_lowercase(),
        app_lower: app_name.trim().to_ascii_lowercase(),
        self_pid: std::process::id(),
        best_hwnd: None,
        best_score: 0,
    };

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut FindWindowCtx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TOOLWINDOW.0) != 0 {
            return BOOL(1);
        }
        let title = get_window_text(hwnd);
        if title.is_empty() {
            return BOOL(1);
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.self_pid {
            return BOOL(1);
        }

        let proc_path = query_process_image_path(pid)
            .map(|p| p.to_ascii_lowercase())
            .unwrap_or_default();
        let proc_file = Path::new(&proc_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let title_lower = title.to_ascii_lowercase();

        let mut score = 0i32;
        if !ctx.exe_lower.is_empty() && !proc_path.is_empty() && proc_path == ctx.exe_lower {
            score = 100;
        } else if !ctx.proc_lower.is_empty() && !proc_file.is_empty() && proc_file == ctx.proc_lower {
            score = 85;
        } else if proc_file == "applicationframehost.exe"
            && !ctx.app_lower.is_empty()
            && ctx.app_lower != "windows"
            && title_lower.contains(&ctx.app_lower)
        {
            score = 75;
        } else if !ctx.app_lower.is_empty()
            && ctx.app_lower.len() >= 4
            && ctx.app_lower != "windows"
            && ctx.app_lower != "chrome"
            && title_lower.contains(&ctx.app_lower)
        {
            score = 40;
        }

        if score > ctx.best_score {
            ctx.best_score = score;
            ctx.best_hwnd = Some(hwnd);
            if score == 100 {
                return BOOL(0);
            }
        }
        BOOL(1)
    }

    unsafe {
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.best_hwnd
}

#[cfg(windows)]
pub fn query_process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; MAX_PATH as usize * 2];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if ok && size > 0 {
            Some(String::from_utf16_lossy(&buf[..size as usize]))
        } else {
            None
        }
    }
}

#[cfg(windows)]
pub fn get_window_text(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let read = GetWindowTextW(hwnd, &mut buf);
        if read > 0 {
            String::from_utf16_lossy(&buf[..read as usize])
                .trim()
                .to_string()
        } else {
            String::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telegram_toast_args() {
        let launch = |peer: u64| {
            format!("action=open&pid=1&session=2&peer={peer}&topic=0&monoforumpeer=0&msg=77")
        };
        assert_eq!(toast_arg(&launch(42), "peer"), Some("42"));
        assert_eq!(toast_arg(&launch(42), "topic"), None);
        assert_eq!(
            telegram_channel_uri(&launch((2 << 48) | 1309472884)).as_deref(),
            Some("tg://privatepost?channel=1309472884&post=77")
        );
        // Private chat and basic group.
        assert_eq!(telegram_channel_uri(&launch(42)), None);
        assert_eq!(telegram_channel_uri(&launch((1 << 48) | 42)), None);
        assert_eq!(telegram_channel_uri(""), None);
    }
}
