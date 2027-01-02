//! Small numbers on everything that can be clicked, for things that have no name or share one.
//! Windows draws them itself: a page would take a while to open, and memory at rest.

use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::glass_capture::{desktop, Grab};
use crate::voice::Voice;
use crate::voice_actions::is_part_of;
use crate::voice_match::Click;
use crate::voice_screen::Thing;

const LIFE: Duration = Duration::from_secs(15);
/// Two digits.
const MOST: usize = 99;

struct Numbers {
    id: u64,
    window: isize,
    front: isize,
    things: Vec<Thing>,
    /// How many came before number 1.
    skipped: usize,
    how: Click,
}

static SHOWN: Mutex<Option<Numbers>> = Mutex::new(None);
static PICKED: Mutex<Option<Numbers>> = Mutex::new(None);
static LAST_ID: AtomicU64 = AtomicU64::new(0);

/// Replaces the ones before. `how` is the click that a number stands for. False if it did not work.
pub fn show(app: &AppHandle, front: HWND, things: Vec<Thing>, how: Click) -> bool {
    show_from(app, front, things, 0, how)
}

/// The next 99. False if there are none.
pub fn more(app: &AppHandle) -> bool {
    let Some(Numbers { front, things, skipped, how, .. }) = take() else { return false };
    let skipped = skipped + MOST;
    if skipped >= things.len() {
        return false;
    }
    show_from(app, HWND(front as *mut _), things, skipped, how)
}

pub fn hide() {
    take();
}

pub fn are_shown() -> bool {
    SHOWN.lock().is_ok_and(|shown| shown.is_some())
}

/// What the number stands for. Hides them all, but remembers them for "1, 2 and 3".
pub fn pick(number: u8) -> Option<(HWND, Thing, Click)> {
    let mut picked = PICKED.lock().ok()?;
    if let Some(shown) = take() {
        *picked = Some(shown);
    }
    let Numbers { front, things, skipped, how, .. } = picked.as_ref()?;
    let thing = things.get(skipped + usize::from(number).checked_sub(1)?)?;
    Some((HWND(*front as *mut _), thing.clone(), *how))
}

fn take() -> Option<Numbers> {
    // The lock is free again before the other thread has to answer.
    let shown = SHOWN.lock().ok()?.take()?;
    let _ = unsafe { ShowWindow(HWND(shown.window as *mut _), SW_HIDE) };
    Some(shown)
}

fn show_from(app: &AppHandle, front: HWND, things: Vec<Thing>, skipped: usize, how: Click) -> bool {
    hide();
    let id = LAST_ID.fetch_add(1, SeqCst) + 1;
    let (app, front) = (app.clone(), front.0 as isize);
    let (ready, is_ready) = std::sync::mpsc::channel();
    let _ = std::thread::Builder::new().name("windai-numbers".into()).spawn(move || unsafe {
        let count = things.len().saturating_sub(skipped).min(MOST);
        let Some(window) = open(HWND(front as *mut _), &things[skipped..skipped + count]) else { return };
        if let Ok(mut shown) = SHOWN.lock() {
            *shown = Some(Numbers { id, window: window.0 as isize, front, things, skipped, how });
        }
        let _ = ready.send(());
        watch(&app, id, HWND(front as *mut _));
        let _ = DestroyWindow(window);
    });
    is_ready.recv_timeout(Duration::from_secs(1)).is_ok()
}

/// Until the user does something else. Runs only while numbers are shown.
unsafe fn watch(app: &AppHandle, id: u64, front: HWND) {
    let began = Instant::now();
    let place = || {
        let mut at = RECT::default();
        let _ = GetWindowRect(front, &mut at);
        at
    };
    let before = place();
    // One that is still down from before does not count.
    let mut free = false;
    while SHOWN.lock().is_ok_and(|shown| shown.as_ref().is_some_and(|shown| shown.id == id)) {
        // Not zero also after a tap that was shorter than the wait below.
        let pressed = [VK_ESCAPE, VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].map(|key| GetAsyncKeyState(key.0.into()) != 0).contains(&true);
        free |= !pressed;
        let moved = place() != before || !is_part_of(GetForegroundWindow(), front);
        // Not while the user is saying the number.
        let late = began.elapsed() > LIFE && !app.state::<Voice>().is_busy();
        if (free && pressed) || moved || late {
            hide_own(id);
            return;
        }
        MsgWaitForMultipleObjects(None, false, 50, QS_ALLINPUT);
        let mut message = MSG::default();
        while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
            DispatchMessageW(&message);
        }
    }
}

fn hide_own(id: u64) {
    if let Ok(mut shown) = SHOWN.lock() {
        if shown.as_ref().is_some_and(|shown| shown.id == id) {
            *shown = None;
        }
    }
}

