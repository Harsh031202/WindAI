//! Scrolls on and on, a little at a time, until "stop", a click, a key or another window.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow, GetWindowRect, SetCursorPos, WindowFromPoint};

use crate::voice_actions::{bring_forward, is_down, is_part_of, process_of, reach};
use crate::voice_daily::Daily;
use crate::voice_match::{words, Scroll, FILLER};
use crate::wifi::class_of;
use crate::voice_more::says;

/// Of the wheel in a second. One click of it is 120, in a browser about 100 pixels.
const PACES: [f32; 6] = [60.0, 110.0, 200.0, 360.0, 650.0, 1200.0];
const USUAL: usize = 2;
const LONGEST: Duration = Duration::from_secs(15 * 60);

/// The one that is running, or 0.
static RUNNING: AtomicU64 = AtomicU64::new(0);
static LAST: AtomicU64 = AtomicU64::new(0);
static PACE: AtomicUsize = AtomicUsize::new(USUAL);

pub fn is_on() -> bool {
    RUNNING.load(SeqCst) != 0
}

/// False if nothing was scrolling.
pub fn stop() -> bool {
    RUNNING.swap(0, SeqCst) != 0
}

pub fn change_pace(faster: bool) {
    let now = PACE.load(SeqCst);
    PACE.store(if faster { (now + 1).min(PACES.len() - 1) } else { now.saturating_sub(1) }, SeqCst);
}

/// What these words mean while it scrolls. "Stop" alone would pause the music.
pub fn hear(heard: &str) -> Option<Daily> {
    let words = words(heard);
    let words: Vec<&str> = words.iter().map(String::as_str).filter(|word| !FILLER.contains(word)).collect();
    if says(&["stop|pause|wait|enough|hold|halt", "stop|pause|end scrolling|scroll|there|here|it|now|moving", "stop stop stop?", "hold on", "thats enough", "dont scroll"], &words) {
        return Some(Daily::StopScrolling);
    }
    // "Go even more fast", "faster and faster", and "faster" heard as "auster" or "far too"
    let only = |any: &[&str]| words.len() <= 6 && words.iter().any(|word| any.contains(word)) && words.iter().all(|word| {
        any.contains(word) || ["scroll", "scrolling", "go", "move", "even", "more", "much", "very", "and", "bit", "little", "way", "make", "keep", "too", "speed", "still", "lot", "down", "up", "roll", "really", "rapidly"].contains(word)
    });
    if only(&["faster", "fast", "fastly", "quicker", "quick", "quickly", "auster", "foster", "fasta", "far", "farther"]) && !says(&["too fast|quick"], &words) || says(&["speed up", "speed it up", "too slow", "increase|double scroll|scrolling? speed"], &words) {
        return Some(Daily::ScrollPace { faster: true });
    }
    (only(&["slower", "slow", "slowly"]) || says(&["slow down", "slow it down", "too fast|quick", "decrease|reduce scroll|scrolling? speed"], &words)).then_some(Daily::ScrollPace { faster: false })
}

/// The wheel turns what is below the mouse.
fn mouse_over(front: HWND) {
    unsafe {
        let (mut mouse, mut at) = (POINT::default(), RECT::default());
        let _ = GetCursorPos(&mut mouse);
        if !is_part_of(WindowFromPoint(mouse), front) && GetWindowRect(front, &mut at).is_ok() {
            let _ = SetCursorPos((at.left + at.right) / 2, (at.top + at.bottom) / 2);
        }
    }
}

pub fn start(front: HWND, down: bool) -> Result<(), String> {
    reach(front)?;
    bring_forward(front)?;
    mouse_over(front);
    let id = LAST.fetch_add(1, SeqCst) + 1;
    PACE.store(USUAL, SeqCst);
    RUNNING.store(id, SeqCst);
    let front = front.0 as isize;
    std::thread::spawn(move || {
        run(HWND(front as *mut _), down, id);
        let _ = RUNNING.compare_exchange(id, 0, SeqCst, SeqCst);
    });
    Ok(())
}

fn run(front: HWND, down: bool, id: u64) {
    let began = Instant::now();
    let (mut before, mut owed) = (began, 0.0);
    while RUNNING.load(SeqCst) == id && began.elapsed() < LONGEST {
        std::thread::sleep(Duration::from_millis(15));
        let passed = before.elapsed().min(Duration::from_millis(100)).as_secs_f32();
        before = Instant::now();
        // Held to talk to WindAI. With Ctrl the wheel would zoom.
        if [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN].into_iter().any(is_down) {
            continue;
        }
        let taken = [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_ESCAPE, VK_SPACE, VK_UP, VK_DOWN, VK_PRIOR, VK_NEXT, VK_HOME, VK_END];
        if taken.into_iter().any(is_down) {
            return;
        }
        let mut mouse = POINT::default();
        unsafe {
            let now = GetForegroundWindow();
            if now != front && process_of(now) != std::process::id() {
                return;
            }
            let _ = GetCursorPos(&mut mouse);
            // Over another window, or the island: waits until the mouse is back.
            if !is_part_of(WindowFromPoint(mouse), front) {
                continue;
            }
        }
        owed += PACES[PACE.load(SeqCst)] * passed;
        let turn = owed as i32;
        if turn > 0 {
            owed -= turn as f32;
            turn_wheel(if down { -turn } else { turn });
        }
    }
}

