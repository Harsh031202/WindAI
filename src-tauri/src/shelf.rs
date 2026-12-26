//! The Clipboard tab: whatever is copied anywhere, dropped on the island or typed there waits here to be
//! copied back.
//! It is kept until Windows shuts down or restarts, pinned things for good.

use std::cell::Cell;
use std::ffi::c_void;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;
use windows::core::{implement, w, Ref, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM, POINT, POINTL, SIZE,
};
use windows::Win32::Graphics::Gdi::{DeleteObject, ScreenToClient};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_DIRECTORY;
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, IDataObject, IStream, COINIT_APARTMENTTHREADED,
    DVASPECT_CONTENT, FORMATETC, STGMEDIUM, STREAM_SEEK_SET, TYMED_HGLOBAL, TYMED_ISTREAM,
};
use windows::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardOwner,
    GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
};
use windows::Win32::System::Ole::{
    IDropTarget, IDropTarget_Impl, OleGetClipboard, OleInitialize, RegisterDragDrop,
    ReleaseStgMedium, RevokeDragDrop, CF_DIB, CF_HDROP, CF_UNICODETEXT, DROPEFFECT, DROPEFFECT_COPY,
    DROPEFFECT_LINK, DROPEFFECT_MOVE, DROPEFFECT_NONE,
};
use windows::Win32::System::RemoteDesktop::{
    WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfo, WTSINFOW, WTS_CURRENT_SESSION,
};
use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
use windows::Win32::UI::Shell::{
    DragQueryFileW, IShellItemImageFactory, SHCreateItemFromParsingName, FD_FILESIZE,
    FILEDESCRIPTORW, HDROP, SIIGBF, SIIGBF_ICONONLY, SIIGBF_RESIZETOFIT, SIIGBF_THUMBNAILONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DispatchMessageW, EnumChildWindows, FindWindowExW, GetClassNameW,
    GetGUIThreadInfo, GetMessageW, GetWindowThreadProcessId, IsWindowVisible, KillTimer, SetTimer,
    GUITHREADINFO, HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLIPBOARDUPDATE, WM_TIMER,
};

use crate::icon_resolver::{bitmap_to_rgba, rgba_to_png};
use crate::paths::{atomic_write_json, now_ms, windai_appdata_dir};
use crate::window_physics::SharedHitbox;

// shortcut: the oldest unpinned thing goes when a 201st comes in, page the list if anyone gets there.
const MAX_ITEMS: usize = 200;
const MAX_TEXT_CHARS: usize = 1_000_000;
/// Things that exist only inside the drag, like a picture from a web page, are copied up to this size.
const MAX_COPY_BYTES: u64 = 200 * 1024 * 1024;
/// All those copies together, and all texts together; the oldest go first here too.
const MAX_COPIES_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_TEXTS_BYTES: usize = 16 * 1024 * 1024;
/// Programs put one copy on the clipboard in several steps.
const COPY_SETTLE_MS: u32 = 150;
/// What the island gets to show of a text.
const PREVIEW_CHARS: usize = 400;
pub const THUMB_PX: i32 = 96;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    Link,
    Files,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfItem {
    pub id: String,
    pub kind: Kind,
    /// Name of the page or of the first file; empty for a text.
    pub title: String,
    pub text: String,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub size: u64,
    pub pinned: bool,
    pub added_at: i64,
    #[serde(default)]
    pub thumb: Option<String>,
    /// The thumbnail shows the file itself, not the icon of its type.
    #[serde(default)]
    pub picture: bool,
    /// None of its files are there any more. Only filled in for the island.
    #[serde(default)]
    pub missing: bool,
}

