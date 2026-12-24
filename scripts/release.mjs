// Builds the setup file for the version in package.json, signs it, and writes the latest.json
// that installed copies of WindAI read from the newest GitHub release.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO = 'https://github.com/Harsh031202/WindAI';
const KEY = path.join(homedir(), '.tauri', 'windai.key');
const SETUP = path.join(ROOT, 'dist-setup', 'WindAI-Setup.exe');
const LATEST = path.join(ROOT, 'dist-setup', 'latest.json');

if (!existsSync(KEY)) {
  console.error(`Missing the signing key ${KEY}. Installed copies only accept updates signed with it.`);
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// People see 1.1 for 1.1.0. The update check itself needs all three numbers.
const shown = version.replace(/\.0$/, '');

execFileSync('node', [path.join(ROOT, 'scripts', 'build-setup.mjs')], { cwd: ROOT, stdio: 'inherit' });

// An exe that reports an older version would be offered the same update forever.
const built = execFileSync(
  'powershell',
  ['-NoProfile', '-Command', "(Get-Item 'src-tauri/target/release/windai.exe').VersionInfo.ProductVersion"],
  { cwd: ROOT, encoding: 'utf8' },
).trim();
if (built !== version) {
  console.error(`windai.exe says it is version ${built}, but package.json says ${version}.`);
  process.exit(1);
}

const sigFile = `${SETUP}.sig`;
rmSync(sigFile, { force: true });
const signed = spawnSync('npx', ['tauri', 'signer', 'sign', `"${SETUP}"`], {
  cwd: ROOT,
  shell: true,
  encoding: 'utf8',
  env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PATH: KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' },
});
if (signed.status !== 0 || !existsSync(sigFile)) {
  console.error('Signing failed:', signed.stderr || signed.stdout);
  process.exit(1);
}

writeFileSync(
  LATEST,
  `${JSON.stringify(
    {
      version,
      pub_date: new Date().toISOString(),
      platforms: {
        'windows-x86_64': {
          signature: readFileSync(sigFile, 'utf8').trim(),
          url: `${REPO}/releases/download/v${shown}/WindAI-Setup.exe`,
        },
      },
    },
    null,
    2,
  )}\n`,
);
rmSync(sigFile);

console.log(`
Version ${shown} is ready. Publish it at ${REPO}/releases/new
  Tag:   v${shown}
  Files: ${SETUP}
         ${LATEST}
Both files are needed, and it must not be marked as a pre-release.`);
