//! Does what `voice_daily` understood.

use std::io::Write;
use std::os::windows::process::CommandExt;
use std::process::{Child, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use tauri::{AppHandle, Emitter, Manager};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
use windows::Win32::System::Shutdown::{ExitWindowsEx, EWX_LOGOFF, SHUTDOWN_REASON};
use windows::Win32::System::SystemInformation::{GetLocalTime, GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::UI::Accessibility::IUIAutomationScrollPattern;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::{SHChangeNotify, SHEmptyRecycleBinW, SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND};
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::settings::{AppSettings, City};
use crate::voice::Voice;
use crate::voice_actions::{bring_forward, browse, browser_of, close_site, close_windows, done, done_with, go_to, is_part_of, process_of, program_of, reach, send, soon_in, window_called, App, Done};
use crate::voice_daily::{AppAct, Case, Daily, Fact};
use crate::voice_match::{encode, Click, Key, Scroll, To};
use crate::voice_guess::closest;
use crate::voice_more_actions::{menu_of_tab, pick_item, sky, spoken};
use crate::voice_press::{click, focus, press_key, selected, type_text, Focus};
use crate::voice_screen::{read, scroll_to as scroll_to_thing, Kind};
use crate::weather::{fetch, search_cities};
use crate::wifi::class_of;
use crate::window_focus::{force_focus_hwnd, get_window_text, shell_open};
use crate::{notif_suppressor, pc_stats, voice_scroll, AppState};

const NO_WINDOW: u32 = 0x0800_0000;

/// The voice that reads aloud, to stop it.
static READER: Mutex<Option<Child>> = Mutex::new(None);

/// None: the island shows the result itself.
pub fn run(app: &AppHandle, front: HWND, apps: &[App], what: Daily) -> Result<Option<Done>, String> {
    Ok(Some(match what {
        Daily::Newest(place) => newest(app, place)?,
        Daily::TaskDone(title) => {
            let (id, title) = task(app, &title)?;
            let _ = app.emit("todos:updated", app.state::<AppState>().todo_store.toggle(&id));
            done_with("task", "Done:", title)
        }
        Daily::TaskGone(title) => {
            let (id, title) = task(app, &title)?;
            let _ = app.emit("todos:updated", app.state::<AppState>().todo_store.delete(&id));
            done_with("task", "Deleted", title)
        }
        Daily::TasksCleared => {
            let _ = app.emit("todos:updated", app.state::<AppState>().todo_store.clear_completed());
            done("task", "Finished tasks are gone")
        }
        Daily::NextTask => {
            let all = app.state::<AppState>().todo_store.get_all();
            let open = all.iter().filter(|todo| !todo.completed);
            let next = open.clone().filter(|todo| !todo.reminded).filter_map(|todo| Some((todo.remind_at?, &todo.title))).min();
            match (next, open.last()) {
                (Some((at, title)), _) => done_with("task", &format!("{title}, in"), spoken(((at - crate::paths::now_ms()).max(60_000) / 60_000 * 60) as u32)),
                (None, Some(todo)) => done_with("task", "Next:", &todo.title),
                (None, None) => done("task", "Nothing left to do"),
            }
        }
        Daily::Tell(Fact::User) => {
            let name = app.state::<AppState>().settings_store.get().user_name;
            let name = if name.is_empty() { std::env::var("USERNAME").unwrap_or_default() } else { name };
            done_with("window", "You are", name)
        }
        Daily::Weather { city, tomorrow } => weather(app.state::<AppState>().settings_store.get(), city, tomorrow)?,
        Daily::ClockIn(city) => {
            let (name, found) = forecast(None, Some(city))?;
            let time = found["current"]["time"].as_str().and_then(|time| time.split('T').nth(1)).ok_or("No time right now")?;
            done_with("clock", &format!("{name}:"), time)
        }
        Daily::Read => {
            let text = selected().filter(|text| !text.trim().is_empty()).unwrap_or_else(|| {
                let on_page = crate::voice_page::read(front);
                let things = if on_page.is_empty() { read(front) } else { on_page };
                things.into_iter().filter(|thing| thing.kind == Kind::Text).map(|thing| thing.name).collect::<Vec<_>>().join(". ")
            });
            if text.trim().is_empty() {
                return Err("There is nothing to read".into());
            }
            // Else it would hear itself.
            app.state::<Voice>().close();
            speak(&text)?;
            done("volume", "Reading")
        }
        what => on_pc(front, apps, what)?,
    }))
}

/// What needs nothing of WindAI.
/// One after the other, as the page moves up each time.
fn empty_cart(front: HWND) -> Result<(), String> {
    reach(front)?;
    let ids = || {
        let found = std::cell::RefCell::new(Vec::new());
        scroll_to_thing(front, false, |page| {
            *found.borrow_mut() = crate::voice_page::cart_items(page).into_iter().map(|i| page[i].id.clone()).collect::<Vec<_>>();
            None
        });
        found.into_inner()
    };
    let press = |id: &[i32]| -> Result<(), String> {
        let thing = scroll_to_thing(front, false, |page| page.iter().position(|t| t.id == id)).ok_or("That has changed")?;
        crate::voice_screen::under(&thing)?;
        click(front, &thing, Click::Left)
    };
    let (mut before, mut failed) = (Vec::new(), 0);
    let mut now = ids();
    if now.is_empty() {
        return Err("Nothing to remove here".into());
    }
    for _ in 0..100 {
        // "Remove this item?" in a window on the page has a button of its own, and that is the new one.
        let Some(next) = now.iter().find(|id| !before.contains(*id)).or(now.first()).cloned() else { return Ok(()) };
        // What was just removed can go away below the mouse.
        if let Err(why) = press(&next) {
            failed += 1;
            if failed > 3 {
                return Err(why);
            }
        }
        before = now;
        let began = Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(400));
            now = ids();
            // An empty list can be a page that loads again.
            if now != before && !now.is_empty() {
                break;
            }
            let waited = began.elapsed();
            if now.is_empty() && waited > Duration::from_secs(2) {
                return Ok(());
            }
            if waited > Duration::from_secs(6) {
                return Err("Could not remove everything".into());
            }
        }
    }
    Err("Could not remove everything".into())
}