impl ShelfItem {
    fn new(kind: Kind) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            kind,
            title: String::new(),
            text: String::new(),
            paths: Vec::new(),
            size: 0,
            pinned: false,
            added_at: now_ms(),
            thumb: None,
            picture: false,
            missing: false,
        }
    }

    /// A text, or a link if that is all there is.
    fn from_text(raw: &str) -> Option<Self> {
        let text = raw.trim();
        if text.is_empty() || text.chars().count() > MAX_TEXT_CHARS {
            return None;
        }
        let mut item = Self::new(if is_link(text) { Kind::Link } else { Kind::Text });
        item.text = text.to_string();
        Some(item)
    }

    /// Short and checked against the disk, for the island.
    fn view(&self) -> Self {
        Self {
            text: self.text.chars().take(PREVIEW_CHARS).collect(),
            missing: !self.paths.is_empty() && !self.paths.iter().any(|p| Path::new(p).exists()),
            ..self.clone()
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    /// When this Windows session was signed in to; another value means the PC was off in between.
    session: i64,
    items: Vec<ShelfItem>,
}

/// What is left after coming back: everything within one session, otherwise what is pinned.
fn carry_over(saved: Saved, session: i64) -> Vec<ShelfItem> {
    // An unknown session says nothing about a restart, so nothing is thrown away.
    let same = session == 0 || saved.session == 0 || saved.session == session;
    saved.items.into_iter().filter(|i| same || i.pinned).collect()
}

pub struct Shelf {
    file: PathBuf,
    /// One folder per item that needed a copy, named after its id.
    copies: PathBuf,
    session: i64,
    items: Mutex<Vec<ShelfItem>>,
}

impl Shelf {
    pub fn new() -> Arc<Self> {
        Self::open(windai_appdata_dir(), signed_in_at())
    }

    fn open(dir: PathBuf, session: i64) -> Arc<Self> {
        let file = dir.join("clipboard.json");
        let copies = dir.join("clipboard");
        let raw = fs::read_to_string(&file).unwrap_or_default();
        let (saved, sound) = match serde_json::from_str::<Saved>(&raw) {
            Ok(saved) => (saved, true),
            Err(_) => {
                if !raw.is_empty() {
                    let _ = fs::copy(&file, dir.join("clipboard.json.bad"));
                }
                (Saved::default(), !file.exists())
            }
        };
        let shelf = Arc::new(Self {
            file,
            copies,
            session,
            items: Mutex::new(carry_over(saved, session)),
        });
        if sound {
            shelf.drop_loose_copies();
            if let Ok(items) = shelf.items.lock() {
                if shelf.file.exists() {
                    shelf.save(&items);
                }
            }
        }
        shelf
    }

    fn drop_loose_copies(&self) {
        let Ok(items) = self.items.lock() else { return };
        for entry in fs::read_dir(&self.copies).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if Uuid::parse_str(&name).is_ok() && !items.iter().any(|i| i.id == name) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    fn save(&self, items: &[ShelfItem]) {
        #[derive(Serialize)]
        struct Out<'a> {
            session: i64,
            items: &'a [ShelfItem],
        }
        if let Ok(json) = serde_json::to_string(&Out { session: self.session, items }) {
            if let Err(err) = atomic_write_json(&self.file, &json) {
                eprintln!("Clipboard could not be saved: {err}");
            }
        }
    }

    fn change<T>(&self, work: impl FnOnce(&mut Vec<ShelfItem>) -> T) -> Option<T> {
        let mut items = self.items.lock().ok()?;
        let result = work(&mut items);
        self.save(&items);
        Some(result)
    }

    pub fn view(&self) -> Vec<ShelfItem> {
        // Checked outside the lock: a file on a sleeping network drive can take seconds.
        let items = self.items.lock().map(|i| i.clone()).unwrap_or_default();
        items.iter().map(ShelfItem::view).collect()
    }

    fn get(&self, id: &str) -> Option<ShelfItem> {
        self.items.lock().ok()?.iter().find(|i| i.id == id).cloned()
    }

    fn is_own_copy(&self, item: &ShelfItem) -> bool {
        item.paths.iter().any(|p| Path::new(p).starts_with(&self.copies))
    }

    /// What has to go because there is too much.
    fn surplus(&self, items: &[ShelfItem]) -> Option<usize> {
        let copies: u64 = items.iter().filter(|i| self.is_own_copy(i)).map(|i| i.size).sum();
        let texts: usize = items.iter().map(|i| i.text.len()).sum();
        if items.len() <= MAX_ITEMS && copies <= MAX_COPIES_BYTES && texts <= MAX_TEXTS_BYTES {
            return None;
        }
        // Never the one that has just come in.
        items.iter().rposition(|i| !i.pinned).filter(|&at| at > 0)
    }

    /// On top of the list. The same thing twice moves up instead, and stays pinned.
    fn add(&self, mut item: ShelfItem) -> ShelfItem {
        // The same picture copied again is a new file with the same content.
        if self.is_own_copy(&item) {
            let same = self.items.lock().ok().and_then(|items| {
                items
                    .iter()
                    .filter(|o| self.is_own_copy(o) && o.title == item.title && o.size == item.size)
                    .find(|o| {
                        o.paths.len() == item.paths.len()
                            && o.paths.iter().zip(&item.paths).all(|(a, b)| {
                                matches!((fs::read(a), fs::read(b)), (Ok(a), Ok(b)) if a == b)
                            })
                    })
                    .cloned()
            });
            if let Some(old) = same {
                self.drop_copy(&item.id);
                item = ShelfItem { added_at: item.added_at, ..old };
            }
        }
        let gone = self.change(|items| {
            let twin = |o: &ShelfItem| {
                o.kind == item.kind && o.text == item.text && o.paths == item.paths
            };
            if let Some(at) = items.iter().position(twin) {
                let old = items.remove(at);
                item.id = old.id;
                item.pinned = old.pinned;
                item.thumb = old.thumb;
                item.picture = old.picture;
            }
            items.insert(0, item.clone());
            let mut gone = Vec::new();
            while let Some(at) = self.surplus(items) {
                gone.push(items.remove(at).id);
            }
            gone
        });
        gone.unwrap_or_default().iter().for_each(|id| self.drop_copy(id));
        item
    }

    fn pin(&self, id: &str, pinned: bool) {
        self.change(|items| {
            if let Some(item) = items.iter_mut().find(|i| i.id == id) {
                item.pinned = pinned;
            }
        });
    }

    fn remove(&self, id: &str) {
        let removed = self.change(|items| {
            let before = items.len();
            items.retain(|i| i.id != id);
            items.len() < before
        });
        if removed == Some(true) {
            self.drop_copy(id);
        }
    }

    fn drop_copy(&self, id: &str) {
        if Uuid::parse_str(id).is_ok() {
            let _ = fs::remove_dir_all(self.copies.join(id));
        }
    }

    fn set_thumb(&self, id: &str, (thumb, picture): (String, bool)) {
        self.change(|items| {
            if let Some(item) = items.iter_mut().find(|i| i.id == id) {
                item.thumb = Some(thumb);
                item.picture = picture;
            }
        });
    }
}

fn is_link(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    ["http://", "https://"]
        .iter()
        .any(|scheme| lower.strip_prefix(scheme).is_some_and(|rest| !rest.is_empty()))
        && !text.contains(char::is_whitespace)
}

/// Sign-in time instead of the uptime, because "Shut down" with Fast Startup keeps the uptime going.
/// 0 if Windows does not say.
fn signed_in_at() -> i64 {
    unsafe {
        let mut buffer = PWSTR::null();
        let mut size = 0u32;
        let ok = WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSSessionInfo,
            &mut buffer,
            &mut size,
        );
        if ok.is_err() || buffer.is_null() {
            return 0;
        }
        let time = if size as usize >= std::mem::size_of::<WTSINFOW>() {
            (buffer.0 as *const WTSINFOW).read_unaligned().LogonTime
        } else {
            0
        };
        WTSFreeMemory(buffer.0 as *mut c_void);
        time
    }
}

// ---------------------------------------------------------------- noticing a drag

/// Tells a drag of things apart from every other use of the mouse button.
#[derive(Default)]
pub struct DragSpotter {
    held: bool,
    /// Pressed on the island itself, so whatever moves comes from here.
    from_island: bool,
    tick: u32,
    streak: u32,
    dragging: bool,
}

impl DragSpotter {
    /// Called on every step of the mouse poller. Returns the new state when it changes.
    pub fn step(&mut self, down: bool, on_island: bool, is_drag: impl Fn() -> bool) -> Option<bool> {
        if !down {
            let was = self.dragging;
            *self = Self::default();
            return was.then_some(false);
        }
        if !self.held {
            self.held = true;
            self.from_island = on_island;
        }
        self.tick += 1;
        // 48 ms apart, and only while a button is down.
        if self.from_island || self.tick % 3 != 0 {
            return None;
        }
        // Escape ends a drag with the button still down.
        if is_drag() == self.dragging {
            self.streak = 0;
            return None;
        }
        self.streak += 1;
        if self.streak < 2 {
            return None;
        }
        self.streak = 0;
        self.dragging = !self.dragging;
        Some(self.dragging)
    }
}

/// While something is dragged from one program to another, Windows gives the mouse to a hidden window
/// of its own. Store apps keep theirs out of sight; there the picture under the pointer tells.
pub fn is_drag_running() -> bool {
    unsafe {
        let mut info = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(0, &mut info).is_ok() && !info.hwndCapture.is_invalid() {
            let mut name = [0u16; 32];
            let len = GetClassNameW(info.hwndCapture, &mut name).max(0) as usize;
            if String::from_utf16_lossy(&name[..len]) == "CLIPBRDWNDCLASS" {
                return true;
            }
        }
        let mut last = None;
        while let Ok(hwnd) = FindWindowExW(None, last, w!("SysDragImage"), PCWSTR::null()) {
            if hwnd.is_invalid() {
                break;
            }
            if IsWindowVisible(hwnd).as_bool() {
                return true;
            }
            last = Some(hwnd);
        }
        false
    }
}

// ---------------------------------------------------------------- reading what is dragged

struct Medium(STGMEDIUM);

impl Drop for Medium {
    fn drop(&mut self) {
        unsafe { ReleaseStgMedium(&mut self.0) };
    }
}

