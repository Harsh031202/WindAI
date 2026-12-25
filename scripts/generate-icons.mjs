// Draws resources/*.svg into the PNG and ICO files the app and the installer use.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const RESOURCES_DIR = path.join(ROOT, 'resources');

// The Tauri CLI is already installed and draws SVG, so no image library is needed.
function renderSvg(name, sizes) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'windai-icon-'));
  try {
    const cli = path.join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
    const input = path.join(RESOURCES_DIR, name);
    execFileSync(process.execPath, [cli, 'icon', input, '-o', out, '-p', sizes.join(',')], { cwd: ROOT });
    return sizes.map((size) => ({ size, buffer: fs.readFileSync(path.join(out, `${size}x${size}.png`)) }));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

// Build Windows .ico containing PNG-compressed icon images
function encodeIco(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, buffer } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0; // color palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buffer.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.buffer)]);
}

// The metal shading turns to mud below 48 px, so small sizes have their own brighter, larger drawing.
const small = renderSvg('icon-small.svg', [16, 20, 24, 32, 40]);
const large = renderSvg('icon.svg', [48, 64, 256]);
const [tray16, tray32] = renderSvg('tray.svg', [16, 32]);

fs.writeFileSync(path.join(RESOURCES_DIR, 'tray.png'), tray16.buffer);
fs.writeFileSync(path.join(RESOURCES_DIR, 'tray@2x.png'), tray32.buffer);
fs.writeFileSync(path.join(RESOURCES_DIR, 'icon.png'), large.at(-1).buffer);
fs.writeFileSync(path.join(RESOURCES_DIR, 'icon.ico'), encodeIco([...small, ...large]));

console.log('Generated tray.png, tray@2x.png, icon.png, and icon.ico in resources/');
