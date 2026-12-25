use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::c_void;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;

use crate::paths::windai_appdata_dir;

#[cfg(windows)]
use windows::core::{Interface, HSTRING, PCWSTR};
#[cfg(windows)]
use windows::Win32::Foundation::{CloseHandle, MAX_PATH};
#[cfg(windows)]
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
#[cfg(windows)]
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
#[cfg(windows)]
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
#[cfg(windows)]
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
    HKEY_LOCAL_MACHINE, KEY_READ, REG_SZ,
};
#[cfg(windows)]
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
#[cfg(windows)]
use windows::Win32::UI::Shell::{
    IShellLinkW, SHGetFileInfoW, SHLoadIndirectString, ShellLink, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, GetIconInfo, PrivateExtractIconsW, HICON, ICONINFO,
};

const MAX_IMAGE_LRU_ENTRIES: usize = 32;
const MAX_THUMB_BYTES: usize = 2 * 1024 * 1024;
const MAX_ICON_BYTES: usize = 512 * 1024;
const FETCH_TIMEOUT_MS: u64 = 4500;

struct Win32Hint {
    key: &'static str,
    proc_names: &'static [&'static str],
    app_path_exes: &'static [&'static str],
    shortcut_tokens: &'static [&'static str],
    static_paths: fn() -> Vec<PathBuf>,
    asset_fallback_dirs: fn() -> Vec<PathBuf>,
}

struct AppxHint {
    key: &'static str,
    patterns: &'static [&'static str],
}

fn env_path(var: &str) -> PathBuf {
    std::env::var_os(var)
        .map(PathBuf::from)
        .unwrap_or_default()
}

fn no_paths() -> Vec<PathBuf> {
    Vec::new()
}

fn chrome_paths() -> Vec<PathBuf> {
    vec![
        env_path("ProgramFiles").join(r"Google\Chrome\Application\chrome.exe"),
        env_path("ProgramFiles(x86)").join(r"Google\Chrome\Application\chrome.exe"),
        env_path("LOCALAPPDATA").join(r"Google\Chrome\Application\chrome.exe"),
    ]
}

fn antigravity_paths() -> Vec<PathBuf> {
    vec![
        env_path("LOCALAPPDATA").join(r"Programs\antigravity\Antigravity.exe"),
        env_path("LOCALAPPDATA").join(r"Programs\Antigravity\Antigravity.exe"),
        env_path("LOCALAPPDATA").join(r"Programs\Google Antigravity\Antigravity.exe"),
        env_path("ProgramFiles").join(r"Antigravity\Antigravity.exe"),
        env_path("ProgramFiles").join(r"Google Antigravity\Antigravity.exe"),
    ]
}

fn antigravity_assets() -> Vec<PathBuf> {
    vec![
        env_path("LOCALAPPDATA").join(r"Programs\antigravity\resources"),
        env_path("LOCALAPPDATA").join(r"Programs\Antigravity\resources"),
        env_path("LOCALAPPDATA").join(r"Programs\Google Antigravity\resources"),
    ]
}

fn edge_paths() -> Vec<PathBuf> {
    vec![
        env_path("ProgramFiles(x86)").join(r"Microsoft\Edge\Application\msedge.exe"),
        env_path("ProgramFiles").join(r"Microsoft\Edge\Application\msedge.exe"),
    ]
}

fn firefox_paths() -> Vec<PathBuf> {
    vec![
        env_path("ProgramFiles").join(r"Mozilla Firefox\firefox.exe"),
        env_path("ProgramFiles(x86)").join(r"Mozilla Firefox\firefox.exe"),
    ]
}

fn spotify_paths() -> Vec<PathBuf> {
    vec![env_path("APPDATA").join(r"Spotify\Spotify.exe")]
}

fn vlc_paths() -> Vec<PathBuf> {
    vec![
        env_path("ProgramFiles").join(r"VideoLAN\VLC\vlc.exe"),
        env_path("ProgramFiles(x86)").join(r"VideoLAN\VLC\vlc.exe"),
    ]
}

fn discord_paths() -> Vec<PathBuf> {
    vec![env_path("LOCALAPPDATA").join(r"Discord\Update.exe")]
}

fn vscode_paths() -> Vec<PathBuf> {
    vec![
        env_path("LOCALAPPDATA").join(r"Programs\Microsoft VS Code\Code.exe"),
        env_path("ProgramFiles").join(r"Microsoft VS Code\Code.exe"),
    ]
}

fn explorer_paths() -> Vec<PathBuf> {
    vec![PathBuf::from(r"C:\Windows\explorer.exe")]
}

fn wmplayer_paths() -> Vec<PathBuf> {
    vec![
        env_path("ProgramFiles").join(r"Windows Media Player\wmplayer.exe"),
        env_path("ProgramFiles(x86)").join(r"Windows Media Player\wmplayer.exe"),
    ]
}

fn brave_paths() -> Vec<PathBuf> {
    vec![env_path("ProgramFiles").join(r"BraveSoftware\Brave-Browser\Application\brave.exe")]
}

const WIN32_HINTS: &[Win32Hint] = &[
    Win32Hint {
        key: "chrome",
        proc_names: &["chrome.exe"],
        app_path_exes: &["chrome.exe"],
        shortcut_tokens: &["google chrome", "chrome"],
        static_paths: chrome_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "antigravity",
        proc_names: &["antigravity.exe", "agy.exe"],
        app_path_exes: &["Antigravity.exe"],
        shortcut_tokens: &["antigravity"],
        static_paths: antigravity_paths,
        asset_fallback_dirs: antigravity_assets,
    },
    Win32Hint {
        key: "edge",
        proc_names: &["msedge.exe"],
        app_path_exes: &["msedge.exe"],
        shortcut_tokens: &["microsoft edge"],
        static_paths: edge_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "firefox",
        proc_names: &["firefox.exe"],
        app_path_exes: &["firefox.exe"],
        shortcut_tokens: &["firefox"],
        static_paths: firefox_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "spotify",
        proc_names: &["spotify.exe"],
        app_path_exes: &["Spotify.exe"],
        shortcut_tokens: &["spotify"],
        static_paths: spotify_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "vlc",
        proc_names: &["vlc.exe"],
        app_path_exes: &["vlc.exe"],
        shortcut_tokens: &["vlc"],
        static_paths: vlc_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "discord",
        proc_names: &["discord.exe"],
        app_path_exes: &["Discord.exe"],
        shortcut_tokens: &["discord"],
        static_paths: discord_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "vscode",
        proc_names: &["code.exe"],
        app_path_exes: &["Code.exe"],
        shortcut_tokens: &["visual studio code"],
        static_paths: vscode_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "explorer",
        proc_names: &["explorer.exe"],
        app_path_exes: &[],
        shortcut_tokens: &[],
        static_paths: explorer_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "wmplayer",
        proc_names: &["wmplayer.exe"],
        app_path_exes: &["wmplayer.exe"],
        shortcut_tokens: &["windows media player"],
        static_paths: wmplayer_paths,
        asset_fallback_dirs: no_paths,
    },
    Win32Hint {
        key: "brave",
        proc_names: &["brave.exe"],
        app_path_exes: &["brave.exe"],
        shortcut_tokens: &["brave"],
        static_paths: brave_paths,
        asset_fallback_dirs: no_paths,
    },
];

const APPX_HINTS: &[AppxHint] = &[
    AppxHint {
        key: "snipping tool",
        patterns: &["microsoft.screensketch"],
    },
    AppxHint {
        key: "windows security",
        patterns: &["microsoft.sechealthui"],
    },
    AppxHint {
        key: "settings",
        patterns: &["windows.immersivecontrolpanel"],
    },
    AppxHint {
        key: "whatsapp",
        patterns: &["5319275a.whatsappdesktop", "whatsapp"],
    },
    AppxHint {
        key: "spotify",
        patterns: &["spotifyab.spotifymusic"],
    },
    AppxHint {
        key: "photos",
        patterns: &["microsoft.windows.photos"],
    },
    AppxHint {
        key: "microsoft store",
        patterns: &["microsoft.windowsstore"],
    },
    AppxHint {
        key: "media player",
        patterns: &["microsoft.zunemusic"],
    },
    AppxHint {
        key: "apple music",
        patterns: &["appleinc.applemusicwin", "applemusic"],
    },
    AppxHint {
        key: "discord",
        patterns: &["discord"],
    },
];

