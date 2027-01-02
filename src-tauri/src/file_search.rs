//! The search screen: the name of every file and folder on this PC, kept in memory so that a search
//! takes milliseconds. Only names are listed; what is inside a file is read when it is previewed.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap};
use std::ffi::c_void;
use std::fs;
use std::hash::{Hash, Hasher};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use windows::core::HSTRING;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDriveTypeW, GetLogicalDrives, ReadDirectoryChangesW, FILE_ACTION_ADDED,
    FILE_ACTION_RENAMED_NEW_NAME, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_OFFLINE,
    FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThread, SetProcessWorkingSetSize, SetThreadPriority,
    THREAD_PRIORITY_BELOW_NORMAL,
};

use crate::paths::user_home_dir;
use crate::voice_match::{holds, squeeze};

/// Results the island gets; nobody reads further, they type one more letter.
const MAX_RESULTS: usize = 40;
const MAX_NEWEST: usize = 12;
/// Leaves the start of Windows alone. Opening the search does not wait for this.
const FIRST_LISTING_AFTER: Duration = Duration::from_secs(60);
/// Drives that are not watched, and folders nobody looks into, catch up this often.
const LIST_AGAIN_AFTER: Duration = Duration::from_secs(60 * 60);
/// After the last search, the list no longer has to be at hand.
const PUT_AWAY_AFTER: Duration = Duration::from_secs(60);
/// Room for new files. Without it, the first one would copy the whole list to a larger place.
const ROOM: usize = 1 << 16;
const DRIVE_FIXED: u32 = 3;

const DIR: u8 = 1;
/// Belongs to Windows, a program or a tool, so it comes after the user's own files.
const NOISE: u8 = 2;
const ROOT: u8 = 4;
/// Part of a coding project or an installed program.
const PROJECT: u8 = 8;
const DOCUMENT: u8 = 16;
const PHOTO: u8 = 32;
/// Videos, music, archives and notes. Files without one of these three are code, icons and the like.
const MEDIA: u8 = 64;
/// Smaller pictures are icons and buttons, not photos or scans.
const SMALLEST_PHOTO: u64 = 20 * 1024;

struct Entry {
    name: u32,
    parent: u32,
    /// Minutes since 1970.
    changed: u32,
    len: u16,
    flags: u8,
}

#[derive(Default)]
struct Index {
    /// All names behind each other.
    names: String,
    entries: Vec<Entry>,
    /// Folders by the hash of their path, to put a new file in its place. Not those that are noise.
    folders: HashMap<u64, u32>,
}

fn path_key(path: &Path) -> u64 {
    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().to_lowercase().hash(&mut hasher);
    hasher.finish()
}

impl Index {
    fn name(&self, entry: &Entry) -> &str {
        &self.names[entry.name as usize..entry.name as usize + entry.len as usize]
    }

    fn push(&mut self, name: &str, parent: u32, changed: u32, flags: u8) -> u32 {
        let at = self.entries.len() as u32;
        self.entries.push(Entry {
            name: self.names.len() as u32,
            parent,
            changed,
            len: name.len() as u16,
            flags,
        });
        self.names.push_str(name);
        at
    }

    fn path(&self, at: u32) -> PathBuf {
        let mut parts = Vec::new();
        let mut entry = &self.entries[at as usize];
        while entry.flags & ROOT == 0 {
            parts.push(self.name(entry));
            entry = &self.entries[entry.parent as usize];
        }
        let mut path = PathBuf::from(self.name(entry));
        path.extend(parts.iter().rev());
        path
    }

