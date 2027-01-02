//! What can be clicked in the window in front, and which of it was meant.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows::core::Result as Win;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTONULL};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayDestroy, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::{GetTopWindow, GetWindow, GetWindowRect, IsWindowVisible, GW_HWNDNEXT};

use crate::glass_capture::snapshot;
use crate::voice_actions::is_part_of;
use crate::voice_match::{distance, holds, squeeze};
use crate::wifi::class_of;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Button,
    Link,
    Field,
    Tab,
    Box,
    Item,
    /// Plain text: clickable now and then, so it only counts when nothing else has the name.
    Text,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Thing {
    /// Empty for an icon that its app gave no name.
    pub name: String,
    pub kind: Kind,
    pub at: RECT,
    pub heading: bool,
    /// Windows' own mark for it, which stays when a list moves. Empty for what the text reader found.
    pub id: Vec<i32>,
    /// All the words of its line, if the text reader found it: "playlist" can be part of "Delete playlist".
    pub line: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Choice {
    One(usize),
    Several(Vec<usize>),
    Nothing,
}

/// An app that is stuck must not hold the pill up.
const PATIENCE_MS: u32 = 1000;
/// Apps built on web technology that never list their page, such as Spotify. No use in waiting for them again.
static MUTE: Mutex<Vec<isize>> = Mutex::new(Vec::new());

impl Thing {
    pub fn middle(&self) -> (i32, i32) {
        ((self.at.left + self.at.right) / 2, (self.at.top + self.at.bottom) / 2)
    }

    /// What a click on it is about.
    pub fn full_name(&self) -> &str {
        if self.line.is_empty() { &self.name } else { &self.line }
    }

    /// A window can reach over the edge of the screen.
    fn is_on_a_monitor(&self) -> bool {
        let (x, y) = self.middle();
        !unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL) }.is_invalid()
    }
}

fn holds_point(area: &RECT, (x, y): (i32, i32)) -> bool {
    (area.left..area.right).contains(&x) && (area.top..area.bottom).contains(&y)
}

pub(crate) fn encloses(outer: &RECT, inner: &RECT) -> bool {
    outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom
}

/// A row and the link in it are one thing to click: the link.
pub(crate) fn surrounds(things: &[Thing], outer: usize, inner: usize) -> bool {
    let (a, b) = (&things[outer].at, &things[inner].at);
    outer != inner && encloses(a, b) && (a != b || inner < outer)
}

/// For the numbers: one for each place.
pub fn without_doubles(things: Vec<Thing>) -> Vec<Thing> {
    let doubles: Vec<bool> = (0..things.len())
        .map(|i| (0..things.len()).any(|j| things[i].name == things[j].name && surrounds(&things, i, j)))
        .collect();
    things.into_iter().zip(doubles).filter(|(_, double)| !double).map(|(thing, _)| thing).collect()
}

/// "Don't save" is not what "save" means.
fn turns_down(name: &str, said: &str) -> bool {
    let no = |text: &str| text.split_whitespace().map(squeeze).any(|w| ["dont", "not", "never", "no", "without"].contains(&w.as_str()));
    no(name) && !no(said)
}

/// One letter off, and stricter than for apps: "subscribe" and "unsubscribe" or "log in" and "log out" are close.
fn misheard(name: &str, said: &str) -> bool {
    let digits = |text: &str| text.chars().filter(|c| c.is_numeric()).collect::<String>();
    name.chars().count() >= 5 && distance(name, said) == 1 && digits(name) == digits(said)
}