type ReadyCb = Arc<dyn Fn() + Send + Sync>;

pub struct IconResolver {
    cache_dir: PathBuf,
    domains_dir: PathBuf,
    brands_dir: PathBuf,
    memory_cache: Mutex<HashMap<String, String>>,
    missing_keys: Mutex<HashSet<String>>,
    in_flight_apps: Mutex<HashSet<String>>,
    missing_domains: Mutex<HashSet<String>>,
    in_flight_domains: Mutex<HashSet<String>>,
    in_flight_brands: Mutex<HashSet<String>>,
    image_lru: Mutex<VecDeque<(String, String)>>,
    in_flight_urls: Mutex<HashSet<String>>,
    client: reqwest::Client,
    on_ready: Mutex<Vec<ReadyCb>>,
}

/// `None` unless `peer` is a plain Telegram peer id, so it is always a safe file name.
fn telegram_avatar_path(peer: &str) -> Option<PathBuf> {
    let digits = peer.strip_prefix('-').unwrap_or(peer);
    (!digits.is_empty() && digits.len() <= 20 && digits.bytes().all(|b| b.is_ascii_digit())).then(|| {
        windai_appdata_dir()
            .join("icon-cache")
            .join("telegram")
            .join(format!("{peer}.dataurl"))
    })
}

// shortcut: never pruned, a few KB per chat seen; add an age limit if the folder gets large.
pub fn save_telegram_avatar(peer: &str, data_url: &str) {
    if let Some(path) = telegram_avatar_path(peer) {
        let _ = path.parent().map(fs::create_dir_all);
        let _ = fs::write(path, data_url);
    }
}

pub fn load_telegram_avatar(peer: &str) -> Option<String> {
    let raw = fs::read_to_string(telegram_avatar_path(peer)?).ok()?;
    raw.starts_with("data:image/").then_some(raw)
}

/// True for the Telegram logo Web K's push notifications use as their icon when no tab is open.
// shortcut: matches today's logo colours; update the samples if Telegram redesigns it.
pub fn is_telegram_logo(data_url: &str) -> bool {
    let decode = || -> Option<bool> {
        let bytes = BASE64
            .decode(data_url.strip_prefix("data:image/png;base64,")?)
            .ok()?;
        let mut reader = png::Decoder::new(bytes.as_slice()).read_info().ok()?;
        let mut buf = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).ok()?;
        if info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight {
            return None;
        }
        // Points in percent of width/height.
        let is = |x: usize, y: usize, rgb: [u8; 3]| {
            let at = (info.height as usize * y / 100) * info.line_size
                + (info.width as usize * x / 100) * 4;
            buf[at..at + 3].iter().zip(rgb).all(|(a, b)| a.abs_diff(b) <= 4)
        };
        const BLUE: [u8; 3] = [51, 144, 236];
        Some(
            [(50, 10), (10, 50), (90, 50), (50, 95), (30, 30)]
                .iter()
                .all(|&(x, y)| is(x, y, BLUE))
                && is(60, 40, [255; 3]),
        )
    };
    decode().unwrap_or(false)
}

impl IconResolver {
    pub fn new() -> Arc<Self> {
        let cache_dir = windai_appdata_dir().join("icon-cache");
        let domains_dir = cache_dir.join("domains");
        let brands_dir = cache_dir.join("brands");
        let _ = fs::create_dir_all(&cache_dir);
        let _ = fs::create_dir_all(&domains_dir);
        let _ = fs::create_dir_all(&brands_dir);
        // Permanently lock Gmail to WindAI's official embedded "M" SVG logo and overwrite any stale cached Google "G".
        if let Some(gmail_svg) = embedded_brand_svg_data_url("gmail") {
            let gmail_brand_path = brands_dir.join("gmail.dataurl");
            let needs_overwrite = fs::read_to_string(&gmail_brand_path)
                .map(|raw| raw.trim() != gmail_svg)
                .unwrap_or(true);
            if needs_overwrite {
                let _ = fs::write(&gmail_brand_path, &gmail_svg);
            }
        }
        let stale_gmail_dom = domains_dir.join(format!("{}.dataurl", fnv1a_64_hex(b"mail.google.com")));
        if stale_gmail_dom.exists() {
            let _ = fs::remove_file(&stale_gmail_dom);
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(FETCH_TIMEOUT_MS))
            .build()
            .unwrap_or_default();

        Arc::new(Self {
            cache_dir,
            domains_dir,
            brands_dir,
            memory_cache: Mutex::new(HashMap::new()),
            missing_keys: Mutex::new(HashSet::new()),
            in_flight_apps: Mutex::new(HashSet::new()),
            missing_domains: Mutex::new(HashSet::new()),
            in_flight_domains: Mutex::new(HashSet::new()),
            in_flight_brands: Mutex::new(HashSet::new()),
            image_lru: Mutex::new(VecDeque::new()),
            in_flight_urls: Mutex::new(HashSet::new()),
            client,
            on_ready: Mutex::new(Vec::new()),
        })
    }

    pub fn on_icon_ready(&self, cb: ReadyCb) {
        if let Ok(mut list) = self.on_ready.lock() {
            list.push(cb);
        }
    }

    fn notify_ready(&self) {
        let callbacks = self.on_ready.lock().map(|l| l.clone()).unwrap_or_default();
        for cb in callbacks {
            cb();
        }
    }

    pub fn prewarm(self: &Arc<Self>) {
        for key in ["chrome", "antigravity", "snipping tool", "explorer"] {
            self.request_app_icon(key);
        }
        for brand in ["whatsapp", "instagram", "telegram", "snapchat", "youtube"] {
            let _ = self.get_brand_icon_data_url(brand);
        }
    }

    pub fn get_brand_icon_data_url(self: &Arc<Self>, brand: &str) -> Option<String> {
        let key = brand.trim().to_ascii_lowercase();
        if key == "gmail" {
            let svg = embedded_brand_svg_data_url("gmail")?;
            let mem_key = format!("brand:{key}");
            if let Ok(mut mem) = self.memory_cache.lock() {
                mem.insert(mem_key, svg.clone());
            }
            return Some(svg);
        }
        let mem_key = format!("brand:{key}");
        if let Ok(mem) = self.memory_cache.lock() {
            if let Some(hit) = mem.get(&mem_key) {
                return Some(hit.clone());
            }
        }
        let disk_path = self.brands_dir.join(format!("{key}.dataurl"));
        if let Ok(raw) = fs::read_to_string(&disk_path) {
            let trimmed = raw.trim();
            if trimmed.starts_with("data:image/") {
                let data_url = trimmed.to_string();
                if let Ok(mut mem) = self.memory_cache.lock() {
                    mem.insert(mem_key, data_url.clone());
                }
                return Some(data_url);
            }
        }
        // Trigger background fetch of static official icon into %APPDATA%\WindAI\icon-cache\brands\
        // while immediately returning our crisp embedded SVG fallback.
        if let Some(canonical_host) = canonical_brand_host(&key) {
            let should_fetch = self
                .in_flight_brands
                .lock()
                .map(|mut s| s.insert(key.clone()))
                .unwrap_or(false);
            if should_fetch {
                let resolver = Arc::clone(self);
                let brand_owned = key.clone();
                tauri::async_runtime::spawn(async move {
                    let url = if brand_owned == "gmail" {
                        "https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico".to_string()
                    } else {
                        format!(
                            "https://www.google.com/s2/favicons?domain={canonical_host}&sz=64"
                        )
                    };
                    let fetched = resolver.fetch_image_inner(&url, MAX_ICON_BYTES, true).await;
                    if let Ok(mut s) = resolver.in_flight_brands.lock() {
                        s.remove(&brand_owned);
                    }
                    if let Some(data_url) = fetched {
                        let _ = fs::create_dir_all(&resolver.brands_dir);
                        let _ = fs::write(
                            resolver.brands_dir.join(format!("{brand_owned}.dataurl")),
                            &data_url,
                        );
                        if let Ok(mut mem) = resolver.memory_cache.lock() {
                            mem.insert(format!("brand:{brand_owned}"), data_url);
                        }
                        resolver.notify_ready();
                    }
                });
            }
        }
        embedded_brand_svg_data_url(&key)
    }

