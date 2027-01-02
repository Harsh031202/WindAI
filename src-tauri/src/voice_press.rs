//! Clicks and types in the window in front, after a look at what that would do.

use std::time::{Duration, Instant};

use windows::core::Result as Win;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetSystemMetrics, GetWindowThreadProcessId, SendMessageTimeoutW, SetCursorPos, WindowFromPoint, GUITHREADINFO,
    SMTO_ABORTIFHUNG,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_SWAPBUTTON, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

use crate::voice_actions::{bring_forward, is_part_of, process_of, reach, send, wait_for_free_keys};
use crate::voice_match::{Click, Key};
use crate::voice_screen::{id_of, Thing};

/// Does a click on it send, delete or pay? Asking once too often is fine, once too little is not.
pub fn needs_yes(name: &str) -> bool {
    const WORDS: [&str; 19] = [
        "send", "delete", "remove", "pay", "buy", "submit", "publish", "erase", "uninstall", "transfer", "discard",
        "purchase", "checkout", "trash", "bin", "empty", "wipe", "donate", "confirm",
    ];
    let plain: String = name.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    let words: Vec<&str> = plain.split_whitespace().collect();
    let plain = words.join(" ");
    words.iter().any(|word| WORDS.contains(word))
        || plain == "post"
        || ["place order", "order now", "check out", "clear history", "clear all", "clear data", "post comment", "post reply", "post now"]
            .iter().any(|phrase| plain.contains(phrase))
}

/// What has the cursor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Focus {
    /// `searches`: Enter only looks something up.
    Text { searches: bool },
    Password,
    /// A button, a link or the like.
    Control { name: String },
    /// Anything else, or an app that does not tell.
    Unknown,
}

pub fn key_needs_yes(key: Key, focus: &Focus) -> bool {
    match (key, focus) {
        (Key::Enter, Focus::Text { searches }) => !searches,
        // It could be a chat box all the same.
        (Key::Enter, Focus::Password | Focus::Unknown) => true,
        (Key::Delete, Focus::Control { .. } | Focus::Unknown) => true,
        (Key::Enter | Key::Space, Focus::Control { name }) => name.is_empty() || needs_yes(name),
        _ => false,
    }
}

/// What has the cursor, and Windows' mark for it. COM has to be ready on this thread.
pub fn focus() -> (Focus, Vec<i32>) {
    unsafe { focused() }.unwrap_or((Focus::Unknown, Vec::new()))
}

/// The text that is selected where the cursor is. None: nothing, or an app that does not tell.
pub fn selected() -> Option<String> {
    const MOST: i32 = 20_000;
    unsafe {
        let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
        uia.SetTransactionTimeout(1000).ok()?;
        let mut element = uia.GetFocusedElement().ok()?;
        if element.CurrentIsPassword().ok()?.as_bool() {
            return None;
        }
        // On a website the page knows what is selected, not the link or button that has the cursor.
        let walker = uia.ControlViewWalker().ok()?;
        for _ in 0..12 {
            if let Ok(text) = element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) {
                let range = text.GetSelection().and_then(|all| all.GetElement(0)).and_then(|range| range.GetText(MOST));
                if let Some(text) = range.ok().map(|text| text.to_string()).filter(|text| !text.is_empty()) {
                    return Some(text);
                }
            }
            element = walker.GetParentElement(&element).ok()?;
        }
        None
    }
}

unsafe fn focused() -> Win<(Focus, Vec<i32>)> {
    let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
    uia.SetConnectionTimeout(1000)?;
    uia.SetTransactionTimeout(1000)?;
    let element = uia.GetFocusedElement()?;
    let id = id_of(&element)?;
    if element.CurrentIsPassword()?.as_bool() {
        return Ok((Focus::Password, id));
    }
    let name = element.CurrentName()?.to_string();
    let kind = element.CurrentControlType()?;
    let value = element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId);
    let read_only = value.and_then(|value| value.CurrentIsReadOnly()).map(|yes| yes.as_bool());
    let is_text = match read_only {
        Ok(read_only) => !read_only,
        // Word and Notepad have a document without a "value". A website's document has one that is read-only.
        Err(_) => [UIA_EditControlTypeId, UIA_ComboBoxControlTypeId, UIA_DocumentControlTypeId].contains(&kind),
    };
    let controls = [
        UIA_ButtonControlTypeId, UIA_SplitButtonControlTypeId, UIA_HyperlinkControlTypeId, UIA_CheckBoxControlTypeId,
        UIA_RadioButtonControlTypeId, UIA_TabItemControlTypeId, UIA_ListItemControlTypeId, UIA_TreeItemControlTypeId,
        UIA_MenuItemControlTypeId, UIA_DataItemControlTypeId,
    ];
    let focus = if is_text {
        let automation_id = element.CurrentAutomationId().map(|id| id.to_string()).unwrap_or_default();
        Focus::Text { searches: is_search(&name, &automation_id) }
    } else if controls.contains(&kind) {
        Focus::Control { name }
    } else {
        Focus::Unknown
    };
    Ok((focus, id))
}