    /// The best matches first. All words have to be in the name, in any order.
    fn search(&self, query: &str, max: usize) -> Vec<u32> {
        let query = query.trim().to_lowercase();
        let words: Vec<&str> = query.split_whitespace().collect();
        if words.is_empty() {
            return Vec::new();
        }
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
        let size = (self.entries.len() / threads + 1).max(1);
        let mut found: Vec<(u64, u32)> = std::thread::scope(|scope| {
            let parts: Vec<_> = self
                .entries
                .chunks(size)
                .enumerate()
                .map(|(part, entries)| {
                    let (query, words) = (&query, &words);
                    scope.spawn(move || {
                        let mut lower = String::new();
                        let mut found = Vec::new();
                        for (i, entry) in entries.iter().enumerate() {
                            if entry.flags & ROOT != 0 {
                                continue;
                            }
                            lower.clear();
                            let name = self.name(entry);
                            if name.is_ascii() {
                                lower.push_str(name);
                                lower.make_ascii_lowercase();
                            } else {
                                lower.push_str(&name.to_lowercase());
                            }
                            if let Some(quality) = quality(&lower, query, words) {
                                let distance = quality + unlikely(entry.flags);
                                let age = u64::from(u32::MAX - entry.changed);
                                found.push((distance << 32 | age, (part * size + i) as u32));
                            }
                        }
                        if found.len() > max {
                            found.select_nth_unstable(max);
                            found.truncate(max);
                        }
                        found
                    })
                })
                .collect();
            parts.into_iter().flat_map(|p| p.join().unwrap_or_default()).collect()
        });
        found.sort_unstable();
        found.into_iter().take(max).map(|(_, at)| at).collect()
    }
}

/// With whole words. The search also finds "credits" for "red it".
fn is_called(name: &str, said: &str) -> bool {
    holds(&name.replace(|c: char| !c.is_alphanumeric(), " "), &squeeze(said))
}

/// How far the name is from what was typed: 0 is the name itself, then whole words, then beginnings of
/// words, and last something in the middle of a word, like the "id" in "video".
fn quality(name: &str, query: &str, words: &[&str]) -> Option<u64> {
    if !words.iter().all(|w| name.contains(w)) {
        return None;
    }
    if let Some(rest) = name.strip_prefix(query) {
        if rest.is_empty() || (rest.starts_with('.') && !rest[1..].contains('.')) {
            return Some(0);
        }
    }
    let goes_on = |a: Option<char>, b: Option<char>| match (a, b) {
        (Some(a), Some(b)) => {
            a.is_alphabetic() && b.is_alphabetic() || a.is_numeric() && b.is_numeric()
        }
        _ => false,
    };
    let distance = |w: &&str| {
        name.match_indices(*w)
            .map(|(at, _)| {
                let (before, after) = (&name[..at], &name[at + w.len()..]);
                if goes_on(before.chars().next_back(), w.chars().next()) {
                    5
                } else if goes_on(w.chars().next_back(), after.chars().next()) {
                    2
                } else {
                    1
                }
            })
            .min()
    };
    words.iter().filter_map(distance).max()
}

/// How unlikely someone looks for a file like this, on the same scale as `quality`. A document or photo of
/// the user is what they want, even if a file of some project fits the words better.
fn unlikely(flags: u8) -> u64 {
    let kind = if flags & (DOCUMENT | PHOTO) != 0 {
        0
    } else if flags & (DIR | MEDIA) != 0 {
        1
    } else {
        7
    };
    let place = if flags & NOISE != 0 {
        20
    } else if flags & PROJECT == 0 {
        0
    } else if flags & DOCUMENT != 0 {
        1
    } else {
        7
    };
    kind + place
}

fn kind(name: &str, size: u64) -> u8 {
    let ending = name.rsplit_once('.').map_or("", |(_, ending)| ending).to_ascii_lowercase();
    match ending.as_str() {
        "pdf" | "doc" | "docx" | "docm" | "dotx" | "odt" | "rtf" | "xls" | "xlsx" | "xlsm" | "ods" | "ppt"
        | "pptx" | "pptm" | "ppsx" | "odp" | "epub" => DOCUMENT,
        "jpg" | "jpeg" | "jfif" | "png" | "webp" | "heic" | "heif" | "tif" | "tiff" | "bmp" | "dng" | "cr2"
        | "nef" | "arw"
            if size >= SMALLEST_PHOTO =>
        {
            PHOTO
        }
        "mp4" | "mkv" | "mov" | "avi" | "webm" | "wmv" | "m4v" | "mp3" | "m4a" | "wav" | "flac" | "ogg"
        | "aac" | "zip" | "rar" | "7z" | "txt" | "csv" | "eml" | "msg" => MEDIA,
        _ => 0,
    }
}

