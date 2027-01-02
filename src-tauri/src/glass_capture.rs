//! Live capture of the pixels behind the island, used only by the Extreme glass preset.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::ipc::Response;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, ReleaseDC,
    SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, COLORONCOLOR,
    DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HALFTONE, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SetWindowDisplayAffinity, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
};

const MAX_W: u32 = 640;
const MAX_H: u32 = 480;

static ENABLED: AtomicBool = AtomicBool::new(false);
/// One for each glass surface: the island, and the volume box below it.
static GRABS: Mutex<[Option<Grab>; 2]> = Mutex::new([None, None]);

/// Memory DC with a top-down 32-bit DIB selected into it, kept until the size changes.
pub(crate) struct Grab {
    pub(crate) dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    pub(crate) bits: *const u8,
    w: u32,
    h: u32,
    /// Half-size copy of the grab. The glass blurs it anyway, and it is a quarter of the IPC traffic.
    half: Vec<u8>,
    /// Last frame sent and the screen rect it came from, to skip frames that did not change.
    sent: Vec<u8>,
    sent_rect: Option<(i32, i32, u32, u32)>,
}

// The GDI handles and pixel pointer are only touched while GRABS is locked.
unsafe impl Send for Grab {}

impl Grab {
    pub(crate) fn new(w: u32, h: u32) -> Option<Self> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w as i32,
                biHeight: -(h as i32),
                biPlanes: 1,
                biBitCount: 32,
                ..Default::default()
            },
            ..Default::default()
        };
        unsafe {
            let dc = CreateCompatibleDC(None);
            if dc.is_invalid() {
                return None;
            }
            let mut bits: *mut c_void = std::ptr::null_mut();
            let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)
            else {
                let _ = DeleteDC(dc);
                return None;
            };
            let previous = SelectObject(dc, bitmap.into());
            SetStretchBltMode(dc, COLORONCOLOR);
            Some(Self {
                dc,
                bitmap,
                previous,
                bits: bits.cast(),
                w,
                h,
                half: vec![0; ((w / 2) * (h / 2) * 4) as usize],
                sent: vec![0; ((w / 2) * (h / 2) * 4) as usize],
                sent_rect: None,
            })
        }
    }

    fn shrink(&mut self) {
        let full =
            unsafe { std::slice::from_raw_parts(self.bits, (self.w * self.h * 4) as usize) };
        halve(full, self.w as usize, &mut self.half);
    }
}

impl Drop for Grab {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.previous);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

/// Hides the island from screen capture while Extreme is active, so it never captures itself.
/// Returns whether live capture can be used. Runs on the main thread, which keeps on/off calls in order.
#[tauri::command]
pub fn set_extreme_glass_capture(app: AppHandle, enabled: bool) -> bool {
    let affinity = if enabled { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
    let applied = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| unsafe {
            SetWindowDisplayAffinity(HWND(h.0 as *mut c_void), affinity).is_ok()
        });
    let active = enabled && applied;
    ENABLED.store(active, Ordering::SeqCst);
    if !active {
        if let Ok(mut grabs) = GRABS.lock() {
            *grabs = [None, None];
        }
    }
    active
}

/// Half-size BGRA pixels of a physical-pixel screen rect, after a little-endian `[w: u32, h: u32]` header.
/// Only the header comes back when the same rect still shows the same pixels to the same surface.
#[tauri::command(async)]
pub fn capture_pill_backdrop(
    surface: usize,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
) -> Result<Response, String> {
    let mut grabs = GRABS.lock().map_err(|e| e.to_string())?;
    // Checked under the lock so a late frame cannot recreate the buffers after they were freed.
    if !ENABLED.load(Ordering::SeqCst) {
        return Err("glass capture is off".into());
    }
    grabs
        .get_mut(surface)
        .and_then(|grab| capture(grab, (x, y, w, h)))
        .map(Response::new)
        .ok_or_else(|| "screen capture failed".into())
}

/// The part of `area` that is on the desktop, and its BGRA pixels, `zoom` times as large.
pub(crate) fn snapshot(area: RECT, zoom: u32) -> Option<(RECT, Vec<u8>)> {
    let size = |from: i32, to: i32| u32::try_from(to - from).ok();
    let rect = (area.left, area.top, size(area.left, area.right)?, size(area.top, area.bottom)?);
    let (x, y, w, h) = clamp_rect(rect, desktop())?;
    let (out_w, out_h) = (w * zoom, h * zoom);
    let grab = Grab::new(out_w, out_h)?;
    unsafe {
        SetStretchBltMode(grab.dc, HALFTONE);
        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        let (from, to) = ((w as i32, h as i32), (out_w as i32, out_h as i32));
        let ok = StretchBlt(grab.dc, 0, 0, to.0, to.1, Some(screen), x, y, from.0, from.1, SRCCOPY).as_bool();
        ReleaseDC(None, screen);
        let _ = GdiFlush();
        let area = RECT { left: x, top: y, right: x + w as i32, bottom: y + h as i32 };
        ok.then(|| (area, std::slice::from_raw_parts(grab.bits, (out_w * out_h * 4) as usize).to_vec()))
    }
}

pub(crate) fn desktop() -> (i32, i32, i32, i32) {
    unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    }
}