fn add_to_cart(front: HWND, all: &[u8]) -> Result<usize, String> {
    reach(front)?;
    let names = std::cell::RefCell::new(Vec::new());
    scroll_to_thing(front, true, |page| {
        *names.borrow_mut() = crate::voice_page::product_names(page, all);
        None
    });
    let names = names.into_inner();
    if names.len() < all.len() {
        return Err("There aren't that many".into());
    }
    for (i, name) in names.iter().enumerate() {
        let missing = || if i == 0 { "No “Add to cart” there".to_string() } else { format!("Added {i}, but not the rest") };
        let button = scroll_to_thing(front, false, |page| crate::voice_page::buys_called(page, name)).ok_or_else(missing)?;
        crate::voice_screen::under(&button)?;
        click(front, &button, Click::Left)?;
        std::thread::sleep(Duration::from_millis(900));
    }
    Ok(names.len())
}

pub(crate) fn on_pc(front: HWND, apps: &[App], what: Daily) -> Result<Done, String> {
    Ok(match what {
        Daily::Rename(name) => {
            in_files(front)?;
            press(front, &[VK_F2])?;
            let Some(name) = name else { return Ok(done("folder", "Type the new name")) };
            type_name(front, &name)?;
            done_with("folder", "Renamed to", name)
        }
        Daily::NewFolder(name) => {
            in_files(front)?;
            press(front, &[VK_CONTROL, VK_SHIFT, VK_N])?;
            let Some(name) = name else { return Ok(done("folder", "New folder")) };
            type_name(front, &name)?;
            done_with("folder", "New folder", name)
        }
        Daily::Sort(by) => {
            in_files(front)?;
            press_one_of(front, &["sort"])?;
            if by == "size" {
                pick_item(front, &["more"])?;
            }
            pick_item(front, &[by])?;
            done_with("folder", "Sorted by", by)
        }
        Daily::DeleteFile => {
            in_files(front)?;
            press(front, &[VK_DELETE])?;
            done("folder", "Moved to the Recycle Bin")
        }
        Daily::Hidden(on) => {
            // Windows counts 1 for shown and 2 for hidden.
            explorer_option("Hidden", if on { 1 } else { 2 })?;
            done("folder", if on { "Hidden files are shown" } else { "Hidden files are hidden" })
        }
        Daily::Endings(on) => {
            explorer_option("HideFileExt", u32::from(!on))?;
            done("folder", if on { "File extensions are shown" } else { "File extensions are hidden" })
        }
        Daily::EmptyBin => {
            // An empty bin is an error for Windows.
            let _ = unsafe { SHEmptyRecycleBinW(None, PCWSTR::null(), SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND) };
            done("folder", "The Recycle Bin is empty")
        }
        Daily::Open(name, what, _) => {
            if !shell_open(what) {
                return Err(format!("Could not open {name}"));
            }
            done_with("app", "Opening", name)
        }
        Daily::Drive(letter) => {
            let path = format!("{letter}:\\");
            if !std::path::Path::new(&path).exists() {
                return Err(format!("There is no drive {letter}"));
            }
            shell_open(&path);
            done_with("folder", "Opening", format!("drive {letter}"))
        }
        Daily::EmptyCart => {
            empty_cart(front)?;
            done("tasks", "Cart is empty")
        }
        Daily::AddToCart(all) => {
            let count = add_to_cart(front, &all)?;
            done("tasks", &format!("Added {count} products"))
        }
        Daily::CloseOthers => match close_windows(Some(front)) {
            0 => return Err("Nothing else is open".into()),
            1 => done("window", "Closing one window"),
            many => done_with("window", "Closing", format!("{many} windows")),
        },
        Daily::App(act, name) => {
            let found = window_called(apps, &name).ok_or_else(|| format!("{name} isn't open"))?;
            reach(found)?;
            match act {
                AppAct::Minimize => unsafe { _ = ShowWindowAsync(found, SW_MINIMIZE) },
                AppAct::Maximize => {
                    force_focus_hwnd(found);
                    unsafe { _ = ShowWindowAsync(found, SW_MAXIMIZE) }
                }
                AppAct::Kill => {
                    let id = unsafe { process_of(found) }.to_string();
                    let ended = std::process::Command::new("taskkill.exe").args(["/F", "/T", "/PID", &id]).creation_flags(NO_WINDOW).status();
                    if !ended.is_ok_and(|status| status.success()) {
                        return Err(format!("Could not end {name}"));
                    }
                }
            }
            done_with("window", match act {
                AppAct::Minimize => "Minimized",
                AppAct::Maximize => "Maximized",
                AppAct::Kill => "Ended",
            }, name)
        }
        Daily::Place(x, y) => {
            reach(front)?;
            let screen = work_area(front).ok_or("Can't find the screen")?;
            let (w, h) = (screen.right - screen.left, screen.bottom - screen.top);
            let at = if (x, y) == (0, 0) {
                let now = frame(front).ok_or("Can't find the window")?;
                // One that fills the screen can't be in the middle of it.
                let (w2, h2) = ((now.right - now.left).min(w * 3 / 4), (now.bottom - now.top).min(h * 3 / 4));
                let (left, top) = (screen.left + (w - w2) / 2, screen.top + (h - h2) / 2);
                RECT { left, top, right: left + w2, bottom: top + h2 }
            } else {
                let (left, top) = (screen.left + if x > 0 { w / 2 } else { 0 }, screen.top + if y > 0 { h / 2 } else { 0 });
                RECT { left, top, right: left + w / 2, bottom: top + h / 2 }
            };
            put(front, at)?;
            done("window", if (x, y) == (0, 0) { "In the middle" } else { "In the corner" })
        }
        Daily::Resize { bigger } => {
            reach(front)?;
            let (screen, now) = work_area(front).zip(frame(front)).ok_or("Can't find the window")?;
            put(front, resized(now, screen, bigger))?;
            done("window", if bigger { "Bigger" } else { "Smaller" })
        }
        Daily::OnTop(on) => {
            reach(front)?;
            let after = if on { HWND_TOPMOST } else { HWND_NOTOPMOST };
            unsafe { SetWindowPos(front, Some(after), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) }.map_err(|e| e.message())?;
            done("window", if on { "Stays on top" } else { "No longer on top" })
        }
        Daily::Restore => {
            reach(front)?;
            unsafe { _ = ShowWindowAsync(front, SW_RESTORE) }
            done("window", "Normal size")
        }
        Daily::SideBySide(left, right) => {
            // What is not open yet is opened first.
            let of = |name: &str| {
                if window_called(apps, name).is_none() {
                    match apps.iter().find(|app| app.name == name) {
                        Some(app) => crate::voice_actions::open(app)?,
                        None if name == "File Explorer" => _ = shell_open("explorer.exe"),
                        None => {}
                    }
                }
                soon_in(Duration::from_secs(8), || window_called(apps, name)).ok_or_else(|| format!("{name} isn't open"))
            };
            let (a, b) = (of(&left)?, of(&right)?);
            reach(a).and(reach(b))?;
            let screen = work_area(front).or_else(|| work_area(a)).ok_or("Can't find the screen")?;
            let middle = (screen.left + screen.right) / 2;
            force_focus_hwnd(b);
            put(b, RECT { left: middle, ..screen })?;
            force_focus_hwnd(a);
            put(a, RECT { right: middle, ..screen })?;
            done_with("window", "Side by side:", format!("{left}, {right}"))
        }
        Daily::ScreenOff => {
            const OFF: isize = 2;
            unsafe { PostMessageW(Some(HWND_BROADCAST), WM_SYSCOMMAND, WPARAM(SC_MONITORPOWER as usize), LPARAM(OFF)) }.map_err(|e| e.message())?;
            done("moon", "Screen off")
        }
        Daily::LogOut => {
            // Without force, so that apps can still ask to save.
            unsafe { ExitWindowsEx(EWX_LOGOFF, SHUTDOWN_REASON(0)) }.map_err(|_| "Windows did not allow that")?;
            done("power", "Signing out")
        }
        Daily::Hibernate => {
            shutdown(&["/h"])?;
            done("moon", "Hibernating")
        }
        Daily::Later { restart, seconds } => {
            shutdown(&[if restart { "/r" } else { "/s" }, "/t", &seconds.to_string()])?;
            done_with("power", if restart { "Restart in" } else { "Off in" }, spoken(seconds))
        }
        Daily::NotLater => {
            shutdown(&["/a"]).map_err(|_| "No shutdown was planned")?;
            done("power", "The PC stays on")
        }
        Daily::Tell(fact) => tell(fact)?,
        Daily::ClearClipboard => {
            unsafe {
                OpenClipboard(None).map_err(|_| "Another app uses the clipboard")?;
                let emptied = EmptyClipboard();
                let _ = CloseClipboard();
                emptied.map_err(|e| e.message())?;
            }
            done("keyboard", "The clipboard is empty")
        }
        Daily::BrowserPage(name, page) => {
            let browser = browser_of(front).ok_or("Open a browser first")?.to_lowercase();
            if browser.ends_with("firefox.exe") || browser.ends_with("zen.exe") {
                return Err("Only works in Chrome and Edge".into());
            }
            press(front, &[VK_CONTROL, VK_T])?;
            go_to(front, &format!("chrome://{page}"))?;
            done_with("tab", "Opening", name)
        }
        Daily::TabMenu(shown, starts) => {
            menu_of_tab(front, starts)?;
            done("tab", shown)
        }
        Daily::PageMenu(shown, starts) => {
            browser_of(front).ok_or("Open a browser first")?;
            bring_forward(front)?;
            send(front, &[VK_SHIFT, VK_F10], true)?;
            pick_item(front, starts)?;
            done("tab", shown)
        }
        Daily::Combo(names) => {
            reach(front)?;
            if names == ["ctrl", "alt", "delete"] {
                return Err("Windows lets only you press that".into());
            }
            let keys: Option<Vec<VIRTUAL_KEY>> = names.iter().map(|name| key(name)).collect();
            send(front, &keys.ok_or("No such key")?, true)?;
            done_with("keyboard", "Pressed", names.join(" + "))
        }
        Daily::Call(what) => call(front, what)?,
        Daily::Letters(case) => {
            let text = selected_in_text(front)?;
            if text.trim_end_matches(['\r', '\n']).contains(['\r', '\n']) {
                return Err("Only one line at a time".into());
            }
            type_text(front, &in_case(&text, case))?;
            done("keyboard", "Changed the letters")
        }
        Daily::Now { time } => {
            let now = unsafe { GetLocalTime() };
            let text = if time { format!("{:02}:{:02}", now.wHour, now.wMinute) } else { format!("{:02}/{:02}/{}", now.wDay, now.wMonth, now.wYear) };
            type_text(front, &text)?;
            done_with("keyboard", "Typed", text)
        }
        Daily::Event { title, when } => {
            let dates = crate::voice_more::due(when, crate::paths::now_ms(), crate::voice_more_actions::local_time().0, crate::voice_more_actions::weekday()).map(span).unwrap_or_default();
            browse(front, apps, None, To::Page(format!("https://calendar.google.com/calendar/render?action=TEMPLATE&text={}{dates}", encode(&title, "%20"))))?;
            done_with("calendar", "Check and save:", title)
        }
        Daily::Message(text) => {
            let text = encode(&text.unwrap_or_default(), "%20");
            // The app asks which chat. Nothing is sent before that.
            if !shell_open(&format!("whatsapp://send?text={text}")) && !shell_open(&format!("https://web.whatsapp.com/send?text={text}")) {
                return Err("Could not open WhatsApp".into());
            }
            done("app", "Pick the chat")
        }
        Daily::Joke => {
            const JOKES: [(&str, &str); 8] = [
                ("Why do programmers prefer dark mode?", "Light attracts bugs."),
                ("Why was the computer cold?", "It left its Windows open."),
                ("What do you call a fake noodle?", "An impasta."),
                ("Why did the scarecrow win an award?", "He was outstanding in his field."),
                ("Why don’t eggs tell jokes?", "They’d crack each other up."),
                ("What do you call a bear with no teeth?", "A gummy bear."),
                ("Why did the math book look sad?", "It had too many problems."),
                ("What is a computer’s favorite snack?", "Microchips."),
            ];
            let (asks, answer) = JOKES[unsafe { GetTickCount64() } as usize / 16 % JOKES.len()];
            done_with("app", asks, answer)
        }
        Daily::Say(text, value) => done_with("app", text, value),
        Daily::StopReading => {
            be_quiet();
            done("mute", "Quiet")
        }
        Daily::LookUp => {
            let text = selected().filter(|text| !text.trim().is_empty()).ok_or("Select some text first")?;
            let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
            browse(front, apps, None, To::Words(text))?
        }
        Daily::Click(shown, names) => {
            press_one_of(front, names)?;
            done("window", shown)
        }
        Daily::ScrollTo(percent) => {
            reach(front)?;
            if !scroll_to(front, percent) {
                return Err("Can't scroll here".into());
            }
            done("window", "Scrolled")
        }
        Daily::Sideways { right } => {
            reach(front)?;
            voice_scroll::sideways(front, right)?;
            done("scroll", if right { "Scrolled right" } else { "Scrolled left" })
        }
        Daily::KeepScrolling { down } => {
            voice_scroll::start(front, down)?;
            done_with("scroll", "Scrolling", "say “stop”")
        }
        Daily::ScrollPace { faster } => {
            voice_scroll::change_pace(faster);
            done("scroll", if faster { "Faster" } else { "Slower" })
        }
        Daily::StopScrolling => {
            voice_scroll::stop();
            done("scroll", "Stopped")
        }
        Daily::CloseSite(name) => close_site(front, name)?,
        Daily::Random(low, high) => done_with("app", "Your number:", random(low, high).to_string()),
        Daily::Coin => done_with("app", "The coin says", if random(0, 1) == 0 { "heads" } else { "tails" }),
        Daily::Told(asked, is) => done_with("app", &asked, is),
        Daily::Day(ahead) => {
            let (day, is) = day_name(today() + i64::from(ahead));
            done_with("calendar", if ahead > 0 { "Tomorrow is" } else { "Yesterday was" }, format!("{day}, {is}"))
        }
        Daily::DaysUntil(month, date, name) => {
            let now = today();
            let year = civil(now).0;
            let next = (year..year + 9).map(|year| days(year, month.into(), date.into())).find(|day| *day >= now && civil(*day).2 == i64::from(date)).ok_or("There is no such day")?;
            match next - now {
                0 => done_with("calendar", &name, "is today"),
                1 => done_with("calendar", &name, "is tomorrow"),
                many => done_with("calendar", &format!("Until {name}:"), format!("{many} days")),
            }
        }
        Daily::Store(name) => {
            let address = if name.is_empty() { "ms-windows-store://home".into() } else { format!("ms-windows-store://search/?query={}", encode(&name, "%20")) };
            if !shell_open(&address) {
                return Err("Could not open the store".into());
            }
            if name.is_empty() { done_with("app", "Opening", "Microsoft Store") } else { done_with("search", "In the store:", name) }
        }
        _ => unreachable!("`run` does it"),
    })
}

