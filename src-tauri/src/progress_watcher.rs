use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

use crate::icon_resolver::IconResolver;
use crate::paths::now_ms;
use crate::types::{NativeProgressItem, NativeProgressState};

#[cfg(windows)]
use crate::window_focus::{get_window_text, query_process_image_path};
#[cfg(windows)]
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
#[cfg(windows)]
use windows::Win32::System::Variant::VARIANT;
#[cfg(windows)]
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationRangeValuePattern, TreeScope_Descendants,
    UIA_ControlTypePropertyId, UIA_ProgressBarControlTypeId, UIA_RangeValuePatternId,
    UIA_TextControlTypeId,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible,
    SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_USER,
};
#[cfg(windows)]
use windows_core::BOOL;

const POLL_INTERVAL_MS: u64 = 1000;
const COMPLETE_RETENTION_MS: i64 = 10 * 60 * 1000;
const MAX_COMPLETED_ITEMS: usize = 5;
const PBM_GETRANGE: u32 = WM_USER + 7;
const PBM_GETPOS: u32 = WM_USER + 8;

const KNOWN_PROGRESS_EXES: &[&str] = &[
    "7zg.exe",
    "7zfm.exe",
    "winrar.exe",
    "nanazip.exe",
    "nanazipg.exe",
    "nanazipc.exe",
    "peazip.exe",
    "teracopy.exe",
    "msiexec.exe",
];

type OnProgressCb = Arc<dyn Fn(Vec<NativeProgressItem>, Vec<NativeProgressItem>) + Send + Sync>;

struct TrackedActive {
    item: NativeProgressItem,
    exe_path: Option<PathBuf>,
    max_percent: f64,
    last_percent: f64,
    advanced: bool,
    started_at: i64,
}

struct ProgressInner {
    active: HashMap<i64, TrackedActive>,
    completed: Vec<(NativeProgressItem, Option<PathBuf>)>,
    dismissed: HashSet<String>,
    last_emitted: Vec<NativeProgressItem>,
}

pub struct ProgressWatcher {
    icon_resolver: Arc<IconResolver>,
    is_quitting: Arc<AtomicBool>,
    on_update: OnProgressCb,
    stop_tx: Mutex<Option<mpsc::Sender<()>>>,
    inner: Mutex<ProgressInner>,
}

impl ProgressWatcher {
    pub fn new(
        icon_resolver: Arc<IconResolver>,
        is_quitting: Arc<AtomicBool>,
        on_update: OnProgressCb,
    ) -> Arc<Self> {
        Arc::new(Self {
            icon_resolver,
            is_quitting,
            on_update,
            stop_tx: Mutex::new(None),
            inner: Mutex::new(ProgressInner {
                active: HashMap::new(),
                completed: Vec::new(),
                dismissed: HashSet::new(),
                last_emitted: Vec::new(),
            }),
        })
    }

    pub fn start(self: &Arc<Self>) {
        #[cfg(windows)]
        {
            let (tx, rx) = mpsc::channel::<()>();
            if let Ok(mut g) = self.stop_tx.lock() {
                *g = Some(tx);
            }
            let watcher = Arc::clone(self);
            thread::Builder::new()
                .name("windai-native-progress-watcher".to_string())
                .spawn(move || {
                    watcher.run_loop(rx);
                })
                .ok();
        }
    }

    pub fn stop(&self) {
        if let Ok(g) = self.stop_tx.lock() {
            if let Some(ref tx) = *g {
                let _ = tx.send(());
            }
        }
    }

    pub fn get_items(&self) -> Vec<NativeProgressItem> {
        let Ok(g) = self.inner.lock() else {
            return Vec::new();
        };
        build_enriched_list(&g, &self.icon_resolver)
    }

    pub fn dismiss(&self, id: &str) -> Vec<NativeProgressItem> {
        let items = {
            let Ok(mut g) = self.inner.lock() else {
                return Vec::new();
            };
            g.dismissed.insert(id.to_string());
            g.completed.retain(|(item, _)| item.id != id);
            let out = build_enriched_list(&g, &self.icon_resolver);
            g.last_emitted = out.clone();
            out
        };
        (self.on_update)(items.clone(), Vec::new());
        items
    }

    #[cfg(windows)]
    fn run_loop(&self, stop_rx: mpsc::Receiver<()>) {
        let com_ok = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok() };
        let mut uia: Option<IUIAutomation> = None;