    fn cached(&self, key: &str) -> Option<String> {
        if let Ok(mem) = self.memory_cache.lock() {
            if let Some(hit) = mem.get(key) {
                return Some(hit.clone());
            }
        }
        let disk = self.read_disk_cache(key)?;
        if let Ok(mut mem) = self.memory_cache.lock() {
            mem.insert(key.to_string(), disk.clone());
        }
        Some(disk)
    }

    /// Finds an icon in the background, once per key, and tells the listeners when it is there.
    fn request(
        self: &Arc<Self>,
        key: String,
        extract: impl FnOnce() -> Option<String> + Send + 'static,
    ) {
        if self.cached(&key).is_some()
            || self.missing_keys.lock().is_ok_and(|s| s.contains(&key))
        {
            return;
        }
        {
            let Ok(mut inflight) = self.in_flight_apps.lock() else {
                return;
            };
            if !inflight.insert(key.clone()) {
                return;
            }
        }

        let resolver = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            let result = extract();
            let found = result.is_some();
            if let Some(data_url) = result {
                resolver.write_disk_cache(&key, &data_url);
                if let Ok(mut mem) = resolver.memory_cache.lock() {
                    mem.insert(key.clone(), data_url);
                }
            } else if let Ok(mut missing) = resolver.missing_keys.lock() {
                missing.insert(key.clone());
            }
            if let Ok(mut inflight) = resolver.in_flight_apps.lock() {
                inflight.remove(&key);
            }
            if found {
                resolver.notify_ready();
            }
        });
    }

    pub fn get_cached_exe_icon(&self, exe_path: &Path) -> Option<String> {
        self.cached(&exe_key(exe_path))
    }

    pub fn request_exe_icon(self: &Arc<Self>, exe_path: PathBuf) {
        self.request(exe_key(&exe_path), move || {
            #[cfg(windows)]
            return extract_exe_icon_data_url(&exe_path);
            #[cfg(not(windows))]
            None
        });
    }

    /// The icon of the app that sent a notification, by the id that Windows knows it by.
    pub fn sender_icon(self: &Arc<Self>, app_id: &str, app_name: &str) -> Option<String> {
        let key = sender_key(app_id);
        let hit = self.cached(&key);
        if hit.is_none() {
            let (id, name) = (app_id.to_string(), normalize_app_key(app_name));
            self.request(key, move || extract_sender_icon(&id, &name));
        }
        hit
    }

    /// Gives a new sender's icon a moment to load, because a pop-up keeps the icon it opens with.
    pub fn await_sender_icon(self: &Arc<Self>, app_id: &str, app_name: &str) {
        let key = sender_key(app_id);
        for _ in 0..100 {
            if self.sender_icon(app_id, app_name).is_some()
                || !self.in_flight_apps.lock().is_ok_and(|s| s.contains(&key))
            {
                return;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
    }

    pub fn get_cached_domain_icon(&self, raw_domain: &str) -> Option<String> {
        let domain = normalize_domain_host(raw_domain)?;
        if domain == "mail.google.com" {
            return embedded_brand_svg_data_url("gmail");
        }
        let mem_key = format!("domain:{domain}");
        if let Ok(mem) = self.memory_cache.lock() {
            if let Some(hit) = mem.get(&mem_key) {
                return Some(hit.clone());
            }
        }
        let disk_path = self.domain_disk_path(&domain);
        if let Ok(raw) = fs::read_to_string(&disk_path) {
            let trimmed = raw.trim();
            if trimmed.starts_with("data:image/") {
                let data_url = trimmed.to_string();
                if let Ok(mut mem) = self.memory_cache.lock() {
                    mem.insert(mem_key, data_url.clone());
                }
                return Some(data_url);
            }
        }
        None
    }

    pub fn request_domain_icon(
        self: &Arc<Self>,
        raw_domain: &str,
        site_icon_url: Option<String>,
    ) {
        let Some(domain) = normalize_domain_host(raw_domain) else {
            return;
        };
        if domain == "mail.google.com" {
            return;
        }
        if self.get_cached_domain_icon(&domain).is_some() {
            return;
        }
        if self.missing_domains.lock().is_ok_and(|s| s.contains(&domain)) {
            return;
        }
        {
            let Ok(mut inflight) = self.in_flight_domains.lock() else {
                return;
            };
            if !inflight.insert(domain.clone()) {
                return;
            }
        }

        let resolver = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut candidates: Vec<String> = Vec::with_capacity(3);
            if let Some(icon) = site_icon_url {
                let trimmed = icon.trim();
                if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
                    candidates.push(trimmed.to_string());
                }
            }
            candidates.push(format!(
                "https://www.google.com/s2/favicons?domain={domain}&sz=64"
            ));
            candidates.push(format!("https://{domain}/favicon.ico"));

            let mut resolved: Option<String> = None;
            for url in candidates {
                if let Some(data_url) = resolver.fetch_image_inner(&url, MAX_ICON_BYTES, true).await
                {
                    resolved = Some(data_url);
                    break;
                }
            }

            if let Ok(mut inflight) = resolver.in_flight_domains.lock() {
                inflight.remove(&domain);
            }
            if let Some(data_url) = resolved {
                let _ = fs::create_dir_all(&resolver.domains_dir);
                let _ = fs::write(resolver.domain_disk_path(&domain), &data_url);
                if let Ok(mut mem) = resolver.memory_cache.lock() {
                    mem.insert(format!("domain:{domain}"), data_url);
                }
                resolver.notify_ready();
            } else if let Ok(mut missing) = resolver.missing_domains.lock() {
                missing.insert(domain);
            }
        });
    }

    fn domain_disk_path(&self, domain: &str) -> PathBuf {
        let hash = fnv1a_64_hex(domain.as_bytes());
        self.domains_dir.join(format!("{hash}.dataurl"))
    }

    /// Direct disk-cached favicon fetch for Gmail sender brand logos (`%APPDATA%\WindAI\icon-cache\domains\<domain>.png`).
    /// Falls back from Google S2 (`sz=128`) to DuckDuckGo icons with a 3s timeout, rejecting tiny (<200 byte) images.
    pub async fn fetch_or_get_sender_domain_icon(
        self: &Arc<Self>,
        raw_domain: &str,
    ) -> Option<String> {
        let domain = extract_registrable_domain(raw_domain)?;
        if domain == "mail.google.com" || is_generic_mail_provider(&domain) {
            return None;
        }
        let png_path = self.domains_dir.join(format!("{domain}.png"));
        if let Ok(bytes) = fs::read(&png_path) {
            if bytes.len() > 200 {
                return Some(format!("data:image/png;base64,{}", BASE64.encode(&bytes)));
            }
        }
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .ok()?;
        let urls = [
            format!("https://www.google.com/s2/favicons?domain={domain}&sz=128"),
            format!("https://icons.duckduckgo.com/ip3/{domain}.ico"),
        ];
        for url in urls {
            if let Ok(resp) = client.get(&url).send().await {
                if !resp.status().is_success() {
                    continue;
                }
                let mime = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.split(';').next().unwrap_or("image/png").trim().to_ascii_lowercase())
                    .unwrap_or_else(|| "image/png".to_string());
                if !mime.starts_with("image/") {
                    continue;
                }
                if let Ok(bytes) = resp.bytes().await {
                    if bytes.len() > 200 && bytes.len() <= MAX_ICON_BYTES {
                        let _ = fs::create_dir_all(&self.domains_dir);
                        let _ = fs::write(&png_path, &bytes);
                        return Some(format!("data:{mime};base64,{}", BASE64.encode(&bytes)));
                    }
                }
            }
        }
        None
    }

    pub fn get_cached_app_icon(&self, app_hint: &str) -> Option<String> {
        let key = normalize_app_key(app_hint);
        if key.is_empty() {
            return None;
        }
        self.cached(&key)
    }

    pub fn request_app_icon(self: &Arc<Self>, app_hint: &str) {
        let key = normalize_app_key(app_hint);
        if key.is_empty() {
            return;
        }
        self.request(key.clone(), move || extract_app_icon_sync(&key));
    }

    pub fn get_cached_image_url(&self, raw_url: &str) -> Option<String> {
        let url = raw_url.trim();
        if url.is_empty() {
            return None;
        }
        if url.starts_with("data:image/") {
            return Some(url.to_string());
        }
        let mut guard = self.image_lru.lock().ok()?;
        let pos = guard.iter().position(|(k, _)| k == url)?;
        let entry = guard.remove(pos)?;
        let val = entry.1.clone();
        guard.push_back(entry);
        Some(val)
    }

    fn set_cached_image_url(&self, url: String, data_url: String) {
        if let Ok(mut guard) = self.image_lru.lock() {
            guard.retain(|(k, _)| k != &url);
            guard.push_back((url, data_url));
            while guard.len() > MAX_IMAGE_LRU_ENTRIES {
                guard.pop_front();
            }
        }
    }

    pub fn request_tab_icon(self: &Arc<Self>, raw_url: &str) {
        let url = raw_url.trim().to_string();
        if url.is_empty() || url.starts_with("data:image/") {
            return;
        }
        if !url.starts_with("https://") && !url.starts_with("http://") {
            return;
        }
        if self.get_cached_image_url(&url).is_some() {
            return;
        }
        {
            let Ok(mut inflight) = self.in_flight_urls.lock() else {
                return;
            };
            if !inflight.insert(url.clone()) {
                return;
            }
        }

        let resolver = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let fetched = resolver.fetch_image_inner(&url, MAX_ICON_BYTES, true).await;
            if let Ok(mut inflight) = resolver.in_flight_urls.lock() {
                inflight.remove(&url);
            }
            if fetched.is_some() {
                resolver.notify_ready();
            }
        });
    }

    pub async fn fetch_image_data_url(&self, raw_url: &str) -> Option<String> {
        self.fetch_image_inner(raw_url, MAX_THUMB_BYTES, false).await
    }

    async fn fetch_image_inner(
        &self,
        raw_url: &str,
        max_bytes: usize,
        is_icon: bool,
    ) -> Option<String> {
        let url = raw_url.trim();
        if url.is_empty() {
            return None;
        }
        if url.starts_with("data:image/") {
            return Some(url.to_string());
        }
        if !url.starts_with("https://") && !url.starts_with("http://") {
            return None;
        }
        if let Some(hit) = self.get_cached_image_url(url) {
            return Some(hit);
        }

        let accept = if is_icon {
            "image/png,image/webp,image/svg+xml,image/x-icon,image/*;q=0.8"
        } else {
            "image/webp,image/jpeg,image/png,image/*;q=0.8"
        };

        let resp = self
            .client
            .get(url)
            .header("Accept", accept)
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
            .unwrap_or_default();

        if !content_type.is_empty() && !content_type.starts_with("image/") {
            return None;
        }

        let bytes = resp.bytes().await.ok()?;
        if bytes.is_empty() || bytes.len() > max_bytes {
            return None;
        }

        let mime = if !content_type.is_empty() {
            content_type
        } else if url.to_ascii_lowercase().ends_with(".svg") {
            "image/svg+xml".to_string()
        } else if is_icon {
            "image/png".to_string()
        } else {
            detect_image_mime(&bytes).unwrap_or("image/jpeg").to_string()
        };

        let data_url = format!("data:{mime};base64,{}", BASE64.encode(&bytes));
        self.set_cached_image_url(url.to_string(), data_url.clone());
        Some(data_url)
    }

    fn disk_path(&self, key: &str) -> PathBuf {
        let hash = fnv1a_64_hex(key.as_bytes());
        self.cache_dir.join(format!("{hash}.dataurl"))
    }

    fn read_disk_cache(&self, key: &str) -> Option<String> {
        let raw = fs::read_to_string(self.disk_path(key)).ok()?;
        let trimmed = raw.trim();
        if trimmed.starts_with("data:image/") {
            Some(trimmed.to_string())
        } else {
            None
        }
    }

    fn write_disk_cache(&self, key: &str, data_url: &str) {
        let _ = fs::create_dir_all(&self.cache_dir);
        let _ = fs::write(self.disk_path(key), data_url);
    }
}

