//! Starting with Windows: early enough to be ready by the time the desktop shows, only once, and without
//! greeting a lock screen.

use std::ffi::c_void;
use std::sync::OnceLock;
use std::time::Duration;

use tauri::AppHandle;
use tokio::time::Instant;
use windows::core::{w, BSTR, PWSTR};
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::RemoteDesktop::{
    WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SESSION,
    WTS_SESSIONSTATE_LOCK,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_CONTROL_FLAGS,
    DESKTOP_READOBJECTS, UOI_NAME,
};
use windows::Win32::System::TaskScheduler::{
    ITaskFolder, ITaskService, TaskScheduler, TASK_CREATE_OR_UPDATE, TASK_LOGON_INTERACTIVE_TOKEN,
};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::WindowsAndMessaging::FindWindowW;

use crate::{settings, tray};

/// Tells a start by Windows from one by the user.
pub const BY_WINDOWS: &str = "--startup";
const GREET_AFTER: Duration = Duration::from_secs(2);
const LOOK_EVERY: Duration = Duration::from_millis(200);

/// Set by a second copy that the user starts. Its handle is what keeps that copy from staying.
static OPEN: OnceLock<isize> = OnceLock::new();
/// Filled in once the user is in; stays empty behind the lock screen.
static GREET_AT: OnceLock<Instant> = OnceLock::new();

/// Before anything else. False if this copy has nothing to do.
pub fn begin() -> bool {
    let by_windows = std::env::args().any(|a| a == BY_WINDOWS);
    if by_windows && !settings::starts_with_windows() {
        return false;
    }
    unsafe {
        if let Ok(open) = CreateEventW(None, false, false, w!("Local\\WindAI.Open")) {
            if GetLastError() == ERROR_ALREADY_EXISTS {
                if !by_windows {
                    let _ = SetEvent(open);
                }
                return false;
            }
            let _ = OPEN.set(open.0 as isize);
        }
        if !by_windows {
            let _ = GREET_AT.set(Instant::now());
            return true;
        }
        std::thread::spawn(|| {
            wait_until(is_user_in);
            let _ = GREET_AT.set(Instant::now() + GREET_AFTER);
        });
        // The tray, the screens and their scaling are only there once the taskbar is.
        for _ in 0..600 {
            if FindWindowW(w!("Shell_TrayWnd"), None).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    true
}

/// Twice in a row: right after signing in by itself, Windows takes a moment to lock.
fn wait_until(ready: impl Fn() -> bool) {
    let mut streak = 0;
    while streak < 2 {
        streak = if ready() { streak + 1 } else { 0 };
        if streak < 2 {
            std::thread::sleep(LOOK_EVERY);
        }
    }
}

/// Not locked, and past the password and "Welcome", which have a desktop of their own.
fn is_user_in() -> bool {
    !is_locked() && input_desktop().is_some_and(|name| name == "Default")
}

fn is_locked() -> bool {
    unsafe {
        let mut buffer = PWSTR::null();
        let mut size = 0u32;
        let asked = WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buffer,
            &mut size,
        );
        if asked.is_err() || buffer.is_null() {
            return false;
        }
        let locked = size as usize >= std::mem::size_of::<WTSINFOEXW>() && {
            let info = (buffer.0 as *const WTSINFOEXW).read_unaligned();
            info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32
        };
        WTSFreeMemory(buffer.0 as *mut c_void);
        locked
    }
}

/// The desktop that gets the keyboard and mouse. None for one that is off limits.
fn input_desktop() -> Option<String> {
    unsafe {
        let desktop = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS).ok()?;
        let mut name = [0u16; 64];
        let read = GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr() as *mut c_void),
            std::mem::size_of_val(&name) as u32,
            None,
        );
        let _ = CloseDesktop(desktop);
        read.ok()?;
        let len = name.iter().position(|&u| u == 0)?;
        Some(String::from_utf16_lossy(&name[..len]))
    }
}

/// Answers when it is time for the greeting: at once, unless Windows started WindAI.
#[tauri::command]
pub async fn wait_until_signed_in() {
    loop {
        if let Some(&at) = GREET_AT.get() {
            return tokio::time::sleep_until(at).await;
        }
        tokio::time::sleep(LOOK_EVERY).await;
    }
}

/// Starting WindAI while it runs opens the island that is already there.
pub fn open_when_started_again(app: &AppHandle) {
    let Some(&open) = OPEN.get() else { return };
    let app = app.clone();
    std::thread::spawn(move || unsafe {
        while WaitForSingleObject(HANDLE(open as *mut c_void), INFINITE).0 == 0 {
            tray::toggle_island_expand(&app);
        }
    });
}