/// The exact name first, then whole words out of a name, then one that sounds alike.
pub fn choose(things: &[Thing], name: &str, nth: Option<u8>) -> Choice {
    let said = squeeze(name);
    if said.is_empty() {
        return Choice::Nothing;
    }
    let pick = |fits: &dyn Fn(&Thing) -> bool| (0..things.len()).filter(|i| fits(&things[*i])).collect::<Vec<_>>();
    let named = || {
        let steps: [&dyn Fn(&str) -> bool; 3] =
            [&|n| squeeze(n) == said, &|n| holds(n, &said) && !turns_down(n, name), &|n| misheard(&squeeze(n), &said)];
        steps
            .iter()
            .flat_map(|fits| {
                [pick(&|t| t.kind != Kind::Text && fits(&t.name)), pick(&|t| t.kind == Kind::Text && fits(&t.name))]
            })
            .find(|found| !found.is_empty())
    };
    let of_kind = || {
        let kind = match name {
            "button" => Kind::Button,
            "link" => Kind::Link,
            "field" => Kind::Field,
            "tab" => Kind::Tab,
            "box" | "checkbox" => Kind::Box,
            "item" | "icon" => Kind::Item,
            "result" => {
                // Some are there for screen readers only, a dot in size: "Web result with site links".
                let headings = pick(&|t| t.heading && t.at.bottom - t.at.top > 4);
                let link = |i: &usize| things.iter().any(|t| t.kind == Kind::Link && encloses(&t.at, &things[*i].at));
                let linked: Vec<usize> = headings.iter().copied().filter(link).collect();
                return Some(if linked.is_empty() { headings } else { linked });
            }
            _ => return None,
        };
        Some(pick(&|t| t.kind == kind))
    };
    let found = if nth.is_some() { of_kind().or_else(named) } else { named().or_else(of_kind) }.unwrap_or_default();
    let is_outer = |i: &usize| found.iter().any(|j| surrounds(things, *i, *j));
    let found: Vec<usize> = found.iter().copied().filter(|i| !is_outer(i)).collect();
    match (found.as_slice(), nth) {
        (found, Some(nth)) => found.get(usize::from(nth) - 1).map_or(Choice::Nothing, |i| Choice::One(*i)),
        ([], None) => Choice::Nothing,
        ([one], None) => Choice::One(*one),
        _ => Choice::Several(found),
    }
}

/// From the list that Windows keeps for screen readers. COM has to be ready on this thread.
pub fn read(front: HWND) -> Vec<Thing> {
    let Ok(reader) = (unsafe { Reader::new() }) else { return Vec::new() };
    let mute = |window| MUTE.lock().is_ok_and(|mute| mute.contains(&window));
    // These begin to list their page only when someone asks.
    let is_web = unsafe { class_of(front) }.starts_with("Chrome_WidgetWin") && !mute(front.0 as isize);
    let began = Instant::now();
    let mut last = None;
    loop {
        let has_page = !is_web || unsafe { reader.has_page(front) };
        let things = unsafe { reader.windows(front) };
        if has_page && last.is_none_or(|last| last == things.len()) {
            return things;
        }
        if began.elapsed() > Duration::from_millis(PATIENCE_MS.into()) {
            if let (false, Ok(mut mute)) = (has_page, MUTE.lock()) {
                mute.push(front.0 as isize);
            }
            return things;
        }
        last = Some(things.len());
        std::thread::sleep(Duration::from_millis(60));
    }
}

/// Where the website is in a browser, without the tabs and buttons around it. COM has to be ready on this thread.
pub fn page_area(front: HWND) -> Option<RECT> {
    unsafe { Reader::new().ok()?.page(front).ok()?.CurrentBoundingRectangle().ok() }
}

/// The web address of the page. COM has to be ready on this thread.
pub fn page_address(front: HWND) -> Option<String> {
    unsafe {
        let page = Reader::new().ok()?.page(front).ok()?;
        Some(page.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).ok()?.CurrentValue().ok()?.to_string())
    }
}

/// Whether the cursor is in the website and not in the browser around it. COM has to be ready on this thread.
pub fn page_has_focus(front: HWND) -> bool {
    let at = || unsafe { Reader::new()?.uia.GetFocusedElement()?.CurrentBoundingRectangle() };
    match (page_area(front), at()) {
        (Some(page), Ok(at)) => holds_point(&page, ((at.left + at.right) / 2, (at.top + at.bottom) / 2)),
        _ => true,
    }
}

