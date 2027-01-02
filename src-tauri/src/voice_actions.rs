//! Does what was said, in the window that was in front.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use windows::core::Result as Win;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::Globalization::GetUserDefaultGeoName;
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_Link_TargetParsingPath};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Storage::Packaging::Appx::GetApplicationUserModelId;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Shutdown::LockWorkStation;
use windows::Win32::System::Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, IShellItem2, SHGetKnownFolderItem, KF_FLAG_DEFAULT,
    SIGDN, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetForegroundWindow, GetTopWindow, GetWindow, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, PostMessageW,
    ShowWindowAsync, GA_ROOT, GA_ROOTOWNER, GW_HWNDNEXT, GW_OWNER, GWL_EXSTYLE, SW_MAXIMIZE, SW_MINIMIZE, WM_CLOSE, WS_EX_TOOLWINDOW, GetWindowLongPtrW,
};
use windows_core::Interface;

use crate::fullscreen::SHELL;
use crate::types::{MediaCommand, MediaPlaybackStatus};
use crate::voice_match::{encode, in_country, on_open_site, page_of, squeeze, tab_searched, Click, Command, Folder, Level, Media, Scroll, Tab, To, WindowAct};
use crate::voice_press::{click, type_text};
use crate::voice_screen::{browser_tabs, choose, page_address, page_has_focus, read, Choice, Kind, Thing};
use crate::wifi::class_of;
use crate::window_focus::{
    find_matching_window, force_focus_hwnd, get_window_text, query_process_image_path, shell_open,
};
use crate::{quick_controls, voice_more_actions, AppState};

#[derive(Debug, Clone)]
pub struct App {
    pub name: String,
    /// Its name in `shell:AppsFolder`.
    id: String,
    /// Empty for apps from the Store.
    exe: String,
    /// A manual, a website or one of Windows' tools: rarely what someone asks for.
    minor: bool,
}

/// What the pill says: "Volume **40%**".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Done {
    pub icon: &'static str,
    pub text: String,
    pub value: Option<String>,
}

pub(crate) fn done(icon: &'static str, text: &str) -> Done {
    Done { icon, text: text.into(), value: None }
}

pub(crate) fn done_with(icon: &'static str, text: &str, value: impl Into<String>) -> Done {
    Done { value: Some(value.into()), ..done(icon, text) }
}

/// Everything in the Start menu. COM has to be ready on this thread.
pub fn installed_apps() -> Vec<App> {
    unsafe { start_menu() }.unwrap_or_default()
}

unsafe fn start_menu() -> Win<Vec<App>> {
    let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
    let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
    let mut apps = Vec::new();
    loop {
        let mut next = [None];
        let _ = items.Next(&mut next, None);
        let [Some(item)] = next else { return Ok(apps) };
        let (Some(name), Some(id)) = (text(&item, SIGDN_NORMALDISPLAY), text(&item, SIGDN_PARENTRELATIVEPARSING)) else {
            continue;
        };
        if name.to_lowercase().contains("uninstall") {
            continue;
        }
        let target = item.cast::<IShellItem2>().and_then(|item| item.GetString(&PKEY_Link_TargetParsingPath));
        let target = target.ok().and_then(|path| taken(path)).unwrap_or_default();
        let plain = target.to_lowercase();
        let is_exe = plain.ends_with(".exe");
        let minor = plain.contains(r"\windows\") || id.starts_with("Microsoft.Windows.") || !(is_exe || plain.is_empty());
        apps.push(App { name, id, exe: if is_exe { target } else { String::new() }, minor });
    }
}

unsafe fn text(item: &IShellItem, form: SIGDN) -> Option<String> {
    item.GetDisplayName(form).ok().and_then(|text| taken(text))
}

unsafe fn taken(text: windows::core::PWSTR) -> Option<String> {
    let copy = text.to_string().ok();
    CoTaskMemFree(Some(text.0.cast()));
    copy
}

/// Names to expect: open apps first, Windows' own tools last.
pub fn likely_names(apps: &[App], most: usize) -> Vec<&str> {
    let open = open_programs();
    let mut ranked: Vec<(u8, &str)> = apps
        .iter()
        .map(|app| {
            let rank = if open.contains(&app.exe.to_lowercase()) { 0 } else { 1 + u8::from(app.minor) };
            (rank, app.name.as_str())
        })
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked.into_iter().map(|(_, name)| name).take(most).collect()
}

/// "Close Spotify" is heard as "Close 45" unless it is expected.
pub fn likely_to_close(apps: &[App], most: usize) -> Vec<String> {
    let open = open_programs();
    let is_open = |app: &&App| !app.minor && open.contains(&app.exe.to_lowercase());
    apps.iter().filter(is_open).map(|app| format!("Close {}", spoken_name(&app.name))).take(most).collect()
}

/// Whether it has a place on the taskbar.
unsafe fn is_app(window: HWND) -> bool {
    let mut cloaked = 0u32;
    // Store apps that are closed still have a window, which Windows hides in this way.
    let _ = DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&raw mut cloaked).cast(), size_of::<u32>() as u32);
    IsWindowVisible(window).as_bool()
        && cloaked == 0
        && GetWindow(window, GW_OWNER).is_err()
        && GetWindowLongPtrW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 == 0
        && process_of(window) != std::process::id()
        && !SHELL.contains(&class_of(window).as_str())
        && !get_window_text(window).is_empty()
}