/// By the names in `voice_daily`.
pub fn key(name: &str) -> Option<VIRTUAL_KEY> {
    Some(match name {
        "ctrl" => VK_CONTROL,
        "alt" => VK_MENU,
        "shift" => VK_SHIFT,
        "win" => VK_LWIN,
        "enter" => VK_RETURN,
        "esc" => VK_ESCAPE,
        "tab" => VK_TAB,
        "space" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" => VK_DELETE,
        "insert" => VK_INSERT,
        "home" => VK_HOME,
        "end" => VK_END,
        "page up" => VK_PRIOR,
        "page down" => VK_NEXT,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        "plus" => VK_OEM_PLUS,
        "minus" => VK_OEM_MINUS,
        "comma" => VK_OEM_COMMA,
        "period" | "dot" => VK_OEM_PERIOD,
        "print screen" => VK_SNAPSHOT,
        "caps lock" => VK_CAPITAL,
        name => {
            if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=12).contains(n)) {
                return Some(VIRTUAL_KEY(VK_F1.0 + n - 1));
            }
            let mut letters = name.chars();
            let one = letters.next().filter(|c| c.is_ascii_alphanumeric() && letters.next().is_none())?;
            VIRTUAL_KEY(one.to_ascii_uppercase() as u16)
        }
    })
}