impl Medium {
    fn bytes(&self) -> Option<Vec<u8>> {
        if self.0.tymed != TYMED_HGLOBAL.0 as u32 {
            return None;
        }
        unsafe {
            let memory: HGLOBAL = self.0.u.hGlobal;
            let size = GlobalSize(memory);
            let data = GlobalLock(memory);
            if data.is_null() {
                return None;
            }
            let bytes = std::slice::from_raw_parts(data as *const u8, size).to_vec();
            let _ = GlobalUnlock(memory);
            Some(bytes)
        }
    }

    fn string(&self) -> Option<String> {
        let units: Vec<u16> = self
            .bytes()?
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .take_while(|&u| u != 0)
            .collect();
        Some(String::from_utf16_lossy(&units))
    }
}

fn read(data: &IDataObject, format: u16, index: i32, tymed: i32) -> Option<Medium> {
    let wanted = FORMATETC {
        cfFormat: format,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: index,
        tymed: tymed as u32,
    };
    unsafe { data.GetData(&wanted) }.ok().map(Medium)
}

fn format_named(name: PCWSTR) -> u16 {
    unsafe { RegisterClipboardFormatW(name) as u16 }
}

/// A file that exists only inside the drag, like a picture from a web page or a mail attachment.
struct Promised {
    index: i32,
    name: String,
    size: Option<u64>,
}

/// What a drag offers, in the form that keeps the most of it.
enum Found {
    Files(Vec<PathBuf>),
    Promised(Vec<Promised>),
    /// Address and page title.
    Link(String, String),
    Text(String),
    /// Raw picture data and the file ending it gets.
    Picture(u16, &'static str),
}

fn look(data: &IDataObject) -> Option<Found> {
    if let Some(files) = read(data, CF_HDROP.0, -1, TYMED_HGLOBAL.0).map(|m| dropped_paths(&m)) {
        if !files.is_empty() {
            return Some(Found::Files(files));
        }
    }

    let mut promised = promised_files(data);
    // Browsers describe a link as a small .url file too.
    let mut page = String::new();
    if let [only] = &promised[..] {
        if only.name.to_lowercase().ends_with(".url") {
            page = only.name[..only.name.len() - 4].to_string();
            promised.clear();
        }
    }
    if !promised.is_empty() {
        return Some(Found::Promised(promised));
    }

    let text = read(data, CF_UNICODETEXT.0, -1, TYMED_HGLOBAL.0).and_then(|m| m.string());
    let address = read(data, format_named(w!("UniformResourceLocatorW")), -1, TYMED_HGLOBAL.0)
        .and_then(|m| m.string())
        .filter(|a| is_link(a.trim()));
    if let Some(address) = address {
        return Some(Found::Link(address.trim().to_string(), page));
    }
    if let Some(text) = text.filter(|t| !t.trim().is_empty()) {
        return Some(Found::Text(text));
    }

    for (format, ending) in [(format_named(w!("PNG")), "png"), (CF_DIB.0, "bmp")] {
        let wanted = FORMATETC {
            cfFormat: format,
            ptd: std::ptr::null_mut(),
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
        };
        if unsafe { data.QueryGetData(&wanted) }.is_ok() {
            return Some(Found::Picture(format, ending));
        }
    }
    None
}

fn dropped_paths(medium: &Medium) -> Vec<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    unsafe {
        let drop = HDROP(medium.0.u.hGlobal.0);
        let count = DragQueryFileW(drop, u32::MAX, None);
        (0..count)
            .map(|i| {
                let len = DragQueryFileW(drop, i, None) as usize;
                let mut name = vec![0u16; len + 1];
                DragQueryFileW(drop, i, Some(&mut name));
                PathBuf::from(std::ffi::OsString::from_wide(&name[..len]))
            })
            .collect()
    }
}

fn promised_files(data: &IDataObject) -> Vec<Promised> {
    let format = format_named(w!("FileGroupDescriptorW"));
    let Some(bytes) = read(data, format, -1, TYMED_HGLOBAL.0).and_then(|m| m.bytes()) else {
        return Vec::new();
    };
    let Some(count) = bytes.first_chunk::<4>().map(|c| u32::from_le_bytes(*c) as usize) else {
        return Vec::new();
    };
    bytes[4..]
        .chunks_exact(std::mem::size_of::<FILEDESCRIPTORW>())
        .take(count)
        .enumerate()
        .filter_map(|(index, chunk)| {
            let d = unsafe { (chunk.as_ptr() as *const FILEDESCRIPTORW).read_unaligned() };
            let (flags, attributes, name) = (d.dwFlags, d.dwFileAttributes, d.cFileName);
            if attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
                return None;
            }
            let len = name.iter().position(|&u| u == 0).unwrap_or(name.len());
            Some(Promised {
                index: index as i32,
                name: safe_name(&String::from_utf16_lossy(&name[..len])),
                size: (flags & FD_FILESIZE.0 as u32 != 0)
                    .then(|| ((d.nFileSizeHigh as u64) << 32) | d.nFileSizeLow as u64),
            })
        })
        .collect()
}

/// The last part of a name another program made up, fit for a file of ours.
fn safe_name(raw: &str) -> String {
    let last = raw.rsplit(['\\', '/']).next().unwrap_or_default();
    let clean: String = last
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    if clean.is_empty() {
        return "File".to_string();
    }
    let extra = clean.chars().count().saturating_sub(120);
    // From the front, so a long name keeps its ending.
    clean.chars().skip(extra).collect()
}

/// A free path for `name` in `dir`; two attachments can share a name.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let mut path = dir.join(name);
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{n} {name}"));
        n += 1;
    }
    path
}

fn save_promised(data: &IDataObject, file: &Promised, path: &Path, budget: &mut u64) -> Option<()> {
    let format = format_named(w!("FileContents"));
    let medium = read(data, format, file.index, TYMED_HGLOBAL.0 | TYMED_ISTREAM.0)?;
    if file.size.is_some_and(|size| size > *budget) {
        return None;
    }
    let mut out = fs::File::create(path).ok()?;
    if let Some(mut bytes) = medium.bytes() {
        // The memory block is rounded up, the described size is not.
        if let Some(size) = file.size {
            bytes.truncate(size as usize);
        }
        *budget = budget.checked_sub(bytes.len() as u64)?;
        return out.write_all(&bytes).ok();
    }
    if medium.0.tymed != TYMED_ISTREAM.0 as u32 {
        return None;
    }
    let stream: IStream = unsafe { (*medium.0.u.pstm).clone() }?;
    let mut chunk = vec![0u8; 256 * 1024];
    unsafe {
        let _ = stream.Seek(0, STREAM_SEEK_SET, None);
        loop {
            let mut got = 0u32;
            let result = stream.Read(
                chunk.as_mut_ptr() as *mut c_void,
                chunk.len() as u32,
                Some(&mut got),
            );
            if result.is_err() {
                return None;
            }
            if got == 0 {
                return Some(());
            }
            *budget = budget.checked_sub(got as u64)?;
            out.write_all(&chunk[..got as usize]).ok()?;
        }
    }
}