/// Each like its X, so the apps can still ask to save. How many there were.
/// Every window of an app, but for the one in `kept`.
pub fn close_windows(kept: Option<HWND>) -> usize {
    let mut all = Vec::new();
    unsafe {
        let mut window = GetTopWindow(None).unwrap_or_default();
        while !window.is_invalid() {
            if is_app(window) && kept != Some(window) {
                all.push(window);
            }
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
        }
    }
    all.into_iter().filter(|window| close(*window).is_ok()).count()
}

/// Nobody says "Close Google Chrome".
fn spoken_name(name: &str) -> &str {
    ["Google ", "Microsoft "].iter().find_map(|maker| name.strip_prefix(maker)).unwrap_or(name)
}

fn open_programs() -> HashSet<String> {
    let mut found = HashSet::new();
    unsafe {
        let mut window = GetTopWindow(None).unwrap_or_default();
        while !window.is_invalid() {
            if IsWindowVisible(window).as_bool() && !get_window_text(window).is_empty() {
                found.extend(query_process_image_path(process_of(window)).map(|path| path.to_lowercase()));
            }
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
        }
    }
    found
}

pub(crate) unsafe fn process_of(window: HWND) -> u32 {
    let mut process = 0;
    GetWindowThreadProcessId(window, Some(&mut process));
    process
}

/// `front` itself or what it has opened, such as a menu. Not another window of the same program.
pub(crate) unsafe fn is_part_of(window: HWND, front: HWND) -> bool {
    let root = GetAncestor(window, GA_ROOT);
    if root == front || GetAncestor(window, GA_ROOTOWNER) == front {
        return true;
    }
    // Some menus don't say whose they are, but unlike a real window they have no title.
    let class = class_of(root);
    process_of(root) == process_of(front)
        && !SHELL.contains(&class.as_str())
        && class != "Shell_SecondaryTrayWnd"
        && get_window_text(root).is_empty()
}

/// The window the user works in: the one in front, or the one behind it if that is the island.
pub fn front_window(island: HWND) -> HWND {
    unsafe {
        let mut window = GetForegroundWindow();
        if window != island {
            return window;
        }
        while !window.is_invalid() {
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
            let shown = IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool();
            if shown && !get_window_text(window).is_empty() {
                break;
            }
        }
        window
    }
}