/// Scrolls to what `pick` chooses on the whole website, also where it is out of sight, and says where it is then.
/// `from_here`: without what is further up. COM has to be ready on this thread.
pub fn scroll_to(front: HWND, from_here: bool, pick: impl Fn(&[Thing]) -> Option<usize>) -> Option<Thing> {
    let area = page_area(front)?;
    unsafe {
        let reader = Reader::new().ok()?;
        let everything = reader.uia.CreateTrueCondition().ok()?;
        let found = reader.page(front).ok()?.FindAllBuildCache(TreeScope_Descendants, &everything, &reader.wanted).ok()?;
        let elements: Vec<IUIAutomationElement> = (0..found.Length().ok()?).filter_map(|i| found.GetElement(i).ok()).collect();
        // Not what waits beside the page, such as the next pictures of a row.
        let fits = |t: &Thing| (area.left..area.right).contains(&t.middle().0) && (!from_here || t.middle().1 >= area.top);
        let mut things: Vec<Thing> = elements.iter().filter_map(|element| thing(element).ok().flatten()).filter(fits).collect();
        in_reading_order(&mut things);
        let mut chosen = things.swap_remove(pick(&things)?);
        let element = elements.iter().find(|element| id_of(element).is_ok_and(|id| id == chosen.id))?;
        let whole = reader.page(front).ok()?;
        element.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId).ok()?.ScrollIntoView().ok()?;
        // Until it stands still.
        let began = Instant::now();
        let mut last = RECT::default();
        let mut to_top = false;
        while began.elapsed() < Duration::from_millis(2000) {
            std::thread::sleep(Duration::from_millis(80));
            chosen.at = element.CurrentBoundingRectangle().ok()?;
            if chosen.at == last && holds_point(&area, chosen.middle()) {
                return Some(chosen);
            }
            // A header that hides while the page goes down does not move with it, and comes back at the top.
            if chosen.at == last && !to_top && chosen.at.bottom <= area.top + (area.bottom - area.top) / 2 {
                let scroll = whole.GetCurrentPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId);
                let _ = scroll.and_then(|scroll| scroll.SetScrollPercent(UIA_ScrollPatternNoScroll, 0.0));
                to_top = true;
            }
            last = chosen.at;
        }
        None
    }
}

/// The tabs of the browser itself, and whether each is the current one. COM has to be ready on this thread.
pub fn browser_tabs(front: HWND) -> Vec<(Thing, bool)> {
    // A website can have tabs of its own.
    let page = page_area(front);
    let find = || unsafe {
        let reader = Reader::new()?;
        reader.wanted.AddProperty(UIA_SelectionItemIsSelectedPropertyId)?;
        let is_tab = reader.uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(UIA_TabItemControlTypeId.0))?;
        let found = reader.uia.ElementFromHandle(front)?.FindAllBuildCache(TreeScope_Descendants, &is_tab, &reader.wanted)?;
        let mut tabs = Vec::new();
        for i in 0..found.Length()? {
            let element = found.GetElement(i)?;
            let current = element.GetCachedPropertyValue(UIA_SelectionItemIsSelectedPropertyId)?;
            if let Some(tab) = thing(&element)?.filter(|tab| !page.is_some_and(|page| holds_point(&page, tab.middle()))) {
                tabs.push((tab, bool::try_from(&current).unwrap_or(false)));
            }
        }
        Win::Ok(tabs)
    };
    find().unwrap_or_default()
}

struct Reader {
    uia: IUIAutomation2,
    on_screen: IUIAutomationCondition,
    wanted: IUIAutomationCacheRequest,
}

impl Reader {
    unsafe fn new() -> Win<Self> {
        let uia: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        uia.SetConnectionTimeout(PATIENCE_MS)?;
        uia.SetTransactionTimeout(PATIENCE_MS)?;
        let wanted = uia.CreateCacheRequest()?;
        for property in [
            UIA_NamePropertyId,
            UIA_HelpTextPropertyId,
            UIA_ControlTypePropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_HeadingLevelPropertyId,
            UIA_IsInvokePatternAvailablePropertyId,
        ] {
            wanted.AddProperty(property)?;
        }
        let on_screen = uia.CreatePropertyCondition(UIA_IsOffscreenPropertyId, &VARIANT::from(false))?;
        Ok(Self { uia, on_screen, wanted })
    }

    unsafe fn has_page(&self, front: HWND) -> bool {
        self.page(front).and_then(|page| page.FindFirst(TreeScope_Descendants, &self.on_screen)).is_ok()
    }

