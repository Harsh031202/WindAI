import { spawnSync } from 'node:child_process';
import {
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = path.resolve(__dirname, '..');
const INSTALLER_DIR = path.join(ROOT_DIR, 'installer');
const VENDOR_DIR = path.join(INSTALLER_DIR, 'vendor');
const HOST_DIR = path.join(INSTALLER_DIR, 'host');
const UI_DIST_INDEX = path.join(INSTALLER_DIR, 'dist-ui', 'index.html');
const UI_ASSETS_DIR = path.join(INSTALLER_DIR, 'src', 'renderer', 'src', 'assets');
const RELEASE_EXE = path.join(ROOT_DIR, 'src-tauri', 'target', 'release', 'windai.exe');
const RESOURCES_SRC_DIR = path.join(ROOT_DIR, 'resources');
const BRIDGE_SRC_DIR = path.join(ROOT_DIR, 'chrome-island-bridge');
const ICON_PATH = path.join(RESOURCES_SRC_DIR, 'icon.ico');

const STAGING_DIR = path.join(INSTALLER_DIR, '.staging');
const BUILD_TMP_DIR = path.join(INSTALLER_DIR, '.build');
const PAYLOAD_7Z = path.join(BUILD_TMP_DIR, 'payload.7z');
const HOST_EXE = path.join(BUILD_TMP_DIR, 'WindAI-Setup-Host.exe');
const VERSION_CS = path.join(BUILD_TMP_DIR, 'VersionInfo.cs');
const OUTPUT_DIR = path.join(ROOT_DIR, 'dist-setup');
const OUTPUT_SETUP_EXE = path.join(OUTPUT_DIR, 'WindAI-Setup.exe');

const FX_DIR = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
const CSC_EXE = path.join(FX_DIR, 'csc.exe');
const WPF_DIR = path.join(FX_DIR, 'WPF');
const TRAILER_MAGIC = 'WINDAI7Z';
const RESOURCE_FILES = ['greetings.txt', 'island-mcp.mjs', 'voice-licenses.txt'];
// Read from the folder: Chrome rejects the whole extension if one file its manifest names is missing.
const BRIDGE_FILES = readdirSync(BRIDGE_SRC_DIR).filter(
  (name) => name === 'manifest.json' || name.endsWith('.js'),
);
const MANIFEST_FILENAME = 'install-manifest.json';

function run(cmd, args, cwd = ROOT_DIR, useShell = false) {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: useShell,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function measureDir(dirPath) {
  let totalBytes = 0;
  let fileCount = 0;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = measureDir(full);
      totalBytes += sub.totalBytes;
      fileCount += sub.fileCount;
    } else if (entry.isFile()) {
      totalBytes += statSync(full).size;
      fileCount += 1;
    }
  }
  return { totalBytes, fileCount };
}

function toSafeRelativePosix(baseDir, targetPath) {
  const rel = path.relative(baseDir, targetPath).split(path.sep).join('/');
  if (!rel || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel) || rel.split('/').includes('..')) {
    throw new Error(`Unsafe relative path in staging manifest: ${rel}`);
  }
  return rel;
}

function buildInstallManifest(stagingDir, appVersion) {
  const files = [];
  const directories = [];

  function walk(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = toSafeRelativePosix(stagingDir, fullPath);
      if (entry.isDirectory()) {
        directories.push(relPosix);
        walk(fullPath);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower === 'uninstall.cmd' || lower === 'uninstall.ps1') {
          throw new Error(`Legacy unsafe script found in staging: ${relPosix}`);
        }
        files.push(relPosix);
      }
    }
  }

  walk(stagingDir);

  return {
    schemaVersion: 1,
    app: 'WindAI',
    appVersion,
    files,
    directories,
  };
}

function assertExists(targetPath, label) {
  if (!existsSync(targetPath)) {
    throw new Error(`Missing required file: ${label} (${targetPath})`);
  }
}