/// None: the island shows the result itself.
pub fn run(app: &AppHandle, front: HWND, apps: &[App], command: Command) -> Result<Option<Done>, String> {
    use tauri::async_runtime::block_on;
    if command == Command::Tab(Tab::New) {
        return new_tab(front, apps).map(Some);
    }
    if let Some(keys) = keys_for(&command) {
        if command != Command::Screenshot {
            reach(front)?;
        }
        let is_scrolled = matches!(command, Command::Scroll(to) if crate::voice_daily_actions::scroll_page(front, to));
        if !is_scrolled {
            send(front, keys, command != Command::Screenshot)?;
        }
    }
    let to_spotify = match &command {
        Command::SearchIn { app, .. } => app == "Spotify",
        Command::Search(_) => program_of(front).is_some_and(|(_, name)| name == "spotify"),
        _ => false,
    };
    Ok(Some(match command {
        Command::OpenApp(name) => {
            let found = apps.iter().find(|a| a.name == name).ok_or("That app is not here any more")?;
            open(found)?;
            done_with("app", "Opening", name)
        }
        Command::OpenFolder(folder) => {
            let (place, name) = match folder {
                Folder::Downloads => ("shell:Downloads", "Downloads"),
                Folder::Documents => ("shell:Personal", "Documents"),
                Folder::Desktop => ("shell:Desktop", "Desktop"),
                Folder::Pictures => ("shell:My Pictures", "Pictures"),
                Folder::Music => ("shell:My Music", "Music"),
                Folder::Videos => ("shell:My Video", "Videos"),
            };
            if !shell_open(place) {
                return Err(format!("Could not open {name}"));
            }
            done_with("folder", "Opening", name)
        }
        Command::Search(words) if browser_of(front).is_some() => browse(front, apps, None, To::Words(words))?,
        Command::ToTab(name) => to_tab(front, apps, name)?,
        Command::Web { app, to } => browse(front, apps, app, to)?,
        Command::SearchIn { words, .. } | Command::Search(words) if to_spotify => {
            if !shell_open(&format!("spotify:search:{}", encode(&words, "%20"))) {
                return Err("Could not open Spotify".into());
            }
            done_with("search", "Searching", words)
        }
        Command::Find(words) | Command::Search(words) => {
            let _ = app.emit("voice:find", words);
            return Ok(None);
        }
        Command::Media(what) => media(app, what)?,
        Command::Volume(level) => {
            let now = match level {
                Level::To(percent) => block_on(quick_controls::set_volume(percent)).map(|()| percent)?,
                Level::By(points) => block_on(quick_controls::step_volume(points))?,
            };
            done_with("volume", "Volume", format!("{now}%"))
        }
        Command::Mute(on) => {
            block_on(quick_controls::set_mute(on))?;
            if on { done("mute", "Sound off") } else { done("volume", "Sound on") }
        }
        Command::Brightness(level) => {
            let now = match level {
                Level::To(percent) => block_on(quick_controls::set_brightness(percent)).map(|()| percent)?,
                Level::By(points) => block_on(quick_controls::step_brightness(points))?,
            };
            done_with("sun", "Brightness", format!("{now}%"))
        }
        Command::Radio { wifi, on } => {
            let (kind, name) = if wifi { ("wifi", "Wi-Fi") } else { ("bluetooth", "Bluetooth") };
            block_on(quick_controls::set_radio(kind.into(), on)).map_err(|why| format!("{name}: {why}"))?;
            done_with(kind, name, if on { "on" } else { "off" })
        }
        Command::Scroll(to) => done("scroll", match to {
            Scroll::Up => "Scrolled up",
            Scroll::Down => "Scrolled down",
            Scroll::Top => "At the top",
            Scroll::Bottom => "At the bottom",
        }),
        Command::Tab(what) => done("tab", match what {
            Tab::New => NEW_TAB,
            Tab::Close => "Tab closed",
            Tab::Back => "Back",
            Tab::Forward => "Forward",
            Tab::Next => "Next tab",
            Tab::Previous => "Previous tab",
            Tab::Reload => "Reloading",
            Tab::Reopen => "Tab is back",
        }),
        Command::CloseApp(name) => {
            close_app(apps, &name)?;
            done_with("window", "Closing", name)
        }
        Command::Window(what) => {
            reach(front)?;
            unsafe {
                match what {
                    WindowAct::Close => close(front)?,
                    WindowAct::Minimize => _ = ShowWindowAsync(front, SW_MINIMIZE),
                    WindowAct::Maximize => _ = ShowWindowAsync(front, SW_MAXIMIZE),
                }
            }
            done("window", match what {
                WindowAct::Close => "Closing the window",
                WindowAct::Minimize => "Minimized",
                WindowAct::Maximize => "Maximized",
            })
        }
        Command::Screenshot => done("camera", "Pick an area"),
        Command::Lock => {
            unsafe { LockWorkStation() }.map_err(|e| e.message())?;
            done("lock", "Locked")
        }
        Command::More(more) => return voice_more_actions::run(app, front, apps, more),
        // voice_touch.rs does what happens on the screen.
        _ => return Ok(None),
    }))
}

/// The program of `window`, if that is a browser.
pub(crate) fn browser_of(window: HWND) -> Option<String> {
    const PROGRAMS: [&str; 10] = ["chrome", "chromium", "msedge", "firefox", "brave", "opera", "vivaldi", "arc", "zen", "comet"];
    program_of(window).filter(|(_, name)| PROGRAMS.contains(&name.as_str())).map(|(path, _)| path)
}

const NEW_TAB: &str = "New tab";

/// In the window in front if it has tabs, else in the browser.
fn new_tab(front: HWND, apps: &[App]) -> Result<Done, String> {
    let Some(window) = Some(front).filter(|front| has_tabs(*front)).or_else(|| last_browser(front)) else {
        return browse(front, apps, None, To::Page("https://www.google.com/".into()));
    };
    reach(window)?;
    send(window, &[VK_CONTROL, VK_T], true)?;
    Ok(done("tab", NEW_TAB))
}

/// Whether Ctrl + T opens a tab there.
fn has_tabs(window: HWND) -> bool {
    let is_explorer = unsafe { class_of(window) } == "CabinetWClass";
    is_explorer || browser_of(window).is_some() || program_of(window).is_some_and(|(_, name)| name == "notepad")
}

/// Its path, and its name in lower case.
pub(crate) fn program_of(window: HWND) -> Option<(String, String)> {
    let path = query_process_image_path(unsafe { process_of(window) })?;
    let name = std::path::Path::new(&path).file_stem()?.to_str()?.to_lowercase();
    Some((path, name))
}

/// The browser that is in front, else the one that was used last.
fn last_browser(front: HWND) -> Option<HWND> {
    unsafe {
        let mut window = if browser_of(front).is_some() { front } else { GetTopWindow(None).unwrap_or_default() };
        while !window.is_invalid() {
            let real = IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() && !get_window_text(window).is_empty();
            if real && browser_of(window).is_some() {
                break;
            }
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
        }
        (!window.is_invalid()).then_some(window)
    }
}