/// Whether a folder with this in it is a coding project, a website or a program.
fn marks_project(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        ".git" | "package.json" | "node_modules" | "tsconfig.json" | "cargo.toml" | "pyproject.toml" | "setup.py"
            | "manage.py" | ".venv" | "go.mod" | "pom.xml" | "build.gradle" | "build.gradle.kts" | "pubspec.yaml"
            | "composer.json" | "cmakelists.txt" | "makefile" | "androidmanifest.xml" | "manifest.json"
            | "index.html"
    ) || [".dll", ".sln", ".csproj", ".vcxproj", ".uproject"].iter().any(|end| lower.ends_with(end))
}

/// Folders where everything lands. A stray program file in Downloads does not make it a project.
fn is_everyday(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    path.parent().is_none()
        || path == user_home_dir()
        || name.starts_with("onedrive")
        || matches!(name.as_str(), "desktop" | "documents" | "downloads" | "pictures" | "music" | "videos")
}

/// Things made by Windows, programs and tools. What is inside them counts as noise too.
fn is_noise(name: &str, at_root: bool, attributes: u32) -> bool {
    let lower = name.to_ascii_lowercase();
    attributes & FILE_ATTRIBUTE_HIDDEN.0 != 0
        || lower.starts_with(['.', '$', '~'])
        || matches!(lower.as_str(), "node_modules" | "__pycache__" | "appdata" | "desktop.ini" | "thumbs.db")
        || at_root
            && matches!(
                lower.as_str(),
                "windows" | "windows.old" | "program files" | "program files (x86)" | "programdata" | "perflogs"
                    | "recovery" | "inetpub" | "amd" | "intel" | "nvidia"
            )
}

/// Second names for files that are listed elsewhere, or closed to everyone.
fn is_skipped(name: &str) -> bool {
    ["winsxs", "$recycle.bin", "system volume information"]
        .iter()
        .any(|skip| name.eq_ignore_ascii_case(skip))
}

fn changed_at(meta: &fs::Metadata) -> u32 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| (d.as_secs() / 60) as u32)
}

/// A folder, its place in the index, and the flags that everything in it gets.
type Folder = (PathBuf, u32, u8);

/// Folders still to be read: the user's own, and the rest that waits for those.
#[derive(Default)]
struct Todo {
    own: Vec<Folder>,
    rest: Vec<Folder>,
    busy: usize,
}

/// Reads all folders in `todo` and everything below them. The index can be searched meanwhile.
fn walk(index: &RwLock<Index>, todo: Todo) {
    let todo = Mutex::new(todo);
    let more = Condvar::new();
    let next = || {
        let mut todo = todo.lock().unwrap();
        loop {
            if let Some(folder) = todo.own.pop().or_else(|| todo.rest.pop()) {
                todo.busy += 1;
                return Some(folder);
            }
            if todo.busy == 0 {
                more.notify_all();
                return None;
            }
            todo = more.wait(todo).unwrap();
        }
    };
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                unsafe {
                    let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
                }
                while let Some((path, at, mut inherited)) = next() {
                    let at_root = path.parent().is_none();
                    let (mut read, mut project) = (Vec::new(), false);
                    for item in fs::read_dir(&path).into_iter().flatten().flatten() {
                        let name = item.file_name().to_string_lossy().into_owned();
                        // Comes with the folder listing, so this does not touch the file.
                        let Ok(meta) = item.metadata() else { continue };
                        if is_skipped(&name) {
                            continue;
                        }
                        project |= marks_project(&name);
                        let noise = is_noise(&name, at_root, meta.file_attributes());
                        // Links to other folders would list those twice.
                        let dir = meta.is_dir() && !meta.file_type().is_symlink();
                        let kind = if meta.is_dir() { DIR } else { kind(&name, meta.len()) };
                        let flags = kind | if noise { NOISE } else { 0 };
                        read.push((name, changed_at(&meta), flags, dir));
                    }
                    if project && !is_everyday(&path) {
                        inherited |= PROJECT;
                    }
                    let (mut own, mut rest) = (Vec::new(), Vec::new());
                    if let Ok(mut index) = index.write() {
                        for (name, changed, flags, dir) in &read {
                            let flags = flags | inherited;
                            let child = index.push(name, at, *changed, flags);
                            if *dir {
                                let path = path.join(name);
                                if flags & NOISE == 0 {
                                    index.folders.insert(path_key(&path), child);
                                }
                                let inherited = flags & (NOISE | PROJECT);
                                let list = if inherited != 0 { &mut rest } else { &mut own };
                                list.push((path, child, inherited));
                            }
                        }
                    }
                    let mut todo = todo.lock().unwrap();
                    todo.own.append(&mut own);
                    todo.rest.append(&mut rest);
                    todo.busy -= 1;
                    more.notify_all();
                }
            });
        }
    });
}