/// A picture without a file around it becomes a .bmp by putting the file header in front.
fn with_bmp_header(dib: &[u8]) -> Option<Vec<u8>> {
    let u32_at = |at: usize| Some(u32::from_le_bytes(dib.get(at..at + 4)?.try_into().ok()?));
    let header = u32_at(0)?;
    let bits = u16::from_le_bytes(dib.get(14..16)?.try_into().ok()?);
    let (compression, used) = (u32_at(16)?, u32_at(32)?);
    let palette = match (used, bits) {
        (0, 1..=8) => 1u32 << bits,
        (used, _) => used.min(256),
    };
    // A short header keeps its three colour masks behind it.
    let masks = if compression == 3 && header == 40 { 12 } else { 0 };
    let pixels = 14 + header + masks + palette * 4;
    let mut file = Vec::with_capacity(14 + dib.len());
    file.extend_from_slice(b"BM");
    file.extend_from_slice(&(14 + dib.len() as u32).to_le_bytes());
    file.extend_from_slice(&[0; 4]);
    file.extend_from_slice(&pixels.to_le_bytes());
    file.extend_from_slice(dib);
    Some(file)
}

/// A plain screenshot is some 30 MB raw and a fraction of that as PNG. None for the rarer layouts.
fn dib_to_png(dib: &[u8]) -> Option<Vec<u8>> {
    let i32_at = |at: usize| Some(i32::from_le_bytes(dib.get(at..at + 4)?.try_into().ok()?));
    let (header, width, height) = (i32_at(0)? as usize, i32_at(4)?, i32_at(8)?);
    let bits = u16::from_le_bytes(dib.get(14..16)?.try_into().ok()?) as usize;
    let compression = i32_at(16)?;
    // Colour masks follow a short header and are part of a long one, at the same place.
    let usual = compression == 0
        || (compression == 3
            && [i32_at(40)?, i32_at(44)?, i32_at(48)?] == [0xFF0000, 0xFF00, 0xFF]);
    if !usual || !matches!(bits, 24 | 32) || width <= 0 || height == 0 || i32_at(32)? != 0 {
        return None;
    }
    let start = header + if compression == 3 && header == 40 { 12 } else { 0 };
    let (columns, rows) = (width as usize, height.unsigned_abs() as usize);
    let stride = columns.checked_mul(bits)?.div_ceil(32) * 4;
    let pixels = dib.get(start..start.checked_add(stride.checked_mul(rows)?)?)?;
    // Most programs leave the transparency empty instead of saying "opaque".
    let see_through = bits == 32 && pixels.chunks_exact(4).any(|p| p[3] != 0);
    let mut rgba = Vec::with_capacity(columns * rows * 4);
    for row in 0..rows {
        // Upside down, unless the height is negative.
        let line = if height > 0 { rows - 1 - row } else { row };
        for p in pixels[line * stride..][..columns * bits / 8].chunks_exact(bits / 8) {
            rgba.extend([p[2], p[1], p[0], if see_through { p[3] } else { 255 }]);
        }
    }
    rgba_to_png(&rgba, columns as u32, rows as u32)
}

/// Archive programs and some browsers hand over a file they delete right after the drop.
fn is_short_lived(path: &Path) -> bool {
    let (Ok(path), Ok(temp)) = (path.canonicalize(), std::env::temp_dir().canonicalize()) else {
        return false;
    };
    path.is_file() && path.starts_with(temp)
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

impl Shelf {
    /// Turns a drop into an item. Everything has to be read before the drop returns.
    fn collect(&self, data: &IDataObject) -> Option<ShelfItem> {
        let mut item = ShelfItem::new(Kind::Files);
        let dir = self.copies.join(&item.id);
        let mut budget = MAX_COPY_BYTES;

        let paths: Vec<PathBuf> = match look(data)? {
            Found::Text(text) => return ShelfItem::from_text(&text),
            Found::Link(address, page) => {
                let mut link = ShelfItem::from_text(&address)?;
                if page != address {
                    link.title = page;
                }
                return Some(link);
            }
            Found::Files(paths) => paths
                .into_iter()
                .map(|path| {
                    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(u64::MAX);
                    if size > budget || !is_short_lived(&path) {
                        return path;
                    }
                    let _ = fs::create_dir_all(&dir);
                    let copy = free_path(&dir, &file_name(&path));
                    if fs::copy(&path, &copy).is_err() {
                        return path;
                    }
                    budget -= size;
                    copy
                })
                .collect(),
            Found::Promised(files) => {
                fs::create_dir_all(&dir).ok()?;
                files
                    .iter()
                    .filter_map(|file| {
                        let path = free_path(&dir, &file.name);
                        let saved = save_promised(data, file, &path, &mut budget);
                        if saved.is_none() {
                            let _ = fs::remove_file(&path);
                        }
                        saved.map(|_| path)
                    })
                    .collect()
            }
            Found::Picture(format, ending) => {
                let bytes = read(data, format, -1, TYMED_HGLOBAL.0)?.bytes()?;
                let (bytes, ending) = match ending {
                    "bmp" => match dib_to_png(&bytes) {
                        Some(png) => (png, "png"),
                        None => (with_bmp_header(&bytes)?, "bmp"),
                    },
                    _ => (bytes, ending),
                };
                fs::create_dir_all(&dir).ok()?;
                let path = dir.join(format!("Picture.{ending}"));
                fs::write(&path, bytes).ok()?;
                vec![path]
            }
        };
        if paths.is_empty() {
            let _ = fs::remove_dir_all(&dir);
            return None;
        }
        item.title = file_name(&paths[0]);
        item.size = paths
            .iter()
            .filter_map(|p| fs::metadata(p).ok())
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .sum();
        item.paths = paths.iter().map(|p| p.to_string_lossy().to_string()).collect();
        Some(item)
    }
}

// ---------------------------------------------------------------- taking the drop

/// What the open square says about the thing above it.
#[derive(Clone, Serialize)]
struct Hover {
    kind: &'static str,
    title: String,
    count: usize,
}

impl Hover {
    fn of(found: &Found) -> Self {
        let new = |kind, title: &str, count| Self {
            kind,
            title: title.trim().chars().take(80).collect(),
            count,
        };
        match found {
            Found::Files(paths) => {
                let first = paths.first().map(|p| file_name(p)).unwrap_or_default();
                new("files", &first, paths.len())
            }
            Found::Promised(files) => new("files", &files[0].name, files.len()),
            Found::Link(address, page) => new("link", if page.is_empty() { address } else { page }, 1),
            Found::Text(text) if is_link(text.trim()) => new("link", text, 1),
            Found::Text(text) => new("text", text, 1),
            Found::Picture(..) => new("files", "Picture", 1),
        }
    }
}

#[implement(IDropTarget)]
struct DropTarget {
    app: AppHandle,
    shelf: Arc<Shelf>,
    hitbox: SharedHitbox,
    effect: Cell<DROPEFFECT>,
    at: Cell<(i32, i32)>,
}

impl DropTarget {
    /// Pointer position in the island's own pixels.
    fn point(&self, pt: &POINTL) -> (f64, f64) {
        let (raw, scale) = self
            .hitbox
            .lock()
            .map(|s| (s.hwnd_raw, s.scale_factor))
            .unwrap_or((0, 1.0));
        let mut p = POINT { x: pt.x, y: pt.y };
        let _ = unsafe { ScreenToClient(HWND(raw as *mut c_void), &mut p) };
        (p.x as f64 / scale, p.y as f64 / scale)
    }
}

#[allow(non_snake_case)]
impl IDropTarget_Impl for DropTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<'_, IDataObject>,
        _keys: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        let found = data.as_ref().and_then(look);
        let allowed = unsafe { *effect };
        // Never "move": the other program would delete its own.
        let chosen = [DROPEFFECT_COPY, DROPEFFECT_LINK]
            .into_iter()
            .find(|e| found.is_some() && allowed.0 & e.0 != 0)
            .unwrap_or(DROPEFFECT_NONE);
        self.effect.set(chosen);
        self.at.set((pt.x, pt.y));
        unsafe { *effect = chosen };
        let hover = found
            .as_ref()
            .filter(|_| chosen != DROPEFFECT_NONE)
            .map(Hover::of)
            .unwrap_or(Hover { kind: "none", title: String::new(), count: 0 });
        let _ = self.app.emit("shelf:move", self.point(pt));
        let _ = self.app.emit("shelf:over", Some(hover));
        Ok(())
    }

    fn DragOver(
        &self,
        _keys: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        unsafe { *effect = self.effect.get() };
        if self.at.replace((pt.x, pt.y)) != (pt.x, pt.y) {
            let _ = self.app.emit("shelf:move", self.point(pt));
        }
        Ok(())
    }

    fn DragLeave(&self) -> windows::core::Result<()> {
        let _ = self.app.emit("shelf:over", None::<Hover>);
        Ok(())
    }

    fn Drop(
        &self,
        data: Ref<'_, IDataObject>,
        _keys: MODIFIERKEYS_FLAGS,
        _pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        unsafe { *effect = self.effect.get() };
        let item = data.as_ref().and_then(|data| self.shelf.collect(data));
        let kept = item.map(|item| keep(&self.app, &self.shelf, item));
        let _ = self.app.emit("shelf:dropped", kept.is_some());
        Ok(())
    }
}