        while !self.is_quitting.load(Ordering::Relaxed) {
            if stop_rx
                .recv_timeout(Duration::from_millis(POLL_INTERVAL_MS))
                .is_ok()
            {
                break;
            }
            if self.is_quitting.load(Ordering::Relaxed) {
                break;
            }

            let raw_scans = scan_progress_windows(&mut uia);
            let now = now_ms();

            let (emit_opt, newly_completed) = {
                let Ok(mut g) = self.inner.lock() else {
                    continue;
                };
                let mut seen_hwnds = HashSet::new();
                let mut newly_done: Vec<NativeProgressItem> = Vec::new();

                for scan in raw_scans {
                    seen_hwnds.insert(scan.hwnd);
                    if let Some(ref exe) = scan.exe_path {
                        if self.icon_resolver.get_cached_exe_icon(exe).is_none() {
                            self.icon_resolver.request_exe_icon(exe.clone());
                        }
                    } else if self.icon_resolver.get_cached_app_icon(&scan.app_name).is_none() {
                        self.icon_resolver.request_app_icon(&scan.app_name);
                    }

                    let icon = resolve_progress_icon(
                        &self.icon_resolver,
                        &scan.app_name,
                        scan.exe_path.as_deref(),
                    );
                    let id = format!("native:{}", scan.hwnd);
                    if let Some(entry) = g.active.get_mut(&scan.hwnd) {
                        if scan.percent >= 0.0 && scan.percent > entry.last_percent + 0.5 {
                            entry.advanced = true;
                        }
                        if scan.percent > entry.max_percent {
                            entry.max_percent = scan.percent;
                        }
                        entry.last_percent = scan.percent;
                        entry.item.title = scan.title;
                        entry.item.subtitle = scan.subtitle;
                        entry.item.percent = scan.percent;
                        entry.item.state = scan.state;
                        if icon.is_some() {
                            entry.item.app_icon_data_url = icon;
                        }
                        if entry.exe_path.is_none() {
                            entry.exe_path = scan.exe_path;
                        }
                    } else {
                        g.dismissed.remove(&id);
                        g.active.insert(
                            scan.hwnd,
                            TrackedActive {
                                item: NativeProgressItem {
                                    id,
                                    hwnd: scan.hwnd,
                                    app_name: scan.app_name,
                                    app_icon_data_url: icon,
                                    title: scan.title,
                                    subtitle: scan.subtitle,
                                    percent: scan.percent,
                                    state: scan.state,
                                    started_at: now,
                                    finished_at: None,
                                },
                                exe_path: scan.exe_path,
                                max_percent: scan.percent.max(0.0),
                                last_percent: scan.percent,
                                advanced: false,
                                started_at: now,
                            },
                        );
                    }
                }

                // Transition departed tracked HWNDs into completed when appropriate.
                let departed: Vec<i64> = g
                    .active
                    .keys()
                    .copied()
                    .filter(|h| !seen_hwnds.contains(h))
                    .collect();

                for hwnd in departed {
                    if let Some(mut finished) = g.active.remove(&hwnd) {
                        let elapsed = now - finished.started_at;
                        let is_real_completion =
                            finished.max_percent >= 85.0 || (elapsed >= 2500 && finished.advanced);
                        if is_real_completion {
                            finished.item.state = NativeProgressState::Complete;
                            finished.item.percent = 100.0;
                            finished.item.finished_at = Some(now);
                            if finished.item.app_icon_data_url.is_none() {
                                finished.item.app_icon_data_url = resolve_progress_icon(
                                    &self.icon_resolver,
                                    &finished.item.app_name,
                                    finished.exe_path.as_deref(),
                                );
                            }
                            newly_done.push(finished.item.clone());
                            g.completed.insert(0, (finished.item, finished.exe_path));
                        }
                    }
                }

                g.completed.retain(|(item, _)| {
                    now - item.finished_at.unwrap_or(now) <= COMPLETE_RETENTION_MS
                });
                g.completed.truncate(MAX_COMPLETED_ITEMS);

                let current = build_enriched_list(&g, &self.icon_resolver);
                if current != g.last_emitted {
                    g.last_emitted = current.clone();
                    (Some(current), newly_done)
                } else {
                    (None, newly_done)
                }
            };

            if let Some(items) = emit_opt {
                (self.on_update)(items, newly_completed);
            }
        }

        drop(uia);
        if com_ok {
            unsafe { CoUninitialize() };
        }
    }
}

fn resolve_progress_icon(
    resolver: &Arc<IconResolver>,
    app_name: &str,
    exe_path: Option<&Path>,
) -> Option<String> {
    if let Some(exe) = exe_path {
        if let Some(icon) = resolver.get_cached_exe_icon(exe) {
            return Some(icon);
        }
    }
    resolver.get_cached_app_icon(app_name)
}