    unsafe fn page(&self, front: HWND) -> Win<IUIAutomationElement> {
        let page = self.uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(UIA_DocumentControlTypeId.0))?;
        let page = self.uia.CreateAndCondition(&page, &self.on_screen)?;
        self.uia.ElementFromHandle(front)?.FindFirst(TreeScope_Descendants, &page)
    }

    /// `front` and what its program has opened on top of it, such as a menu.
    unsafe fn windows(&self, front: HWND) -> Vec<Thing> {
        let mut above: Vec<HWND> = Vec::new();
        let mut window = GetTopWindow(None).unwrap_or_default();
        while !window.is_invalid() && window != front {
            if IsWindowVisible(window).as_bool() && is_part_of(window, front) {
                above.push(window);
            }
            window = GetWindow(window, GW_HWNDNEXT).unwrap_or_default();
        }
        let mut things: Vec<Thing> = Vec::new();
        let mut covered: Vec<RECT> = Vec::new();
        for window in above.into_iter().chain([front]) {
            let mut area = RECT::default();
            if GetWindowRect(window, &mut area).is_err() || area.right <= area.left || area.bottom <= area.top {
                continue;
            }
            let found = self.window(window).unwrap_or_default();
            let seen = |t: &Thing| {
                let middle = t.middle();
                holds_point(&area, middle) && t.is_on_a_monitor() && !covered.iter().any(|above| holds_point(above, middle))
            };
            let before = things.len();
            things.extend(found.into_iter().map(|t| cut(t, &area)).filter(seen));
            // One without contents can be a shadow that covers nothing.
            if things.len() > before {
                covered.push(area);
            }
        }
        in_reading_order(&mut things);
        things
    }

    unsafe fn window(&self, window: HWND) -> Win<Vec<Thing>> {
        let found =
            self.uia.ElementFromHandle(window)?.FindAllBuildCache(TreeScope_Descendants, &self.on_screen, &self.wanted)?;
        let mut things = Vec::new();
        for i in 0..found.Length()? {
            things.extend(thing(&found.GetElement(i)?).ok().flatten());
        }
        Ok(things)
    }
}

#[allow(non_upper_case_globals)]
unsafe fn thing(element: &IUIAutomationElement) -> Win<Option<Thing>> {
    let number = |property| element.GetCachedPropertyValue(property).and_then(|value| i32::try_from(&value));
    let kind = match element.CachedControlType()? {
        UIA_ButtonControlTypeId | UIA_SplitButtonControlTypeId => Kind::Button,
        UIA_HyperlinkControlTypeId => Kind::Link,
        UIA_EditControlTypeId | UIA_ComboBoxControlTypeId | UIA_SpinnerControlTypeId => Kind::Field,
        UIA_TabItemControlTypeId => Kind::Tab,
        UIA_CheckBoxControlTypeId | UIA_RadioButtonControlTypeId => Kind::Box,
        UIA_ListItemControlTypeId | UIA_TreeItemControlTypeId | UIA_MenuItemControlTypeId | UIA_DataItemControlTypeId => {
            Kind::Item
        }
        UIA_TextControlTypeId => Kind::Text,
        _ => {
            let pressable = element.GetCachedPropertyValue(UIA_IsInvokePatternAvailablePropertyId)?;
            if !bool::try_from(&pressable).unwrap_or(false) {
                return Ok(None);
            }
            Kind::Button
        }
    };
    let mut name = element.CachedName()?.to_string();
    // Also for a mere "×".
    if !name.contains(char::is_alphanumeric) {
        name = element.CachedHelpText().map(|text| text.to_string()).ok().filter(|text| !text.is_empty()).unwrap_or(name);
    }
    let at = element.CachedBoundingRectangle()?;
    if at.right <= at.left || at.bottom <= at.top || (kind == Kind::Text && name.trim().is_empty()) {
        return Ok(None);
    }
    let level = number(UIA_HeadingLevelPropertyId).unwrap_or(HeadingLevel_None.0);
    Ok(Some(Thing {
        name: name.trim().into(),
        kind,
        at,
        heading: (HeadingLevel1.0..=HeadingLevel9.0).contains(&level),
        id: id_of(element).unwrap_or_default(),
        line: String::new(),
    }))
}

pub unsafe fn id_of(element: &IUIAutomationElement) -> Win<Vec<i32>> {
    let array = element.GetRuntimeId()?;
    let read = || -> Win<Vec<i32>> {
        let length = SafeArrayGetUBound(array, 1)? + 1;
        let mut data = std::ptr::null_mut();
        SafeArrayAccessData(array, &mut data)?;
        let id = std::slice::from_raw_parts(data.cast::<i32>(), length.max(0) as usize).to_vec();
        let _ = SafeArrayUnaccessData(array);
        Ok(id)
    };
    let id = read();
    let _ = SafeArrayDestroy(array);
    id
}