fn press(front: HWND, keys: &[VIRTUAL_KEY]) -> Result<(), String> {
    send(front, keys, true)
}

/// Only in the file manager: elsewhere the same keys do something else.
fn in_files(front: HWND) -> Result<(), String> {
    reach(front)?;
    if unsafe { class_of(front) } != "CabinetWClass" {
        return Err("Open a folder first".into());
    }
    bring_forward(front)
}

/// Into the field that a new folder or F2 opens.
fn type_name(front: HWND, name: &str) -> Result<(), String> {
    // What no file can be called.
    let name: String = name.chars().filter(|c| !r#"\/:*?"<>|"#.contains(*c)).collect();
    let began = Instant::now();
    while !matches!(focus().0, Focus::Text { .. }) {
        if began.elapsed() > Duration::from_secs(2) {
            return Err("Select a file first".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    type_text(front, &name)?;
    press_key(front, Key::Enter)
}

fn explorer_option(name: &str, value: u32) -> Result<(), String> {
    if !notif_suppressor::write_dword(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced", name, value) {
        return Err("Could not change that".into());
    }
    unsafe {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        // Folders that are open look again when they are told to reload.
        let mut window = GetTopWindow(None).unwrap_or_default();
        while !window.is_invalid() {
            if class_of(window) == "CabinetWClass" {
                const RELOAD: usize = 41504;
                let _ = PostMessageW(Some(window), WM_COMMAND, WPARAM(RELOAD), LPARAM(0));
            }
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
        }
    }
    Ok(())
}

fn newest(app: &AppHandle, place: &str) -> Result<Done, String> {
    let dir = match place {
        "Downloads" => app.path().download_dir(),
        _ => app.path().picture_dir().map(|dir| dir.join("Screenshots")),
    };
    let path = newest_in(&dir.map_err(|e| e.to_string())?).ok_or_else(|| format!("{place} is empty"))?;
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    // A program is only shown: to start one is for the user.
    const PROGRAMS: [&str; 10] = ["exe", "msi", "bat", "cmd", "ps1", "vbs", "js", "scr", "lnk", "reg"];
    let is_program = path.extension().is_some_and(|end| PROGRAMS.contains(&end.to_string_lossy().to_lowercase().as_str()));
    let path = path.to_string_lossy().to_string();
    let worked = if is_program { crate::file_search::show_found_file(path) } else { crate::file_search::open_found_file(path) };
    if worked { Ok(done_with("folder", if is_program { "Showing" } else { "Opening" }, name)) } else { Err("Could not open it".into()) }
}

fn newest_in(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let is_ready = |path: &std::path::Path| {
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        !name.ends_with(".crdownload") && !name.ends_with(".tmp") && !name.ends_with(".part") && name != "desktop.ini"
    };
    let files = std::fs::read_dir(dir).ok()?.flatten().filter(|file| is_ready(&file.path()));
    files.max_by_key(|file| file.metadata().and_then(|meta| meta.created().or(meta.modified())).unwrap_or(SystemTime::UNIX_EPOCH)).map(|file| file.path())
}

fn work_area(window: HWND) -> Option<RECT> {
    let mut monitor = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    unsafe { GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut monitor) }.as_bool().then_some(monitor.rcWork)
}

/// Without the invisible edge that windows have around them.
fn frame(window: HWND) -> Option<RECT> {
    let mut at = RECT::default();
    unsafe { DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, (&raw mut at).cast(), size_of::<RECT>() as u32) }.ok()?;
    Some(at)
}

fn put(window: HWND, at: RECT) -> Result<(), String> {
    unsafe {
        if IsZoomed(window).as_bool() || IsIconic(window).as_bool() {
            let _ = ShowWindow(window, SW_RESTORE);
            std::thread::sleep(Duration::from_millis(200));
        }
        let (mut whole, seen) = (RECT::default(), frame(window).ok_or("Can't find the window")?);
        GetWindowRect(window, &mut whole).map_err(|e| e.message())?;
        let (x, y) = (at.left - (seen.left - whole.left), at.top - (seen.top - whole.top));
        let w = at.right - at.left + (seen.left - whole.left) + (whole.right - seen.right);
        let h = at.bottom - at.top + (seen.top - whole.top) + (whole.bottom - seen.bottom);
        SetWindowPos(window, None, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE).map_err(|e| e.message())
    }
}

/// A fifth more or less, around the same middle and not beyond the screen.
fn resized(now: RECT, screen: RECT, bigger: bool) -> RECT {
    let by = |size: i32, most: i32| (if bigger { size * 6 / 5 } else { size * 4 / 5 }).clamp(most.min(300), most);
    let (w, h) = (by(now.right - now.left, screen.right - screen.left), by(now.bottom - now.top, screen.bottom - screen.top));
    let left = ((now.left + now.right - w) / 2).clamp(screen.left, screen.right - w);
    let top = ((now.top + now.bottom - h) / 2).clamp(screen.top, screen.bottom - h);
    RECT { left, top, right: left + w, bottom: top + h }
}

fn shutdown(how: &[&str]) -> Result<(), String> {
    let asked = std::process::Command::new("shutdown.exe").args(how).creation_flags(NO_WINDOW).status();
    asked.is_ok_and(|status| status.success()).then_some(()).ok_or_else(|| "Windows did not allow that".into())
}

pub(crate) fn tell(fact: Fact) -> Result<Done, String> {
    Ok(match fact {
        Fact::Address => {
            // Nothing is sent: this only asks Windows which way a packet would take.
            let address = std::net::UdpSocket::bind("0.0.0.0:0").and_then(|socket| socket.connect("8.8.8.8:53").and_then(|()| socket.local_addr()));
            done_with("wifi", "Your address in this network:", address.map_err(|_| "There is no connection")?.ip().to_string())
        }
        Fact::Wifi => done_with("wifi", "Wi-Fi:", crate::wifi::connected_name().ok_or("Not connected to Wi-Fi")?),
        Fact::Space(drive) => {
            let (mut free, mut all) = (0u64, 0u64);
            unsafe { GetDiskFreeSpaceExW(&HSTRING::from(format!("{drive}:\\")), Some(&mut free), Some(&mut all), None) }.map_err(|_| format!("There is no drive {drive}"))?;
            done_with("folder", &format!("Free on {drive}:"), format!("{} of {}", in_gb(free), in_gb(all)))
        }
        Fact::Memory => {
            let mut memory = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
            unsafe { GlobalMemoryStatusEx(&mut memory) }.map_err(|e| e.message())?;
            done_with("app", "Memory in use:", format!("{} of {}", in_gb(memory.ullTotalPhys - memory.ullAvailPhys), in_gb(memory.ullTotalPhys)))
        }
        Fact::Processor => {
            let stats = tauri::async_runtime::block_on(pc_stats::get_pc_stats())?;
            done_with("app", "Processor in use:", format!("{}%", stats.cpu.ok_or("Could not find out")?))
        }
        Fact::Uptime => done_with("clock", "This PC is on since", spoken((unsafe { GetTickCount64() } / 60_000 * 60).max(60) as u32)),
        Fact::Windows => {
            let (build, version) = (registry("CurrentBuildNumber"), registry("DisplayVersion"));
            // Windows 11 still calls itself 10 there.
            let name = if build.as_deref().and_then(|build| build.parse::<u32>().ok()).unwrap_or(0) >= 22000 { "Windows 11" } else { "Windows 10" };
            done_with("window", name, version.unwrap_or_default())
        }
        Fact::User => return Err("Only the app knows".into()),
        Fact::Name => done_with("window", "This PC is called", std::env::var("COMPUTERNAME").map_err(|_| "Could not find out")?),
    })
}

fn in_gb(bytes: u64) -> String {
    let gb = bytes as f64 / f64::from(1 << 30);
    if gb >= 1000.0 { format!("{:.1} TB", gb / 1024.0) } else if gb >= 20.0 { format!("{gb:.0} GB") } else { format!("{gb:.1} GB") }
}

fn registry(name: &str) -> Option<String> {
    let mut text = [0u16; 64];
    let mut size = size_of_val(&text) as u32;
    let found = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, w!(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion"), &HSTRING::from(name), RRF_RT_REG_SZ, None, Some(text.as_mut_ptr().cast()), Some(&mut size))
    };
    found.is_ok().then(|| String::from_utf16_lossy(&text[..(size as usize / 2).saturating_sub(1)]))
}

/// The keys of the app that the call is in. They switch to and fro.
fn call(front: HWND, what: &'static str) -> Result<Done, String> {
    let program = program_of(front).map(|(_, name)| name).unwrap_or_default();
    let title = get_window_text(front);
    let is_meet = browser_of(front).is_some() && (title.starts_with("Meet") || title.contains("Google Meet"));
    let keys: &[VIRTUAL_KEY] = match (program.as_str(), what) {
        ("ms-teams" | "teams", "mute") => &[VK_CONTROL, VK_SHIFT, VK_M],
        ("ms-teams" | "teams", "camera") => &[VK_CONTROL, VK_SHIFT, VK_O],
        ("ms-teams" | "teams", "hand") => &[VK_CONTROL, VK_SHIFT, VK_K],
        ("ms-teams" | "teams", "leave") => &[VK_CONTROL, VK_SHIFT, VK_H],
        ("zoom", "mute") => &[VK_MENU, VK_A],
        ("zoom", "camera") => &[VK_MENU, VK_V],
        ("zoom", "hand") => &[VK_MENU, VK_Y],
        ("zoom", "leave") => &[VK_MENU, VK_Q],
        ("discord", "mute") => &[VK_CONTROL, VK_SHIFT, VK_M],
        _ if is_meet && what == "mute" => &[VK_CONTROL, VK_D],
        _ if is_meet && what == "camera" => &[VK_CONTROL, VK_E],
        _ if is_meet && what == "hand" => &[VK_CONTROL, VK_MENU, VK_H],
        // Here the button does it, and in any other app that has one.
        _ => {
            let names: &[&str] = match what {
                "mute" => &["mute", "unmute", "turn off microphone", "turn on microphone"],
                "camera" => &["turn off camera", "turn on camera", "stop video", "start video"],
                "hand" => &["raise hand", "lower hand"],
                _ => &["leave call", "leave", "end call", "hang up", "disconnect"],
            };
            press_one_of(front, names).map_err(|_| "Open the call first")?;
            return Ok(done("microphone", called(what)));
        }
    };
    send(front, keys, true)?;
    Ok(done("microphone", called(what)))
}

fn called(what: &str) -> &'static str {
    match what {
        "mute" => "Microphone switched",
        "camera" => "Camera switched",
        "hand" => "Hand",
        _ => "Left the call",
    }
}

fn selected_in_text(front: HWND) -> Result<String, String> {
    reach(front)?;
    bring_forward(front)?;
    if !matches!(focus().0, Focus::Text { .. }) {
        return Err("Select some text first".into());
    }
    selected().filter(|text| !text.trim().is_empty()).ok_or_else(|| "Select some text first".into())
}

fn in_case(text: &str, case: Case) -> String {
    // All of it in capitals: those would stay.
    let shouted = case == Case::Title && !text.contains(char::is_lowercase);
    let text = &if shouted { text.to_lowercase() } else { text.to_string() };
    match case {
        Case::Upper => text.to_uppercase(),
        Case::Lower => text.to_lowercase(),
        Case::Title => {
            let mut starts = true;
            let letter = |c: char| {
                let big = starts && c.is_alphabetic();
                // "Don't", not "Don'T".
                starts = !(c.is_alphanumeric() || c == '\'' || c == '’');
                if big { c.to_uppercase().collect::<String>() } else { c.to_string() }
            };
            text.chars().map(letter).collect()
        }
    }
}

/// Days since 1970 to year, month and day, and back. Howard Hinnant's way.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, doy - (153 * mp + 2) / 5 + 1)
}