fn build_enriched_list(
    g: &ProgressInner,
    resolver: &Arc<IconResolver>,
) -> Vec<NativeProgressItem> {
    let mut active_items: Vec<NativeProgressItem> = g
        .active
        .values()
        .filter(|t| !g.dismissed.contains(&t.item.id))
        .map(|t| {
            let mut item = t.item.clone();
            if item.app_icon_data_url.is_none() {
                item.app_icon_data_url =
                    resolve_progress_icon(resolver, &item.app_name, t.exe_path.as_deref());
            }
            item
        })
        .collect();
    active_items.sort_by_key(|i| i.started_at);

    let mut done_items: Vec<NativeProgressItem> = g
        .completed
        .iter()
        .filter(|(item, _)| !g.dismissed.contains(&item.id))
        .map(|(item, exe)| {
            let mut cloned = item.clone();
            if cloned.app_icon_data_url.is_none() {
                cloned.app_icon_data_url =
                    resolve_progress_icon(resolver, &cloned.app_name, exe.as_deref());
            }
            cloned
        })
        .collect();

    active_items.append(&mut done_items);
    active_items
}

#[cfg(windows)]
struct ScannedOp {
    hwnd: i64,
    app_name: String,
    exe_path: Option<PathBuf>,
    title: String,
    subtitle: String,
    percent: f64,
    state: NativeProgressState,
}

#[cfg(windows)]
struct EnumTopCtx {
    self_pid: u32,
    explorer_hwnds: Vec<HWND>,
    other_candidates: Vec<(HWND, u32, String, String)>, // hwnd, pid, class, title
}

#[cfg(windows)]
fn scan_progress_windows(uia_slot: &mut Option<IUIAutomation>) -> Vec<ScannedOp> {
    let mut ctx = EnumTopCtx {
        self_pid: std::process::id(),
        explorer_hwnds: Vec::new(),
        other_candidates: Vec::new(),
    };

    unsafe extern "system" fn top_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumTopCtx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.self_pid {
            return BOOL(1);
        }

        let class_name = get_class_name(hwnd);
        if class_name == "OperationStatusWindow" {
            ctx.explorer_hwnds.push(hwnd);
            return BOOL(1);
        }

        let title = get_window_text(hwnd);
        if title.is_empty() {
            return BOOL(1);
        }
        ctx.other_candidates.push((hwnd, pid, class_name, title));
        BOOL(1)
    }

    unsafe {
        let _ = EnumWindows(Some(top_cb), LPARAM(&mut ctx as *mut _ as isize));
    }

    let mut out = Vec::new();

    // 1. Windows File Explorer copy/move/delete/extract dialogs (only invoke UIA when matched!)
    if !ctx.explorer_hwnds.is_empty() {
        if uia_slot.is_none() {
            *uia_slot = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok() };
        }
        for hwnd in ctx.explorer_hwnds {
            if let Some(op) = inspect_explorer_window(hwnd, uia_slot.as_ref()) {
                out.push(op);
            }
        }
    }

    // 2. Archivers, transfer tools & Win32 progress dialogs
    for (hwnd, pid, _class, title) in ctx.other_candidates {
        let exe_path_str = query_process_image_path(pid).unwrap_or_default();
        let exe_file = Path::new(&exe_path_str)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let is_known_tool = KNOWN_PROGRESS_EXES.iter().any(|k| *k == exe_file);
        let title_pct = parse_leading_percent(&title);
        if !is_known_tool && title_pct.is_none() {
            continue;
        }

        let child_info = inspect_win32_progress_children(hwnd);
        let pct = child_info
            .percent
            .or(title_pct)
            .or_else(|| is_known_tool.then_some(-1.0));
        let Some(percent) = pct else {
            continue;
        };

        // Avoid static main windows of 7-Zip File Manager when no progress dialog is active.
        if exe_file == "7zfm.exe" && child_info.percent.is_none() && title_pct.is_none() {
            continue;
        }
        if !is_known_tool && child_info.percent.is_none() && title_pct.is_none() {
            continue;
        }
        if !is_known_tool && percent >= 100.0 && title_pct.is_none() {
            continue;
        }

        let app_name = friendly_tool_name(&exe_file, &exe_path_str);
        let paused = title.to_ascii_lowercase().contains("paused")
            || child_info
                .subtitle
                .to_ascii_lowercase()
                .contains("paused");
        let clean_title = strip_leading_percent(&title);
        let op_title = if !clean_title.is_empty() {
            clean_title
        } else {
            format!("{app_name} operation")
        };

        out.push(ScannedOp {
            hwnd: hwnd.0 as isize as i64,
            app_name,
            exe_path: (!exe_path_str.is_empty()).then(|| PathBuf::from(exe_path_str)),
            title: op_title,
            subtitle: child_info.subtitle,
            percent,
            state: if paused {
                NativeProgressState::Paused
            } else {
                NativeProgressState::InProgress
            },
        });
    }

    out
}