fn is_search(name: &str, id: &str) -> bool {
    let (name, id) = (name.to_lowercase(), id.to_lowercase());
    // Not "Email address", and not "Research".
    name.split(|c: char| !c.is_alphanumeric()).any(|word| ["search", "url"].contains(&word))
        || name.contains("address bar")
        || (id.contains("search") && !id.contains("research"))
}

pub fn click(front: HWND, thing: &Thing, how: Click) -> Result<(), String> {
    reach(front)?;
    wait_for_free_keys()?;
    let (x, y) = thing.middle();
    unsafe {
        if process_of(GetForegroundWindow()) == std::process::id() {
            bring_forward(front)?;
        }
        if !is_part_of(GetForegroundWindow(), front) {
            return Err("That window changed".into());
        }
        // The numbers may need a moment to go away.
        let began = Instant::now();
        while !is_part_of(WindowFromPoint(POINT { x, y }), front) {
            if began.elapsed() > Duration::from_millis(200) {
                return Err("Something covers it".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        let mut before = POINT::default();
        let known = GetCursorPos(&mut before).is_ok();
        let (left, top) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
        let (w, h) = (GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
        let (x, y) = absolute((x, y), RECT { left, top, right: left + w, bottom: top + h });
        let mouse = |flags: MOUSE_EVENT_FLAGS| INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: x,
                    dy: y,
                    dwFlags: flags | MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    ..Default::default()
                },
            },
        };
        let left_is_left = GetSystemMetrics(SM_SWAPBUTTON) == 0;
        let (down, up) = if (how == Click::Right) != left_is_left {
            (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
        } else {
            (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        };
        // In one go, so that a hand on the mouse can't move it in between.
        let mut input = vec![mouse(MOUSE_EVENT_FLAGS(0)), mouse(down), mouse(up)];
        if how == Click::Double {
            input.extend([mouse(down), mouse(up)]);
        }
        let sent = SendInput(&input, size_of::<INPUT>() as i32) as usize;
        std::thread::sleep(Duration::from_millis(50));
        if known {
            let _ = SetCursorPos(before.x, before.y);
        }
        if sent != input.len() {
            return Err("Windows blocked the click".into());
        }
    }
    Ok(())
}

/// Windows counts from 0 to 65536 over all monitors. Rounded up, because it rounds down on the way back.
fn absolute((x, y): (i32, i32), desktop: RECT) -> (i32, i32) {
    let part = |at: i32, from: i32, to: i32| {
        let size = i64::from(to - from).max(1);
        ((i64::from(at - from) * 65536 + size - 1) / size) as i32
    };
    (part(x, desktop.left, desktop.right), part(y, desktop.top, desktop.bottom))
}

pub const NO_PASSWORDS: &str = "Passwords are yours to type";

pub fn type_text(front: HWND, text: &str) -> Result<(), String> {
    reach(front)?;
    wait_for_free_keys()?;
    bring_forward(front)?;
    match focus().0 {
        Focus::Text { .. } => {}
        Focus::Password => return Err(NO_PASSWORDS.into()),
        Focus::Control { .. } | Focus::Unknown => return Err("Click a text field first".into()),
    }
    if into_notepad(front, text) {
        return Ok(());
    }
    let input = letters(text);
    if unsafe { SendInput(&input, size_of::<INPUT>() as i32) } as usize != input.len() {
        return Err("Windows blocked the keys".into());
    }
    Ok(())
}

/// Notepad asks which letter a key was only when it gets to it, and then sees the newest one: "01/7777777". This puts the text in as it is.
fn into_notepad(front: HWND, text: &str) -> bool {
    const EM_REPLACESEL: u32 = 0xC2;
    const PATIENCE_MS: u32 = 2000;
    let mut thread = GUITHREADINFO { cbSize: size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    unsafe {
        let has_focus = GetGUIThreadInfo(GetWindowThreadProcessId(front, None), &mut thread).is_ok();
        if !has_focus || crate::wifi::class_of(thread.hwndFocus) != "RichEditD2DPT" {
            return false;
        }
        let text: Vec<u16> = plain(text).encode_utf16().chain([0]).collect();
        let can_be_undone = WPARAM(1);
        SendMessageTimeoutW(thread.hwndFocus, EM_REPLACESEL, can_be_undone, LPARAM(text.as_ptr() as isize), SMTO_ABORTIFHUNG, PATIENCE_MS, None);
    }
    true
}

fn plain(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

fn letters(text: &str) -> Vec<INPUT> {
    let stroke = |unit: u16, flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wScan: unit, dwFlags: KEYEVENTF_UNICODE | flags, ..Default::default() } },
    };
    plain(text).encode_utf16().flat_map(|unit| [stroke(unit, KEYBD_EVENT_FLAGS(0)), stroke(unit, KEYEVENTF_KEYUP)]).collect()
}

pub fn press_key(front: HWND, key: Key) -> Result<(), String> {
    reach(front)?;
    let keys: &[VIRTUAL_KEY] = match key {
        Key::Enter => &[VK_RETURN],
        Key::Escape => &[VK_ESCAPE],
        Key::Tab => &[VK_TAB],
        Key::Space => &[VK_SPACE],
        Key::Backspace => &[VK_BACK],
        Key::Delete => &[VK_DELETE],
        Key::Up => &[VK_UP],
        Key::Down => &[VK_DOWN],
        Key::Left => &[VK_LEFT],
        Key::Right => &[VK_RIGHT],
        Key::SelectAll => &[VK_CONTROL, VK_A],
        Key::Copy => &[VK_CONTROL, VK_C],
        Key::Cut => &[VK_CONTROL, VK_X],
        Key::Paste => &[VK_CONTROL, VK_V],
        Key::Undo => &[VK_CONTROL, VK_Z],
        Key::Redo => &[VK_CONTROL, VK_Y],
        Key::Save => &[VK_CONTROL, VK_S],
    };
    send(front, keys, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_screen::{choose, read, stand_in::StandIn, Choice};
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE};

    #[test]
    fn asks_before_it_sends_deletes_or_pays() {
        for name in [
            "Send", "Send message", "Delete", "Remove from list", "Pay now", "Place order", "Buy", "Submit", "Post", "Publish",
            "Empty Recycle Bin", "Uninstall", "Confirm purchase", "Yes, delete it", "Save and send", "Move to trash", "Send (Ctrl+Enter)",
            "Check out", "Donate", "Clear history", "Empty bin", "Post comment", "Wipe device", "Confirm",
        ] {
            assert!(needs_yes(name), "{name}");
        }
        for name in ["Search", "Reply", "Sender", "Post office map", "Order by name", "Payments", "Settings", ""] {
            assert!(!needs_yes(name), "{name}");
        }
    }

    #[test]
    fn asks_before_keys_that_do_the_same() {
        let control = |name: &str| Focus::Control { name: name.into() };
        for (key, focus) in [
            (Key::Enter, Focus::Text { searches: false }),
            (Key::Enter, Focus::Password),
            (Key::Delete, control("")),
            (Key::Enter, control("Send")),
            (Key::Space, control("Delete")),
            // An icon, or an app that does not tell what has the cursor.
            (Key::Enter, control("")),
            (Key::Enter, Focus::Unknown),
            (Key::Delete, Focus::Unknown),
        ] {
            assert!(key_needs_yes(key, &focus), "{key:?} {focus:?}");
        }
        for (key, focus) in [
            (Key::Enter, Focus::Text { searches: true }),
            (Key::Delete, Focus::Text { searches: false }),
            (Key::Enter, control("Settings")),
            (Key::Tab, control("Send")),
            (Key::Undo, Focus::Text { searches: false }),
        ] {
            assert!(!key_needs_yes(key, &focus), "{key:?} {focus:?}");
        }
    }

    #[test]
    fn only_real_searches_skip_the_question() {
        for (name, id) in [("Search", ""), ("Address and search bar", ""), ("", "SearchBox"), ("Address Bar", "")] {
            assert!(is_search(name, id), "{name} {id}");
        }
        for (name, id) in [("Email address", ""), ("Research notes", ""), ("", "research"), ("Message", "")] {
            assert!(!is_search(name, id), "{name} {id}");
        }
    }

    #[test]
    fn a_monitor_left_of_the_main_one() {
        let desktop = RECT { left: -1920, top: 0, right: 1920, bottom: 1080 };
        for x in [-1920, -1, 0, 1, 777, 1919] {
            let (at, _) = absolute((x, 0), desktop);
            assert_eq!(i64::from(at) * 3840 / 65536 - 1920, i64::from(x));
        }
    }

    #[test]
    fn letters_of_any_kind() {
        let sent: Vec<_> = letters("é😀\n").iter().map(|i| unsafe { (i.Anonymous.ki.wScan, i.Anonymous.ki.dwFlags) }).collect();
        let (down, up) = (KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
        let units = [0xE9, 0xD83D, 0xDE00];
        assert_eq!(sent, units.into_iter().flat_map(|unit| [(unit, down), (unit, up)]).collect::<Vec<_>>());
    }

    fn find(it: &StandIn, name: &str, nth: Option<u8>) -> Thing {
        let things = read(it.window);
        let Choice::One(i) = choose(&things, name, nth) else { panic!("{name}") };
        things[i].clone()
    }

    /// Manual: moves the mouse and types for a few seconds, only in windows of its own.
    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn clicks_and_types_in_the_stand_in() {
        let it = StandIn::open(&[]);
        bring_forward(it.window).unwrap();
        let place = || unsafe {
            let mut at = POINT::default();
            GetCursorPos(&mut at).unwrap();
            at
        };
        let before = place();
        let began = Instant::now();
        click(it.window, &find(&it, "save", None), Click::Left).unwrap();
        println!("read and click: {} ms", began.elapsed().as_millis());
        it.wait_for("click Save");
        assert_eq!(place(), before);
        click(it.window, &find(&it, "reply", Some(2)), Click::Right).unwrap();
        it.wait_for("right-click Reply 142");
        click(it.window, &find(&it, "remember me", None), Click::Left).unwrap();
        it.wait_for("tick True");

        // A menu stays open and can be clicked in.
        click(it.window, &find(&it, "file", None), Click::Left).unwrap();
        it.wait_for("menu open");
        std::thread::sleep(Duration::from_millis(300));
        click(it.window, &find(&it, "save as", None), Click::Left).unwrap();
        it.wait_for("click Save as");

        click(it.window, &find(&it, "message", None), Click::Left).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(focus().0, Focus::Text { searches: false });
        type_text(it.window, "Hello, é😀").unwrap();
        it.wait_for("text Message Hello, é😀");
        press_key(it.window, Key::SelectAll).unwrap();
        it.wait_for("key Message A");
        let before = focus().1;
        press_key(it.window, Key::Tab).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(focus().0, Focus::Text { searches: true });
        assert_ne!(focus().1, before);
        assert_eq!(crate::voice_screen::under(&find(&it, "save", None)), Ok(Some("Save".into())));

        click(it.window, &find(&it, "password", None), Click::Left).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(focus().0, Focus::Password);
        assert!(type_text(it.window, "secret").is_err());
        std::thread::sleep(Duration::from_millis(300));
        assert!(!it.lines().iter().any(|line| line.starts_with("text Password")));
    }

    #[test]
    #[ignore = "takes the mouse and the keyboard"]
    fn never_clicks_what_it_cannot_see() {
        let it = StandIn::open(&[]);
        let save = find(&it, "save", None);
        let other = StandIn::open(&["-Title", "WindAI other"]);
        bring_forward(other.window).unwrap();
        assert_eq!(click(it.window, &save, Click::Left), Err("That window changed".into()));
        bring_forward(it.window).unwrap();
        let keep = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE;
        unsafe { SetWindowPos(other.window, Some(HWND_TOPMOST), 0, 0, 0, 0, keep) }.unwrap();
        assert_eq!(click(it.window, &save, Click::Left), Err("Something covers it".into()));
        std::thread::sleep(Duration::from_millis(300));
        for window in [&it, &other] {
            assert!(!window.lines().iter().any(|line| line.contains("click")));
        }
    }
}