fn days(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let (era, yoe) = (y.div_euclid(400), y.rem_euclid(400));
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

fn today() -> i64 {
    let now = unsafe { GetLocalTime() };
    days(now.wYear.into(), now.wMonth.into(), now.wDay.into())
}

/// "Saturday" and "2 January 2027"
fn day_name(day: i64) -> (&'static str, String) {
    const DAYS: [&str; 7] = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];
    const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    let (year, month, date) = civil(day);
    (DAYS[day.rem_euclid(7) as usize], format!("{date} {} {year}", MONTHS[month as usize - 1]))
}

fn random(low: u32, high: u32) -> u32 {
    use std::hash::{BuildHasher, Hasher};
    // Seeded afresh by Windows for every hasher.
    let any = std::collections::hash_map::RandomState::new().build_hasher().finish();
    low + (any % u64::from(high - low + 1)) as u32
}

/// The first of `names` that a button has, else the first that one begins with.
fn press_one_of(front: HWND, names: &[&str]) -> Result<(), String> {
    reach(front)?;
    let things: Vec<_> = read(front).into_iter().filter(|thing| !matches!(thing.kind, Kind::Text | Kind::Tab)).map(|thing| (thing.name.trim().to_lowercase(), thing)).collect();
    let whole = names.iter().find_map(|name| things.iter().find(|(called, _)| called == name));
    let starts = |called: &str, name: &str| called.strip_prefix(name).is_some_and(|rest| !rest.starts_with(char::is_alphanumeric));
    let (_, button) = whole.or_else(|| names.iter().find_map(|name| things.iter().find(|(called, _)| starts(called, name)))).ok_or("There is no such button")?;
    crate::voice_screen::under(button)?;
    crate::voice_press::click(front, button, Click::Left)
}