#[cfg(windows)]
fn inspect_explorer_window(hwnd: HWND, uia: Option<&IUIAutomation>) -> Option<ScannedOp> {
    let win_title = get_window_text(hwnd);
    let mut percent = parse_any_percent(&win_title).unwrap_or(-1.0);
    let mut title = String::new();
    let mut speed = String::new();
    let mut remaining = String::new();
    let mut paused = win_title.to_ascii_lowercase().contains("paused");

    if let Some(uia) = uia {
        unsafe {
            if let Ok(root) = uia.ElementFromHandle(hwnd) {
                // Read exact ProgressBar RangeValuePattern when available.
                let pb_var = VARIANT::from(UIA_ProgressBarControlTypeId.0);
                if let Ok(pb_cond) = uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &pb_var)
                {
                    if let Ok(pb_el) = root.FindFirst(TreeScope_Descendants, &pb_cond) {
                        if let Ok(pattern) =
                            pb_el.GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(
                                UIA_RangeValuePatternId,
                            )
                        {
                            let min = pattern.CurrentMinimum().unwrap_or(0.0);
                            let max = pattern.CurrentMaximum().unwrap_or(100.0);
                            let val = pattern.CurrentValue().unwrap_or(0.0);
                            if max > min && val.is_finite() {
                                percent = (((val - min) / (max - min)) * 100.0)
                                    .round()
                                    .clamp(0.0, 100.0);
                            }
                        }
                    }
                }

                // Walk up to 24 text nodes to pull title, speed, and remaining time.
                let txt_var = VARIANT::from(UIA_TextControlTypeId.0);
                if let Ok(txt_cond) =
                    uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &txt_var)
                {
                    if let Ok(nodes) = root.FindAll(TreeScope_Descendants, &txt_cond) {
                        let count = nodes.Length().unwrap_or(0).min(24);
                        for i in 0..count {
                            let Ok(el) = nodes.GetElement(i) else {
                                continue;
                            };
                            let text = el
                                .CurrentName()
                                .map(|s| s.to_string().trim().to_string())
                                .unwrap_or_default();
                            if text.is_empty() {
                                continue;
                            }
                            let lower = text.to_ascii_lowercase();
                            if lower.contains("paused") {
                                paused = true;
                            }
                            if lower.contains("complete") && percent < 0.0 {
                                percent = parse_any_percent(&text).unwrap_or(percent);
                            }
                            if title.is_empty()
                                && (lower.starts_with("copying ")
                                    || lower.starts_with("moving ")
                                    || lower.starts_with("deleting ")
                                    || lower.starts_with("extracting ")
                                    || lower.starts_with("recycling "))
                            {
                                title = text;
                            } else if speed.is_empty()
                                && (lower.contains("mb/s")
                                    || lower.contains("kb/s")
                                    || lower.contains("gb/s")
                                    || lower.contains("bytes/s"))
                            {
                                speed = text;
                            } else if remaining.is_empty()
                                && (lower.contains("remaining") || lower.contains("seconds") || lower.contains("minutes"))
                            {
                                remaining = text;
                            }
                        }
                    }
                }
            }
        }
    }

    if title.is_empty() {
        let stripped = strip_leading_percent(&win_title);
        title = if !stripped.is_empty() {
            stripped
        } else {
            "File Operation".to_string()
        };
    }

    let subtitle = match (!speed.is_empty(), !remaining.is_empty()) {
        (true, true) => format!("{speed} · {remaining}"),
        (true, false) => speed,
        (false, true) => remaining,
        (false, false) => {
            if paused {
                "Paused".to_string()
            } else {
                "File Explorer".to_string()
            }
        }
    };

    Some(ScannedOp {
        hwnd: hwnd.0 as isize as i64,
        app_name: "File Explorer".to_string(),
        exe_path: Some(PathBuf::from(r"C:\Windows\explorer.exe")),
        title,
        subtitle,
        percent,
        state: if paused {
            NativeProgressState::Paused
        } else {
            NativeProgressState::InProgress
        },
    })
}

#[cfg(windows)]
struct ChildProgressInfo {
    percent: Option<f64>,
    subtitle: String,
}