/// Puts it on the shelf, tells the island, and adds the thumbnail as soon as Windows has made it.
fn keep(app: &AppHandle, shelf: &Arc<Shelf>, item: ShelfItem) -> ShelfItem {
    let item = shelf.add(item);
    let _ = app.emit("shelf:updated", shelf.view());
    if item.kind == Kind::Files && item.thumb.is_none() {
        let (app, shelf, id, path) =
            (app.clone(), Arc::clone(shelf), item.id.clone(), item.paths[0].clone());
        std::thread::spawn(move || {
            if let Some(thumb) = thumbnail(&path, THUMB_PX, false) {
                shelf.set_thumb(&id, thumb);
                let _ = app.emit("shelf:updated", shelf.view());
            }
        });
    }
    item
}

/// The picture Explorer shows for a file, and whether it is one of the file itself.
/// The icon of its type needs no look into the file.
pub fn thumbnail(path: &str, px: i32, icon_only: bool) -> Option<(String, bool)> {
    unsafe {
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let image = (|| {
            let factory: IShellItemImageFactory =
                SHCreateItemFromParsingName(&HSTRING::from(path), None).ok()?;
            let ask = |flags: SIIGBF| {
                let size = SIZE { cx: px, cy: px };
                let bitmap = factory.GetImage(size, flags | SIIGBF_RESIZETOFIT).ok()?;
                let pixels = bitmap_to_rgba(bitmap, None);
                let _ = DeleteObject(bitmap.into());
                pixels
            };
            let own = if icon_only { None } else { ask(SIIGBF_THUMBNAILONLY) };
            let (pixels, picture) = match own {
                Some(pixels) => (pixels, true),
                None => (ask(SIIGBF_ICONONLY)?, false),
            };
            let (mut rgba, width, height) = pixels;
            let opaque = rgba.chunks_exact(4).all(|p| p[3] == 0);
            for px in rgba.chunks_exact_mut(4) {
                if opaque {
                    px[3] = 255;
                } else if px[3] > 0 {
                    // Windows hands over colours already mixed with their transparency.
                    for i in 0..3 {
                        px[i] = (px[i] as u32 * 255 / px[3] as u32).min(255) as u8;
                    }
                }
            }
            let png = rgba_to_png(&rgba, width, height)?;
            Some((format!("data:image/png;base64,{}", BASE64.encode(png)), picture))
        })();
        if com.is_ok() {
            CoUninitialize();
        }
        image
    }
}

/// Lets the island take drops of any kind. Has to run on the main thread, once the page exists.
pub fn accept_drops(app: &AppHandle, shelf: &Arc<Shelf>, hitbox: &SharedHitbox) {
    let raw = hitbox.lock().map(|s| s.hwnd_raw).unwrap_or(0);
    if raw == 0 {
        return;
    }
    let target: IDropTarget = DropTarget {
        app: app.clone(),
        shelf: Arc::clone(shelf),
        hitbox: Arc::clone(hitbox),
        effect: Cell::new(DROPEFFECT_NONE),
        at: Cell::new((0, 0)),
    }
    .into();

    unsafe extern "system" fn list(hwnd: HWND, windows: LPARAM) -> BOOL {
        (*(windows.0 as *mut Vec<HWND>)).push(hwnd);
        true.into()
    }
    let top = HWND(raw as *mut c_void);
    let mut windows = vec![top];
    unsafe {
        let _ = EnumChildWindows(
            Some(top),
            Some(list),
            LPARAM(&mut windows as *mut Vec<HWND> as isize),
        );
    }
    // The web view already has a target of its own there, which only knows files. Some of these windows
    // belong to its other processes and refuse; Windows then asks the window around them.
    let taken = windows
        .into_iter()
        .filter(|&hwnd| unsafe {
            let _ = RevokeDragDrop(hwnd);
            RegisterDragDrop(hwnd, &target).is_ok()
        })
        .count();
    if taken == 0 {
        eprintln!("The island cannot take drops");
    }
}

// ---------------------------------------------------------------- what is copied elsewhere

/// Whatever is copied in any program lands on the shelf too.
pub fn watch_clipboard(app: &AppHandle, shelf: &Arc<Shelf>) {
    let (app, shelf) = (app.clone(), Arc::clone(shelf));
    std::thread::spawn(move || {
        on_copies(&shelf, |item| {
            keep(&app, &shelf, item);
        })
    });
}