/// The name of what a click in the middle of `thing` would press, if it has one. Err if that is something else, such
/// as a button of a dialog on top of it.
pub fn under(thing: &Thing) -> Result<Option<String>, String> {
    let (x, y) = thing.middle();
    let mut first: Option<Thing> = None;
    let mut look = || unsafe {
        let reader = Reader::new()?;
        let up = reader.uia.ControlViewWalker()?;
        let mut element = reader.uia.ElementFromPointBuildCache(POINT { x, y }, &reader.wanted)?;
        for _ in 0..12 {
            if first.is_none() {
                first = self::thing(&element)?.filter(|t| t.kind != Kind::Text && !t.name.is_empty());
            }
            if !thing.id.is_empty() && id_of(&element)? == thing.id {
                return Ok(true);
            }
            element = up.GetParentElementBuildCache(&element, &reader.wanted)?;
        }
        Ok::<bool, windows::core::Error>(false)
    };
    let is_it = look().unwrap_or(false);
    let Some(first) = first else { return Ok(None) };
    // What the text reader saw can't be covered, and some apps only tell what is around the point.
    let fits = is_it || thing.id.is_empty() || first.name == thing.name || encloses(&first.at, &thing.at);
    if fits { Ok(Some(first.name)) } else { Err("Something covers it".into()) }
}

/// The part of a button that is beside the window does not count, so that the rest can still be clicked.
pub fn cut(mut thing: Thing, area: &RECT) -> Thing {
    const LEAST: i32 = 16;
    let (left, right) = (thing.at.left.max(area.left), thing.at.right.min(area.right));
    if right - left >= LEAST {
        (thing.at.left, thing.at.right) = (left, right);
    }
    thing
}

/// Top to bottom, and from left to right in what looks like one row.
fn in_reading_order(things: &mut [Thing]) {
    const SAME_ROW: i32 = 12;
    things.sort_by_key(|t| t.at.top);
    let mut from = 0;
    for i in 0..=things.len() {
        if i == things.len() || things[i].at.top > things[from].at.top + SAME_ROW {
            things[from..i].sort_by_key(|t| t.at.left);
            from = i;
        }
    }
}

/// What Windows' own text reader sees in the window: a thing per word, line by line.
pub fn read_text(front: HWND) -> Vec<Vec<Thing>> {
    let mut area = RECT::default();
    if unsafe { GetWindowRect(front, &mut area) }.is_err() {
        return Vec::new();
    }
    words_in(area).unwrap_or_default()
}

fn words_in(area: RECT) -> Win<Vec<Vec<Thing>>> {
    // At its own size it misses small labels.
    const ZOOM: i32 = 2;
    let most = OcrEngine::MaxImageDimension()? as i32;
    let zoom = if (area.right - area.left).max(area.bottom - area.top) * ZOOM > most { 1 } else { ZOOM };
    let Some((area, pixels)) = snapshot(area, zoom as u32) else { return Ok(Vec::new()) };
    let (w, h) = ((area.right - area.left) * zoom, (area.bottom - area.top) * zoom);
    let buffer = CryptographicBuffer::CreateFromByteArray(&pixels)?;
    let picture = SoftwareBitmap::CreateCopyFromBuffer(&buffer, BitmapPixelFormat::Bgra8, w, h)?;
    let read = OcrEngine::TryCreateFromUserProfileLanguages()?.RecognizeAsync(&picture)?.get()?;
    let mut lines = Vec::new();
    for line in read.Lines()? {
        let mut words = Vec::new();
        for word in line.Words()? {
            let at = word.BoundingRect()?;
            let (left, top) = (area.left + at.X as i32 / zoom, area.top + at.Y as i32 / zoom);
            let at = RECT { left, top, right: left + at.Width as i32 / zoom, bottom: top + at.Height as i32 / zoom };
            words.push(Thing { name: word.Text()?.to_string(), kind: Kind::Text, at, heading: false, id: Vec::new(), line: String::new() });
        }
        words.retain(Thing::is_on_a_monitor);
        if !words.is_empty() {
            lines.push(words);
        }
    }
    Ok(lines)
}

