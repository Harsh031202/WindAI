//! Does what `voice_more` understood.

use std::os::windows::process::CommandExt;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Power::{GetPwrCapabilities, SetSuspendState, SYSTEM_POWER_CAPABILITIES};
use windows::Win32::System::SystemInformation::GetLocalTime;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, PostMessageW, SendMessageTimeoutW, HWND_BROADCAST, SC_MONITORPOWER, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE, WM_SYSCOMMAND,
};

use crate::paths::now_ms;
use crate::types::MediaPlaybackStatus;
use crate::voice_actions::{close_windows, bring_forward, browser_of, done, program_of, done_with, reach, send, tell_player, App, Done};
use crate::voice_match::{Click, Key};
use crate::file_search::{open_found_file, show_found_file};
use crate::shelf::copy_file;
use crate::voice_more::{due, FileAct, More, Place, Shortcut, Speed, When};
use crate::voice_screen::{browser_tabs, read, under, Kind, Thing};
use crate::voice_press::{click, focus, press_key, type_text, Focus};
use crate::voice::Voice;
use crate::weather::get_weather;
use crate::window_focus::{get_window_text, shell_open};
use crate::{focus_timer, fullscreen, notif_suppressor, pc_stats, settings_window, tray, voice_daily_actions, AppState};

/// None: the island shows the result itself.
pub fn run(app: &AppHandle, front: HWND, apps: &[App], more: More) -> Result<Option<Done>, String> {
    Ok(Some(match more {
        More::Daily(daily) => return voice_daily_actions::run(app, front, apps, daily),
        More::Keys(shortcut) => keys(front, shortcut)?,
        More::Snap { left } => snap(front, left)?,
        More::FullScreen { on } => full_screen(front, on)?,
        More::Skip(seconds) => seek(app, |now| now + f64::from(seconds), if seconds < 0 {
            done_with("back", "Back", spoken(seconds.unsigned_abs()))
        } else {
            done_with("ahead", "Ahead", spoken(seconds.unsigned_abs()))
        })?,
        More::FromStart => seek(app, |_| 0.0, done("back", "From the start"))?,
        More::Captions => {
            // shortcut: YouTube has one key for on and off, so "captions on" while they are on turns them off
            letter(front, &[VK_C], &["YouTube"], "Captions only work on YouTube")?;
            done("captions", "Captions")
        }
        More::Speed(speed) => {
            let (slower, faster): (&[_], &[_]) = (&[VK_SHIFT, VK_OEM_COMMA], &[VK_SHIFT, VK_OEM_PERIOD]);
            let once = |keys| letter(front, keys, &["YouTube"], "Speed only works on YouTube");
            match speed {
                Speed::Faster => once(faster).map(|()| done("ahead", "Faster"))?,
                Speed::Slower => once(slower).map(|()| done("back", "Slower"))?,
                Speed::To(quarters) => {
                    // YouTube only knows faster and slower. All the way down first, because the speed can't be read.
                    for _ in 0..16 {
                        once(slower)?;
                    }
                    for _ in 1..quarters {
                        once(faster)?;
                    }
                    done_with("ahead", "Speed", format!("{}×", f32::from(quarters) / 4.0))
                }
            }
        }
        More::Song => {
            let sessions = app.state::<AppState>().media_hub.get_sessions();
            let playing = sessions.iter().find(|s| s.status == MediaPlaybackStatus::Playing).or(sessions.first());
            let song = playing.ok_or("Nothing is playing")?;
            let by = if song.artist.is_empty() { String::new() } else { format!("{} – ", song.artist) };
            done_with("music", by.trim_end(), &song.title)
        }
        More::Timer(None) => return Err("Say how long, like “timer for ten minutes”".into()),
        More::Timer(Some(seconds)) => {
            let _ = app.emit_to("main", "voice:timer", json!({ "do": "start", "ms": u64::from(seconds) * 1000 }));
            done_with("timer", "Timer", spoken(seconds))
        }
        More::TimerDo(_) if !focus_timer::is_on() => return Err("No timer is running".into()),
        More::TimerDo(what) => {
            let _ = app.emit_to("main", "voice:timer", json!({ "do": what }));
            done("timer", match what {
                "pause" => "Timer paused",
                "resume" => "Timer goes on",
                _ => "Timer stopped",
            })
        }
        More::Task { title, when } => {
            let state = app.state::<AppState>();
            let (minute, _) = local_time();
            let at = due(when, now_ms(), minute, weekday());
            let all = state.todo_store.add(&title, at);
            if !all.iter().any(|todo| todo.title == title && todo.remind_at == at) {
                return Err("Could not add the task".into());
            }
            let _ = app.emit("todos:updated", all);
            match at {
                Some(at) => {
                    let ahead = minute + ((at - now_ms()).max(0) as u32).div_ceil(60_000);
                    let clock = clock(ahead % (24 * 60), &state.settings_store.get().clock_format);
                    let day = ["", "tomorrow "].get(ahead as usize / (24 * 60)).copied().unwrap_or("later ");
                    done_with("task", &format!("{title},"), format!("{day}{clock}"))
                }
                // So that nobody waits for a reminder that never comes.
                None if when == When::NotSaid => done_with("task", &title, "without a time"),
                None => done_with("task", "New task", title),
            }
        }
        More::Show(tab) => {
            let _ = app.emit_to("main", "voice:show", tab);
            return Ok(None);
        }
        More::Weather | More::Rain { .. } => {
            let settings = app.state::<AppState>().settings_store.get();
            let city = settings.weather_city.ok_or("Choose your city in WindAI’s settings first")?;
            let weather = tauri::async_runtime::block_on(get_weather(city.latitude, city.longitude)).map_err(|_| "No weather right now")?;
            let rain = |when: &str, percent: Option<u64>| {
                percent.map(|percent| done_with("rain", &format!("Chance of rain {when}"), format!("{percent}%"))).ok_or("No forecast right now")
            };
            match more {
                More::Rain { tomorrow: false } => rain("today", weather.rain)?,
                More::Rain { tomorrow: true } => rain("tomorrow", weather.rain_tomorrow)?,
                _ => {
                    let fahrenheit = settings.temperature_unit == "fahrenheit";
                    let degrees = if fahrenheit { weather.temperature * 1.8 + 32.0 } else { weather.temperature };
                    let unit = if fahrenheit { 'F' } else { 'C' };
                    done_with("weather", &format!("{}, {}", city.name, sky(weather.code)), format!("{}°{unit}", degrees.round() as i32))
                }
            }
        }
        More::Battery => match pc_stats::get_battery() {
            (None, _) => return Err("This PC has no battery".into()),
            (Some(percent), charging) => done_with("battery", if charging { "Battery, charging" } else { "Battery" }, format!("{percent}%")),
        },
        More::Time => done_with("clock", "It’s", clock(local_time().0, &app.state::<AppState>().settings_store.get().clock_format)),
        More::Date => done_with("calendar", "It’s", local_time().1),
        More::Dark(on) => {
            const PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
            for name in ["AppsUseLightTheme", "SystemUsesLightTheme"] {
                if !notif_suppressor::write_dword(PATH, name, u32::from(!on)) {
                    return Err("Could not change the mode".into());
                }
            }
            // So that open windows change as well.
            let about = windows::core::w!("ImmersiveColorSet");
            unsafe {
                SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(about.0 as isize), SMTO_ABORTIFHUNG, 200, None);
            }
            if on { done("moon", "Dark mode") } else { done("sun", "Light mode") }
        }
        More::Settings(name, address) => {
            if !shell_open(address) {
                return Err("Could not open the settings".into());
            }
            if address.starts_with("ms-settings") { done_with("settings", "Settings:", name) } else { done_with("clock", "Opening", name) }
        }
        More::Shuffle(on) => {
            order(app, if on { "shuffle-on" } else { "shuffle-off" })?;
            done("music", if on { "Shuffle" } else { "In order" })
        }
        More::Repeat(on) => {
            order(app, if on { "repeat-on" } else { "repeat-off" })?;
            done("music", if on { "On repeat" } else { "Repeat is off" })
        }
        More::HideIsland => {
            tray::toggle_island_visibility(app);
            return Ok(None);
        }
        More::StopListening => {
            app.state::<Voice>().close();
            done("microphone", "Voice mode is off")
        }
        More::CloseOtherTabs => {
            menu_of_tab(front, &["close other tabs"])?;
            done("tab", "Closed the other tabs")
        }
        More::CloseAll => match close_windows(None) {
            0 => return Err("Nothing is open".into()),
            1 => done("window", "Closing one window"),
            many => done_with("window", "Closing", format!("{many} windows")),
        },
        More::ClearSearch => clear_search(front)?,
        More::Erase { words, times } => erase(front, words, times)?,
        More::Found(what, nth) => with_found(app, app.state::<Voice>().file(nth)?, what)?,
        // Taken out before, see `voice::act`.
        More::Typing => return Err("Say “start typing” at the end".into()),
        More::OwnSettings => {
            settings_window::open_or_focus_settings_window(app);
            done("settings", "WindAI’s settings")
        }
        More::Sleep => {
            sleep()?;
            done("moon", "Good night")
        }
        More::ShutDown => turn_off("/s", "Shutting down")?,
        More::Restart => turn_off("/r", "Restarting")?,
        More::FindHere(words) => find_here(front, words)?,
    }))
}