fn tab_called(window: HWND, name: &str) -> Option<Thing> {
    let mut tabs: Vec<Thing> = read(window).into_iter().filter(|thing| thing.kind == Kind::Tab).collect();
    let found = match choose(&tabs, name, None) {
        Choice::One(i) => i,
        Choice::Several(all) => *all.first()?,
        // "Flicker" for Flipkart
        Choice::Nothing => (0..tabs.len()).find(|i| crate::voice_match::is_titled(name, &tabs[*i].name))?,
    };
    Some(tabs.swap_remove(found))
}

/// "Close WhatsApp", which is only open in the browser.
pub(crate) fn close_site(front: HWND, name: String) -> Result<Done, String> {
    let missing = || format!("{name} isn't open");
    let window = last_browser(front).ok_or_else(missing)?;
    bring_forward(window)?;
    let tab = tab_called(window, &name).ok_or_else(missing)?;
    click(window, &tab, Click::Left)?;
    // Ctrl+W closes whatever tab is in front, so that has to be this one.
    let start: String = tab.name.chars().take(12).collect();
    soon(|| get_window_text(window).starts_with(&start).then_some(())).ok_or("Could not reach that tab")?;
    send(window, &[VK_CONTROL, VK_W], true)?;
    Ok(done_with("tab", "Closed", name))
}

fn to_tab(front: HWND, apps: &[App], name: String) -> Result<Done, String> {
    if let Some(window) = last_browser(front) {
        bring_forward(window)?;
        if let Some(tab) = tab_called(window, &name) {
            click(window, &tab, Click::Left)?;
            return Ok(done_with("tab", "Tab", name));
        }
    }
    match page_of(&name) {
        Some(page) => browse(front, apps, None, page),
        None => Err(format!("No tab called “{name}”")),
    }
}

/// Searches a website in the tab that has it open. False: there is none.
pub(crate) fn search_open_site(front: HWND, search: &str) -> Result<bool, String> {
    let Some(window) = last_browser(front) else { return Ok(false) };
    let here = || on_open_site(search, &page_address(window)?);
    let mut address = here();
    if address.is_none() {
        let tabs = browser_tabs(window);
        let titles: Vec<&str> = tabs.iter().map(|(tab, _)| tab.name.as_str()).collect();
        let Some(i) = tab_searched(search, &titles) else { return Ok(false) };
        bring_forward(window)?;
        click(window, &tabs[i].0, Click::Left)?;
        address = soon(here);
    }
    let Some(address) = address else { return Ok(false) };
    go_to(window, &address)?;
    Ok(true)
}

/// Through the address bar of the tab that is open.
pub(crate) fn go_to(window: HWND, address: &str) -> Result<(), String> {
    // Right after a change of tabs, the browser can miss the first one.
    let reached = (0..2).any(|_| send(window, &[VK_CONTROL, VK_L], true).is_ok() && soon(|| (!page_has_focus(window)).then_some(())).is_some());
    if !reached {
        return Err("Could not reach the address bar".into());
    }
    type_text(window, address)?;
    // The browser may have added the end of an address it remembers.
    send(window, &[VK_DELETE], true)?;
    send(window, &[VK_RETURN], true)
}

fn soon<T>(what: impl Fn() -> Option<T>) -> Option<T> {
    soon_in(Duration::from_millis(1500), what)
}