/// Without the keyboard: its keys go to the search field or the video that has the cursor. False if nothing there can scroll.
pub(crate) fn scroll_page(front: HWND, to: Scroll) -> bool {
    use windows::Win32::UI::Accessibility::{ScrollAmount_LargeDecrement, ScrollAmount_LargeIncrement, ScrollAmount_NoAmount};
    let by = |amount| scrollable(front).is_some_and(|it| unsafe { it.Scroll(ScrollAmount_NoAmount, amount) }.is_ok());
    let is_scrolled = match to {
        Scroll::Up => by(ScrollAmount_LargeDecrement),
        Scroll::Down => by(ScrollAmount_LargeIncrement),
        Scroll::Top => scroll_to(front, 0),
        Scroll::Bottom => scroll_to(front, 100),
    };
    is_scrolled || voice_scroll::by_wheel(front, to)
}

fn scroll_to(front: HWND, percent: u8) -> bool {
    use windows::Win32::UI::Accessibility::UIA_ScrollPatternNoScroll;
    scrollable(front).is_some_and(|it| unsafe { it.SetScrollPercent(UIA_ScrollPatternNoScroll, percent.into()) }.is_ok())
}

pub(crate) fn scrollable(front: HWND) -> Option<IUIAutomationScrollPattern> {
    find_scrollable(front).or_else(|| {
        // A browser begins to tell where its page can scroll when someone reads it.
        read(front);
        find_scrollable(front)
    })
}