unsafe extern "system" fn window_proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    DefWindowProcW(window, message, w, l)
}

unsafe fn open(front: HWND, things: &[Thing]) -> Option<HWND> {
    let scale = GetDpiForWindow(front).max(96) as f32 / 96.0;
    let size = badge_size(scale);
    let corners: Vec<(i32, i32)> = things.iter().map(|t| (t.at.left, t.at.top)).collect();
    let (left, top, w, h) = desktop();
    let places = place(&corners, size, RECT { left, top, right: left + w, bottom: top + h });
    let area = RECT {
        left: places.iter().map(|p| p.0).min()?,
        top: places.iter().map(|p| p.1).min()?,
        right: places.iter().map(|p| p.0).max()? + size.0,
        bottom: places.iter().map(|p| p.1).max()? + size.1,
    };
    let picture = draw(&places, size, scale, area)?;

    let class = WNDCLASSW { lpfnWndProc: Some(window_proc), lpszClassName: w!("WindAINumbers"), ..Default::default() };
    // Fails from the second time on, because it is still there.
    RegisterClassW(&class);
    let window = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
        class.lpszClassName,
        w!("WindAI numbers"),
        WS_POPUP,
        area.left,
        area.top,
        area.right - area.left,
        area.bottom - area.top,
        None,
        None,
        None,
        None,
    )
    .ok()?;
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
        ..Default::default()
    };
    let drawn = UpdateLayeredWindow(
        window,
        None,
        Some(&POINT { x: area.left, y: area.top }),
        Some(&SIZE { cx: area.right - area.left, cy: area.bottom - area.top }),
        Some(picture.dc),
        Some(&POINT::default()),
        COLORREF(0),
        Some(&blend),
        ULW_ALPHA,
    );
    if drawn.is_err() {
        let _ = DestroyWindow(window);
        return None;
    }
    let _ = ShowWindow(window, SW_SHOWNOACTIVATE);
    Some(window)
}

fn badge_size(scale: f32) -> (i32, i32) {
    ((25.0 * scale).round() as i32, (19.0 * scale).round() as i32)
}

/// At the top left corner of each thing, on the desktop and not on top of each other.
fn place(corners: &[(i32, i32)], (w, h): (i32, i32), desktop: RECT) -> Vec<(i32, i32)> {
    let mut placed: Vec<(i32, i32)> = Vec::with_capacity(corners.len());
    for (left, top) in corners {
        let home = (*left).clamp(desktop.left, desktop.right - w);
        let (mut x, mut y) = (home, (*top).clamp(desktop.top, desktop.bottom - h));
        let mut steps = 0;
        // With no room left, two on top of each other are better than an endless search.
        while let Some(other) =
            placed.iter().find(|(ox, oy)| (ox - x).abs() < w && (oy - y).abs() < h).filter(|_| steps < 500)
        {
            x = other.0 + w;
            steps += 1;
            // Four side by side is far enough from the thing itself.
            if steps % 4 == 0 || x + w > desktop.right {
                (x, y) = (home, y + h);
            }
            if y + h > desktop.bottom {
                (x, y) = (home, desktop.top);
            }
        }
        placed.push((x, y));
    }
    placed
}