/// With the menu of the current tab, because there are no keys for it.
/// Right-clicks the tab and takes the entry that begins with one of `starts`.
pub(crate) fn menu_of_tab(front: HWND, starts: &[&str]) -> Result<(), String> {
    if browser_of(front).is_none() {
        return Err("Only works in a browser".into());
    }
    let tabs = browser_tabs(front);
    let (current, _) = tabs.iter().find(|(_, current)| *current).ok_or("Can't find the tab")?;
    if tabs.len() == 1 && starts[0].starts_with("close") {
        return Err("There are no other tabs".into());
    }
    under(current)?;
    click(front, current, Click::Right)?;
    pick_item(front, starts)
}

/// Waits for an open menu and clicks the entry that begins with one of `starts`.
pub(crate) fn pick_item(front: HWND, starts: &[&str]) -> Result<(), String> {
    let began = Instant::now();
    let item = loop {
        let items: Vec<Thing> = read(front).into_iter().filter(|thing| thing.kind == Kind::Item).collect();
        if let Some(item) = starts.iter().find_map(|start| items.iter().find(|item| item.name.to_lowercase().starts_with(start)).cloned()) {
            break item;
        }
        if began.elapsed() > Duration::from_millis(1500) {
            #[cfg(test)]
            println!("{:?}", items.iter().map(|item| &item.name).collect::<Vec<_>>());
            press_key(front, Key::Escape)?;
            return Err("That isn’t in the menu".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    under(&item)?;
    click(front, &item, Click::Left)
}

pub(crate) fn clear_search(front: HWND) -> Result<Done, String> {
    crate::voice_touch::reach_search(front)?;
    press_key(front, Key::SelectAll)?;
    press_key(front, Key::Delete)?;
    Ok(done("search", "Search cleared"))
}

pub(crate) fn erase(front: HWND, words: bool, times: u8) -> Result<Done, String> {
    reach(front)?;
    bring_forward(front)?;
    // Elsewhere this key goes back or deletes files.
    if !matches!(focus().0, Focus::Text { .. }) {
        return Err("Click into the text first".into());
    }
    let keys: &[VIRTUAL_KEY] = if words { &[VK_CONTROL, VK_BACK] } else { &[VK_BACK] };
    for _ in 0..times {
        send(front, keys, true)?;
    }
    let unit = if words { "word" } else { "letter" };
    Ok(done_with("keyboard", "Deleted", format!("{times} {unit}{}", if times == 1 { "" } else { "s" })))
}

fn with_found(app: &AppHandle, path: String, what: FileAct) -> Result<Done, String> {
    let name = path.rsplit('\\').next().unwrap_or(&path).to_string();
    let (worked, done, failed) = match what {
        FileAct::Open => (open_found_file(path), done_with("folder", "Opening", name), "Could not open it"),
        FileAct::Show => (show_found_file(path), done_with("folder", "Showing", name), "Could not show it"),
        FileAct::Copy => (copy_file(app.state(), path), done_with("folder", "Copied", name), "Could not copy it"),
    };
    worked.then_some(done).ok_or_else(|| failed.into())
}

pub(crate) fn keys(front: HWND, shortcut: &Shortcut) -> Result<Done, String> {
    let mut keys = shortcut.keys;
    if shortcut.place != Place::Anywhere {
        reach(front)?;
        bring_forward(front)?;
    }
    match shortcut.place {
        Place::Browser => {
            let browser = browser_of(front).ok_or("Open a browser first")?.to_lowercase();
            if shortcut.shown == "Private window" && (browser.ends_with("firefox.exe") || browser.ends_with("zen.exe")) {
                keys = &[&[VK_CONTROL, VK_SHIFT, VK_P]];
            }
        }
        Place::Window if shortcut.shown == "Save as" => {
            let office = program_of(front).is_some_and(|(_, name)| ["winword", "excel", "powerpnt"].contains(&name.as_str()));
            if office {
                keys = &[&[VK_F12]];
            }
        }
        // Elsewhere the same keys do something else: Ctrl+U shows the source of a website.
        Place::YouTube => {
            for keys in keys {
                letter(front, keys, &["YouTube"], "That only works on YouTube")?;
            }
            return Ok(done(shortcut.icon, shortcut.shown));
        }
        Place::PowerPoint if program_of(front).is_none_or(|(_, name)| name != "powerpnt") => return Err("Open PowerPoint first".into()),
        Place::Word if program_of(front).is_none_or(|(_, name)| name != "winword") => return Err("Only works in Word".into()),
        Place::Excel if program_of(front).is_none_or(|(_, name)| name != "excel") => return Err("Only works in Excel".into()),
        Place::Files if unsafe { crate::wifi::class_of(front) } != "CabinetWClass" => return Err("Open a folder first".into()),
        Place::Text if !matches!(focus().0, Focus::Text { .. }) => return Err("Click into the text first".into()),
        _ => {}
    }
    for keys in keys {
        send(front, keys, shortcut.place != Place::Anywhere)?;
    }
    Ok(done(shortcut.icon, shortcut.shown))
}

/// A key that the website's player listens to. In a text it would be typed.
fn letter(front: HWND, keys: &[VIRTUAL_KEY], sites: &[&str], elsewhere: &str) -> Result<(), String> {
    reach(front)?;
    let title = get_window_text(front);
    if browser_of(front).is_none() || !sites.iter().any(|site| title.contains(site)) || title.contains("YouTube Music") {
        return Err(elsewhere.into());
    }
    bring_forward(front)?;
    if matches!(focus().0, Focus::Text { .. } | Focus::Password) {
        return Err("Click the video first".into());
    }
    send(front, keys, true)
}

fn full_screen(front: HWND, on: bool) -> Result<Done, String> {
    if on {
        letter(front, &[VK_F], &["YouTube", "Netflix", "Twitch", "Vimeo", "Prime Video"], "Can’t find the full screen button")?;
        return Ok(done("expand", "Full screen"));
    }
    reach(front)?;
    bring_forward(front)?;
    let is_on = || unsafe { fullscreen::front_is_fullscreen() } == Some(true);
    if !is_on() {
        return Err("Nothing is in full screen".into());
    }
    press_key(front, Key::Escape)?;
    std::thread::sleep(Duration::from_millis(400));
    // The browser's own full screen does not end with Esc.
    if is_on() {
        send(front, &[VK_F11], true)?;
    }
    Ok(done("window", "Full screen is off"))
}

fn snap(front: HWND, left: bool) -> Result<Done, String> {
    reach(front)?;
    let key = if left { VK_LEFT } else { VK_RIGHT };
    // From the other side the first press only lets the window go.
    for _ in 0..3 {
        if unsafe { is_on_side(front, left) } == Some(true) {
            break;
        }
        send(front, &[VK_LWIN, key], true)?;
        std::thread::sleep(Duration::from_millis(350));
    }
    Ok(done("window", if left { "On the left" } else { "On the right" }))
}

unsafe fn is_on_side(window: HWND, left: bool) -> Option<bool> {
    let (mut at, mut monitor) = (RECT::default(), MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() });
    GetWindowRect(window, &mut at).ok()?;
    GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut monitor).ok().ok()?;
    Some(fills_side(at, monitor.rcWork, left))
}

/// A window has an invisible frame of some pixels.
fn fills_side(at: RECT, screen: RECT, left: bool) -> bool {
    const FRAME: i32 = 24;
    let near = |a: i32, b: i32| (a - b).abs() <= FRAME;
    let edge = if left { near(at.left, screen.left) } else { near(at.right, screen.right) };
    edge && near(at.top, screen.top) && near(at.bottom, screen.bottom) && (at.right - at.left) * 4 < (screen.right - screen.left) * 3
}

fn seek(app: &AppHandle, to: impl Fn(f64) -> f64, shown: Done) -> Result<Done, String> {
    let sessions = app.state::<AppState>().media_hub.get_sessions();
    let playing = sessions.iter().find(|s| s.status == MediaPlaybackStatus::Playing);
    let session = playing.or(sessions.first()).ok_or("Nothing is playing")?;
    if session.can_seek != Some(true) {
        return Err("Can’t skip in this one".into());
    }
    let since = if playing.is_some() { (now_ms() - session.last_updated_ms).max(0) as f64 / 1000.0 } else { 0.0 };
    let end = if session.duration_sec > 0.0 { session.duration_sec } else { f64::MAX };
    tell_player(app, &session.id, "seek", Some(to(session.position_sec + since).clamp(0.0, end)));
    Ok(shown)
}

/// Only what Windows itself knows about can do it, not a tab that the extension reports.
fn order(app: &AppHandle, action: &str) -> Result<(), String> {
    let sessions = app.state::<AppState>().media_hub.get_sessions();
    let playing = sessions.iter().find(|s| s.status == MediaPlaybackStatus::Playing).or(sessions.first()).ok_or("Nothing is playing")?;
    if !playing.id.starts_with("gsmtc:") {
        return Err("This player can’t do that".into());
    }
    tell_player(app, &playing.id, action, None);
    Ok(())
}

/// With the search of the app or browser itself.
fn find_here(front: HWND, words: String) -> Result<Done, String> {
    reach(front)?;
    bring_forward(front)?;
    let (_, before) = focus();
    for _ in 0..2 {
        send(front, &[VK_CONTROL, VK_F], true)?;
        let began = Instant::now();
        while began.elapsed() < Duration::from_millis(900) {
            std::thread::sleep(Duration::from_millis(40));
            let (now, id) = focus();
            // Else the words would land in the text itself.
            if matches!(now, Focus::Text { .. }) && id != before {
                type_text(front, &words)?;
                return Ok(done_with("search", "Looking for", words));
            }
        }
        // It was open already, with the cursor in it.
        press_key(front, Key::Escape)?;
    }
    Err("Could not search in here".into())
}

fn sleep() -> Result<(), String> {
    let mut can = SYSTEM_POWER_CAPABILITIES::default();
    unsafe {
        // PCs of this kind have no other sleep than the one that begins when the screen goes off.
        if GetPwrCapabilities(&mut can) && can.AoAc {
            const OFF: isize = 2;
            return PostMessageW(Some(HWND_BROADCAST), WM_SYSCOMMAND, WPARAM(SC_MONITORPOWER as usize), LPARAM(OFF)).map_err(|e| e.message());
        }
        SetSuspendState(false, false, false).then_some(()).ok_or_else(|| "Windows did not go to sleep".into())
    }
}

/// Without force, so that apps can still ask to save.
fn turn_off(how: &str, shown: &str) -> Result<Done, String> {
    const NO_WINDOW: u32 = 0x0800_0000;
    let asked = std::process::Command::new("shutdown.exe").args([how, "/t", "0"]).creation_flags(NO_WINDOW).status();
    if asked.is_ok_and(|status| status.success()) { Ok(done("power", shown)) } else { Err("Windows did not allow that".into()) }
}

/// The minute of the day, and "Thursday, 31 December".
/// 0 is Sunday.
pub(crate) fn weekday() -> u32 {
    unsafe { GetLocalTime() }.wDayOfWeek.into()
}

pub(crate) fn local_time() -> (u32, String) {
    const DAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const MONTHS: [&str; 12] = [
        "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
    ];
    let now = unsafe { GetLocalTime() };
    let date = format!("{}, {} {}", DAYS[usize::from(now.wDayOfWeek)], now.wDay, MONTHS[usize::from(now.wMonth) - 1]);
    (u32::from(now.wHour) * 60 + u32::from(now.wMinute), date)
}

/// In the form the user has chosen.
fn clock(minute: u32, form: &str) -> String {
    let (hour, minute) = (minute / 60, minute % 60);
    if form == "24h" {
        return format!("{hour}:{minute:02}");
    }
    format!("{}:{minute:02} {}", (hour + 11) % 12 + 1, if hour < 12 { "AM" } else { "PM" })
}

/// "1 h 30 min"
pub(crate) fn spoken(seconds: u32) -> String {
    let parts = [(seconds / 3600, "h"), (seconds / 60 % 60, "min"), (seconds % 60, "s")];
    parts.iter().filter(|(count, _)| *count > 0).map(|(count, unit)| format!("{count} {unit}")).collect::<Vec<_>>().join(" ")
}

/// WMO weather codes, shorter than on the weather tile.
pub(crate) fn sky(code: u64) -> &'static str {
    match code {
        0 => "clear",
        1 => "mostly clear",
        2 => "partly cloudy",
        45 | 48 => "fog",
        51..=57 => "drizzle",
        61..=67 => "rain",
        71..=77 => "snow",
        80..=82 => "showers",
        85 | 86 => "snow showers",
        95..=99 => "thunderstorm",
        _ => "cloudy",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_and_lengths_as_the_pill_shows_them() {
        assert_eq!([0, 9 * 60 + 5, 12 * 60, 18 * 60].map(|m| clock(m, "12h")), ["12:00 AM", "9:05 AM", "12:00 PM", "6:00 PM"]);
        assert_eq!([5, 18 * 60 + 30].map(|m| clock(m, "24h")), ["0:05", "18:30"]);
        assert_eq!([10, 600, 5400, 3601].map(spoken), ["10 s", "10 min", "1 h 30 min", "1 h 1 s"]);
        assert!(local_time().0 < 24 * 60);
    }

    #[test]
    fn a_snapped_window_is_known() {
        let screen = RECT { left: 0, top: 0, right: 1920, bottom: 1032 };
        let at = |left, right| RECT { left, top: 0, right, bottom: 1039 };
        assert!(fills_side(at(-7, 967), screen, true));
        assert!(fills_side(at(953, 1927), screen, false));
        assert!(!fills_side(at(-7, 967), screen, false));
        assert!(!fills_side(at(-8, 1928), screen, true), "maximized");
    }

    /// Needs a browser window with some tabs that may go, and `WINDAI_TITLE`, a part of its title.
    #[test]
    #[ignore = "takes the mouse, and closes tabs"]
    fn closes_all_tabs_but_one() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        use windows::Win32::UI::WindowsAndMessaging::{GetTopWindow, GetWindow, GW_HWNDNEXT};
        let title = std::env::var("WINDAI_TITLE").unwrap();
        let window = unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mut window = GetTopWindow(None).unwrap_or_default();
            while !window.is_invalid() && !(get_window_text(window).contains(&title) && browser_of(window).is_some()) {
                window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
            }
            window
        };
        assert!(!window.is_invalid(), "no such window");
        bring_forward(window).unwrap();
        read(window);
        let before = browser_tabs(window);
        println!("{:?}", before.iter().map(|(tab, current)| (&tab.name, current)).collect::<Vec<_>>());
        assert!(before.len() > 1);
        menu_of_tab(window, &["close other tabs"]).unwrap();
        std::thread::sleep(Duration::from_millis(700));
        let left = browser_tabs(window);
        println!("{:?}", left.iter().map(|(tab, current)| (&tab.name, current)).collect::<Vec<_>>());
        assert_eq!(left.len(), 1);
        assert!(left[0].0.name.contains(&title));
        assert_eq!(menu_of_tab(window, &["close other tabs"]).unwrap_err(), "There are no other tabs");
    }

    /// On a window of its own.
    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn snaps_and_edits_the_stand_in() {
        use crate::voice_more::understand;
        use crate::voice_match::{Click, Command};
        use crate::voice_press::click;
        use crate::voice_screen::{choose, read, stand_in::StandIn, Choice};
        let it = StandIn::open(&[]);
        bring_forward(it.window).unwrap();
        let things = read(it.window);
        let Choice::One(message) = choose(&things, "message", None) else { panic!() };
        let say = |text: &str| {
            let words: Vec<&str> = text.split(' ').collect();
            let Some(Command::More(More::Keys(shortcut))) = understand(text, &words) else { panic!("{text}") };
            keys(it.window, shortcut)
        };
        assert_eq!(say("make this bold").unwrap_err(), "Click into the text first");
        click(it.window, &things[message], Click::Left).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        type_text(it.window, "one two three").unwrap();
        it.wait_for("text Message one two three");
        say("delete this line").unwrap();
        type_text(it.window, "four").unwrap();
        it.wait_for("text Message four");
        say("go to start of line").unwrap();
        type_text(it.window, "x").unwrap();
        it.wait_for("text Message xfour");
        for left in [true, false, true] {
            snap(it.window, left).unwrap();
            assert_eq!(unsafe { is_on_side(it.window, left) }, Some(true), "left: {left}");
            press_key(it.window, Key::Escape).unwrap();
        }
    }
}