/// The largest thing around the middle of the window that can be scrolled, else the largest anywhere in it.
fn find_scrollable(front: HWND) -> Option<IUIAutomationScrollPattern> {
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Accessibility::*;
    let at = frame(front)?;
    unsafe {
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
        let pattern = |it: &IUIAutomationElement| it.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId).ok().filter(|it| it.CurrentVerticallyScrollable().is_ok_and(|can| can.as_bool()));
        let size = |it: &IUIAutomationElement| it.CurrentBoundingRectangle().map_or(0, |at| i64::from(at.right - at.left) * i64::from(at.bottom - at.top));
        let middle = windows::Win32::Foundation::POINT { x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 };
        let walker = uia.ControlViewWalker().ok()?;
        // Another window can lie over the middle.
        let first = uia.ElementFromPoint(middle).ok().filter(|_| is_part_of(WindowFromPoint(middle), front));
        let around = std::iter::successors(first, |it| walker.GetParentElement(it).ok()).take(40);
        if let Some((_, it)) = around.filter_map(|it| Some((size(&it), pattern(&it)?))).max_by_key(|(size, _)| *size) {
            return Some(it);
        }
        let can = uia.CreatePropertyCondition(UIA_ScrollVerticallyScrollablePropertyId, &windows::Win32::System::Variant::VARIANT::from(true)).ok()?;
        let all = uia.ElementFromHandle(front).ok()?.FindAll(TreeScope_Descendants, &can).ok()?;
        (0..all.Length().ok()?).filter_map(|i| all.GetElement(i).ok()).filter_map(|it| Some((size(&it), pattern(&it)?))).max_by_key(|(size, _)| *size).map(|(_, it)| it)
    }
}

/// An hour from then, the way a calendar reads it.
fn span(at: i64) -> String {
    let of = |ms: i64| {
        let days = ms.div_euclid(86_400_000);
        let minutes = ms.rem_euclid(86_400_000) / 60_000;
        let (year, month, day) = civil(days);
        format!("{year:04}{month:02}{day:02}T{:02}{:02}00Z", minutes / 60, minutes % 60)
    };
    format!("&dates={}/{}", of(at), of(at + 3_600_000))
}

/// The task that is meant: the same words, or the only one that has all of them.
fn task(app: &AppHandle, said: &str) -> Result<(String, String), String> {
    let words = |text: &str| crate::voice_match::words(text);
    let (all, said_words) = (app.state::<AppState>().todo_store.get_all(), words(said));
    let open: Vec<_> = all.into_iter().filter(|todo| !todo.completed).collect();
    let is_first = ["first", "first task", "first one"].contains(&said.to_lowercase().trim_start_matches("the ").trim_start_matches("my "));
    let exact = open.iter().find(|todo| is_first || words(&todo.title) == said_words);
    let has_all: Vec<_> = open.iter().filter(|todo| said_words.iter().all(|word| words(&todo.title).contains(word))).collect();
    // "Buy milk" is heard as "by milk".
    let titles: Vec<String> = open.iter().map(|todo| todo.title.clone()).collect();
    let alike = || closest(said, &titles).and_then(|title| open.iter().find(|todo| todo.title == title));
    let found = exact.or(if let [one] = has_all[..] { Some(one) } else { None }).or_else(alike);
    found.map(|todo| (todo.id.clone(), todo.title.clone())).ok_or_else(|| format!("No task “{said}”"))
}

/// The name of the place and what Open-Meteo says about it.
fn forecast(at_home: Option<City>, city: Option<String>) -> Result<(String, serde_json::Value), String> {
    let wait = tauri::async_runtime::block_on::<std::pin::Pin<Box<dyn std::future::Future<Output = Result<(String, serde_json::Value), String>> + Send>>>;
    wait(Box::pin(async move {
        let city = match city {
            Some(name) => search_cities(name.clone()).await?.into_iter().next().ok_or_else(|| format!("No place called “{name}”"))?,
            None => at_home.ok_or("Choose your city in WindAI’s settings first")?,
        };
        let (latitude, longitude) = (city.latitude.to_string(), city.longitude.to_string());
        let ask = [
            ("latitude", latitude.as_str()), ("longitude", &longitude), ("timezone", "auto"), ("current", "temperature_2m,weather_code"),
            ("daily", "weather_code,temperature_2m_max,temperature_2m_min"), ("forecast_days", "2"),
        ];
        Ok((city.name, fetch("https://api.open-meteo.com/v1/forecast", &ask).await.map_err(|_| "No weather right now")?))
    }))
}

fn weather(settings: AppSettings, city: Option<String>, tomorrow: bool) -> Result<Done, String> {
    let (name, found) = forecast(settings.weather_city, city)?;
    let fahrenheit = settings.temperature_unit == "fahrenheit";
    let degrees = |celsius: f64| format!("{}°", (if fahrenheit { celsius * 1.8 + 32.0 } else { celsius }).round() as i32);
    let none = "No forecast right now";
    if tomorrow {
        let daily = &found["daily"];
        let (low, high) = (daily["temperature_2m_min"][1].as_f64().ok_or(none)?, daily["temperature_2m_max"][1].as_f64().ok_or(none)?);
        let sky = sky(daily["weather_code"][1].as_u64().ok_or(none)?);
        return Ok(done_with("weather", &format!("{name} tomorrow, {sky}"), format!("{} to {}", degrees(low), degrees(high))));
    }
    let now = &found["current"];
    let sky = sky(now["weather_code"].as_u64().ok_or(none)?);
    Ok(done_with("weather", &format!("{name}, {sky}"), degrees(now["temperature_2m"].as_f64().ok_or(none)?)))
}

/// With Windows' own voice. The text goes in as text, never as a command.
fn speak(text: &str) -> Result<(), String> {
    const READ: &str = "[Console]::InputEncoding=[Text.Encoding]::UTF8; $t=[Console]::In.ReadToEnd(); Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak($t)";
    be_quiet();
    let text: String = text.chars().take(20_000).collect();
    let mut child = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", READ])
        .stdin(Stdio::piped())
        .creation_flags(NO_WINDOW)
        .spawn()
        .map_err(|_| "Could not read it")?;
    child.stdin.take().ok_or("Could not read it")?.write_all(text.as_bytes()).map_err(|_| "Could not read it")?;
    *READER.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
    Ok(())
}

