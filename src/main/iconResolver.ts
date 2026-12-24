import { app } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_TAB_ICON_CACHE = 64;
const MAX_ICON_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 3500;
const PS_TIMEOUT_MS = 8000;

interface Win32AppHint {
  key: string;
  procNames: string[];
  appPathExes: string[];
  shortcutGlobs: string[];
  staticPaths: string[];
  assetFallbackDirs?: string[];
}

interface AppxHint {
  key: string;
  packagePatterns: string[];
}

const WIN32_HINTS: Win32AppHint[] = [
  {
    key: 'chrome',
    procNames: ['chrome'],
    appPathExes: ['chrome.exe'],
    shortcutGlobs: ['*Google Chrome*.lnk', '*Chrome*.lnk'],
    staticPaths: [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    ],
  },
  {
    key: 'antigravity',
    procNames: ['Antigravity', 'agy'],
    appPathExes: ['Antigravity.exe'],
    shortcutGlobs: ['*Antigravity*.lnk'],
    staticPaths: [
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\antigravity\\Antigravity.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\Antigravity\\Antigravity.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\Google Antigravity\\Antigravity.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity\\Antigravity.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google Antigravity\\Antigravity.exe'),
    ],
    assetFallbackDirs: [
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\antigravity\\resources'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\Google Antigravity\\resources'),
    ],
  },
  {
    key: 'edge',
    procNames: ['msedge'],
    appPathExes: ['msedge.exe'],
    shortcutGlobs: ['*Microsoft Edge*.lnk'],
    staticPaths: [
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ],
  },
  {
    key: 'firefox',
    procNames: ['firefox'],
    appPathExes: ['firefox.exe'],
    shortcutGlobs: ['*Firefox*.lnk'],
    staticPaths: [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mozilla Firefox\\firefox.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Mozilla Firefox\\firefox.exe'),
    ],
  },
  {
    key: 'spotify',
    procNames: ['Spotify'],
    appPathExes: ['Spotify.exe'],
    shortcutGlobs: ['*Spotify*.lnk'],
    staticPaths: [path.join(process.env.APPDATA || '', 'Spotify\\Spotify.exe')],
  },
  {
    key: 'vlc',
    procNames: ['vlc'],
    appPathExes: ['vlc.exe'],
    shortcutGlobs: ['*VLC*.lnk'],
    staticPaths: [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'VideoLAN\\VLC\\vlc.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'VideoLAN\\VLC\\vlc.exe'),
    ],
  },
  {
    key: 'discord',
    procNames: ['Discord'],
    appPathExes: ['Discord.exe'],
    shortcutGlobs: ['*Discord*.lnk'],
    staticPaths: [path.join(process.env.LOCALAPPDATA || '', 'Discord\\Update.exe')],
  },
  {
    key: 'vscode',
    procNames: ['Code'],
    appPathExes: ['Code.exe'],
    shortcutGlobs: ['*Visual Studio Code*.lnk'],
    staticPaths: [
      path.join(process.env.LOCALAPPDATA || '', 'Programs\\Microsoft VS Code\\Code.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft VS Code\\Code.exe'),
    ],
  },
  {
    key: 'explorer',
    procNames: ['explorer'],
    appPathExes: [],
    shortcutGlobs: [],
    staticPaths: ['C:\\Windows\\explorer.exe'],
  },
  {
    key: 'wmplayer',
    procNames: ['wmplayer'],
    appPathExes: ['wmplayer.exe'],
    shortcutGlobs: ['*Windows Media Player*.lnk'],
    staticPaths: [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Media Player\\wmplayer.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Media Player\\wmplayer.exe'),
    ],
  },
  {
    key: 'brave',
    procNames: ['brave'],
    appPathExes: ['brave.exe'],
    shortcutGlobs: ['*Brave*.lnk'],
    staticPaths: [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
    ],
  },
];