pub fn normalize_domain_host(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_ascii_lowercase();
    for prefix in ["https://", "http://"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.to_string();
        }
    }
    let host_part = s.split(['/', '?', '#', ':']).next().unwrap_or("");
    let host = host_part.strip_prefix("www.").unwrap_or(host_part).trim();
    if host.is_empty() || host.contains(' ') || !host.contains('.') {
        return None;
    }
    let valid = host.split('.').all(|label| {
        !label.is_empty()
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
    });
    valid.then(|| host.to_string())
}

fn sender_key(app_id: &str) -> String {
    format!("aumid:{}", app_id.to_ascii_lowercase())
}

fn exe_key(exe_path: &Path) -> String {
    format!("exe:{}", exe_path.to_string_lossy().to_ascii_lowercase())
}

pub fn normalize_app_key(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return String::new();
    }
    if lower.contains("antigravity") || lower == "agy" {
        return "antigravity".to_string();
    }
    if lower.contains("chrome") || lower.contains("chromium") {
        return "chrome".to_string();
    }
    if lower.contains("screensketch") || lower.contains("snipping") {
        return "snipping tool".to_string();
    }
    if lower.contains("sechealthui") || lower.contains("security") || lower.contains("defender") {
        return "windows security".to_string();
    }
    if lower.contains("immersivecontrolpanel") || lower == "settings" || lower == "systemsettings" {
        return "settings".to_string();
    }
    if lower.contains("explorer") {
        return "explorer".to_string();
    }
    if lower.contains("whatsapp") {
        return "whatsapp".to_string();
    }
    if lower.contains("discord") {
        return "discord".to_string();
    }
    if lower.contains("spotify") {
        return "spotify".to_string();
    }
    if lower.contains("vlc") {
        return "vlc".to_string();
    }
    if lower.contains("msedge") || lower == "edge" {
        return "edge".to_string();
    }
    if lower.contains("firefox") {
        return "firefox".to_string();
    }
    if lower.contains("brave") {
        return "brave".to_string();
    }
    if lower.contains("vscode") || lower.contains("visual studio code") || lower == "code" {
        return "vscode".to_string();
    }
    if lower.contains("applemusic") || lower.contains("apple music") {
        return "apple music".to_string();
    }
    if lower.contains("zunemusic") || lower.contains("media player") {
        return "media player".to_string();
    }
    if lower.contains("wmplayer") {
        return "wmplayer".to_string();
    }
    if lower.contains("store") {
        return "microsoft store".to_string();
    }
    if lower.contains("photos") {
        return "photos".to_string();
    }
    lower
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ' ' | '-'))
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 4 && bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47
    {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 {
        return Some("image/gif");
    }
    if bytes.len() >= 12
        && bytes[0] == 0x52
        && bytes[1] == 0x49
        && bytes[2] == 0x46
        && bytes[3] == 0x46
        && bytes[8] == 0x57
        && bytes[9] == 0x45
        && bytes[10] == 0x42
        && bytes[11] == 0x50
    {
        return Some("image/webp");
    }
    if bytes.len() >= 4 && bytes[0] == 0x00 && bytes[1] == 0x00 && bytes[2] == 0x01 && bytes[3] == 0x00
    {
        return Some("image/x-icon");
    }
    None
}