/// Every run of up to six words, because "File Edit View" is one line and three things to click.
pub fn phrases(lines: &[Vec<Thing>]) -> Vec<Thing> {
    let mut found = Vec::new();
    for line in lines {
        let whole = line.iter().map(|w| w.name.as_str()).collect::<Vec<_>>().join(" ");
        for from in 0..line.len() {
            for to in from + 1..=line.len().min(from + 6) {
                let words = &line[from..to];
                let name = words.iter().map(|w| w.name.as_str()).collect::<Vec<_>>().join(" ");
                let at = words[1..].iter().fold(words[0].at, |all, w| RECT {
                    left: all.left.min(w.at.left),
                    top: all.top.min(w.at.top),
                    right: all.right.max(w.at.right),
                    bottom: all.bottom.max(w.at.bottom),
                });
                found.push(Thing { name, at, line: whole.clone(), ..words[0].clone() });
            }
        }
    }
    found
}

/// The window of tests/stand_in.ps1, so that tests stay out of the user's apps.
#[cfg(test)]
pub mod stand_in {
    use super::*;
    use std::process::{Child, Command};

    /// What WindAI has done long before: COM, and real pixels at any scaling.
    pub fn get_ready() {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    pub struct StandIn {
        child: Child,
        log: std::path::PathBuf,
        pub window: HWND,
    }

    impl StandIn {
        pub fn open(more: &[&str]) -> Self {
            get_ready();
            static OPENED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let number = OPENED.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let log = std::env::temp_dir().join(format!("windai-stand-in-{}-{number}.log", std::process::id()));
            let _ = std::fs::remove_file(&log);
            let child = Command::new("powershell")
                .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "tests/stand_in.ps1", "-Seconds", "25", "-Log"])
                .arg(&log)
                .args(more)
                .spawn()
                .unwrap();
            let mut it = Self { child, log, window: HWND::default() };
            let ready = it.wait_for("ready ");
            it.window = HWND(ready[6..].parse::<isize>().unwrap() as *mut _);
            std::thread::sleep(Duration::from_millis(300));
            it
        }

        pub fn lines(&self) -> Vec<String> {
            std::fs::read_to_string(&self.log).unwrap_or_default().lines().map(String::from).collect()
        }