function toFourPartVersion(semver) {
  const parts = String(semver || '1.0.0')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((p) => {
      const n = Number.parseInt(p, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
  while (parts.length < 3) parts.push(0);
  return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
}

function countFilesInArchive(path7za, archivePath) {
  const res = spawnSync(path7za, ['l', '-slt', archivePath], {
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`Failed to inspect payload archive (${res.status}): ${res.stderr}`);
  }
  let fileCount = 0;
  let inListing = false;
  let inEntry = false;
  let isDir = false;
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!inListing) {
      if (line === '----------') inListing = true;
      continue;
    }
    if (line.startsWith('Path = ')) {
      if (inEntry && !isDir) fileCount += 1;
      inEntry = true;
      isDir = false;
    } else if (line.startsWith('Attributes = ')) {
      if (line.includes('D')) isDir = true;
    } else if (line.startsWith('Folder = +')) {
      isDir = true;
    }
  }
  if (inEntry && !isDir) fileCount += 1;
  return fileCount;
}

async function appendPayloadWithTrailer(hostExePath, payloadPath, outputPath) {
  const hostSize = statSync(hostExePath).size;
  const payloadSize = statSync(payloadPath).size;

  const trailer = Buffer.alloc(24);
  trailer.write(TRAILER_MAGIC, 0, 8, 'ascii');
  trailer.writeBigInt64LE(BigInt(hostSize), 8);
  trailer.writeBigInt64LE(BigInt(payloadSize), 16);

  const out = createWriteStream(outputPath);
  await new Promise((resolve, reject) => {
    out.on('error', reject);
    const s1 = createReadStream(hostExePath);
    s1.on('error', reject);
    s1.on('end', () => {
      const s2 = createReadStream(payloadPath);
      s2.on('error', reject);
      s2.on('end', () => {
        out.write(trailer, (err) => {
          if (err) return reject(err);
          out.end(resolve);
        });
      });
      s2.pipe(out, { end: false });
    });
    s1.pipe(out, { end: false });
  });

  return {
    hostSize,
    payloadSize,
    totalSize: statSync(outputPath).size,
  };
}

function fmtMb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function extractOfficialIconPng(candidates, destPng, label) {
  const exePath = candidates.find((p) => p && existsSync(p));
  if (!exePath) {
    if (existsSync(destPng)) {
      console.log(`Using existing ${label} icon asset: ${destPng}`);
      return;
    }
    throw new Error(`Could not locate ${label} executable to extract official logo.`);
  }

  mkdirSync(path.dirname(destPng), { recursive: true });
  const psScript = `
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class IconUtil {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern uint PrivateExtractIcons(string lpszFile, int nIconIndex, int cxIcon, int cyIcon, IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);
    [DllImport("user32.dll")]
    public static extern bool DestroyIcon(IntPtr hIcon);
    public static Bitmap ExtractHighRes(string path, int size) {
        IntPtr[] handles = new IntPtr[1];
        uint[] ids = new uint[1];
        uint count = PrivateExtractIcons(path, 0, size, size, handles, ids, 1, 0);
        if (count > 0 && handles[0] != IntPtr.Zero) {
            try {
                using (Icon ic = Icon.FromHandle(handles[0])) {
                    return new Bitmap(ic.ToBitmap());
                }
            } finally {
                DestroyIcon(handles[0]);
            }
        }
        using (Icon assoc = Icon.ExtractAssociatedIcon(path)) {
            return assoc != null ? new Bitmap(assoc.ToBitmap()) : null;
        }
    }
}
"@
$bmp = [IconUtil]::ExtractHighRes('${exePath.replace(/'/g, "''")}', 128)
if ($null -eq $bmp) { throw "Icon extraction returned null" }
try {
    $bmp.Save('${destPng.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
    $bmp.Dispose()
}
`;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    { encoding: 'utf-8' },
  );
  if (res.status !== 0 || !existsSync(destPng)) {
    throw new Error(`Failed to extract ${label} icon from ${exePath}: ${res.stderr || res.stdout}`);
  }
  console.log(`Extracted official ${label} icon (${statSync(destPng).size} bytes) -> ${destPng}`);
}