/// Runs for as long as WindAI does, on a thread of its own: reading may have to wait for a slow program.
fn on_copies(shelf: &Shelf, mut done: impl FnMut(ShelfItem)) {
    unsafe {
        if OleInitialize(None).is_err() {
            return;
        }
        let Ok(window) = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("STATIC"),
            PCWSTR::null(),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            None,
            None,
        ) else {
            return;
        };
        if AddClipboardFormatListener(window).is_err() {
            eprintln!("Copies cannot be noticed");
            return;
        }
        let mut tries = 0;
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if msg.hwnd != window || !matches!(msg.message, WM_CLIPBOARDUPDATE | WM_TIMER) {
                DispatchMessageW(&msg);
                continue;
            }
            if msg.message == WM_CLIPBOARDUPDATE {
                tries = 0;
                SetTimer(Some(window), 1, COPY_SETTLE_MS, None);
                continue;
            }
            let _ = KillTimer(Some(window), 1);
            let before = GetClipboardSequenceNumber();
            let Ok(data) = OleGetClipboard() else {
                // Another program has it open.
                tries += 1;
                if tries < 8 {
                    SetTimer(Some(window), 1, COPY_SETTLE_MS, None);
                }
                continue;
            };
            if !may_keep(&data) {
                continue;
            }
            let item = shelf.collect(&data);
            // Replaced while it was read: this may be half of something private, and news is on its way.
            if GetClipboardSequenceNumber() != before {
                if let Some(item) = item {
                    shelf.drop_copy(&item.id);
                }
                continue;
            }
            if let Some(item) = item {
                done(item);
            }
        }
    }
}

/// Not what WindAI put there itself, what a password manager or browser marked as private, or files that
/// are being cut: those are gone from their place after pasting.
fn may_keep(data: &IDataObject) -> bool {
    let number = |name| {
        let bytes = read(data, format_named(name), -1, TYMED_HGLOBAL.0)?.bytes()?;
        Some(u32::from_le_bytes(*bytes.first_chunk::<4>()?))
    };
    unsafe {
        let mut process = 0;
        if let Ok(owner) = GetClipboardOwner() {
            GetWindowThreadProcessId(owner, Some(&mut process));
        }
        if process == std::process::id() {
            return false;
        }
        let private = [
            w!("ExcludeClipboardContentFromMonitorProcessing"),
            w!("Clipboard Viewer Ignore"),
        ];
        if private.iter().any(|&n| IsClipboardFormatAvailable(format_named(n) as u32).is_ok()) {
            return false;
        }
        let cut = IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_ok()
            && number(w!("Preferred DropEffect")) == Some(DROPEFFECT_MOVE.0);
        !cut && number(w!("CanIncludeInClipboardHistory")) != Some(0)
    }
}

// ---------------------------------------------------------------- copying back

fn global(bytes: &[u8]) -> Option<HGLOBAL> {
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, bytes.len()).ok()?;
        let data = GlobalLock(memory);
        if data.is_null() {
            let _ = GlobalFree(Some(memory));
            return None;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), data as *mut u8, bytes.len());
        let _ = GlobalUnlock(memory);
        Some(memory)
    }
}

/// The formats another program finds on the clipboard.
fn clipboard_formats(item: &ShelfItem) -> Option<Vec<(u32, Vec<u8>)>> {
    let wide = |s: &str| s.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect::<Vec<_>>();
    if item.kind != Kind::Files {
        return Some(vec![(CF_UNICODETEXT.0 as u32, wide(&item.text))]);
    }
    let paths: Vec<&String> = item.paths.iter().filter(|p| Path::new(p).exists()).collect();
    if paths.is_empty() {
        return None;
    }
    // DROPFILES: where the list starts, an unused point and flag, and "wide characters".
    let mut files: Vec<u8> = [20u32, 0, 0, 0, 1].iter().flat_map(|v| v.to_le_bytes()).collect();
    paths.iter().for_each(|p| files.extend(wide(p)));
    files.extend([0, 0]);
    let effect = unsafe { RegisterClipboardFormatW(w!("Preferred DropEffect")) };
    Some(vec![
        (CF_HDROP.0 as u32, files),
        (effect, DROPEFFECT_COPY.0.to_le_bytes().to_vec()),
    ])
}

fn to_clipboard(owner: isize, formats: &[(u32, Vec<u8>)]) -> bool {
    unsafe {
        // Another program may be reading it right now.
        let open = (0..10).any(|n| {
            if n > 0 {
                std::thread::sleep(Duration::from_millis(20));
            }
            OpenClipboard(Some(HWND(owner as *mut c_void))).is_ok()
        });
        if !open {
            return false;
        }
        let _ = EmptyClipboard();
        let done = formats.iter().all(|(format, bytes)| {
            let Some(memory) = global(bytes) else { return false };
            let set = SetClipboardData(*format, Some(HANDLE(memory.0))).is_ok();
            if !set {
                let _ = GlobalFree(Some(memory));
            }
            set
        });
        let _ = CloseClipboard();
        done
    }
}

#[tauri::command(async)]
pub fn get_shelf(shelf: State<'_, Arc<Shelf>>) -> Vec<ShelfItem> {
    shelf.view()
}

#[tauri::command(async)]
pub fn add_shelf_text(shelf: State<'_, Arc<Shelf>>, text: String) -> Vec<ShelfItem> {
    if let Some(item) = ShelfItem::from_text(&text) {
        shelf.add(item);
    }
    shelf.view()
}

#[tauri::command(async)]
pub fn pin_shelf_item(shelf: State<'_, Arc<Shelf>>, id: String, pinned: bool) -> Vec<ShelfItem> {
    shelf.pin(&id, pinned);
    shelf.view()
}

#[tauri::command(async)]
pub fn remove_shelf_item(shelf: State<'_, Arc<Shelf>>, id: String) -> Vec<ShelfItem> {
    shelf.remove(&id);
    shelf.view()
}

#[tauri::command(async)]
pub fn copy_shelf_item(
    shelf: State<'_, Arc<Shelf>>,
    state: State<'_, crate::AppState>,
    id: String,
) -> bool {
    let owner = state.hitbox.lock().map(|s| s.hwnd_raw).unwrap_or(0);
    shelf
        .get(&id)
        .and_then(|item| clipboard_formats(&item))
        .is_some_and(|formats| to_clipboard(owner, &formats))
}

/// Copies a one-time code: neither the Clipboard tab nor the clipboard history of Windows keeps it.
pub fn copy_private_text(owner: isize, text: &str) -> bool {
    let Some(mut formats) = clipboard_formats(&ShelfItem { text: text.to_string(), ..ShelfItem::new(Kind::Text) })
    else {
        return false;
    };
    for name in [
        w!("ExcludeClipboardContentFromMonitorProcessing"),
        w!("CanIncludeInClipboardHistory"),
        w!("CanUploadToCloudClipboard"),
    ] {
        formats.push((format_named(name) as u32, 0u32.to_le_bytes().to_vec()));
    }
    to_clipboard(owner, &formats)
}