fn list_drives(index: &RwLock<Index>, drives: &[PathBuf]) {
    let mut todo = Todo::default();
    if let Ok(mut index) = index.write() {
        for drive in drives {
            let at = index.push(&drive.to_string_lossy(), 0, 0, DIR | ROOT);
            index.folders.insert(path_key(drive), at);
            todo.own.push((drive.clone(), at, 0));
        }
    }
    walk(index, todo);
    if let Ok(mut index) = index.write() {
        let (names, entries) = (index.names.len(), index.entries.len());
        index.names.shrink_to(names + 16 * ROOM);
        index.entries.shrink_to(entries + ROOM);
    }
}

/// A file or folder that has just appeared.
fn add(index: &RwLock<Index>, path: &Path) {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return };
    let name = name.to_string_lossy();
    let known = |path: &Path| {
        let index = index.read().ok()?;
        let at = *index.folders.get(&path_key(path))?;
        Some((at, index.entries[at as usize].flags))
    };
    // shortcut: new things in Windows' and programs' own folders wait for the next full listing.
    let Some((at, flags)) = known(parent) else { return };
    let Ok(meta) = fs::symlink_metadata(path) else { return };
    if is_skipped(&name) || is_noise(&name, parent.parent().is_none(), meta.file_attributes()) {
        return;
    }
    let dir = meta.is_dir() && !meta.file_type().is_symlink();
    let mut inherited = flags & PROJECT;
    if inherited == 0 && !is_everyday(parent) {
        // The folder of a project is not marked itself, only what is in it.
        let project = fs::read_dir(parent)
            .is_ok_and(|mut all| all.any(|e| e.is_ok_and(|e| marks_project(&e.file_name().to_string_lossy()))));
        inherited = if project { PROJECT } else { 0 };
    }
    let child = {
        let Ok(mut index) = index.write() else { return };
        let kind = if dir { DIR } else { kind(&name, meta.len()) };
        let child = index.push(&name, at, changed_at(&meta), kind | inherited);
        if dir {
            index.folders.insert(path_key(path), child);
        }
        child
    };
    if dir {
        // A folder that was moved or renamed brings its content along without a word.
        walk(index, Todo { own: vec![(path.to_path_buf(), child, inherited)], ..Default::default() });
    }
}

/// Lets Windows use the memory that nobody touches, which is nearly all of the list. What is needed again
/// comes back by itself, page by page.
fn put_away() {
    let _ = unsafe { SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX) };
}

fn fixed_drives() -> Vec<PathBuf> {
    let mask = unsafe { GetLogicalDrives() };
    ('A'..='Z')
        .enumerate()
        .filter(|(i, _)| mask & (1 << i) != 0)
        .map(|(_, letter)| format!("{letter}:\\"))
        .filter(|root| unsafe { GetDriveTypeW(&HSTRING::from(root.as_str())) } == DRIVE_FIXED)
        .map(PathBuf::from)
        .collect()
}

enum News {
    Appeared(PathBuf),
    /// Too much happened at once for Windows to say what.
    Missed,
    SearchOpened,
}