/// Whether there was something to stop.
pub fn be_quiet() -> bool {
    let Some(mut child) = READER.lock().unwrap_or_else(|e| e.into_inner()).take() else { return false };
    let was_on = child.try_wait().is_ok_and(|ended| ended.is_none());
    let _ = child.kill();
    let _ = child.wait();
    was_on
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_dates_and_sizes() {
        assert_eq!(in_case("don't stop me NOW", Case::Title), "Don't Stop Me NOW");
        assert_eq!(in_case("HELLO BIG WORLD", Case::Title), "Hello Big World");
        assert_eq!(in_case("Straße", Case::Upper), "STRASSE");
        // 2 January 2027, 17:00 in London
        assert_eq!(span(1_798_909_200_000), "&dates=20270102T170000Z/20270102T180000Z");
        assert_eq!(in_gb(1 << 30), "1.0 GB");
        assert_eq!(in_gb(500 * (1 << 30)), "500 GB");
        let screen = RECT { left: 0, top: 0, right: 1000, bottom: 800 };
        let grown = resized(RECT { left: 0, top: 0, right: 900, bottom: 700 }, screen, true);
        assert_eq!((grown.left, grown.top, grown.right, grown.bottom), (0, 0, 1000, 800));
        let shrunk = resized(RECT { left: 100, top: 100, right: 600, bottom: 600 }, screen, false);
        assert_eq!((shrunk.left, shrunk.right), (150, 550));
    }

    #[test]
    fn days_of_the_year() {
        for (day, is) in [(0, (1970, 1, 1)), (20_820, (2027, 1, 2)), (20_877, (2027, 2, 28)), (21_243, (2028, 2, 29))] {
            assert_eq!(civil(day), is);
            assert_eq!(days(is.0, is.1, is.2), day);
        }
        assert_eq!(day_name(20_820), ("Saturday", "2 January 2027".to_string()));
        assert!((0..200).map(|_| random(1, 6)).all(|n| (1..=6).contains(&n)));
    }

    #[test]
    fn keys_by_their_names() {
        for (name, key_) in [("ctrl", VK_CONTROL), ("t", VK_T), ("5", VK_5), ("f4", VK_F4), ("f12", VK_F12), ("page down", VK_NEXT)] {
            assert_eq!(key(name), Some(key_), "{name}");
        }
        assert_eq!(key("f13"), None);
        assert_eq!(key("banana"), None);
    }

    #[test]
    fn this_pc_knows_itself() {
        for fact in [Fact::Space('C'), Fact::Memory, Fact::Uptime, Fact::Windows, Fact::Name] {
            let found = tell(fact).unwrap();
            assert!(found.value.is_some_and(|value| !value.is_empty()), "{fact:?}");
        }
        assert!(tell(Fact::Space('Q')).is_err());
    }

    /// Needs `WINDAI_WINDOW`, part of a window's title, and `WINDAI_DO` such as "Make this window smaller|Press F5". Only on windows that are there for tests.
    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn in_a_real_window() {
        use crate::voice_match::{understand_all, Command, Waiting};
        use crate::voice_more::More;
        crate::voice_screen::stand_in::get_ready();
        let apps = crate::voice_actions::installed_apps();
        let names: Vec<String> = apps.iter().map(|app| app.name.clone()).collect();
        let part = std::env::var("WINDAI_WINDOW").unwrap();
        let mut window = unsafe { GetTopWindow(None).unwrap() };
        while !get_window_text(window).contains(&part) || !unsafe { IsWindowVisible(window) }.as_bool() {
            window = unsafe { GetWindow(window, GW_HWNDNEXT).unwrap() };
        }
        bring_forward(window).unwrap();
        for said in std::env::var("WINDAI_DO").unwrap().split('|') {
            let began = Instant::now();
            let steps = understand_all(said, &names, Waiting::Nothing);
            let asks = crate::voice_touch::ask_before_closing(window, &steps, true).is_some();
            let one = |step: Command| match step {
                Command::More(More::Daily(what)) => on_pc(window, &apps, what),
                Command::More(More::Keys(shortcut)) => crate::voice_more_actions::keys(window, shortcut),
                Command::Key(key) => press_key(window, key).map(|()| done("", "key")),
                Command::Type(text) => type_text(window, &text).map(|()| done("", "typed")),
                Command::Press { name, nth, .. } => {
                    let began = Instant::now();
                    loop {
                        let things = read(window);
                        if let crate::voice_screen::Choice::One(i) = crate::voice_screen::choose(&things, &name, nth) {
                            return crate::voice_press::click(window, &things[i], Click::Left).map(|()| done("", &things[i].name));
                        }
                        if began.elapsed() > Duration::from_secs(2) {
                            return Err(format!("no {name}"));
                        }
                    }
                }
                other => Err(format!("{other:?}")),
            };
            let did: Result<Vec<String>, String> = steps.into_iter().map(|step| one(step).map(|done| format!("{} {}", done.text, done.value.unwrap_or_default()))).collect();
            let took = began.elapsed().as_millis();
            std::thread::sleep(Duration::from_millis(900));
            let at = frame(window).unwrap_or_default();
            let over = unsafe { GetForegroundWindow() };
            println!(
                "{said}: {}{did:?} in {took} ms, {},{} {}x{}, front {:?} {:?} {:?}",
                if asks { "ASKS " } else { "" }, at.left, at.top, at.right - at.left, at.bottom - at.top, get_window_text(over), crate::voice_screen::page_address(window), selected().map(|text| text.chars().take(60).collect::<String>())
            );
        }
    }

    /// Asks Open-Meteo.
    #[test]
    #[ignore = "needs the internet"]
    fn weather_and_time_elsewhere() {
        for tomorrow in [false, true] {
            println!("{:?}", weather(AppSettings::default(), Some("mumbai".into()), tomorrow).unwrap());
        }
        println!("{:?}", forecast(None, Some("tokyo".into())).unwrap());
        assert!(forecast(None, Some("qqxyzzy".into())).is_err() && forecast(None, None).is_err());
    }

    /// Manual: reads a sentence and is stopped.
    #[test]
    #[ignore = "makes a sound"]
    fn reads_aloud_and_stops() {
        speak("This is a test of reading aloud. It is stopped in the middle of this rather long sentence, which goes on and on.").unwrap();
        std::thread::sleep(Duration::from_secs(4));
        assert!(be_quiet());
        assert!(!be_quiet());
    }
}