fn fnv1a_64_hex(data: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in data {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn read_image_file_as_data_url(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() as usize > MAX_ICON_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = detect_image_mime(&bytes).unwrap_or(match ext.as_str() {
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        _ => "image/png",
    });
    Some(format!("data:{mime};base64,{}", BASE64.encode(&bytes)))
}

fn find_fallback_asset_icon(dirs: &[PathBuf]) -> Option<PathBuf> {
    let preferred = ["icon.png", "logo.png", "app.png", "icon.ico"];
    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        for name in preferred {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
        let nested = dir.join("app.asar.unpacked");
        if nested.is_dir() {
            for name in preferred {
                let p = nested.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn extract_app_icon_sync(key: &str) -> Option<String> {
    let win_hint = WIN32_HINTS.iter().find(|h| h.key == key);

    // 1. Fast Win32 static paths
    if let Some(hint) = win_hint {
        for p in (hint.static_paths)() {
            if p.is_file() {
                if let Some(url) = extract_exe_icon_data_url(&p) {
                    return Some(url);
                }
            }
        }
    }

    // 2. UWP / MSIX Appx package unplated logos
    if let Some(appx_hint) = APPX_HINTS.iter().find(|h| h.key == key) {
        if let Some(url) = extract_appx_logo_native(appx_hint.patterns) {
            return Some(url);
        }
    }

    // 3. Dynamic lookup: running process -> App Paths registry -> Start Menu .lnk
    if let Some(exe_path) = lookup_win32_exe_native(win_hint, key) {
        if let Some(url) = extract_exe_icon_data_url(&exe_path) {
            return Some(url);
        }
    }

    // 4. Fallback asset files (e.g., Antigravity resources/)
    if let Some(hint) = win_hint {
        let dirs = (hint.asset_fallback_dirs)();
        if let Some(asset) = find_fallback_asset_icon(&dirs) {
            if let Some(url) = read_image_file_as_data_url(&asset) {
                return Some(url);
            }
        }
    }

    None
}

#[cfg(not(windows))]
fn extract_app_icon_sync(_key: &str) -> Option<String> {
    None
}

#[cfg(windows)]
fn extract_sender_icon(app_id: &str, name_key: &str) -> Option<String> {
    let entry = format!(r"Software\Classes\AppUserModelId\{app_id}");
    // What the sender registered for its notifications, then its Start menu icon, then a guess by name.
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .iter()
        .find_map(|root| reg_read_sz(*root, &entry, Some("IconUri")))
        .and_then(|uri| read_image_file_as_data_url(&icon_uri_path(&uri)?))
        .or_else(|| {
            let icon = |path: &str| Some(crate::shelf::thumbnail(path, 64, true)?.0);
            // An app without an icon gets the blank page, the same as this file without an ending.
            let blank = env_path("SystemRoot").join(r"System32\drivers\etc\hosts");
            icon(&format!(r"shell:AppsFolder\{app_id}"))
                .filter(|found| icon(&blank.to_string_lossy()).as_ref() != Some(found))
        })
        .or_else(|| extract_app_icon_sync(name_key))
        // "Local Send" is LocalSend in the Start menu.
        .or_else(|| extract_app_icon_sync(&name_key.replace(' ', "")))
        // Parts of Windows without an icon of their own.
        .or_else(|| {
            app_id
                .to_ascii_lowercase()
                .starts_with("windows.")
                .then(|| extract_app_icon_sync("settings"))?
        })
}

#[cfg(not(windows))]
fn extract_sender_icon(_app_id: &str, name_key: &str) -> Option<String> {
    extract_app_icon_sync(name_key)
}

/// The file behind an IconUri: a path, or a picture inside the resources of Windows or of an app.
#[cfg(windows)]
fn icon_uri_path(uri: &str) -> Option<PathBuf> {
    let root = std::env::var("SystemRoot").ok()?;
    let uri = uri.replace("%SystemRoot%", &root).replace("%systemroot%", &root);
    let resource = if let Some(rest) = uri.strip_prefix("ms-resource://") {
        let package = rest.split('/').next()?;
        format!(r"@{{{root}\SystemResources\{package}\{package}.pri?{uri}}}")
    } else if uri.starts_with("@{") {
        uri
    } else {
        return Some(PathBuf::from(uri));
    };
    let mut buf = [0u16; 1024];
    unsafe { SHLoadIndirectString(&HSTRING::from(resource), &mut buf, None) }.ok()?;
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(PathBuf::from(String::from_utf16_lossy(&buf[..len])))
}

#[cfg(windows)]
fn lookup_win32_exe_native(hint: Option<&Win32Hint>, fallback_key: &str) -> Option<PathBuf> {
    let proc_candidates: Vec<String> = match hint {
        Some(h) => h.proc_names.iter().map(|s| s.to_ascii_lowercase()).collect(),
        None => vec![format!("{fallback_key}.exe")],
    };
    if let Some(path) = find_running_process_path(&proc_candidates) {
        return Some(path);
    }

    let reg_candidates: Vec<String> = match hint {
        Some(h) => h.app_path_exes.iter().map(|s| (*s).to_string()).collect(),
        None => vec![format!("{fallback_key}.exe")],
    };
    for exe in &reg_candidates {
        if let Some(path) = lookup_app_path_registry(exe) {
            return Some(path);
        }
    }

    let lnk_tokens: Vec<String> = match hint {
        Some(h) => h.shortcut_tokens.iter().map(|s| s.to_ascii_lowercase()).collect(),
        None => vec![fallback_key.to_ascii_lowercase()],
    };
    if !lnk_tokens.is_empty() {
        if let Some(path) = lookup_start_menu_shortcut(&lnk_tokens) {
            return Some(path);
        }
    }

    None
}

#[cfg(windows)]
fn find_running_process_path(proc_names_lower: &[String]) -> Option<PathBuf> {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found: Option<PathBuf> = None;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                if proc_names_lower.iter().any(|cand| cand == &name) {
                    if let Ok(proc_h) =
                        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, entry.th32ProcessID)
                    {
                        let mut buf = vec![0u16; MAX_PATH as usize * 2];
                        let mut size = buf.len() as u32;
                        let ok = QueryFullProcessImageNameW(
                            proc_h,
                            PROCESS_NAME_WIN32,
                            windows::core::PWSTR(buf.as_mut_ptr()),
                            &mut size,
                        )
                        .is_ok();
                        let _ = CloseHandle(proc_h);
                        if ok && size > 0 {
                            let p = PathBuf::from(String::from_utf16_lossy(&buf[..size as usize]));
                            if p.is_file() {
                                found = Some(p);
                                break;
                            }
                        }
                    }
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

#[cfg(windows)]
fn reg_read_sz(root: HKEY, subkey: &str, value_name: Option<&str>) -> Option<String> {
    unsafe {
        let mut hkey = HKEY::default();
        let sub_h = HSTRING::from(subkey);
        if RegOpenKeyExW(root, &sub_h, Some(0), KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let val_h = value_name.map(HSTRING::from);
        let val_pcwstr = val_h.as_ref().map(|h| PCWSTR(h.as_ptr())).unwrap_or(PCWSTR::null());
        let mut reg_type = REG_SZ;
        let mut size: u32 = 0;
        let first = RegQueryValueExW(
            hkey,
            val_pcwstr,
            None,
            Some(&mut reg_type),
            None,
            Some(&mut size),
        );
        if first.is_err() || size == 0 {
            let _ = RegCloseKey(hkey);
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        let second = RegQueryValueExW(
            hkey,
            val_pcwstr,
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr()),
            Some(&mut size),
        );
        let _ = RegCloseKey(hkey);
        if second.is_err() {
            return None;
        }
        let u16s: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .take_while(|&ch| ch != 0)
            .collect();
        let s = String::from_utf16_lossy(&u16s).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

#[cfg(windows)]
fn lookup_app_path_registry(exe_name: &str) -> Option<PathBuf> {
    let subkey = format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}");
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        if let Some(raw) = reg_read_sz(root, &subkey, None) {
            let cleaned = raw.trim().trim_matches('"');
            let p = PathBuf::from(cleaned);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(windows)]
fn collect_lnk_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_lnk_files(&p, depth - 1, out);
        } else if p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk"))
        {
            out.push(p);
        }
    }
}

#[cfg(windows)]
fn lookup_start_menu_shortcut(tokens_lower: &[String]) -> Option<PathBuf> {
    let mut lnks = Vec::new();
    let user_programs = env_path("APPDATA").join(r"Microsoft\Windows\Start Menu\Programs");
    let common_programs = env_path("ProgramData").join(r"Microsoft\Windows\Start Menu\Programs");
    collect_lnk_files(&user_programs, 3, &mut lnks);
    collect_lnk_files(&common_programs, 3, &mut lnks);

    let matched: Vec<PathBuf> = lnks
        .into_iter()
        .filter(|p| {
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            tokens_lower.iter().any(|tok| stem.contains(tok))
        })
        .collect();
    if matched.is_empty() {
        return None;
    }

    unsafe {
        let com_ok = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let mut target: Option<PathBuf> = None;
        if let Ok(shell_link) = CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER)
        {
            if let Ok(persist) = shell_link.cast::<IPersistFile>() {
                for lnk in &matched {
                    let wide_lnk = HSTRING::from(lnk.as_os_str());
                    if persist.Load(&wide_lnk, STGM_READ).is_ok() {
                        let mut buf = [0u16; MAX_PATH as usize];
                        if shell_link
                            .GetPath(&mut buf, std::ptr::null_mut(), 0)
                            .is_ok()
                        {
                            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                            let p = PathBuf::from(String::from_utf16_lossy(&buf[..len]));
                            if p.is_file() {
                                target = Some(p);
                                break;
                            }
                        }
                    }
                }
            }
        }
        if com_ok {
            CoUninitialize();
        }
        target
    }
}

#[cfg(windows)]
fn extract_appx_logo_native(patterns: &[&str]) -> Option<String> {
    let base = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
    let mut matches: Vec<(String, PathBuf)> = Vec::new();

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(base),
            Some(0),
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return None;
        }
        let mut idx = 0u32;
        loop {
            let mut name_buf = [0u16; 512];
            let mut name_len = name_buf.len() as u32;
            let status = RegEnumKeyExW(
                hkey,
                idx,
                Some(windows::core::PWSTR(name_buf.as_mut_ptr())),
                &mut name_len,
                None,
                None,
                None,
                None,
            );
            if status.is_err() {
                break;
            }
            idx += 1;
            let pkg_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            let lower = pkg_name.to_ascii_lowercase();
            if patterns.iter().any(|pat| lower.contains(pat)) {
                let sub = format!(r"{base}\{pkg_name}");
                if let Some(root_str) = reg_read_sz(HKEY_CURRENT_USER, &sub, Some("PackageRootFolder"))
                {
                    let root_path = PathBuf::from(root_str);
                    if root_path.join("AppxManifest.xml").is_file() {
                        matches.push((pkg_name, root_path));
                    }
                }
            }
        }
        let _ = RegCloseKey(hkey);
    }

    matches.sort_by(|a, b| b.0.cmp(&a.0));
    for (_name, root_dir) in matches {
        let manifest_path = root_dir.join("AppxManifest.xml");
        let Ok(xml) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let rel_logo = extract_xml_attr(&xml, "Square44x44Logo")
            .or_else(|| extract_xml_attr(&xml, "Square150x150Logo"))
            .or_else(|| extract_xml_tag_text(&xml, "Logo"));
        let Some(rel) = rel_logo else {
            continue;
        };
        if let Some(best_png) = find_best_appx_logo_png(&root_dir, &rel) {
            if let Some(url) = read_image_file_as_data_url(&best_png) {
                return Some(url);
            }
        }
    }
    None
}

fn extract_xml_attr(xml: &str, attr_name: &str) -> Option<String> {
    let needle = format!("{attr_name}=\"");
    let start = xml.find(&needle)? + needle.len();
    let end = xml[start..].find('"')?;
    let val = xml[start..start + end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn extract_xml_tag_text(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)?;
    let val = xml[start..start + end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

fn find_best_appx_logo_png(install_dir: &Path, rel_logo: &str) -> Option<PathBuf> {
    let cleaned = rel_logo.trim_start_matches(['/', '\\']).replace('/', "\\");
    let full_guess = install_dir.join(&cleaned);
    let asset_dir = full_guess.parent()?;
    if !asset_dir.is_dir() {
        return None;
    }
    let stem = full_guess
        .file_stem()
        .and_then(|s| s.to_str())?
        .to_ascii_lowercase();

    let mut scored: Vec<(i32, PathBuf)> = Vec::new();
    if let Ok(entries) = fs::read_dir(asset_dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            let lower = fname.to_ascii_lowercase();
            if !lower.ends_with(".png") {
                continue;
            }
            if lower != format!("{stem}.png") && !lower.starts_with(&format!("{stem}.")) {
                continue;
            }
            let mut score = 0i32;
            if lower.contains("altform-lightunplated") {
                score += 40;
            }
            if lower.contains("altform-unplated") {
                score += 50;
            }
            if lower.contains("targetsize-48") {
                score += 100;
            } else if lower.contains("targetsize-64") {
                score += 95;
            } else if lower.contains("targetsize-32") {
                score += 88;
            } else if lower.contains("targetsize-256") {
                score += 82;
            } else if lower.contains("targetsize-96") {
                score += 80;
            } else if lower.contains("scale-200") {
                score += 70;
            } else if lower.contains("scale-150") {
                score += 62;
            } else if lower.contains("scale-125") {
                score += 55;
            } else if lower.contains("scale-100") {
                score += 45;
            }
            if lower.contains("contrast-") {
                score -= 100;
            }
            scored.push((score, entry.path()));
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .next()
        .map(|(_, p)| p)
        .or_else(|| full_guess.is_file().then_some(full_guess))
}

#[cfg(windows)]
fn extract_exe_icon_data_url(exe_path: &Path) -> Option<String> {
    let wide = HSTRING::from(exe_path.as_os_str());
    let mut hicon: HICON = HICON::default();
    let mut icon_id: u32 = 0;

    // Try high-res extraction first (64px then 48px), falling back to SHGetFileInfoW.
    let mut path_buf = [0u16; 260];
    let wide_slice: &[u16] = &wide;
    let copy_len = wide_slice.len().min(259);
    path_buf[..copy_len].copy_from_slice(&wide_slice[..copy_len]);

    let mut got_icon = false;
    for size in [64u32, 48u32] {
        let count = unsafe {
            PrivateExtractIconsW(
                &path_buf,
                0,
                size as i32,
                size as i32,
                Some(std::slice::from_mut(&mut hicon)),
                Some(&mut icon_id),
                0,
            )
        };
        if count > 0 && !hicon.is_invalid() {
            got_icon = true;
            break;
        }
    }

    if !got_icon {
        let mut shfi = SHFILEINFOW::default();
        let ret = unsafe {
            SHGetFileInfoW(
                &wide,
                Default::default(),
                Some(&mut shfi),
                std::mem::size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            )
        };
        if ret != 0 && !shfi.hIcon.is_invalid() {
            hicon = shfi.hIcon;
            got_icon = true;
        }
    }

    if !got_icon || hicon.is_invalid() {
        return None;
    }

    let png_bytes = hicon_to_png(hicon);
    unsafe {
        let _ = DestroyIcon(hicon);
    }
    let bytes = png_bytes?;
    Some(format!("data:image/png;base64,{}", BASE64.encode(&bytes)))
}

#[cfg(windows)]
fn hicon_to_png(hicon: HICON) -> Option<Vec<u8>> {
    unsafe {
        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            return None;
        }

        let res = bitmap_to_rgba(icon_info.hbmColor, Some(icon_info.hbmMask))
            .and_then(|(rgba, width, height)| rgba_to_png(&rgba, width, height));

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(icon_info.hbmColor.into());
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(icon_info.hbmMask.into());
        }
        res
    }
}

/// Pixels of a bitmap up to 512 px, with the size. The mask stands in for a missing alpha channel.
#[cfg(windows)]
pub fn bitmap_to_rgba(color_bmp: HBITMAP, mask: Option<HBITMAP>) -> Option<(Vec<u8>, u32, u32)> {
    if color_bmp.is_invalid() {
        return None;
    }
    unsafe {
        let mut bm = BITMAP::default();
        if GetObjectW(
            color_bmp.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bm as *mut _ as *mut c_void),
        ) == 0
        {
            return None;
        }
        let width = bm.bmWidth;
        let height = bm.bmHeight;
        if width <= 0 || height <= 0 || width > 1024 || height > 1024 {
            return None;
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let px_count = (width as usize) * (height as usize);
        let mut bgra = vec![0u8; px_count * 4];
        let hdc = GetDC(None);
        let scanlines = GetDIBits(
            hdc,
            color_bmp,
            0,
            height as u32,
            Some(bgra.as_mut_ptr() as *mut c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        if scanlines == 0 {
            ReleaseDC(None, hdc);
            return None;
        }

        // Detect icons without alpha channel (legacy 24-bit icons) and apply mask bitmap.
        let any_alpha = bgra.chunks_exact(4).any(|p| p[3] != 0);
        if !any_alpha && mask.is_some_and(|m| !m.is_invalid()) {
            let mut mask_bgra = vec![0u8; px_count * 4];
            let mask_lines = GetDIBits(
                hdc,
                mask.unwrap_or_default(),
                0,
                height as u32,
                Some(mask_bgra.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            if mask_lines != 0 {
                for (px, m) in bgra.chunks_exact_mut(4).zip(mask_bgra.chunks_exact(4)) {
                    px[3] = if m[0] > 127 { 0 } else { 255 };
                }
            } else {
                for px in bgra.chunks_exact_mut(4) {
                    px[3] = 255;
                }
            }
        }
        ReleaseDC(None, hdc);

        // Convert BGRA -> RGBA in place
        for px in bgra.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        Some((bgra, width as u32, height as u32))
    }
}

pub fn rgba_to_png(rgba: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(rgba).ok()?;
    drop(writer);
    Some(out)
}

pub fn is_dynamic_badge_favicon_host(raw_domain: &str) -> bool {
    let Some(host) = normalize_domain_host(raw_domain) else {
        return false;
    };
    matches!(
        host.as_str(),
        "whatsapp.com"
            | "web.whatsapp.com"
            | "telegram.org"
            | "web.telegram.org"
            | "instagram.com"
            | "discord.com"
            | "ptb.discord.com"
            | "canary.discord.com"
            | "mail.google.com"
    ) || host.ends_with(".whatsapp.com")
        || host.ends_with(".telegram.org")
        || host.ends_with(".instagram.com")
        || host.ends_with(".discord.com")
}

pub fn is_generic_mail_provider(domain: &str) -> bool {
    matches!(
        domain.trim().to_ascii_lowercase().as_str(),
        "gmail.com"
            | "googlemail.com"
            | "yahoo.com"
            | "outlook.com"
            | "hotmail.com"
            | "live.com"
            | "icloud.com"
            | "proton.me"
            | "protonmail.com"
            | "rediffmail.com"
    )
}

/// Extracts the registrable root domain from a hostname or mail subdomain:
/// - `mail.anthropic.com` -> `anthropic.com`
/// - `em.spotify.com` / `accounts.spotify.com` -> `spotify.com`
/// - `notifications.github.com` -> `github.com`
/// - `mail.sbi.co.in` -> `sbi.co.in` (preserves multi-part public suffixes)
pub fn extract_registrable_domain(raw_host: &str) -> Option<String> {
    let host = normalize_domain_host(raw_host)?;
    let parts: Vec<&str> = host.split('.').filter(|p| !p.is_empty()).collect();
    if parts.len() <= 2 {
        return Some(host);
    }
    let sld = parts[parts.len() - 2];
    let tld = parts[parts.len() - 1];
    let is_multipart = matches!(sld, "co" | "com" | "org" | "net" | "gov" | "ac" | "edu")
        && matches!(tld, "in" | "uk" | "au" | "nz" | "jp" | "br" | "za" | "sg");
    if is_multipart && parts.len() >= 3 {
        Some(parts[parts.len() - 3..].join("."))
    } else {
        Some(parts[parts.len() - 2..].join("."))
    }
}

/// Extracts the non-generic registrable root domain from an email address.
/// Returns `None` for generic personal providers (`gmail.com`, `outlook.com`, etc.).
pub fn sender_domain_from_email(raw_email: &str) -> Option<String> {
    let (_, host) = raw_email.trim().rsplit_once('@')?;
    let root = extract_registrable_domain(host)?;
    if is_generic_mail_provider(&root) {
        None
    } else {
        Some(root)
    }
}

pub fn sender_brand_domain_hint(sender: &str) -> Option<String> {
    let trimmed = sender.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    // If sender itself looks like a domain (e.g. "spotify.com" or "mail.anthropic.com")
    if !lower.contains(' ') && lower.contains('.') {
        if let Some(root) = extract_registrable_domain(&lower) {
            if !is_generic_mail_provider(&root) {
                return Some(root);
            }
        }
    }
    let mapped = match lower.as_str() {
        "spotify" => Some("spotify.com"),
        "github" => Some("github.com"),
        "google" => Some("google.com"),
        "youtube" => Some("youtube.com"),
        "swiggy" => Some("swiggy.in"),
        "zomato" => Some("zomato.com"),
        "amazon" => Some("amazon.com"),
        "flipkart" => Some("flipkart.com"),
        "linkedin" => Some("linkedin.com"),
        "discord" => Some("discord.com"),
        "steam" => Some("steampowered.com"),
        "netflix" => Some("netflix.com"),
        "vercel" => Some("vercel.com"),
        "openai" => Some("openai.com"),
        "anthropic" => Some("anthropic.com"),
        "notion" => Some("notion.so"),
        "figma" => Some("figma.com"),
        "stripe" => Some("stripe.com"),
        "microsoft" => Some("microsoft.com"),
        "apple" => Some("apple.com"),
        "reddit" => Some("reddit.com"),
        "x" => Some("x.com"),
        "uber" => Some("uber.com"),
        "paypal" => Some("paypal.com"),
        "hdfc bank" | "hdfc" => Some("hdfcbank.com"),
        "sbi" => Some("sbi.co.in"),
        "icici" | "icici bank" => Some("icicibank.com"),
        _ => None,
    };
    mapped.map(ToOwned::to_owned)
}

pub fn brand_key_for_domain(raw_domain: &str) -> Option<&'static str> {
    let host = normalize_domain_host(raw_domain)?;
    if host == "whatsapp.com" || host.ends_with(".whatsapp.com") {
        Some("whatsapp")
    } else if host == "instagram.com" || host.ends_with(".instagram.com") {
        Some("instagram")
    } else if host == "telegram.org" || host.ends_with(".telegram.org") {
        Some("telegram")
    } else if host == "snapchat.com" || host.ends_with(".snapchat.com") {
        Some("snapchat")
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        Some("youtube")
    } else if host == "discord.com" || host.ends_with(".discord.com") {
        Some("discord")
    } else if host == "mail.google.com" {
        Some("gmail")
    } else {
        None
    }
}

fn canonical_brand_host(brand: &str) -> Option<&'static str> {
    match brand {
        "whatsapp" => Some("web.whatsapp.com"),
        "instagram" => Some("instagram.com"),
        "telegram" => Some("telegram.org"),
        "snapchat" => Some("snapchat.com"),
        "youtube" => Some("youtube.com"),
        "discord" => Some("discord.com"),
        "gmail" => Some("mail.google.com"),
        _ => None,
    }
}

fn embedded_brand_svg_data_url(brand: &str) -> Option<String> {
    let svg = match brand {
        "whatsapp" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#25D366"/><path fill="#fff" d="M32 14c-9.9 0-18 7.9-18 17.7 0 3.1.8 6.1 2.4 8.7L14 50l9.9-2.6c2.5 1.3 5.2 2 8.1 2 9.9 0 18-7.9 18-17.7S41.9 14 32 14zm0 32.2c-2.6 0-5.1-.7-7.3-2l-.5-.3-5.9 1.5 1.6-5.7-.3-.6c-1.4-2.2-2.2-4.8-2.2-7.5 0-8 6.6-14.5 14.6-14.5s14.6 6.5 14.6 14.5S40 46.2 32 46.2zm8-10.8c-.4-.2-2.6-1.3-3-1.4-.4-.2-.7-.2-1 .2s-1.1 1.4-1.4 1.7c-.3.3-.5.3-.9.1s-1.8-.7-3.5-2.1c-1.3-1.1-2.2-2.5-2.4-3-.3-.4 0-.7.2-.9l.7-.8c.2-.3.3-.5.4-.8.1-.3 0-.6-.1-.8-.1-.2-1-2.4-1.4-3.2-.4-.9-.7-.7-1-.7h-.9c-.3 0-.8.1-1.2.6-.4.4-1.6 1.5-1.6 3.8s1.6 4.4 1.9 4.7c.2.3 3.2 4.9 7.8 6.9 1.1.5 1.9.7 2.6.9 1.1.3 2.1.3 2.9.2.9-.1 2.6-1.1 3-2.1.4-1 .4-1.9.3-2.1-.1-.2-.4-.3-.9-.5z"/></svg>"##,
        "instagram" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="ig" x1="0%" y1="100%" x2="100%" y2="0%"><stop offset="0%" stop-color="#F58529"/><stop offset="35%" stop-color="#DD2A7B"/><stop offset="70%" stop-color="#8134AF"/><stop offset="100%" stop-color="#515BD4"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="url(#ig)"/><rect x="15" y="15" width="34" height="34" rx="10" fill="none" stroke="#fff" stroke-width="4"/><circle cx="32" cy="32" r="8" fill="none" stroke="#fff" stroke-width="4"/><circle cx="42.5" cy="21.5" r="2.6" fill="#fff"/></svg>"##,
        "telegram" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#2AABEE"/><path fill="#fff" d="M47.8 18.2 15.6 30.6c-1.8.7-1.7 2.1-.3 2.6l8.2 2.6 19-12c.9-.6 1.7-.3 1 .4L28.1 38l-.6 8.3c.9 0 1.3-.4 1.8-.9l4.2-4.1 8.8 6.5c1.6.9 2.8.4 3.2-1.5l5.4-25.5c.6-2.3-.9-3.4-3.1-2.6z"/></svg>"##,
        "snapchat" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#FFFC00"/><path fill="#fff" stroke="#111" stroke-width="2.4" stroke-linejoin="round" d="M32 14c-6.8 0-11 5.3-11 11.4v4.7c-1 .4-2.3.1-3.1-.3-.8-.3-1.7.1-1.9.9-.2.7.2 1.4 1 1.7 1.2.5 2.7 1 3.6 1.6-.9 2.6-3.7 6.5-8.1 7.6-.8.2-1.2 1-.9 1.7.3.8 1.6 1.4 3.8 1.8.5.1.8.5 1 1.4.2.9.8 1.3 1.7 1.1 1.5-.3 3.4-.3 5.2.6 2 .9 3.6 2.8 8.7 2.8s6.7-1.9 8.7-2.8c1.8-.9 3.7-.9 5.2-.6.9.2 1.5-.2 1.7-1.1.2-.9.5-1.3 1-1.4 2.2-.4 3.5-1 3.8-1.8.3-.7-.1-1.5-.9-1.7-4.4-1.1-7.2-5-8.1-7.6.9-.6 2.4-1.1 3.6-1.6.8-.3 1.2-1 1-1.7-.2-.8-1.1-1.2-1.9-.9-.8.4-2.1.7-3.1.3v-4.7C43 19.3 38.8 14 32 14z"/></svg>"##,
        "youtube" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#FF0000"/><polygon points="26,20 26,44 46,32" fill="#fff"/></svg>"##,
        "discord" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#5865F2"/><path fill="#fff" d="M44.5 21.8c-2.6-1.2-5.4-2-8.3-2.5-.4.7-.8 1.6-1 2.3-3.1-.5-6.2-.5-9.3 0-.3-.7-.7-1.6-1-2.3-2.9.5-5.7 1.3-8.3 2.5C11.4 29.6 10 37.2 10.7 44.7c3.5 2.6 6.9 4.2 10.2 5.2.8-1.1 1.6-2.3 2.2-3.6-1.2-.5-2.4-1-3.5-1.7.3-.2.6-.4.8-.7 6.8 3.2 14.2 3.2 21 0 .3.2.5.5.8.7-1.1.7-2.3 1.2-3.5 1.7.6 1.3 1.4 2.5 2.2 3.6 3.3-1 6.7-2.6 10.2-5.2.9-8.7-1.5-16.2-6.6-22.9zM25.2 40.1c-2 0-3.6-1.8-3.6-4s1.6-4 3.6-4 3.6 1.8 3.6 4-1.6 4-3.6 4zm13.6 0c-2 0-3.6-1.8-3.6-4s1.6-4 3.6-4 3.6 1.8 3.6 4-1.6 4-3.6 4z"/></svg>"##,
        "gmail" => r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#fff"/><path fill="#4285F4" d="M12 46h8V29l-10-7.5V44c0 1.1.9 2 2 2z"/><path fill="#34A853" d="M44 46h8c1.1 0 2-.9 2-2V21.5L44 29v17z"/><path fill="#FBBC04" d="M44 19v10l10-7.5v-3c0-2.5-2.8-3.9-4.8-2.4L44 19z"/><path fill="#EA4335" d="M20 29V19l12 9 12-9v10l-12 9-12-9z"/><path fill="#C5221F" d="M10 18.5v3L20 29V19l-5.2-3.9C12.8 13.6 10 15 10 17.5v1z"/></svg>"##,
        _ => return None,
    };
    Some(format!("data:image/svg+xml;base64,{}", BASE64.encode(svg.as_bytes())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "asks Windows for a real icon and stores it in APPDATA"]
    fn first_pop_up_has_its_icon() {
        let (icons, id) = (IconResolver::new(), "Windows.Defender.SecurityCenter");
        assert!(icons.sender_icon(id, "Windows Security").is_none(), "already stored");
        icons.await_sender_icon(id, "Windows Security");
        assert!(icons.sender_icon(id, "Windows Security").is_some());
    }

    /// Writes the icon of every notification sender on this PC to WINDAI_ICONS, named by its id.
    #[test]
    #[ignore = "reads the notification senders of this PC"]
    fn sender_icons_of_this_pc() {
        let out = PathBuf::from(std::env::var("WINDAI_ICONS").unwrap());
        for id in fs::read_to_string(out.join("ids.txt")).unwrap().lines() {
            let started = std::time::Instant::now();
            let name = crate::notif_watcher::format_app_name(id);
            let icon = extract_sender_icon(id, &normalize_app_key(&name));
            let ms = started.elapsed().as_millis();
            println!("{} {ms} ms {id} | {name}", if icon.is_some() { "ok  " } else { "NONE" });
            if let Some(bytes) = icon.and_then(|u| BASE64.decode(u.split_once(',')?.1).ok()) {
                let name = id.replace(['\\', '/', ':', '!', '{', '}'], "_");
                fs::write(out.join(format!("{name}.png")), bytes).unwrap();
            }
        }
    }

    #[test]
    fn telegram_logo_and_peer_paths() {
        let image = |centre: [u8; 4]| {
            let mut px = [51, 144, 236, 255].repeat(100 * 100);
            let at = (40 * 100 + 60) * 4;
            px[at..at + 4].copy_from_slice(&centre);
            let mut out = Vec::new();
            let mut enc = png::Encoder::new(&mut out, 100, 100);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header().unwrap().write_image_data(&px).unwrap();
            format!("data:image/png;base64,{}", BASE64.encode(out))
        };
        assert!(is_telegram_logo(&image([255; 4])));
        assert!(!is_telegram_logo(&image([51, 144, 236, 255])));
        assert!(!is_telegram_logo("data:image/webp;base64,AAAA"));
        assert!(telegram_avatar_path("-1309472884").is_some());
        for bad in ["", "-", "..", "1/2", "--1"] {
            assert!(telegram_avatar_path(bad).is_none(), "{bad}");
        }
    }
}
