use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

#[cfg(windows)]
use std::ffi::c_void;
#[cfg(windows)]
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
#[cfg(windows)]
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    DWM_WINDOW_CORNER_PREFERENCE,
};
#[cfg(windows)]
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, IsIconic, SetWindowLongPtrW, SetWindowPos, GWL_STYLE, SWP_FRAMECHANGED,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_NCACTIVATE, WM_NCCALCSIZE,
    WM_NCDESTROY, WM_NCPAINT, WS_BORDER, WS_CAPTION, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
    WS_DLGFRAME, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
};

use crate::window_physics::{side_by_side, SETTINGS_EDGE};

pub const SETTINGS_LABEL: &str = "settings";

#[cfg(windows)]
const SETTINGS_SUBCLASS_ID: usize = 0x5749_4E44_5345; // "WINDSE"

#[cfg(windows)]
fn apply_borderless_popup_style(win_hwnd: HWND, force_frame_change: bool) {
    unsafe {
        let orig = GetWindowLongPtrW(win_hwnd, GWL_STYLE);
        let strip = (WS_CAPTION.0
            | WS_DLGFRAME.0
            | WS_BORDER.0
            | WS_THICKFRAME.0
            | WS_SYSMENU.0
            | WS_MAXIMIZEBOX.0) as isize;
        let add = (WS_POPUP.0 | WS_MINIMIZEBOX.0 | WS_CLIPCHILDREN.0 | WS_CLIPSIBLINGS.0) as isize;
        let next = (orig & !strip) | add;
        if force_frame_change || next != orig {
            let _ = SetWindowLongPtrW(win_hwnd, GWL_STYLE, next);
            let _ = SetWindowPos(
                win_hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

#[cfg(windows)]
unsafe extern "system" fn settings_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _uid: usize,
    _ref_data: usize,
) -> LRESULT {
    match msg {
        WM_NCCALCSIZE if wparam.0 != 0 => return LRESULT(0),
        WM_NCPAINT => return LRESULT(0),
        WM_NCACTIVATE => {
            if !IsIconic(hwnd).as_bool() {
                return LRESULT(1);
            }
        }
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(settings_subclass_proc), SETTINGS_SUBCLASS_ID);
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wparam, lparam)
}

pub fn open_or_focus_settings_window(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }

    let url = WebviewUrl::App("index.html?view=settings".into());
    let builder = WebviewWindowBuilder::new(app, SETTINGS_LABEL, url)
        .title("WindAI Settings")
        .inner_size(696.0, 506.0)
        .center() // up and down; it moves to the left below
        .resizable(false)
        .maximizable(false)
        .minimizable(true)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(false)
        .focused(true)
        .visible(false);

    let Ok(win) = builder.build() else {
        return;
    };

    if let (Ok(Some(screen)), Ok(mut at)) = (win.primary_monitor(), win.outer_position()) {
        let scale = screen.scale_factor().max(0.5);
        let (left, _) = side_by_side(f64::from(screen.size().width) / scale);
        at.x = screen.position().x + ((left - SETTINGS_EDGE) * scale) as i32;
        let _ = win.set_position(at);
    }

    // However it closes, whatever was tried out and not saved is taken back.
    let handle = app.clone();
    win.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = handle.emit("settings:preview", ());
        }
    });

    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        let win_hwnd = HWND(hwnd.0 as *mut c_void);
        apply_borderless_popup_style(win_hwnd, true);
        unsafe {
            let corner_pref: DWM_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                win_hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner_pref as *const _ as *const c_void,
                std::mem::size_of::<DWM_WINDOW_CORNER_PREFERENCE>() as u32,
            );
            let _ = SetWindowSubclass(win_hwnd, Some(settings_subclass_proc), SETTINGS_SUBCLASS_ID, 0);
        }

        let win_clone = win.clone();
        win.on_window_event(move |event| {
            if matches!(event, WindowEvent::Focused(_)) {
                if let Ok(h) = win_clone.hwnd() {
                    apply_borderless_popup_style(HWND(h.0 as *mut c_void), false);
                }
            }
        });
    }

    let _ = win.show();
    let _ = win.set_focus();
}