/// Reports new names below `root` until that is not possible any more.
fn watch(root: &Path, news: &Sender<News>) {
    unsafe {
        let Ok(folder) = CreateFileW(
            &HSTRING::from(root),
            FILE_LIST_DIRECTORY.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        ) else {
            return;
        };
        // u32, because the records in it start at multiples of four.
        let mut buffer = vec![0u32; 64 * 1024];
        loop {
            let mut size = 0u32;
            let read = ReadDirectoryChangesW(
                folder,
                buffer.as_mut_ptr() as *mut c_void,
                (buffer.len() * 4) as u32,
                true,
                FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME,
                Some(&mut size),
                None,
                None,
            );
            if read.is_err() {
                break;
            }
            let bytes = std::slice::from_raw_parts(buffer.as_ptr() as *const u8, size as usize);
            let sent = if size == 0 {
                news.send(News::Missed).is_ok()
            } else {
                appeared(bytes).into_iter().all(|name| news.send(News::Appeared(root.join(name))).is_ok())
            };
            if !sent {
                break;
            }
        }
        let _ = CloseHandle(folder);
    }
}

/// The new names in what Windows reports: next record, action, length, name.
fn appeared(bytes: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    let mut at = 0;
    loop {
        let number = |i: usize| {
            bytes.get(at + i..at + i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        };
        let (Some(next), Some(action), Some(len)) = (number(0), number(4), number(8)) else { break };
        let Some(name) = bytes.get(at + 12..at + 12 + len as usize) else { break };
        if action == FILE_ACTION_ADDED.0 || action == FILE_ACTION_RENAMED_NEW_NAME.0 {
            let units: Vec<u16> =
                name.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            names.push(String::from_utf16_lossy(&units));
        }
        if next == 0 {
            break;
        }
        at += next as usize;
    }
    names
}

pub struct FileSearch {
    /// Replaced as a whole when everything is listed again.
    index: RwLock<Arc<RwLock<Index>>>,
    listing: AtomicBool,
    /// The last search or listing, until the list is put away.
    used: Mutex<Option<Instant>>,
    news: Mutex<Sender<News>>,
}

impl FileSearch {
    pub fn start() -> Arc<Self> {
        let (news, inbox) = channel();
        let search = Arc::new(Self {
            index: RwLock::default(),
            // True until the first listing is over, so that the island keeps asking.
            listing: AtomicBool::new(true),
            used: Mutex::default(),
            news: Mutex::new(news.clone()),
        });
        let keeper = Arc::clone(&search);
        std::thread::spawn(move || keeper.keep(&inbox, &news));
        search
    }

    fn keep(&self, inbox: &Receiver<News>, news: &Sender<News>) {
        let _ = inbox.recv_timeout(FIRST_LISTING_AFTER);
        // Before the listing, so nothing falls between the two; it all waits in the inbox meanwhile.
        // shortcut: only the drives of Windows and the user are watched, because a watched USB disk
        // cannot be ejected. Others catch up with LIST_AGAIN_AFTER; tell them apart if that is too slow.
        let system = std::env::var_os("SystemDrive").map(|d| PathBuf::from(d).join("\\"));
        let home = user_home_dir().ancestors().last().map(Path::to_path_buf);
        for drive in system.into_iter().chain(home).collect::<BTreeSet<_>>() {
            let news = news.clone();
            std::thread::spawn(move || watch(&drive, &news));
        }
        self.list();
        let mut listed = Instant::now();
        let mut missed = false;
        loop {
            match inbox.recv_timeout(PUT_AWAY_AFTER) {
                Ok(News::Appeared(path)) => {
                    let index = self.index.read().map(|i| Arc::clone(&i));
                    if let Ok(index) = index {
                        add(&index, &path);
                    }
                }
                Ok(News::Missed) => missed = true,
                Ok(News::SearchOpened) if missed || listed.elapsed() > LIST_AGAIN_AFTER => {
                    self.list();
                    listed = Instant::now();
                    missed = false;
                }
                Ok(News::SearchOpened) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if let Ok(mut used) = self.used.lock() {
                if used.take_if(|at| at.elapsed() >= PUT_AWAY_AFTER).is_some() {
                    put_away();
                }
            }
        }
    }

    fn list(&self) {
        let fresh = Arc::new(RwLock::new(Index::default()));
        let first = self.index.read().is_ok_and(|i| i.read().is_ok_and(|i| i.entries.is_empty()));
        let publish = || {
            if let Ok(mut index) = self.index.write() {
                *index = Arc::clone(&fresh);
            }
        };
        // The first one can be searched while it grows; later ones replace the old one when they are done.
        if first {
            publish();
        }
        list_drives(&fresh, &fixed_drives());
        if !first {
            publish();
        }
        self.listing.store(false, Ordering::SeqCst);
        self.touch();
    }

    fn touch(&self) {
        if let Ok(mut used) = self.used.lock() {
            *used = Some(Instant::now());
        }
    }

    /// Whether a file has these words in its name. Also true while the files are still being listed.
    pub fn may_have(&self, said: &str) -> bool {
        self.listing.load(Ordering::SeqCst) || self.find(said).iter().any(|file| is_called(&file.name, said))
    }

    pub fn paths(&self, said: &str) -> Vec<String> {
        self.find(said).into_iter().map(|file| file.path).collect()
    }

    fn find(&self, query: &str) -> Vec<FoundFile> {
        self.touch();
        let Ok(index) = self.index.read().map(|i| Arc::clone(&i)) else { return Vec::new() };
        // More than needed: some are deleted by now, and a file saved again is in the list twice.
        let paths: Vec<PathBuf> = match index.read() {
            Ok(index) => {
                index.search(query, MAX_RESULTS * 5).into_iter().map(|at| index.path(at)).collect()
            }
            Err(_) => return Vec::new(),
        };
        let mut seen = BTreeSet::new();
        paths
            .into_iter()
            .filter(|p| seen.insert(p.clone()))
            .filter_map(|p| FoundFile::at(&p))
            .take(MAX_RESULTS)
            .collect()
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundFile {
    path: String,
    name: String,
    /// Where it is, without the part that is the same for all of the user's folders.
    folder: String,
    dir: bool,
    size: u64,
    changed_at: i64,
    /// Kept in the cloud only; reading it would download it.
    cloud: bool,
}

/// Whether reading the file would download it first.
pub fn is_in_cloud(meta: &fs::Metadata) -> bool {
    let away = FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN;
    meta.file_attributes() & away.0 != 0
}

impl FoundFile {
    /// None if it is not there any more.
    fn at(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        let parent = path.parent()?;
        let folder = parent.strip_prefix(user_home_dir()).unwrap_or(parent);
        Some(Self {
            path: path.to_string_lossy().into_owned(),
            name: path.file_name()?.to_string_lossy().into_owned(),
            folder: folder.to_string_lossy().into_owned(),
            dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            changed_at: i64::from(changed_at(&meta)) * 60_000,
            cloud: is_in_cloud(&meta),
        })
    }
}

/// The newest files in the folders people keep things in. Windows has a list of recently used files, but
/// it is empty for everyone who switched it off.
fn newest_files(folders: &[PathBuf]) -> Vec<FoundFile> {
    let mut files: Vec<_> = folders
        .iter()
        .filter_map(|folder| fs::read_dir(folder).ok())
        .flatten()
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let shown = !meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN.0 == 0;
            shown.then(|| Some((meta.modified().ok()?, e.path())))?
        })
        .collect();
    files.sort_unstable_by(|a, b| b.cmp(a));
    files.iter().filter_map(|(_, path)| FoundFile::at(path)).take(MAX_NEWEST).collect()
}

#[derive(Serialize)]
pub struct Results {
    files: Vec<FoundFile>,
    /// The list is still growing, so asking again can find more.
    listing: bool,
}

/// Without a query: the newest files.
#[tauri::command]
pub async fn search_files(
    app: AppHandle,
    search: State<'_, Arc<FileSearch>>,
    query: String,
) -> Result<Results, String> {
    let search = Arc::clone(&search);
    tauri::async_runtime::spawn_blocking(move || {
        let listing = search.listing.load(Ordering::SeqCst);
        if query.trim().is_empty() {
            if let Ok(news) = search.news.lock() {
                let _ = news.send(News::SearchOpened);
            }
            let known = app.path();
            let pictures = known.picture_dir();
            let screenshots = pictures.as_ref().map(|p| p.join("Screenshots")).ok();
            let mut folders: Vec<PathBuf> =
                [known.desktop_dir(), known.download_dir(), known.document_dir(), pictures, known.video_dir()]
                    .into_iter()
                    .flatten()
                    .collect();
            folders.extend(screenshots);
            return Results { files: newest_files(&folders), listing: false };
        }
        Results { files: search.find(&query), listing }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn open_found_file(path: String) -> bool {
    Path::new(&path).exists() && crate::window_focus::shell_open(&path)
}

#[tauri::command(async)]
pub fn show_found_file(path: String) -> bool {
    tauri_plugin_opener::reveal_item_in_dir(path).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(names: &[(&str, u32, u8)]) -> Index {
        let mut index = Index::default();
        index.push("C:\\", 0, 0, DIR | ROOT);
        for (name, changed, flags) in names {
            index.push(name, 0, *changed, *flags);
        }
        index
    }

    fn names(index: &Index, query: &str) -> Vec<String> {
        index
            .search(query, 10)
            .into_iter()
            .map(|at| index.path(at).to_string_lossy()[3..].to_string())
            .collect()
    }

    #[test]
    fn the_best_match_comes_first() {
        let index = index(&[
            ("strip.png", 90, 0),
            ("trip.log", 99, NOISE),
            ("My trip.jpg", 50, 0),
            ("Trip plan.docx", 10, 0),
            ("Trip budget.xlsx", 20, 0),
            ("TRIP.pdf", 1, 0),
        ]);
        assert_eq!(
            names(&index, " trip"),
            ["TRIP.pdf", "My trip.jpg", "Trip budget.xlsx", "Trip plan.docx", "strip.png", "trip.log"]
        );
    }

    #[test]
    fn documents_and_photos_come_before_project_files() {
        let index = index(&[
            ("id.svg", 99, PROJECT),
            ("id.png", 99, PROJECT | PHOTO),
            ("idle.tsx", 99, 0),
            ("video.pdf", 99, DOCUMENT),
            ("id.dll", 99, NOISE),
            ("id proof.pdf", 20, DOCUMENT | PROJECT),
            ("identity.docx", 30, DOCUMENT),
            ("my_id1.jpg", 10, PHOTO),
            ("ID cards", 40, DIR),
        ]);
        assert_eq!(
            names(&index, "id"),
            [
                "my_id1.jpg", "ID cards", "identity.docx", "id proof.pdf", "video.pdf", "id.png", "idle.tsx",
                "id.svg", "id.dll"
            ]
        );
    }

    #[test]
    fn knows_a_project_by_what_is_in_it() {
        let dir = std::env::temp_dir().join(format!("windai-project-test-{}", uuid::Uuid::new_v4()));
        for (name, size) in [
            ("App\\package.json", 1),
            ("App\\art\\ticket.png", 50_000),
            ("Trips\\ticket.png", 50_000),
            ("Trips\\small ticket.png", 500),
            ("Downloads\\stray.dll", 1),
            ("Downloads\\ticket.pdf", 1),
        ] {
            let path = dir.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, vec![0; size]).unwrap();
        }
        let index = RwLock::new(Index::default());
        list_drives(&index, &[dir.clone()]);
        fs::write(dir.join("App\\ticket late.pdf"), "x").unwrap();
        add(&index, &dir.join("App\\ticket late.pdf"));
        let index = index.into_inner().unwrap();
        let flags = |end: &str| {
            let at = (0..index.entries.len() as u32).find(|&at| index.path(at).ends_with(end)).unwrap();
            index.entries[at as usize].flags
        };
        assert_eq!(flags("App"), DIR);
        assert_eq!(flags("art\\ticket.png"), PHOTO | PROJECT);
        assert_eq!(flags("App\\ticket late.pdf"), DOCUMENT | PROJECT);
        assert_eq!(flags("Trips\\ticket.png"), PHOTO);
        assert_eq!(flags("small ticket.png"), 0);
        assert_eq!(flags("Downloads\\ticket.pdf"), DOCUMENT);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn words_match_in_any_order_and_in_any_alphabet() {
        let index = index(&[("Goa trip 2026.jpg", 1, 0), ("Übung Größe.txt", 1, 0), ("ДОГОВОР.pdf", 1, 0)]);
        assert_eq!(names(&index, "2026 goa"), ["Goa trip 2026.jpg"]);
        assert_eq!(names(&index, "übung"), ["Übung Größe.txt"]);
        assert_eq!(names(&index, "договор"), ["ДОГОВОР.pdf"]);
        assert!(names(&index, "goa 2025").is_empty());
        assert!(names(&index, "  ").is_empty());
        assert!(names(&index, "c:").is_empty());
    }

    #[test]
    fn lists_a_folder_and_what_appears_in_it() {
        let dir = std::env::temp_dir().join(format!("windai-search-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("One\\node_modules")).unwrap();
        fs::write(dir.join("One\\first note.txt"), "x").unwrap();
        fs::write(dir.join("One\\node_modules\\note.js"), "x").unwrap();
        let index = RwLock::new(Index::default());
        list_drives(&index, &[dir.clone()]);
        let found = |query: &str| {
            let index = index.read().unwrap();
            index.search(query, 10).into_iter().map(|at| index.path(at)).collect::<Vec<_>>()
        };
        assert_eq!(found("note"), [dir.join("One\\first note.txt"), dir.join("One\\node_modules\\note.js")]);

        // Windows reports only the folder itself when one is moved here.
        fs::create_dir_all(dir.join("Two\\Deep")).unwrap();
        fs::write(dir.join("Two\\Deep\\second note.txt"), "x").unwrap();
        add(&index, &dir.join("Two"));
        assert!(found("second").contains(&dir.join("Two\\Deep\\second note.txt")));
        fs::write(dir.join("Two\\Deep\\third.txt"), "x").unwrap();
        add(&index, &dir.join("Two\\Deep\\third.txt"));
        assert_eq!(found("third"), [dir.join("Two\\Deep\\third.txt")]);

        // New things among the noise wait for the next full listing.
        fs::write(dir.join("One\\node_modules\\fourth.js"), "x").unwrap();
        add(&index, &dir.join("One\\node_modules\\fourth.js"));
        assert!(found("fourth").is_empty());
        assert_eq!(found("node_modules"), [dir.join("One\\node_modules")]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hears_of_new_files() {
        let dir = std::env::temp_dir().join(format!("windai-watch-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let (news, inbox) = channel();
        let root = dir.clone();
        std::thread::spawn(move || watch(&root, &news));
        std::thread::sleep(Duration::from_millis(300));
        fs::write(dir.join("a.tmp"), "x").unwrap();
        fs::rename(dir.join("a.tmp"), dir.join("Ärger.txt")).unwrap();
        let mut heard = Vec::new();
        while let Ok(News::Appeared(path)) = inbox.recv_timeout(Duration::from_millis(500)) {
            heard.push(path);
        }
        assert_eq!(heard, [dir.join("a.tmp"), dir.join("Ärger.txt")]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn only_whole_words_make_a_name() {
        assert!(is_called("Tax_Return-2026.pdf", "tax return"));
        assert!(is_called("My budget.xlsx", "budget"));
        assert!(!is_called("credits.txt", "red it"));
        assert!(!is_called("notepad.exe", "note"));
    }

    /// Prints only numbers. `cargo test --release whole_pc -- --ignored --nocapture`
    #[test]
    #[ignore = "reads the names on all drives"]
    fn whole_pc() {
        let index = RwLock::new(Index::default());
        let start = Instant::now();
        list_drives(&index, &fixed_drives());
        let index = index.read().unwrap();
        println!(
            "{} names in {:?}, {} MB",
            index.entries.len(),
            start.elapsed(),
            (index.names.capacity()
                + index.entries.capacity() * std::mem::size_of::<Entry>()
                + index.folders.capacity() * 17)
                / 1_000_000
        );
        for query in ["r", "re", "report", "invoice 2026", "zzqx"] {
            let start = Instant::now();
            let found = index.search(query, MAX_RESULTS * 5).len();
            println!("{query}: {found} shown, {:?}", start.elapsed());
        }
        std::thread::sleep(Duration::from_secs(2)); // Task Manager shows the memory before and after
        put_away();
        std::thread::sleep(Duration::from_secs(2));
        let start = Instant::now();
        index.search("report", MAX_RESULTS * 5);
        println!("first search after putting the list away: {:?}", start.elapsed());
    }
}