        /// The line that starts like this, once it is there.
        pub fn wait_for(&self, start: &str) -> String {
            for _ in 0..100 {
                if let Some(line) = self.lines().into_iter().find(|line| line.starts_with(start)) {
                    return line;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            panic!("no line {start:?} in {:?}", self.lines());
        }
    }

    impl Drop for StandIn {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_file(&self.log);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::stand_in::StandIn;

    /// Manual: opens the stand-in for a moment.
    #[test]
    #[ignore = "opens a window"]
    fn reads_the_stand_in() {
        let it = StandIn::open(&[]);
        let began = Instant::now();
        let things = read(it.window);
        println!("list: {} things, {} ms", things.len(), began.elapsed().as_millis());
        for t in &things {
            println!("  {:?} {:?} {:?}", t.kind, t.name, t.middle());
        }
        for (name, kind) in [("send", Kind::Button), ("remember me", Kind::Box), ("password", Kind::Field)] {
            let Choice::One(i) = choose(&things, name, None) else { panic!("{name}") };
            assert_eq!(things[i].kind, kind);
        }
        assert!(matches!(choose(&things, "reply", None), Choice::Several(two) if two.len() == 2));

        let began = Instant::now();
        let lines = read_text(it.window);
        println!("text: {} lines, {} ms", lines.len(), began.elapsed().as_millis());
        let seen = phrases(&lines);
        for name in ["send", "remember me", "file"] {
            let Choice::One(i) = choose(&seen, name, None) else {
                panic!("{name} in {:?}", lines.iter().map(|l| l.iter().map(|w| (&w.name, w.middle())).collect::<Vec<_>>()).collect::<Vec<_>>())
            };
            if let Choice::One(j) = choose(&things, name, None) {
                assert!(holds_point(&things[j].at, seen[i].middle()), "{name}");
            }
        }
    }

    #[test]
    #[ignore = "opens a window"]
    fn a_stuck_app_does_not_hold_it_up() {
        let it = StandIn::open(&["-Frozen"]);
        let began = Instant::now();
        let things = read(it.window);
        println!("{} things, {} ms", things.len(), began.elapsed().as_millis());
        assert!(began.elapsed() < Duration::from_millis(1500));
    }

    /// Manual: counts what is in the window whose title contains WINDAI_WINDOW.
    #[test]
    #[ignore = "needs a window"]
    fn counts_another_window() {
        let title = std::env::var("WINDAI_WINDOW").unwrap();
        unsafe {
            super::stand_in::get_ready();
            let mut window = GetTopWindow(None).unwrap();
            while !crate::window_focus::get_window_text(window).contains(&title) {
                window = GetWindow(window, GW_HWNDNEXT).unwrap();
            }
            for _ in 0..4 {
                let began = Instant::now();
                let things = read(window);
                let count = |fits: &dyn Fn(&&Thing) -> bool| things.iter().filter(fits).count();
                println!(
                    "{} ms: {} things, {} headings, {} links, {} without a name",
                    began.elapsed().as_millis(), things.len(), count(&|t| t.heading), count(&|t| t.kind == Kind::Link), count(&|t| t.name.is_empty()),
                );
                if std::env::var("WINDAI_NAMES").is_ok() {
                    println!("{:?}", things.iter().map(|t| (&t.name, t.kind, t.heading)).collect::<Vec<_>>());
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            let things = read(window);
            let began = Instant::now();
            let refused: Vec<_> = things.iter().filter(|t| under(t).is_err()).map(|t| (&t.name, t.kind)).collect();
            println!("under the point: {} of {} refused, {} ms each", refused.len(), things.len(), began.elapsed().as_millis() / things.len().max(1) as u128);
            if std::env::var("WINDAI_NAMES").is_ok() {
                println!("{refused:?}");
            }
            println!("{} without a mark", things.iter().filter(|t| t.id.is_empty()).count());
            let began = Instant::now();
            let lines = read_text(window);
            if std::env::var("WINDAI_NAMES").is_ok() {
                println!("{:?}", lines.iter().map(|l| l.iter().map(|w| w.name.as_str()).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>());
            }
            println!("text: {} lines, {} words, {} ms", lines.len(), lines.iter().map(Vec::len).sum::<usize>(), began.elapsed().as_millis());
        }
    }

    /// Manual: writes what is in the window whose title contains WINDAI_WINDOW to the file WINDAI_PAGE, for `voice_page`.
    #[test]
    #[ignore = "needs a window"]
    fn saves_a_page() {
        let (title, file) = (std::env::var("WINDAI_WINDOW").unwrap(), std::env::var("WINDAI_PAGE").unwrap());
        super::stand_in::get_ready();
        let mut window = unsafe { GetTopWindow(None).unwrap() };
        while !crate::window_focus::get_window_text(window).contains(&title) {
            window = unsafe { GetWindow(window, GW_HWNDNEXT).unwrap() };
        }
        let things: Vec<_> = read(window)
            .iter()
            .map(|t| serde_json::json!([t.name, format!("{:?}", t.kind), t.heading, [t.at.left, t.at.top, t.at.right, t.at.bottom]]))
            .collect();
        println!("{} things", things.len());
        std::fs::write(file, serde_json::to_string_pretty(&things).unwrap()).unwrap();
    }

    /// 100 x 20, one below the other.
    fn list(things: &[(&str, Kind)]) -> Vec<Thing> {
        let at = |i: i32| RECT { left: 0, top: i * 30, right: 100, bottom: i * 30 + 20 };
        let thing = |(i, (name, kind)): (usize, &(&str, Kind))| Thing {
            name: (*name).into(),
            kind: *kind,
            at: at(i as i32),
            heading: false,
            id: Vec::new(),
            line: String::new(),
        };
        things.iter().enumerate().map(thing).collect()
    }

    #[test]
    fn the_closest_name_wins() {
        use Kind::*;
        let things = list(&[
            ("Send feedback", Button),
            ("Send", Text),
            ("Send", Button),
            ("Remember me on this device", Box),
            ("Spotify", Link),
            ("Downloads, folder", Item),
            ("", Button),
        ]);
        assert_eq!(choose(&things, "send", None), Choice::One(2));
        assert_eq!(choose(&things, "remember me", None), Choice::One(3));
        assert_eq!(choose(&things, "spotifi", None), Choice::One(4));
        assert_eq!(choose(&things, "downloads", None), Choice::One(5));
        assert_eq!(choose(&things, "zebra", None), Choice::Nothing);
        assert_eq!(choose(&things, "", None), Choice::Nothing);
        assert_eq!(choose(&things, "...", None), Choice::Nothing);
        // Text only counts when nothing else has the name.
        assert_eq!(choose(&list(&[("Liked Songs", Text)]), "liked songs", None), Choice::One(0));
    }

    #[test]
    fn never_the_opposite() {
        for (said, there) in [
            ("subscribe", "Unsubscribe"), ("unmute", "Mute"), ("connect", "Disconnect"), ("page 3", "Page 4"),
            ("log in", "Log out"), ("sign in", "Sign up"), ("import", "Export"), ("increase", "Decrease"),
            ("turn on wifi", "Turn off Wi-Fi"), ("allow", "Don't allow"), ("save", "Do not save"), ("save", "Don’t save"),
        ] {
            assert_eq!(choose(&list(&[(there, Kind::Button)]), said, None), Choice::Nothing, "{said} / {there}");
        }
        assert_eq!(choose(&list(&[("Don't allow", Kind::Button)]), "don't allow", None), Choice::One(0));
    }

    #[test]
    fn the_same_name_twice() {
        let things = list(&[("Reply", Kind::Button), ("Save", Kind::Button), ("Reply", Kind::Button)]);
        assert_eq!(choose(&things, "reply", None), Choice::Several(vec![0, 2]));
        assert_eq!(choose(&things, "reply", Some(2)), Choice::One(2));
        assert_eq!(choose(&things, "reply", Some(3)), Choice::Nothing);
    }

    #[test]
    fn a_row_and_the_link_in_it_are_one() {
        let mut things = list(&[("Report", Kind::Item), ("Report", Kind::Link), ("Report", Kind::Button)]);
        things[1].at = RECT { left: 5, top: 2, right: 60, bottom: 18 };
        things[2].at = things[1].at;
        assert_eq!(choose(&things, "report", None), Choice::One(1));
    }

    #[test]
    fn counting_by_kind() {
        use Kind::*;
        let mut things = list(&[("Home", Link), ("Menu", Button), ("News", Text), ("One", Link), ("One", Text), ("Two", Link), ("Two", Text)]);
        assert_eq!(choose(&things, "link", Some(2)), Choice::One(3));
        assert_eq!(choose(&things, "button", None), Choice::One(1));
        assert_eq!(choose(&things, "result", Some(1)), Choice::Nothing);
        for i in [2, 4, 6] {
            things[i].heading = true;
        }
        assert_eq!(choose(&things, "result", Some(1)), Choice::One(2));
        // With links around some headings, "News" is only a title above the results.
        things[4].at = things[3].at;
        things[6].at = things[5].at;
        assert_eq!(choose(&things, "result", Some(2)), Choice::One(6));
    }

    #[test]
    fn rows_are_read_from_left_to_right() {
        let mut things = list(&[("c", Kind::Link), ("a", Kind::Link), ("b", Kind::Link), ("d", Kind::Link)]);
        for (thing, (left, top)) in things.iter_mut().zip([(200, 10), (0, 14), (100, 8), (0, 40)]) {
            thing.at = RECT { left, top, right: left + 50, bottom: top + 20 };
        }
        in_reading_order(&mut things);
        assert_eq!(things.iter().map(|t| t.name.as_str()).collect::<String>(), "abcd");
    }

    #[test]
    fn one_line_can_be_several_things() {
        let mut line = list(&[("File", Kind::Text), ("Save", Kind::Text), ("as", Kind::Text)]);
        for (i, word) in line.iter_mut().enumerate() {
            word.at = RECT { left: i as i32 * 50, top: 0, right: i as i32 * 50 + 40, bottom: 20 };
        }
        let found = phrases(&[line]);
        assert_eq!(found.len(), 6);
        let Choice::One(i) = choose(&found, "save as", None) else { panic!() };
        assert_eq!((found[i].at.left, found[i].at.right), (50, 140));
        assert_eq!(found[i].full_name(), "File Save as");
        let Choice::One(i) = choose(&found, "file", None) else { panic!() };
        assert_eq!(found[i].middle(), (20, 10));
    }
}