/// Windows gets to its list of startup programs some ten seconds after the desktop shows. A task runs as
/// soon as the user signs in; the entry in the list stays as the switch, and in case tasks are not allowed.
pub fn sync() {
    std::thread::spawn(|| {
        let wanted = settings::refresh_startup_entry();
        if let (Some(wanted), Some(exe)) = (wanted, exe_path()) {
            if let Err(err) = set_task(&task_name(), &exe, wanted) {
                eprintln!("The early start could not be set: {err}");
            }
        }
    });
}

pub fn exe_path() -> Option<String> {
    Some(std::env::current_exe().ok()?.to_string_lossy().to_string())
}

/// One per account; setup deletes it by this name.
fn task_name() -> String {
    format!("WindAI start for {}", std::env::var("USERNAME").unwrap_or_default())
}

fn set_task(name: &str, exe: &str, wanted: bool) -> windows::core::Result<()> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let none = VARIANT::default();
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        service.Connect(&none, &none, &none, &none)?;
        let folder: ITaskFolder = service.GetFolder(&BSTR::from("\\"))?;
        let name = BSTR::from(name);
        let there = folder.GetTask(&name).and_then(|t| t.Xml()).map(|xml| xml.to_string());
        if !wanted {
            return if there.is_ok() { folder.DeleteTask(&name, 0) } else { Ok(()) };
        }
        if there.is_ok_and(|xml| xml.contains(&format!("<Command>{}</Command>", escaped(exe)))) {
            return Ok(());
        }
        let user = format!(
            "{}\\{}",
            std::env::var("USERDOMAIN").unwrap_or_default(),
            std::env::var("USERNAME").unwrap_or_default()
        );
        let xml = BSTR::from(task_xml(exe, &user));
        folder.RegisterTask(
            &name,
            &xml,
            TASK_CREATE_OR_UPDATE.0,
            &none,
            &none,
            TASK_LOGON_INTERACTIVE_TOKEN,
            &none,
        )?;
        Ok(())
    }
}

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Left to itself, Windows would start it at low priority, not on battery, and end it after three days.
fn task_xml(exe: &str, user: &str) -> String {
    let (exe, user) = (escaped(exe), escaped(user));
    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Starts WindAI when you sign in. Switch it off in WindAI's settings.</Description></RegistrationInfo>
  <Triggers><LogonTrigger><UserId>{user}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>{user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>{exe}</Command><Arguments>{BY_WINDOWS}</Arguments></Exec></Actions>
</Task>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn waits_out_the_moment_before_windows_locks() {
        let looks = RefCell::new([false, true, false, false, true, true].into_iter());
        wait_until(|| looks.borrow_mut().next().unwrap());
        assert!(looks.borrow_mut().next().is_none());
    }

    #[test]
    fn windows_says_whether_the_user_is_in() {
        // Whoever runs this is signed in; the screen may be locked meanwhile.
        assert!(is_user_in() || is_locked() || input_desktop().is_none());
    }

    #[test]
    #[ignore = "adds a task to Windows for a moment"]
    fn the_task_is_added_corrected_and_removed() {
        let name = format!("WindAI test {}", std::process::id());
        let look = || unsafe {
            let none = VARIANT::default();
            let service: ITaskService =
                CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER).unwrap();
            service.Connect(&none, &none, &none, &none).unwrap();
            let folder = service.GetFolder(&BSTR::from("\\")).unwrap();
            folder.GetTask(&BSTR::from(&name)).and_then(|t| t.Xml()).map(|x| x.to_string())
        };
        let old = r"C:\No such folder\a & b\windai.exe";
        let new = r"C:\No such folder\windai.exe";
        set_task(&name, old, true).unwrap();
        let first = look().unwrap();
        set_task(&name, old, true).unwrap();
        set_task(&name, new, true).unwrap();
        let second = look().unwrap();
        set_task(&name, new, false).unwrap();
        set_task(&name, new, false).unwrap();
        assert!(look().is_err());
        assert!(first.contains(r"a &amp; b\windai.exe</Command>"), "{first}");
        for part in ["folder\\windai.exe</Command>", "--startup", "PT0S", "<Priority>5<", "LogonTrigger"] {
            assert!(second.contains(part), "{part} missing in {second}");
        }
    }
}