const APPX_HINTS: AppxHint[] = [
  { key: 'snipping tool', packagePatterns: ['Microsoft.ScreenSketch'] },
  { key: 'windows security', packagePatterns: ['Microsoft.SecHealthUI'] },
  { key: 'settings', packagePatterns: ['windows.immersivecontrolpanel'] },
  { key: 'whatsapp', packagePatterns: ['5319275A.WhatsAppDesktop', '*WhatsApp*'] },
  { key: 'spotify', packagePatterns: ['SpotifyAB.SpotifyMusic'] },
  { key: 'photos', packagePatterns: ['Microsoft.Windows.Photos'] },
  { key: 'microsoft store', packagePatterns: ['Microsoft.WindowsStore'] },
  { key: 'media player', packagePatterns: ['Microsoft.ZuneMusic'] },
  { key: 'apple music', packagePatterns: ['AppleInc.AppleMusicWin', '*AppleMusic*'] },
  { key: 'discord', packagePatterns: ['*Discord*'] },
];

function runPsStdout(command: string): Promise<string> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve('');
      return;
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { timeout: PS_TIMEOUT_MS, windowsHide: true, maxBuffer: 512 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        resolve(String(stdout || '').trim());
      },
    );
  });
}

function normalizeAppKey(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return '';
  if (lower.includes('antigravity') || lower === 'agy') return 'antigravity';
  if (lower.includes('chrome') || lower.includes('chromium')) return 'chrome';
  if (lower.includes('screensketch') || lower.includes('snipping')) return 'snipping tool';
  if (lower.includes('sechealthui') || lower.includes('security') || lower.includes('defender')) {
    return 'windows security';
  }
  if (lower.includes('immersivecontrolpanel') || lower === 'settings' || lower === 'systemsettings') {
    return 'settings';
  }
  if (lower.includes('explorer')) return 'explorer';
  if (lower.includes('whatsapp')) return 'whatsapp';
  if (lower.includes('discord')) return 'discord';
  if (lower.includes('spotify')) return 'spotify';
  if (lower.includes('vlc')) return 'vlc';
  if (lower.includes('msedge') || lower === 'edge') return 'edge';
  if (lower.includes('firefox')) return 'firefox';
  if (lower.includes('brave')) return 'brave';
  if (lower.includes('vscode') || lower.includes('visual studio code') || lower === 'code') return 'vscode';
  if (lower.includes('applemusic') || lower.includes('apple music')) return 'apple music';
  if (lower.includes('zunemusic') || lower.includes('media player')) return 'media player';
  if (lower.includes('wmplayer')) return 'wmplayer';
  if (lower.includes('store')) return 'microsoft store';
  if (lower.includes('photos')) return 'photos';
  return lower.replace(/[^a-z0-9._ -]/g, '').trim();
}

function findBestAppxLogoPng(installDir: string, relLogoPath: string): string | null {
  if (!installDir || !existsSync(installDir)) return null;
  const cleanedRel = relLogoPath.replace(/^[/\\]+/, '');
  const fullGuess = path.join(installDir, cleanedRel);
  const assetDir = path.dirname(fullGuess);
  if (!existsSync(assetDir)) return null;

  const baseName = path.basename(fullGuess, path.extname(fullGuess)).toLowerCase();
  let files: string[];
  try {
    files = readdirSync(assetDir);
  } catch {
    return null;
  }

  const candidates = files
    .filter((f) => {
      const lower = f.toLowerCase();
      return (
        lower.endsWith('.png') &&
        (lower === `${baseName}.png` || lower.startsWith(`${baseName}.`))
      );
    })
    .map((f) => {
      const lower = f.toLowerCase();
      let score = 0;
      if (lower.includes('altform-lightunplated')) score += 40;
      if (lower.includes('altform-unplated')) score += 50;
      if (lower.includes('targetsize-48')) score += 100;
      else if (lower.includes('targetsize-64')) score += 95;
      else if (lower.includes('targetsize-32')) score += 88;
      else if (lower.includes('targetsize-256')) score += 82;
      else if (lower.includes('targetsize-96')) score += 80;
      else if (lower.includes('scale-200')) score += 70;
      else if (lower.includes('scale-150')) score += 62;
      else if (lower.includes('scale-125')) score += 55;
      else if (lower.includes('scale-100')) score += 45;
      if (lower.includes('contrast-')) score -= 100;
      return { file: path.join(assetDir, f), score };
    })
    .sort((a, b) => b.score - a.score);

  return candidates[0]?.file ?? (existsSync(fullGuess) ? fullGuess : null);
}