/// A few clicks of the wheel that goes left and right.
pub fn sideways(front: HWND, right: bool) -> Result<(), String> {
    bring_forward(front)?;
    mouse_over(front);
    for _ in 0..4 {
        turn(MOUSEEVENTF_HWHEEL, if right { 120 } else { -120 });
        std::thread::sleep(Duration::from_millis(40));
    }
    Ok(())
}

/// For what a browser shows, when it does not say what can scroll: a part of a page, as in YouTube Music. False for other programs.
pub fn by_wheel(front: HWND, to: Scroll) -> bool {
    unsafe {
        let (mut mouse, mut at) = (POINT::default(), RECT::default());
        if GetWindowRect(front, &mut at).is_err() || GetCursorPos(&mut mouse).is_err() {
            return false;
        }
        let middle = POINT { x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 };
        let below = WindowFromPoint(middle);
        if !is_part_of(below, front) || !["Chrome_", "Mozilla"].iter().any(|name| class_of(below).starts_with(name)) {
            return false;
        }
        let _ = SetCursorPos(middle.x, middle.y);
        std::thread::sleep(Duration::from_millis(30));
        // About what the window shows. A browser never goes further for one turn, and takes turns together that come faster.
        const PAGE: i32 = 6 * 120;
        // shortcut: 60 times what the window shows, until someone has a longer list.
        let (by, times) = match to {
            Scroll::Up => (PAGE, 1),
            Scroll::Down => (-PAGE, 1),
            Scroll::Top => (2 * PAGE, 60),
            Scroll::Bottom => (-2 * PAGE, 60),
        };
        for _ in 0..times {
            turn_wheel(by);
            std::thread::sleep(Duration::from_millis(17));
        }
        std::thread::sleep(Duration::from_millis(60));
        let _ = SetCursorPos(mouse.x, mouse.y);
    }
    true
}

fn turn_wheel(by: i32) {
    turn(MOUSEEVENTF_WHEEL, by);
}

fn turn(wheel: MOUSE_EVENT_FLAGS, by: i32) {
    let input = INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { mouseData: by as u32, dwFlags: wheel, ..Default::default() } } };
    unsafe { SendInput(&[input], size_of::<INPUT>() as i32) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_and_changes_pace() {
        for said in ["Stop", "Stop.", "Okay, stop", "Stop scrolling", "Stop it", "That's enough", "Wait", "Stop there"] {
            assert_eq!(hear(said), Some(Daily::StopScrolling), "{said}");
        }
        for (said, faster) in [("Faster", true), ("Scroll faster", true), ("A bit faster", true), ("Speed up", true), ("Slower", false), ("Slow down", false), ("Too fast", false), ("Go even more fast.", true), ("Go far too", true), ("Go very fast.", true), ("Go faster and faster", true), ("Auster", true), ("Go even slower", false), ("Too slow", true), ("Roll down fastly.", true), ("Scroll down faster", true)] {
            assert_eq!(hear(said), Some(Daily::ScrollPace { faster }), "{said}");
        }
        for said in ["Scroll up", "Open YouTube", "Stop the timer", "I had enough of this weather", "Click on the first link", "It is getting faster every year", "Go to the far end", "How fast is light"] {
            assert_eq!(hear(said), None, "{said}");
        }
        assert!(!stop());
    }

    /// Needs `WINDAI_WINDOW`, part of a window's title, and `WINDAI_ADDRESS`, a file that the page tells its place to.
    #[test]
    #[ignore = "takes the mouse"]
    fn on_a_real_page() {
        use windows::Win32::UI::WindowsAndMessaging::{GetTopWindow, GetWindow, GW_HWNDNEXT};
        crate::voice_screen::stand_in::get_ready();
        let title = |window| crate::window_focus::get_window_text(window);
        let mut window = unsafe { GetTopWindow(None).unwrap() };
        while !title(window).contains(&std::env::var("WINDAI_WINDOW").unwrap()) {
            window = unsafe { GetWindow(window, GW_HWNDNEXT).unwrap() };
        }
        start(window, true).unwrap();
        for second in 1..=4 {
            std::thread::sleep(Duration::from_secs(1));
            println!("{second}s on={} {}", is_on(), title(window));
            if second == 2 {
                change_pace(true);
            }
        }
        println!("stopped={}", stop());
        for _ in 0..2 {
            std::thread::sleep(Duration::from_millis(700));
            println!("after on={} {}", is_on(), title(window));
        }
    }
}