#[cfg(windows)]
struct EnumChildCtx {
    percent: Option<f64>,
    static_texts: Vec<String>,
}

#[cfg(windows)]
fn inspect_win32_progress_children(parent: HWND) -> ChildProgressInfo {
    let mut ctx = EnumChildCtx {
        percent: None,
        static_texts: Vec::new(),
    };

    unsafe extern "system" fn child_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumChildCtx);
        let cls = get_class_name(hwnd);
        if cls.eq_ignore_ascii_case("msctls_progress32") && ctx.percent.is_none() {
            let mut low: usize = 0;
            let mut high: usize = 100;
            let mut pos: usize = 0;
            let ok_low = SendMessageTimeoutW(
                hwnd,
                PBM_GETRANGE,
                WPARAM(1),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                50,
                Some(&mut low),
            );
            let ok_high = SendMessageTimeoutW(
                hwnd,
                PBM_GETRANGE,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                50,
                Some(&mut high),
            );
            let ok_pos = SendMessageTimeoutW(
                hwnd,
                PBM_GETPOS,
                WPARAM(0),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                50,
                Some(&mut pos),
            );
            if ok_low.0 != 0 && ok_high.0 != 0 && ok_pos.0 != 0 {
                let lo = low as i32 as f64;
                let hi = high as i32 as f64;
                let cur = pos as i32 as f64;
                if hi > lo && cur >= lo {
                    ctx.percent = Some((((cur - lo) / (hi - lo)) * 100.0).round().clamp(0.0, 100.0));
                }
            }
        } else if cls.eq_ignore_ascii_case("Static") && ctx.static_texts.len() < 10 {
            let txt = get_window_text(hwnd);
            if !txt.is_empty() {
                let lower = txt.to_ascii_lowercase();
                if !matches!(
                    lower.as_str(),
                    "ok" | "cancel" | "background" | "pause" | "resume" | "close"
                ) {
                    ctx.static_texts.push(txt);
                }
            }
        }
        BOOL(1)
    }

    unsafe {
        let _ = EnumChildWindows(Some(parent), Some(child_cb), LPARAM(&mut ctx as *mut _ as isize));
    }

    let subtitle = ctx
        .static_texts
        .into_iter()
        .find(|t| t.len() >= 3)
        .unwrap_or_default();

    ChildProgressInfo {
        percent: ctx.percent,
        subtitle,
    }
}

#[cfg(windows)]
fn get_class_name(hwnd: HWND) -> String {
    unsafe {
        let mut buf = [0u16; 128];
        let len = GetClassNameW(hwnd, &mut buf);
        if len > 0 {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            String::new()
        }
    }
}

fn parse_leading_percent(s: &str) -> Option<f64> {
    let trimmed = s.trim();
    let pct_pos = trimmed.find('%')?;
    if pct_pos == 0 || pct_pos > 4 {
        return None;
    }
    let digits = &trimmed[..pct_pos];
    if !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let val: f64 = digits.parse().ok()?;
    (0.0..=100.0).contains(&val).then_some(val)
}

fn parse_any_percent(s: &str) -> Option<f64> {
    let bytes = s.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'%' && i > 0 {
            let mut start = i;
            while start > 0 && bytes[start - 1].is_ascii_digit() && i - start < 3 {
                start -= 1;
            }
            if start < i {
                if let Ok(val) = s[start..i].parse::<f64>() {
                    if (0.0..=100.0).contains(&val) {
                        return Some(val);
                    }
                }
            }
        }
    }
    None
}

fn strip_leading_percent(s: &str) -> String {
    let trimmed = s.trim();
    if let Some(pct_pos) = trimmed.find('%') {
        if pct_pos > 0 && pct_pos <= 4 && trimmed[..pct_pos].chars().all(|c| c.is_ascii_digit()) {
            let rest = trimmed[pct_pos + 1..].trim_start_matches([' ', '-', '–', ':']);
            return rest.trim().to_string();
        }
    }
    trimmed.to_string()
}

fn friendly_tool_name(exe_lower: &str, full_path: &str) -> String {
    match exe_lower {
        "7zg.exe" | "7zfm.exe" => "7-Zip".to_string(),
        "winrar.exe" => "WinRAR".to_string(),
        "nanazip.exe" | "nanazipg.exe" | "nanazipc.exe" => "NanaZip".to_string(),
        "peazip.exe" => "PeaZip".to_string(),
        "teracopy.exe" => "TeraCopy".to_string(),
        "msiexec.exe" => "Installer".to_string(),
        "explorer.exe" => "File Explorer".to_string(),
        _ => Path::new(full_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Transfer")
            .to_string(),
    }
}