/// Black pills with a rim of light like the island, as premultiplied BGRA.
unsafe fn draw(places: &[(i32, i32)], (w, h): (i32, i32), scale: f32, area: RECT) -> Option<Grab> {
    let (width, height) = (area.right - area.left, area.bottom - area.top);
    let picture = Grab::new(width as u32, height as u32)?;
    let font = CreateFontW(
        -(12.5 * scale).round() as i32,
        0,
        0,
        0,
        FW_SEMIBOLD.0 as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        ANTIALIASED_QUALITY,
        DEFAULT_PITCH.0.into(),
        w!("Segoe UI"),
    );
    let old = SelectObject(picture.dc, font.into());
    SetBkMode(picture.dc, TRANSPARENT);
    SetTextColor(picture.dc, COLORREF(0x00FF_FFFF));
    for (i, (x, y)) in places.iter().enumerate() {
        let (left, top) = (x - area.left, y - area.top);
        let mut text: Vec<u16> = (i + 1).to_string().encode_utf16().collect();
        let mut at = RECT { left, top, right: left + w, bottom: top + h };
        DrawTextW(picture.dc, &mut text, &mut at, DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOCLIP);
    }
    SelectObject(picture.dc, old);
    let _ = DeleteObject(font.into());
    let _ = GdiFlush();

    let pixels = std::slice::from_raw_parts_mut(picture.bits.cast_mut().cast::<[u8; 4]>(), (width * height) as usize);
    let radius = h as f32 / 2.0;
    for (x, y) in places {
        for row in 0..h {
            for column in 0..w {
                let pixel = &mut pixels[((y - area.top + row) * width + x - area.left + column) as usize];
                let (px, py) = (column as f32 + 0.5, row as f32 + 0.5);
                // How far inside the edge of the pill.
                let dx = (px - px.clamp(radius, w as f32 - radius)).abs();
                let inside = radius - dx.hypot(py - radius);
                let shape = inside.clamp(0.0, 1.0);
                let rim = (1.0 - (inside / scale - 0.5).abs()).clamp(0.0, 1.0) * (0.62 - 0.36 * py / h as f32);
                let light = rim.max(f32::from(pixel[1]) / 255.0);
                let shade = (shape * light * 255.0) as u8;
                *pixel = [shade, shade, shade, (shape * light.max(0.9) * 255.0) as u8];
            }
        }
    }
    Some(picture)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: RECT = RECT { left: 0, top: 0, right: 400, bottom: 300 };

    #[test]
    fn none_covers_another_or_leaves_the_screen() {
        let mut corners = vec![(10, 10), (10, 10), (12, 14), (395, 295), (390, 290), (-30, -5), (200, 100)];
        corners.extend([(50, 50); 12]);
        let placed = place(&corners, (22, 18), SCREEN);
        assert_eq!((placed[0], placed[1], placed[6]), ((10, 10), (32, 10), (200, 100)));
        for (i, (x, y)) in placed.iter().enumerate() {
            assert!((0..=378).contains(x) && (0..=282).contains(y), "{x} {y}");
            for (ox, oy) in &placed[i + 1..] {
                assert!((ox - x).abs() >= 22 || (oy - y).abs() >= 18, "{x},{y} covers {ox},{oy}");
            }
        }
    }

    #[test]
    fn a_full_edge_does_not_hang() {
        assert_eq!(place(&[(399, 100); 99], (22, 18), SCREEN).len(), 99);
    }

    /// Manual: numbers on the stand-in for a moment. Clicks have to go through them.
    #[test]
    #[ignore = "opens a window"]
    fn numbers_on_the_stand_in() {
        let it = crate::voice_screen::stand_in::StandIn::open(&[]);
        crate::voice_actions::bring_forward(it.window).unwrap();
        let mut things = crate::voice_screen::read(it.window);
        things.retain(|t| t.kind != crate::voice_screen::Kind::Text);
        let began = Instant::now();
        let window = unsafe { open(it.window, &things) }.unwrap();
        println!("{} numbers in {} ms", things.len(), began.elapsed().as_millis());
        std::thread::sleep(Duration::from_millis(300));
        let first = &things[things.len() - 1].at;
        let under = unsafe { WindowFromPoint(POINT { x: first.left + 6, y: first.top + 6 }) };
        assert_eq!(unsafe { is_part_of(under, it.window) }, true);
        assert_ne!(unsafe { GetForegroundWindow() }, window);
        let mut area = RECT::default();
        unsafe { GetWindowRect(it.window, &mut area) }.unwrap();
        let (area, pixels) = crate::glass_capture::snapshot(area, 1).unwrap();
        unsafe { DestroyWindow(window) }.unwrap();
        let mut file = format!("P6 {} {} 255\n", area.right - area.left, area.bottom - area.top).into_bytes();
        file.extend(pixels.chunks(4).flat_map(|p| [p[2], p[1], p[0]]));
        std::fs::write(std::env::var("WINDAI_PICTURE").unwrap(), file).unwrap();
    }

    /// Manual: writes what they look like over dark and light, as a picture.
    #[test]
    #[ignore = "writes a file"]
    fn picture_of_the_numbers() {
        let scale = 2.0;
        let size = badge_size(scale);
        let places: Vec<_> = (0..24).map(|i| (6 + i % 12 * 56, 6 + i / 12 * 60)).collect();
        let area = RECT { left: 0, top: 0, right: 680, bottom: 120 };
        let began = Instant::now();
        let picture = unsafe { draw(&places, size, scale, area) }.unwrap();
        println!("drawn in {} ms", began.elapsed().as_millis());
        let pixels = unsafe { std::slice::from_raw_parts(picture.bits.cast::<[u8; 4]>(), 680 * 120) };
        let mut file = b"P6 680 120 255\n".to_vec();
        for (i, [_, _, light, alpha]) in pixels.iter().enumerate() {
            let under = if i / 680 < 60 { 24 } else { 250 };
            let shade = u32::from(*light) + under * (255 - u32::from(*alpha)) / 255;
            file.extend([shade.min(255) as u8; 3]);
        }
        std::fs::write(std::env::var("WINDAI_PICTURE").unwrap(), file).unwrap();
    }
}