pub(crate) fn soon_in<T>(most: Duration, what: impl Fn() -> Option<T>) -> Option<T> {
    let began = Instant::now();
    loop {
        let found = what();
        if found.is_some() || began.elapsed() > most {
            return found;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

fn country() -> String {
    let mut name = [0; 8];
    let length = unsafe { GetUserDefaultGeoName(&mut name) };
    String::from_utf16_lossy(&name[..(length - 1).max(0) as usize])
}

/// In a new tab of the browser that was named, else the one in front, else the usual one.
pub(crate) fn browse(front: HWND, apps: &[App], name: Option<String>, to: To) -> Result<Done, String> {
    let address = to.address();
    // If anything goes wrong there, a new tab still works.
    if name.is_none() && matches!(to, To::Page(_)) && search_open_site(front, &address).unwrap_or(false) {
        return Ok(done("search", "Searching"));
    }
    let address = in_country(&address, &country());
    let exe = match &name {
        Some(name) => apps.iter().find(|a| a.name == *name).map(|a| a.exe.clone()).ok_or("That app is not here any more")?,
        None => browser_of(front).unwrap_or_default(),
    };
    if exe.is_empty() {
        if !shell_open(&address) {
            return Err("Could not open the browser".into());
        }
    } else {
        // It adds the tab to a window that is open, but does not always bring that to the front.
        if let Some(window) = find_matching_window(&exe, "", "") {
            force_focus_hwnd(window);
        }
        std::process::Command::new(&exe).arg(&address).spawn().map_err(|_| "Could not open the browser")?;
    }
    Ok(match to {
        To::Words(words) => done_with("search", "Searching", words),
        To::Page(page) => {
            let host = page.trim_start_matches("https://").trim_start_matches("www.");
            done_with("app", "Opening", host.split('/').next().unwrap_or(host))
        }
    })
}

/// Until what `command` opened is in front and takes keys. None: it did not come.
pub fn wait_until_open(before: HWND, apps: &[App], command: &Command) -> Option<HWND> {
    let app = |name: &String| apps.iter().find(|a| a.name == *name);
    let is_there = |window: HWND| match command {
        Command::OpenApp(name) => app(name).is_some_and(|app| unsafe { belongs_to(window, app) }),
        Command::Web { .. } | Command::Search(_) => browser_of(window).is_some(),
        _ => window != before && reach(window).is_ok(),
    };
    let began = Instant::now();
    let mut asked = false;
    while began.elapsed() < Duration::from_secs(8) {
        let window = unsafe { GetForegroundWindow() };
        if is_there(window) {
            if matches!(command, Command::Web { .. } | Command::Search(_)) {
                // shortcut: a fixed time for the page to load, ask the browser if slow pages miss the next step
                std::thread::sleep(Duration::from_millis(1500));
            }
            return Some(window);
        }
        // Open, but behind another window.
        if let (Command::OpenApp(name), false, true) = (command, asked, began.elapsed() > Duration::from_millis(700)) {
            if let Some(window) = app(name).and_then(window_of) {
                force_focus_hwnd(window);
                asked = true;
            }
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    None
}

/// By the program itself and never by the title: a website can be called "Spotify" too.
pub(crate) fn window_called(apps: &[App], name: &str) -> Option<HWND> {
    // It has no program of its own.
    if name == "File Explorer" {
        return unsafe {
            let mut window = GetTopWindow(None).unwrap_or_default();
            while !window.is_invalid() && class_of(window) != "CabinetWClass" {
                window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
            }
            (!window.is_invalid()).then_some(window)
        };
    }
    if name == crate::voice_daily::BROWSER {
        return last_browser(HWND::default());
    }
    // A game can be in the Start menu twice, from two shops: "Bread & Fred" and "Bread and Fred".
    let plain = |name: &str| squeeze(&name.replace('&', "and"));
    apps.iter().filter(|app| plain(&app.name) == plain(name)).find_map(window_of)
}

fn window_of(app: &App) -> Option<HWND> {
    unsafe {
        let mut window = GetTopWindow(None).unwrap_or_default();
        while !window.is_invalid() {
            let real = IsWindowVisible(window).as_bool() && !get_window_text(window).is_empty();
            if real && !SHELL.contains(&class_of(window).as_str()) && belongs_to(window, app) {
                return Some(window);
            }
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
        }
    }
    None
}

/// Steam, Discord and others open their window with a second program in a folder below the first.
fn is_inside(path: &str, exe: &str) -> bool {
    // Folders that more than one app shares.
    const SHARED: [&str; 7] = ["downloads", "desktop", "documents", "programs", "bin", "program files", "program files (x86)"];
    let (path, exe) = (path.to_lowercase(), exe.to_lowercase());
    let Some((folder, _)) = exe.rsplit_once('\\') else { return false };
    let below = path.strip_prefix(folder).and_then(|rest| rest.strip_prefix('\\')).unwrap_or_default();
    let own = folder.matches('\\').count() > 1 && !folder.contains(r":\windows") && !folder.rsplit('\\').next().is_some_and(|name| SHARED.contains(&name));
    own && below.contains('\\') && !below.starts_with(r"steamapps\")
}

/// The Start menu only has "steam://rungameid/291550" for a game. Steam notes its folder next to the games.
fn is_game(path: &str, id: &str) -> bool {
    let Some(game) = id.strip_prefix("steam://rungameid/").filter(|game| game.bytes().all(|b| b.is_ascii_digit())) else { return false };
    let path = path.to_lowercase();
    let Some((library, rest)) = path.split_once(r"\steamapps\common\") else { return false };
    let folder = rest.split('\\').next().unwrap_or_default();
    std::fs::read_to_string(format!(r"{library}\steamapps\appmanifest_{game}.acf")).is_ok_and(|about| about.to_lowercase().contains(&format!("\"{folder}\"")))
}

unsafe fn belongs_to(window: HWND, app: &App) -> bool {
    let process = process_of(window);
    let same_program = |path: String| !app.exe.is_empty() && path.eq_ignore_ascii_case(&app.exe);
    let path = query_process_image_path(process).unwrap_or_default();
    if same_program(path.clone()) || is_inside(&path, &app.exe) || is_game(&path, &app.id) {
        return true;
    }
    // Another shop's link tells nothing but the name.
    if app.id.contains("://") && !app.id.starts_with("http") && browser_of(window).is_none() && get_window_text(window).trim().eq_ignore_ascii_case(&app.name) {
        return true;
    }
    // Apps from the Store: some say it on the window, the others in the process.
    let on_window = SHGetPropertyStoreForWindow::<IPropertyStore>(window)
        .and_then(|store| store.GetValue(&PKEY_AppUserModel_ID))
        .is_ok_and(|id| id.to_string() == app.id);
    on_window || {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process) else { return false };
        let mut id = [0u16; 256];
        let mut length = id.len() as u32;
        let asked = GetApplicationUserModelId(process, &mut length, Some(windows::core::PWSTR(id.as_mut_ptr())));
        let _ = CloseHandle(process);
        asked.is_ok() && String::from_utf16_lossy(&id[..(length as usize).saturating_sub(1)]) == app.id
    }
}

/// Like its X, so the app can still ask to save.
pub(crate) fn close(window: HWND) -> Result<(), String> {
    reach(window)?;
    unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) }.map_err(|e| e.message())
}

fn close_app(apps: &[App], name: &str) -> Result<(), String> {
    let window = window_called(apps, name).ok_or_else(|| format!("{name} isn't open"))?;
    close(window)?;
    // Games and apps with something to save can stay.
    let gone = || unsafe { !IsWindow(Some(window)).as_bool() || !IsWindowVisible(window).as_bool() };
    soon(|| gone().then_some(())).ok_or_else(|| format!("Still open. Say “force close {}”", spoken_name(name)))
}

pub(crate) fn open(app: &App) -> Result<(), String> {
    // Not Explorer: the desktop belongs to it as well.
    if !app.exe.is_empty() && !app.exe.to_lowercase().ends_with(r"\explorer.exe") {
        if let Some(window) = find_matching_window(&app.exe, "", "") {
            if force_focus_hwnd(window) {
                return Ok(());
            }
        }
    }
    let opened = shell_open(&format!(r"shell:AppsFolder\{}", app.id));
    opened.then_some(()).ok_or_else(|| format!("Could not open {}", app.name))
}

fn media(app: &AppHandle, what: Media) -> Result<Done, String> {
    let sessions = app.state::<AppState>().media_hub.get_sessions();
    let playing = sessions.iter().find(|s| s.status == MediaPlaybackStatus::Playing);
    let (session, action, shown) = match what {
        Media::Play if playing.is_some() => return Ok(done("play", "Already playing")),
        Media::Play => (sessions.first(), "play", done("play", "Playing")),
        Media::Pause => (playing, "pause", done("pause", "Paused")),
        Media::Next => (playing.or(sessions.first()), "next", done("next", "Next song")),
        Media::Previous => (playing.or(sessions.first()), "previous", done("previous", "Previous song")),
    };
    let session = session.ok_or("Nothing is playing")?;
    tell_player(app, &session.id, action, None);
    Ok(shown)
}

pub(crate) fn tell_player(app: &AppHandle, session: &str, action: &str, seek_sec: Option<f64>) {
    let state = app.state::<AppState>();
    state.media_hub.send_command_with_fallback(
        &state.chrome_bridge,
        &state.desktop_fallback,
        &MediaCommand::Session { session_id: session.into(), action: action.into(), seek_sec },
    );
}

/// Err if there is no window, or one that Windows keeps out of our hands.
pub(crate) fn reach(front: HWND) -> Result<(), String> {
    unsafe {
        if !IsWindow(Some(front)).as_bool() || SHELL.contains(&class_of(front).as_str()) {
            return Err("No window is in front".into());
        }
        if runs_as_admin(front) {
            return Err("That app runs as administrator".into());
        }
    }
    Ok(())
}

/// Also true for what can't be asked: it is out of reach as well.
unsafe fn runs_as_admin(window: HWND) -> bool {
    let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_of(window)) else { return true };
    let mut token = HANDLE::default();
    let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
    let _ = CloseHandle(process);
    if opened.is_err() {
        return true;
    }
    let mut about = TOKEN_ELEVATION::default();
    let mut size = 0;
    let room = size_of::<TOKEN_ELEVATION>() as u32;
    let asked = GetTokenInformation(token, TokenElevation, Some((&raw mut about).cast()), room, &mut size);
    let _ = CloseHandle(token);
    asked.is_err() || about.TokenIsElevated != 0
}

pub(crate) fn keys_for(command: &Command) -> Option<&'static [VIRTUAL_KEY]> {
    Some(match command {
        Command::Scroll(Scroll::Up) => &[VK_PRIOR],
        Command::Scroll(Scroll::Down) => &[VK_NEXT],
        Command::Scroll(Scroll::Top) => &[VK_CONTROL, VK_HOME],
        Command::Scroll(Scroll::Bottom) => &[VK_CONTROL, VK_END],
        Command::Tab(Tab::New) => &[VK_CONTROL, VK_T],
        Command::Tab(Tab::Close) => &[VK_CONTROL, VK_W],
        Command::Tab(Tab::Back) => &[VK_MENU, VK_LEFT],
        Command::Tab(Tab::Forward) => &[VK_MENU, VK_RIGHT],
        Command::Tab(Tab::Next) => &[VK_CONTROL, VK_TAB],
        Command::Tab(Tab::Previous) => &[VK_CONTROL, VK_SHIFT, VK_TAB],
        Command::Tab(Tab::Reload) => &[VK_F5],
        Command::Tab(Tab::Reopen) => &[VK_CONTROL, VK_SHIFT, VK_T],
        Command::Screenshot => &[VK_LWIN, VK_SHIFT, VK_S],
        _ => return None,
    })
}

pub fn is_down(key: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(key.0.into()) < 0 }
}

/// Together with a key that is still held, ours would be another shortcut.
pub(crate) fn wait_for_free_keys() -> Result<(), String> {
    let began = Instant::now();
    while [VK_CONTROL, VK_MENU, VK_SPACE, VK_SHIFT, VK_LWIN, VK_RWIN].into_iter().any(is_down) {
        if began.elapsed() > Duration::from_secs(2) {
            return Err("Let go of the keys first".into());
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

pub(crate) fn bring_forward(front: HWND) -> Result<(), String> {
    unsafe {
        if GetForegroundWindow() != front {
            force_focus_hwnd(front);
            std::thread::sleep(Duration::from_millis(30));
            if GetForegroundWindow() != front {
                return Err("Could not reach that window".into());
            }
        }
    }
    Ok(())
}

pub(crate) fn send(front: HWND, keys: &[VIRTUAL_KEY], needs_front: bool) -> Result<(), String> {
    wait_for_free_keys()?;
    if needs_front {
        bring_forward(front)?;
    }
    let input = strokes(keys);
    if unsafe { SendInput(&input, size_of::<INPUT>() as i32) } as usize != input.len() {
        return Err("Windows blocked the keys".into());
    }
    Ok(())
}

/// All down in order, then all up the other way round.
fn strokes(keys: &[VIRTUAL_KEY]) -> Vec<INPUT> {
    let stroke = |key: VIRTUAL_KEY, up: bool| {
        // Without this they would be the keys of the number pad.
        let extended = [VK_PRIOR, VK_NEXT, VK_HOME, VK_END, VK_LEFT, VK_RIGHT, VK_UP, VK_DOWN, VK_DELETE, VK_LWIN].contains(&key);
        let mut flags = KEYBD_EVENT_FLAGS::default();
        if extended {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if up {
            flags |= KEYEVENTF_KEYUP;
        }
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: key, dwFlags: flags, ..Default::default() } },
        }
    };
    keys.iter().map(|k| stroke(*k, false)).chain(keys.iter().rev().map(|k| stroke(*k, true))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs `WINDAI_CLOSE`, the name of an app that is open. Closes it.
    #[test]
    #[ignore = "closes an app"]
    fn closes_a_real_app() {
        crate::voice_screen::stand_in::get_ready();
        let (apps, name) = (installed_apps(), std::env::var("WINDAI_CLOSE").unwrap());
        let found = window_called(&apps, &name);
        println!("{name}: {:?} {:?}", found.map(get_window_text), found.and_then(|window| query_process_image_path(unsafe { process_of(window) })));
        let began = Instant::now();
        println!("closed: {:?} in {} ms, now {:?}", close_app(&apps, &name), began.elapsed().as_millis(), window_called(&apps, &name).map(get_window_text));
    }

    #[test]
    fn knows_whose_program_a_window_is() {
        let steam = r"C:\Program Files (x86)\Steam\steam.exe";
        assert!(is_inside(r"C:\Program Files (x86)\Steam\bin\cef\cef.win64\steamwebhelper.exe", steam));
        assert!(is_inside(r"C:\Users\Me\AppData\Local\Discord\app-1.0.9\Discord.exe", r"C:\Users\Me\AppData\Local\Discord\Update.exe"));
        // A game is not Steam, Excel is not Word, and a folder can be anybody's.
        assert!(!is_inside(r"C:\Program Files (x86)\Steam\steamapps\common\Brawlhalla\Brawlhalla.exe", steam));
        assert!(!is_inside(r"C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE", r"C:\Program Files\Microsoft Office\root\Office16\WINWORD.EXE"));
        assert!(!is_inside(r"C:\Users\Me\Downloads\other\tool.exe", r"C:\Users\Me\Downloads\app.exe"));
        assert!(!is_inside(r"C:\Windows\System32\mmc.exe", r"C:\Windows\explorer.exe"));
        assert!(!is_inside(r"C:\Program Files\Steam2\bin\a.exe", r"C:\Program Files\Steam\steam.exe"));
        assert!(!is_inside(r"C:\Any\thing.exe", "") && !is_inside("", steam));

        let library = std::env::temp_dir().join("windai-steam-test");
        let games = library.join("steamapps");
        std::fs::create_dir_all(&games).unwrap();
        std::fs::write(games.join("appmanifest_291550.acf"), "\"AppState\"\n{\n\t\"appid\"\t\"291550\"\n\t\"installdir\"\t\"Brawlhalla\"\n}").unwrap();
        let program = |game: &str| games.join("common").join(game).join("bin").join("game.exe").to_string_lossy().into_owned();
        assert!(is_game(&program("Brawlhalla"), "steam://rungameid/291550"));
        assert!(!is_game(&program("GodOfWar"), "steam://rungameid/291550"));
        assert!(!is_game(&program("Brawlhalla"), "steam://rungameid/1593500"));
        assert!(!is_game(r"C:\Brawlhalla\Brawlhalla.exe", "steam://rungameid/291550"));
        std::fs::remove_dir_all(library).unwrap();
    }

    #[test]
    fn keys_go_down_in_order_and_up_the_other_way() {
        let sent: Vec<_> = strokes(keys_for(&Command::Tab(Tab::Close)).unwrap())
            .iter()
            .map(|i| unsafe { (i.Anonymous.ki.wVk, i.Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP)) })
            .collect();
        assert_eq!(sent, [(VK_CONTROL, false), (VK_W, false), (VK_W, true), (VK_CONTROL, true)]);
        assert!(keys_for(&Command::Lock).is_none());
    }

    #[test]
    fn open_apps_come_first_and_tools_last() {
        let me = std::env::current_exe().unwrap().to_string_lossy().to_string();
        let app = |name: &str, exe: &str, minor| App { name: name.into(), id: String::new(), exe: exe.into(), minor };
        let apps = [app("Tool", "", true), app("Other", "", false), app("Mine", &me, false)];
        assert_eq!(likely_names(&apps, 1).len(), 1);
        assert_eq!(likely_names(&apps, 9).last(), Some(&"Tool"));
    }

    #[test]
    fn nothing_in_front_is_a_refusal() {
        assert!(reach(HWND::default()).is_err());
    }

    /// Needs a browser that was used last and may get another tab.
    #[test]
    #[ignore = "takes the keyboard, and opens a tab"]
    fn opens_a_tab_from_another_app() {
        use crate::voice_screen::stand_in::StandIn;
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let browser = last_browser(HWND::default()).unwrap();
        println!("{}", get_window_text(browser));
        bring_forward(browser).unwrap();
        read(browser);
        let before = browser_tabs(browser).len();
        let it = StandIn::open(&[]);
        bring_forward(it.window).unwrap();
        assert!(!has_tabs(it.window));
        assert_eq!(new_tab(it.window, &[]).unwrap().text, NEW_TAB);
        std::thread::sleep(Duration::from_millis(1000));
        assert_eq!(browser_tabs(browser).len(), before + 1);
        assert_eq!(unsafe { GetForegroundWindow() }, browser);
    }

    /// Needs a browser window with example.com in front and amazon.in and flipkart.com in other tabs.
    #[test]
    #[ignore = "takes the mouse and the keyboard, and searches on websites"]
    fn searches_in_the_open_tab() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        let window = unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mut window = GetTopWindow(None).unwrap_or_default();
            while !window.is_invalid() && !(get_window_text(window).contains("Example Domain") && browser_of(window).is_some()) {
                window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
            }
            window
        };
        assert!(!window.is_invalid(), "no such window");
        bring_forward(window).unwrap();
        read(window);
        let tabs = browser_tabs(window).len();
        let amazon = "https://www.amazon.com/s?k=";
        let flipkart = "https://www.flipkart.com/search?q=";
        for (search, words, host) in [
            (amazon, "running+shoes", "www.amazon.in"),
            (amazon, "wireless+mouse", "www.amazon.in"),
            (flipkart, "phone+case", "www.flipkart.com"),
            (amazon, "headphones", "www.amazon.in"),
        ] {
            let began = Instant::now();
            assert_eq!(search_open_site(window, &format!("{search}{words}")), Ok(true), "{words}");
            let took = began.elapsed().as_millis();
            std::thread::sleep(Duration::from_millis(2500));
            let now = page_address(window).unwrap_or_default();
            println!("{took} ms: {now}");
            assert!(now.contains(host) && now.contains(words), "{now}");
            // Only "search for desk lamp", with the field of the site.
            crate::voice_touch::search_in(window, "desk lamp").unwrap();
            std::thread::sleep(Duration::from_millis(2500));
            let now = page_address(window).unwrap_or_default();
            println!("   {now}");
            assert!(now.contains(host) && now.contains("lamp"), "{now}");
            assert_eq!(browser_tabs(window).len(), tabs);
        }
        assert_eq!(search_open_site(window, "https://www.reddit.com/search/?q=tea"), Ok(false));
        println!("new tabs go to {}", in_country(amazon, &country()));
    }

    /// Manual: prints what this PC has and how long it takes. Changes nothing.
    #[test]
    #[ignore = "depends on the PC"]
    fn lists_apps() {
        unsafe {
            let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
        }
        let began = Instant::now();
        let apps = installed_apps();
        println!("{} apps, {} ms", apps.len(), began.elapsed().as_millis());
        assert!(apps.len() > 10);
        let began = Instant::now();
        println!("{:?} {} ms", likely_names(&apps, 20), began.elapsed().as_millis());
    }
}