async function main() {
  const rootPkg = JSON.parse(readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
  const appVersion = rootPkg.version || '1.0.0';
  const path7za = require('7zip-bin').path7za;

  assertExists(CSC_EXE, '.NET Framework 4.8 C# compiler (csc.exe)');
  assertExists(path7za, '7za.exe from 7zip-bin');
  assertExists(ICON_PATH, 'application icon');
  assertExists(path.join(VENDOR_DIR, 'WebView2Loader.dll'), 'WebView2Loader.dll');
  assertExists(
    path.join(VENDOR_DIR, 'Microsoft.Web.WebView2.Core.dll'),
    'Microsoft.Web.WebView2.Core.dll',
  );
  assertExists(
    path.join(VENDOR_DIR, 'Microsoft.Web.WebView2.Wpf.dll'),
    'Microsoft.Web.WebView2.Wpf.dll',
  );

  console.log('=== Step 1/5: Building WindAI Tauri v2 release binary ===');
  // Rust writes source paths into the exe; without this they show the builder's Windows user name.
  process.env.CARGO_ENCODED_RUSTFLAGS = `--remap-path-prefix=${homedir()}=~`;
  run('npm', ['run', 'tauri', '--', 'build', '--no-bundle'], ROOT_DIR, true);

  assertExists(RELEASE_EXE, 'Tauri release executable (windai.exe)');
  if (readFileSync(RELEASE_EXE).includes(homedir())) {
    throw new Error('windai.exe still contains the path of your user folder');
  }
  for (const file of RESOURCE_FILES) {
    assertExists(path.join(RESOURCES_SRC_DIR, file), `resources/${file}`);
  }
  for (const file of BRIDGE_FILES) {
    assertExists(path.join(BRIDGE_SRC_DIR, file), `chrome-island-bridge/${file}`);
  }

  console.log('\n=== Step 2/5: Staging compact Tauri payload (no Electron / no PowerShell) ===');
  rmSync(STAGING_DIR, { recursive: true, force: true });
  rmSync(BUILD_TMP_DIR, { recursive: true, force: true });
  mkdirSync(STAGING_DIR, { recursive: true });
  mkdirSync(BUILD_TMP_DIR, { recursive: true });
  mkdirSync(OUTPUT_DIR, { recursive: true });

  cpSync(RELEASE_EXE, path.join(STAGING_DIR, 'windai.exe'));

  const resDestDir = path.join(STAGING_DIR, 'resources');
  mkdirSync(resDestDir, { recursive: true });
  for (const file of RESOURCE_FILES) {
    cpSync(path.join(RESOURCES_SRC_DIR, file), path.join(resDestDir, file));
  }

  const bridgeDestDir = path.join(STAGING_DIR, 'chrome-island-bridge');
  mkdirSync(bridgeDestDir, { recursive: true });
  for (const file of BRIDGE_FILES) {
    cpSync(path.join(BRIDGE_SRC_DIR, file), path.join(bridgeDestDir, file));
  }

  const manifest = buildInstallManifest(STAGING_DIR, appVersion);
  const manifestPath = path.join(STAGING_DIR, MANIFEST_FILENAME);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');

  const stagingStats = measureDir(STAGING_DIR);
  const expectedFileCount = 1 + RESOURCE_FILES.length + BRIDGE_FILES.length + 1;
  if (stagingStats.fileCount !== expectedFileCount) {
    throw new Error(
      `Staging file count mismatch: expected ${expectedFileCount}, got ${stagingStats.fileCount}`,
    );
  }
  console.log(
    `Staging verified: ${stagingStats.fileCount} files (windai.exe + ${RESOURCE_FILES.length} resources + ${BRIDGE_FILES.length} chrome-island-bridge + ${MANIFEST_FILENAME}), ${fmtMb(stagingStats.totalBytes)} MB uncompressed`,
  );

  console.log('\n=== Step 3/5: Compressing payload with 7-Zip LZMA2 Ultra solid ===');
  run(
    path7za,
    ['a', '-t7z', '-m0=lzma2', '-mx=9', '-mfb=64', '-md=64m', '-ms=on', PAYLOAD_7Z, '.\\*'],
    STAGING_DIR,
    false,
  );
  rmSync(STAGING_DIR, { recursive: true, force: true });

  const archivedCount = countFilesInArchive(path7za, PAYLOAD_7Z);
  if (archivedCount !== expectedFileCount) {
    throw new Error(
      `Archive file count mismatch: expected ${expectedFileCount}, found ${archivedCount} in payload.7z`,
    );
  }
  const payloadSize = statSync(PAYLOAD_7Z).size;
  console.log(
    `payload.7z verified: ${archivedCount}/${expectedFileCount} files, ${fmtMb(payloadSize)} MB (${((1 - payloadSize / stagingStats.totalBytes) * 100).toFixed(1)}% smaller)`,
  );

  console.log('\n=== Step 4/5: Extracting official logos & building single-file React installer UI ===');
  extractOfficialIconPng(
    [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ],
    path.join(UI_ASSETS_DIR, 'chrome-official.png'),
    'Chrome',
  );
  extractOfficialIconPng(
    [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'Antigravity.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Google Antigravity', 'Antigravity.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'Antigravity.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google Antigravity', 'Antigravity.exe'),
    ],
    path.join(UI_ASSETS_DIR, 'antigravity-official.png'),
    'Antigravity',
  );

  const installerPkgPath = path.join(INSTALLER_DIR, 'package.json');
  const installerPkg = JSON.parse(readFileSync(installerPkgPath, 'utf-8'));
  if (installerPkg.version !== appVersion) {
    installerPkg.version = appVersion;
    writeFileSync(installerPkgPath, `${JSON.stringify(installerPkg, null, 2)}\n`, 'utf-8');
  }

  run('npx', ['tsc', '-p', 'tsconfig.json', '--noEmit'], INSTALLER_DIR, true);
  run('npx', ['vite', 'build', '--config', 'vite.config.ts'], INSTALLER_DIR, true);
  assertExists(UI_DIST_INDEX, 'single-file installer UI index.html');
  console.log(`Built single-file UI: ${fmtMb(statSync(UI_DIST_INDEX).size)} MB`);

  console.log('\n=== Step 5/5: Compiling native WPF WebView2 host & assembling WindAI-Setup.exe ===');
  const fourPartVersion = toFourPartVersion(appVersion);
  writeFileSync(
    VERSION_CS,
    [
      'using System.Reflection;',
      `[assembly: AssemblyVersion("${fourPartVersion}")]`,
      `[assembly: AssemblyFileVersion("${fourPartVersion}")]`,
      `[assembly: AssemblyInformationalVersion("${appVersion}")]`,
      '',
    ].join('\n'),
    'utf-8',
  );

  const cscArgs = [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    `/out:${HOST_EXE}`,
    `/win32icon:${ICON_PATH}`,
    `/win32manifest:${path.join(HOST_DIR, 'app.manifest')}`,
    `/r:${path.join(WPF_DIR, 'PresentationCore.dll')}`,
    `/r:${path.join(WPF_DIR, 'PresentationFramework.dll')}`,
    `/r:${path.join(WPF_DIR, 'WindowsBase.dll')}`,
    `/r:${path.join(FX_DIR, 'System.Xaml.dll')}`,
    `/r:${path.join(FX_DIR, 'System.Drawing.dll')}`,
    `/r:${path.join(FX_DIR, 'System.Windows.Forms.dll')}`,
    `/r:${path.join(FX_DIR, 'System.Web.Extensions.dll')}`,
    `/r:${path.join(VENDOR_DIR, 'Microsoft.Web.WebView2.Core.dll')}`,
    `/r:${path.join(VENDOR_DIR, 'Microsoft.Web.WebView2.Wpf.dll')}`,
    `/resource:${path.join(VENDOR_DIR, 'WebView2Loader.dll')},WebView2Loader.dll`,
    `/resource:${path.join(VENDOR_DIR, 'Microsoft.Web.WebView2.Core.dll')},Microsoft.Web.WebView2.Core.dll`,
    `/resource:${path.join(VENDOR_DIR, 'Microsoft.Web.WebView2.Wpf.dll')},Microsoft.Web.WebView2.Wpf.dll`,
    `/resource:${path7za},7za.exe`,
    `/resource:${UI_DIST_INDEX},index.html`,
    path.join(HOST_DIR, 'SetupHost.cs'),
    VERSION_CS,
  ];
  run(CSC_EXE, cscArgs, ROOT_DIR, false);

  if (existsSync(OUTPUT_SETUP_EXE)) {
    rmSync(OUTPUT_SETUP_EXE, { force: true });
  }
  const sizes = await appendPayloadWithTrailer(HOST_EXE, PAYLOAD_7Z, OUTPUT_SETUP_EXE);
  rmSync(BUILD_TMP_DIR, { recursive: true, force: true });

  console.log('\n=== Build Complete ===');
  console.log(`Output:         ${OUTPUT_SETUP_EXE}`);
  console.log(`Total size:     ${fmtMb(sizes.totalSize)} MB`);
  console.log(`Native host:    ${fmtMb(sizes.hostSize)} MB`);
  console.log(`LZMA2 payload:  ${fmtMb(sizes.payloadSize)} MB (${archivedCount} files)`);
  console.log(`Release exe:    ${fmtMb(statSync(RELEASE_EXE).size)} MB`);
}

main().catch((err) => {
  console.error('\nbuild:setup FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