/// Puts a file on the Windows clipboard, to paste it anywhere.
#[tauri::command(async)]
pub fn copy_file(state: State<'_, crate::AppState>, path: String) -> bool {
    let owner = state.hitbox.lock().map(|s| s.hwnd_raw).unwrap_or(0);
    let item = ShelfItem { paths: vec![path], ..ShelfItem::new(Kind::Files) };
    clipboard_formats(&item).is_some_and(|formats| to_clipboard(owner, &formats))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> ShelfItem {
        ShelfItem::from_text(s).unwrap()
    }

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!("windai-shelf-test-{}", Uuid::new_v4()))
    }

    #[test]
    fn a_restart_keeps_only_pinned_things_and_their_copies() {
        let dir = temp();
        let shelf = Shelf::open(dir.clone(), 100);
        let loose = shelf.add(text("loose"));
        let kept = shelf.add(text("kept"));
        shelf.pin(&kept.id, true);
        for id in [&loose.id, &kept.id] {
            fs::create_dir_all(dir.join("clipboard").join(id)).unwrap();
        }
        fs::create_dir_all(dir.join("clipboard").join("not ours")).unwrap();

        // WindAI closed and opened again.
        assert_eq!(Shelf::open(dir.clone(), 100).view().len(), 2);
        // Windows did not say when it was signed in to.
        assert_eq!(Shelf::open(dir.clone(), 0).view().len(), 2);
        let _ = Shelf::open(dir.clone(), 100);

        let after = Shelf::open(dir.clone(), 200);
        assert_eq!(after.view().iter().map(|i| &i.text[..]).collect::<Vec<_>>(), ["kept"]);
        assert!(dir.join("clipboard").join(&kept.id).exists());
        assert!(!dir.join("clipboard").join(&loose.id).exists());
        assert!(dir.join("clipboard").join("not ours").exists());
        // It stays that way the next time.
        assert_eq!(Shelf::open(dir.clone(), 200).view().len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_file_is_put_aside_and_no_copy_is_deleted() {
        let dir = temp();
        let copy = dir.join("clipboard").join(Uuid::new_v4().to_string());
        fs::create_dir_all(&copy).unwrap();
        fs::write(dir.join("clipboard.json"), "{\"session\":1,\"items\":[").unwrap();
        assert!(Shelf::open(dir.clone(), 1).view().is_empty());
        assert!(dir.join("clipboard.json.bad").exists() && copy.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_same_thing_twice_moves_up_and_stays_pinned() {
        let dir = temp();
        let shelf = Shelf::open(dir.clone(), 1);
        let first = shelf.add(text("one"));
        shelf.pin(&first.id, true);
        shelf.add(text("two"));
        shelf.add(text(" one "));
        let view = shelf.view();
        assert_eq!(view.len(), 2);
        assert!(view[0].id == first.id && view[0].pinned);
        shelf.remove(&first.id);
        assert_eq!(shelf.view().len(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_full_shelf_lets_go_of_the_oldest_unpinned_thing() {
        let dir = temp();
        let shelf = Shelf::open(dir.clone(), 1);
        let first = shelf.add(text("0"));
        shelf.pin(&first.id, true);
        (1..=MAX_ITEMS).for_each(|n| {
            shelf.add(text(&n.to_string()));
        });
        let view = shelf.view();
        assert_eq!(view.len(), MAX_ITEMS);
        assert_eq!(view[MAX_ITEMS - 1].text, "0");
        assert_eq!(view[MAX_ITEMS - 2].text, "2");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn links_and_texts() {
        assert_eq!(text(" https://a.b/c ").kind, Kind::Link);
        for s in ["see https://a.b", "https://a.b and more", "https://", "ftp://a"] {
            assert_eq!(text(s).kind, Kind::Text);
        }
        assert!(ShelfItem::from_text(" \r\n ").is_none());
        assert!(ShelfItem::from_text(&"a".repeat(MAX_TEXT_CHARS + 1)).is_none());
    }

    #[test]
    fn names_from_other_programs_stay_inside_the_folder() {
        assert_eq!(safe_name("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(safe_name("a/b/c?.png"), "c_.png");
        assert_eq!(safe_name(".."), "File");
        assert_eq!(safe_name("C:"), "C_");
        assert!(safe_name(&format!("{}.jpg", "x".repeat(300))).ends_with(".jpg"));
    }

    #[test]
    fn spots_a_drag_but_not_a_click() {
        let mut spot = DragSpotter::default();
        let mut run = |down, inside, drag, steps| {
            (0..steps).filter_map(|_| spot.step(down, inside, || drag)).collect::<Vec<_>>()
        };
        assert!(run(true, false, false, 50).is_empty()); // a window being moved
        assert!(run(false, false, false, 2).is_empty());
        assert!(run(true, false, true, 4).is_empty()); // too short to be sure
        assert_eq!(run(true, false, true, 20), [true]);
        assert_eq!(run(true, false, false, 20), [false]); // Escape
        assert!(run(false, false, false, 3).is_empty());
        assert_eq!(run(true, false, true, 20), [true]);
        assert_eq!(run(false, false, false, 3), [false]); // let go
        assert!(run(true, true, true, 50).is_empty()); // started on the island
    }

    #[test]
    fn a_bare_picture_gets_its_file_header() {
        let mut dib = vec![0u8; 40 + 4];
        dib[0] = 40;
        dib[14] = 32;
        let bmp = with_bmp_header(&dib).unwrap();
        assert_eq!(&bmp[..2], b"BM");
        assert_eq!(bmp[10], 54);
        assert!(with_bmp_header(&[1, 2, 3]).is_none());
    }

    #[test]
    fn a_bare_picture_becomes_a_small_file() {
        // 3 x 2, 24 bits, upside down, rows filled up to 12 bytes; bottom row red, top row blue.
        let mut dib = vec![0u8; 40];
        (dib[0], dib[4], dib[8], dib[14]) = (40, 3, 2, 24);
        dib.extend([0, 0, 255, 0, 0, 255, 0, 0, 255, 9, 9, 9]);
        dib.extend([255, 0, 0, 255, 0, 0, 255, 0, 0, 9, 9, 9]);
        let png = dib_to_png(&dib).unwrap();
        let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut pixels).unwrap();
        assert_eq!(pixels[..4], [0, 0, 255, 255]);
        assert_eq!(pixels[12..16], [255, 0, 0, 255]);
        assert!(dib_to_png(&dib[..60]).is_none()); // cut short
        dib[14] = 8;
        assert!(dib_to_png(&dib).is_none()); // with a palette
    }

    #[test]
    fn the_same_picture_copied_twice_is_one_thing() {
        let dir = temp();
        let shelf = Shelf::open(dir.clone(), 1);
        let picture = |content: &str| {
            let mut item = ShelfItem::new(Kind::Files);
            let folder = dir.join("clipboard").join(&item.id);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("Picture.png"), content).unwrap();
            item.title = "Picture.png".to_string();
            item.size = content.len() as u64;
            item.paths = vec![folder.join("Picture.png").to_string_lossy().to_string()];
            shelf.add(item)
        };
        let first = picture("aaa");
        shelf.pin(&first.id, true);
        picture("bbb");
        assert_eq!(picture("aaa").id, first.id);
        let view = shelf.view();
        assert_eq!(view.len(), 2);
        assert!(view[0].id == first.id && view[0].pinned && !view[0].missing);
        assert_eq!(fs::read_dir(dir.join("clipboard")).unwrap().count(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn long_texts_push_out_the_oldest_ones() {
        let dir = temp();
        let shelf = Shelf::open(dir.clone(), 1);
        let pinned = shelf.add(text("pinned"));
        shelf.pin(&pinned.id, true);
        for n in 0..20 {
            shelf.add(text(&format!("{n}{}", "x".repeat(MAX_TEXT_CHARS - 2))));
        }
        let view = shelf.view();
        assert!(view.len() < 20 && view.len() > 10);
        assert!(view[0].text.starts_with("19x") && view[view.len() - 1].id == pinned.id);
        fs::remove_dir_all(dir).unwrap();
    }

    /// In a window station of its own like the test below, with a second process doing the copying.
    #[test]
    #[ignore = "moves the whole test process there, so run it alone"]
    fn notices_copies_but_not_private_ones() {
        private_clipboard();
        let dir = temp();
        fs::create_dir_all(&dir).unwrap();
        let shelf = Shelf::open(dir.clone(), 1);
        let (sender, news) = std::sync::mpsc::channel();
        let watched = Arc::clone(&shelf);
        std::thread::spawn(move || on_copies(&watched, |item| sender.send(watched.add(item)).unwrap()));
        std::thread::sleep(Duration::from_millis(400));

        let mut files = ShelfItem::new(Kind::Files);
        files.paths = vec!["C:\\Windows\\explorer.exe".to_string()];
        let mut dib = vec![0u8; 40 + 16];
        (dib[0], dib[4], dib[8], dib[14]) = (40, 2, 2, 32);
        let words = |s: &str| clipboard_formats(&text(s)).unwrap();
        let named = |name| format_named(name) as u32;
        // Owner 0 makes them look like another program's.
        let copy = |formats: Vec<(u32, Vec<u8>)>| {
            assert!(to_clipboard(0, &formats));
            news.recv_timeout(Duration::from_millis(1200)).ok()
        };
        let with = |s: &str, format: u32, bytes: Vec<u8>| {
            let mut all = words(s);
            all.push((format, bytes));
            all
        };

        assert_eq!(copy(words("hello \u{4f60}")).unwrap().text, "hello \u{4f60}");
        assert_eq!(copy(words("https://a.b/c")).unwrap().kind, Kind::Link);
        let private = w!("ExcludeClipboardContentFromMonitorProcessing");
        assert!(copy(with("secret", named(private), vec![0])).is_none());
        assert!(copy(with("secret", named(w!("Clipboard Viewer Ignore")), vec![0])).is_none());
        let history = named(w!("CanIncludeInClipboardHistory"));
        assert!(copy(with("secret", history, vec![0; 4])).is_none());
        assert_eq!(copy(with("fine", history, vec![1, 0, 0, 0])).unwrap().text, "fine");
        assert_eq!(copy(clipboard_formats(&files).unwrap()).unwrap().paths, files.paths);
        let mut cut = clipboard_formats(&files).unwrap();
        cut[1].1 = DROPEFFECT_MOVE.0.to_le_bytes().to_vec();
        assert!(copy(cut).is_none());
        let picture = copy(vec![(CF_DIB.0 as u32, dib.clone())]).unwrap();
        assert!(picture.title == "Picture.png" && Path::new(&picture.paths[0]).exists());
        assert_eq!(copy(vec![(CF_DIB.0 as u32, dib)]).unwrap().id, picture.id);
        // Several in a row count as one, the last.
        assert!(to_clipboard(0, &words("half")));
        assert_eq!(copy(words("whole")).unwrap().text, "whole");
        assert!(news.recv_timeout(Duration::from_millis(500)).is_err());

        let all: Vec<String> = shelf.view().into_iter().map(|i| i.text + &i.title).collect();
        assert_eq!(all, ["whole", "Picture.png", "explorer.exe", "fine", "https://a.b/c", "hello \u{4f60}"]);
        fs::remove_dir_all(dir).unwrap();
    }

    /// Its own window station has its own clipboard; the real one stays as it is.
    fn private_clipboard() {
        #[link(name = "user32")]
        extern "system" {
            fn CreateWindowStationW(name: PCWSTR, flags: u32, access: u32, security: *const c_void) -> isize;
            fn SetProcessWindowStation(station: isize) -> BOOL;
            fn CreateDesktopW(name: PCWSTR, a: usize, b: usize, flags: u32, access: u32, c: usize) -> isize;
        }
        unsafe {
            let station = CreateWindowStationW(PCWSTR::null(), 0, 0x37F, std::ptr::null());
            assert!(station != 0 && SetProcessWindowStation(station).as_bool());
            // Threads started from here on find this one by its name.
            assert!(CreateDesktopW(w!("Default"), 0, 0, 0, 0x1FF, 0) != 0);
        }
    }

    #[test]
    fn windows_tells_when_the_session_began() {
        let time = signed_in_at();
        assert!(time > 0 && time == signed_in_at());
    }

    #[test]
    #[ignore = "moves the whole test process there, so run it alone"]
    fn copies_back_as_text_and_as_files() {
        use windows::Win32::System::DataExchange::GetClipboardData;
        private_clipboard();
        let dir = temp();
        fs::create_dir_all(&dir).unwrap();
        let long = "\u{fc}\u{4f60} two\r\nlines".repeat(500);
        let on_clipboard = |format: u16, read: &dyn Fn(HGLOBAL) -> Vec<String>| unsafe {
            OpenClipboard(None).unwrap();
            let got = read(HGLOBAL(GetClipboardData(format as u32).unwrap().0));
            CloseClipboard().unwrap();
            got
        };

        assert!(to_clipboard(0, &clipboard_formats(&text(&long)).unwrap()));
        let words = on_clipboard(CF_UNICODETEXT.0, &|memory| unsafe {
            let words = PCWSTR(GlobalLock(memory) as *const u16).to_string().unwrap();
            let _ = GlobalUnlock(memory);
            vec![words]
        });
        assert_eq!(words, [long]);

        let mut item = ShelfItem::new(Kind::Files);
        item.paths = ["a b.txt", "\u{4f60}.png", "gone.txt"]
            .map(|n| dir.join(n).to_string_lossy().to_string())
            .to_vec();
        assert!(clipboard_formats(&item).is_none());
        item.paths[..2].iter().for_each(|p| fs::write(p, "x").unwrap());
        assert!(to_clipboard(0, &clipboard_formats(&item).unwrap()));
        let files = on_clipboard(CF_HDROP.0, &|memory| unsafe {
            let drop = HDROP(memory.0);
            (0..DragQueryFileW(drop, u32::MAX, None))
                .map(|i| {
                    let mut name = [0u16; 512];
                    let len = DragQueryFileW(drop, i, Some(&mut name)) as usize;
                    String::from_utf16_lossy(&name[..len])
                })
                .collect()
        });
        assert_eq!(files, item.paths[..2]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn explorer_has_a_picture_for_every_file() {
        let (icon, picture) = thumbnail("C:\\Windows\\explorer.exe", THUMB_PX, false).unwrap();
        assert!(icon.starts_with("data:image/png") && !picture);
    }
}