fn capture(slot: &mut Option<Grab>, rect: (i32, i32, u32, u32)) -> Option<Vec<u8>> {
    let (x, y, w, h) = clamp_rect(rect, desktop())?;
    let (out_w, out_h) = capped_size(w, h);

    if !matches!(slot, Some(g) if g.w == out_w && g.h == out_h) {
        *slot = None;
        *slot = Grab::new(out_w, out_h);
    }
    let grab = slot.as_mut()?;
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        // Identical to BitBlt at 1:1; only scales when the rect is over the size cap.
        let ok = StretchBlt(
            grab.dc,
            0,
            0,
            out_w as i32,
            out_h as i32,
            Some(screen),
            x,
            y,
            w as i32,
            h as i32,
            SRCCOPY,
        )
        .as_bool();
        ReleaseDC(None, screen);
        let _ = GdiFlush();
        if !ok {
            return None;
        }
    }
    grab.shrink();
    let unchanged = grab.sent_rect == Some((x, y, w, h)) && grab.half == grab.sent;
    let mut out = Vec::with_capacity(if unchanged { 8 } else { 8 + grab.sent.len() });
    out.extend_from_slice(&(out_w / 2).to_le_bytes());
    out.extend_from_slice(&(out_h / 2).to_le_bytes());
    if !unchanged {
        out.extend_from_slice(&grab.half);
        std::mem::swap(&mut grab.half, &mut grab.sent);
        grab.sent_rect = Some((x, y, w, h));
    }
    Some(out)
}

/// Averages every 2x2 block of 32-bit pixels; an odd last row or column is dropped.
fn halve(full: &[u8], w: usize, half: &mut [u8]) {
    let stride = w * 4;
    for (rows, out) in full.chunks_exact(stride * 2).zip(half.chunks_exact_mut(w / 2 * 4)) {
        let (top, bottom) = rows.split_at(stride);
        for ((t, b), o) in top.chunks_exact(8).zip(bottom.chunks_exact(8)).zip(out.chunks_exact_mut(4)) {
            for c in 0..4 {
                let sum = u16::from(t[c]) + u16::from(t[c + 4]) + u16::from(b[c]) + u16::from(b[c + 4]);
                o[c] = ((sum + 2) / 4) as u8;
            }
        }
    }
}

fn clamp_rect(
    (x, y, w, h): (i32, i32, u32, u32),
    (dx, dy, dw, dh): (i32, i32, i32, i32),
) -> Option<(i32, i32, u32, u32)> {
    let (x, y, w, h) = (i64::from(x), i64::from(y), i64::from(w), i64::from(h));
    let (dx, dy, dw, dh) = (i64::from(dx), i64::from(dy), i64::from(dw), i64::from(dh));
    let (left, top) = (x.max(dx), y.max(dy));
    let (right, bottom) = ((x + w).min(dx + dw), (y + h).min(dy + dh));
    (right > left && bottom > top).then(|| {
        (left as i32, top as i32, (right - left) as u32, (bottom - top) as u32)
    })
}

fn capped_size(w: u32, h: u32) -> (u32, u32) {
    let scale = (f64::from(MAX_W) / f64::from(w))
        .min(f64::from(MAX_H) / f64::from(h))
        .min(1.0);
    let fit = |v: u32| ((f64::from(v) * scale).round() as u32).max(2);
    (fit(w), fit(h))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glass_rects_stay_on_the_desktop_and_under_the_cap() {
        let desktop = (-1920, 0, 3840, 1080);
        assert_eq!(clamp_rect((600, 0, 590, 410), desktop), Some((600, 0, 590, 410)));
        assert_eq!(clamp_rect((-2000, -10, 200, 50), desktop), Some((-1920, 0, 120, 40)));
        assert_eq!(clamp_rect((5000, 0, 10, 10), desktop), None);
        assert_eq!(clamp_rect((i32::MAX, i32::MAX, u32::MAX, u32::MAX), desktop), None);
        assert_eq!(clamp_rect((0, 0, 0, 10), desktop), None);
        assert_eq!(capped_size(590, 410), (590, 410));
        assert_eq!(capped_size(1280, 720), (640, 360));
        assert_eq!(capped_size(1, 100_000), (2, 480));
    }

    #[test]
    fn glass_halving_averages_blocks_and_drops_the_odd_edge() {
        // 3x3 pixels: only the top-left 2x2 block survives.
        let mut full = [0u8; 36];
        full[0..4].copy_from_slice(&[10, 0, 255, 1]);
        full[4..8].copy_from_slice(&[20, 0, 255, 1]);
        full[12..16].copy_from_slice(&[30, 0, 255, 1]);
        full[16..20].copy_from_slice(&[41, 1, 255, 1]);
        let mut half = [0u8; 4];
        halve(&full, 3, &mut half);
        assert_eq!(half, [25, 0, 255, 1]);
    }

    #[test]
    fn glass_frame_has_header_and_reuses_the_dib() {
        let mut slot = None;
        let rect = (0, 0, 64, 32);
        // A locked or headless desktop has nothing to grab.
        let Some(frame) = capture(&mut slot, rect) else { return };
        assert_eq!(frame.len(), 8 + 32 * 16 * 4);
        assert_eq!(frame[..8], [32, 0, 0, 0, 16, 0, 0, 0]);
        let first = slot.as_ref().unwrap().bits;
        capture(&mut slot, rect).unwrap();
        assert_eq!(first, slot.as_ref().unwrap().bits);
        // A different spot is always sent in full, even if it happens to look the same.
        assert_eq!(capture(&mut slot, (1, 0, 64, 32)).unwrap().len(), frame.len());
        // One changed byte is enough to resend; matching pixels are not sent again.
        slot.as_mut().unwrap().sent[0] ^= 1;
        assert_eq!(capture(&mut slot, (1, 0, 64, 32)).unwrap().len(), frame.len());
        let still = (0..20).any(|_| capture(&mut slot, (1, 0, 64, 32)).unwrap().len() == 8);
        assert!(still, "a static corner should produce an unchanged frame");
    }
}