function findFallbackAssetIcon(dirs: string[] | undefined): string | null {
  if (!dirs) return null;
  const preferred = ['icon.png', 'logo.png', 'app.png', 'icon.ico'];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of preferred) {
      const full = path.join(dir, name);
      if (existsSync(full)) return full;
    }
    try {
      const nested = path.join(dir, 'app.asar.unpacked');
      if (existsSync(nested)) {
        for (const name of preferred) {
          const full = path.join(nested, name);
          if (existsSync(full)) return full;
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export class IconResolver {
  private readonly cacheDir: string;
  private readonly memoryCache = new Map<string, string>();
  private readonly missingKeys = new Set<string>();
  private readonly inFlight = new Map<string, Promise<string | null>>();
  private readonly tabIconCache = new Map<string, string>();
  private readonly tabIconInFlight = new Map<string, Promise<string | null>>();
  private readonly onReadyCallbacks: Array<() => void> = [];

  constructor() {
    this.cacheDir = path.join(app.getPath('userData'), 'icon-cache');
    try {
      mkdirSync(this.cacheDir, { recursive: true });
    } catch {
      // ignore
    }
  }

  onIconReady(cb: () => void): void {
    this.onReadyCallbacks.push(cb);
  }

  private notifyReady(): void {
    for (const cb of this.onReadyCallbacks) {
      try {
        cb();
      } catch {
        // ignore listener failure
      }
    }
  }

  private getDiskPath(key: string): string {
    const safe = createHash('sha1').update(key).digest('hex').slice(0, 16);
    return path.join(this.cacheDir, `${safe}.dataurl`);
  }

  private readDiskCache(key: string): string | null {
    const file = this.getDiskPath(key);
    try {
      if (!existsSync(file)) return null;
      const content = readFileSync(file, 'utf8').trim();
      if (content.startsWith('data:image/')) {
        return content;
      }
    } catch {
      // ignore
    }
    return null;
  }

  private writeDiskCache(key: string, dataUrl: string): void {
    try {
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(this.getDiskPath(key), dataUrl, 'utf8');
    } catch {
      // ignore
    }
  }

  getCachedAppIcon(appHint: string): string | null {
    const key = normalizeAppKey(appHint);
    if (!key) return null;
    const hit = this.memoryCache.get(key);
    if (hit) return hit;
    const disk = this.readDiskCache(key);
    if (disk) {
      this.memoryCache.set(key, disk);
      return disk;
    }
    return null;
  }

  getCachedTabIcon(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('data:image/')) return trimmed;
    const hit = this.tabIconCache.get(trimmed);
    if (hit) {
      this.tabIconCache.delete(trimmed);
      this.tabIconCache.set(trimmed, hit);
      return hit;
    }
    return null;
  }

  prewarm(): void {
    void Promise.all([
      this.resolveAppIcon('chrome'),
      this.resolveAppIcon('antigravity'),
      this.resolveAppIcon('snipping tool'),
    ]).then(() => {
      this.notifyReady();
    });
  }

  resolveAppIcon(appHint: string): Promise<string | null> {
    const key = normalizeAppKey(appHint);
    if (!key) return Promise.resolve(null);

    const cached = this.getCachedAppIcon(key);
    if (cached) return Promise.resolve(cached);
    if (this.missingKeys.has(key)) return Promise.resolve(null);

    const existingPromise = this.inFlight.get(key);
    if (existingPromise) return existingPromise;

    const promise = this.extractAppIcon(key)
      .then((dataUrl) => {
        this.inFlight.delete(key);
        if (dataUrl) {
          this.memoryCache.set(key, dataUrl);
          this.writeDiskCache(key, dataUrl);
          this.notifyReady();
          return dataUrl;
        }
        this.missingKeys.add(key);
        return null;
      })
      .catch(() => {
        this.inFlight.delete(key);
        this.missingKeys.add(key);
        return null;
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  resolveTabIcon(rawUrl: string | null | undefined): Promise<string | null> {
    if (!rawUrl || typeof rawUrl !== 'string') return Promise.resolve(null);
    const trimmed = rawUrl.trim();
    if (!trimmed) return Promise.resolve(null);
    if (trimmed.startsWith('data:image/')) return Promise.resolve(trimmed);

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return Promise.resolve(null);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return Promise.resolve(null);
    }

    const cached = this.getCachedTabIcon(trimmed);
    if (cached) return Promise.resolve(cached);

    const existing = this.tabIconInFlight.get(trimmed);
    if (existing) return existing;

    const promise = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(trimmed, {
          signal: controller.signal,
          headers: { Accept: 'image/png,image/webp,image/svg+xml,image/x-icon,image/*;q=0.8' },
        });
        if (!res.ok) return null;
        const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (ct && !ct.startsWith('image/')) return null;
        const buf = await res.arrayBuffer();
        if (buf.byteLength === 0 || buf.byteLength > MAX_ICON_BYTES) return null;
        const mime = ct || (trimmed.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
        const dataUrl = `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;

        if (this.tabIconCache.has(trimmed)) this.tabIconCache.delete(trimmed);
        this.tabIconCache.set(trimmed, dataUrl);
        if (this.tabIconCache.size > MAX_TAB_ICON_CACHE) {
          const oldest = this.tabIconCache.keys().next().value;
          if (oldest !== undefined) this.tabIconCache.delete(oldest);
        }
        this.notifyReady();
        return dataUrl;
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
        this.tabIconInFlight.delete(trimmed);
      }
    })();

    this.tabIconInFlight.set(trimmed, promise);
    return promise;
  }

  private async extractFromExe(exePath: string): Promise<string | null> {
    if (!exePath || !existsSync(exePath)) return null;
    try {
      const icon = await app.getFileIcon(exePath, { size: 'large' });
      if (!icon || icon.isEmpty()) return null;
      const dataUrl = icon.toDataURL();
      return dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : null;
    } catch {
      return null;
    }
  }

  private async extractAppIcon(key: string): Promise<string | null> {
    // 1. Check Win32 static paths first (instant, zero PowerShell spawn)
    const winHint = WIN32_HINTS.find((h) => h.key === key);
    if (winHint) {
      for (const candidate of winHint.staticPaths) {
        if (candidate && existsSync(candidate)) {
          const dataUrl = await this.extractFromExe(candidate);
          if (dataUrl) return dataUrl;
        }
      }
    }

    // 2. Try UWP / MSIX Appx package logos for Store/Windows apps
    const appxHint = APPX_HINTS.find((h) => h.key === key);
    if (appxHint) {
      const appxIcon = await this.extractAppxLogo(appxHint.packagePatterns);
      if (appxIcon) return appxIcon;
    }

    // 3. Dynamic Win32 path lookup (running process -> App Paths registry -> Start Menu .lnk)
    const exePath = await this.lookupWin32ExeViaPs(winHint, key);
    if (exePath && existsSync(exePath)) {
      const dataUrl = await this.extractFromExe(exePath);
      if (dataUrl) return dataUrl;
      if (winHint?.assetFallbackDirs) {
        const assetFile = findFallbackAssetIcon(winHint.assetFallbackDirs);
        if (assetFile) return this.readImageFileAsDataUrl(assetFile);
      }
    }

    if (winHint?.assetFallbackDirs) {
      const assetFile = findFallbackAssetIcon(winHint.assetFallbackDirs);
      if (assetFile) return this.readImageFileAsDataUrl(assetFile);
    }

    return null;
  }

  private async lookupWin32ExeViaPs(hint: Win32AppHint | undefined, fallbackKey: string): Promise<string | null> {
    const procList = (hint?.procNames ?? [fallbackKey])
      .filter((s) => /^[a-zA-Z0-9._ -]+$/.test(s))
      .map((s) => `'${s.replace(/'/g, "''")}'`)
      .join(',');
    const regExes = (hint?.appPathExes ?? [`${fallbackKey}.exe`])
      .filter((s) => /^[a-zA-Z0-9._ -]+$/.test(s))
      .map((s) => `'${s.replace(/'/g, "''")}'`)
      .join(',');
    const lnkGlobs = (hint?.shortcutGlobs ?? [`*${fallbackKey}*.lnk`])
      .filter((s) => /^[a-zA-Z0-9._ *-]+$/.test(s))
      .map((s) => `'${s.replace(/'/g, "''")}'`)
      .join(',');

    const script = `
$ErrorActionPreference='SilentlyContinue'
$procs=@(${procList})
foreach($n in $procs){
  $p=(Get-Process -Name $n | Where-Object {$_.Path} | Select-Object -First 1).Path
  if($p -and (Test-Path $p)){ Write-Output $p; exit 0 }
}
$exes=@(${regExes})
foreach($e in $exes){
  foreach($root in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\')){
    $v=(Get-ItemProperty ($root+$e)).'(default)'
    if($v){ $v=$v.Trim('"'); if(Test-Path $v){ Write-Output $v; exit 0 } }
  }
}
$sh=New-Object -ComObject WScript.Shell
$roots=@([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('CommonPrograms'))
$globs=@(${lnkGlobs})
foreach($r in $roots){
  if(-not $r -or -not (Test-Path $r)){ continue }
  foreach($g in $globs){
    $lnk=Get-ChildItem -Path $r -Recurse -Filter $g | Select-Object -First 1
    if($lnk){
      $t=$sh.CreateShortcut($lnk.FullName).TargetPath
      if($t -and (Test-Path $t)){ Write-Output $t; exit 0 }
    }
  }
}
`;
    const out = await runPsStdout(script);
    const firstLine = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return firstLine && existsSync(firstLine) ? firstLine : null;
  }

  private async extractAppxLogo(patterns: string[]): Promise<string | null> {
    const safePatterns = patterns
      .filter((p) => /^[a-zA-Z0-9.*_-]+$/.test(p))
      .map((p) => `'${p}'`)
      .join(',');
    if (!safePatterns) return null;

    const script = `
$ErrorActionPreference='SilentlyContinue'
foreach($pat in @(${safePatterns})){
  $pkg=Get-AppxPackage -Name $pat | Sort-Object Version -Descending | Select-Object -First 1
  if($pkg -and $pkg.InstallLocation -and (Test-Path (Join-Path $pkg.InstallLocation 'AppxManifest.xml'))){
    [xml]$m=Get-Content (Join-Path $pkg.InstallLocation 'AppxManifest.xml')
    $logo=$null
    $appNode=$m.Package.Applications.Application | Select-Object -First 1
    if($appNode -and $appNode.VisualElements){
      $logo=$appNode.VisualElements.Square44x44Logo
      if(-not $logo){ $logo=$appNode.VisualElements.Square150x150Logo }
    }
    if(-not $logo){ $logo=$m.Package.Properties.Logo }
    if($logo){ Write-Output ($pkg.InstallLocation + '|' + $logo); exit 0 }
  }
}
`;
    const out = await runPsStdout(script);
    if (!out || !out.includes('|')) return null;
    const [installLoc, relLogo] = out.split(/\r?\n/)[0].split('|');
    if (!installLoc || !relLogo) return null;

    const bestPng = findBestAppxLogoPng(installLoc.trim(), relLogo.trim());
    if (!bestPng) return null;
    return this.readImageFileAsDataUrl(bestPng);
  }

  private readImageFileAsDataUrl(filePath: string): string | null {
    try {
      const buf = readFileSync(filePath);
      if (buf.length === 0 || buf.length > MAX_ICON_BYTES) return null;
      const ext = path.extname(filePath).toLowerCase();
      const mime = ext === '.ico' ? 'image/x-icon' : ext === '.svg' ? 'image/svg+xml' : 'image/png';
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      return null;
    }
  }
}

export const defaultIconFallbackNote = os.platform();
