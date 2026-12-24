import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const RESOURCES_DIR = path.resolve(process.cwd(), 'resources');
fs.mkdirSync(RESOURCES_DIR, { recursive: true });

// CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// Signed distance to a rounded rectangle centered at (0, 0)
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = a / 255;
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

// Monochrome Dynamic Island tray icon (crisp white capsule with subtle dark halo for dark/light taskbars)
function renderTrayIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const s = size;
  const cx = (s - 1) / 2;
  const cy = (s - 1) / 2;
  const halfW = s * 0.42;
  const halfH = s * 0.22;
  const radius = halfH;

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = sdRoundedBox(dx, dy, halfW, halfH, radius);
      const idx = (y * s + x) * 4;

      // Subtle dark outline halo (ensures contrast on light Windows taskbars)
      const haloAlpha = 1 - smoothstep(0.0, 1.35, dist);
      if (haloAlpha > 0) {
        blendPixel(rgba, idx, 0, 0, 0, Math.round(haloAlpha * 95));
      }

      // Crisp monochrome white outer capsule
      const fillAlpha = 1 - smoothstep(-0.6, 0.55, dist);
      if (fillAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, Math.round(fillAlpha * 245));
      }

      // Subtle dark inner cutout on left for Dynamic Island optical sensor look
      const dotDx = dx + halfW * 0.44;
      const dotDy = dy;
      const dotDist = Math.hypot(dotDx, dotDy) - s * 0.075;
      const cutAlpha = 1 - smoothstep(-0.5, 0.5, dotDist);
      if (cutAlpha > 0 && fillAlpha > 0) {
        blendPixel(rgba, idx, 18, 18, 20, Math.round(cutAlpha * fillAlpha * 220));
      }
    }
  }
  return encodePng(size, size, rgba);
}

// App icon: matte OLED squircle (#000000) + subtle machined rim + Dynamic Island pill inside
function renderAppIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const margin = size * 0.07;
  const boxHalf = size / 2 - margin;
  const boxRadius = size * 0.22;

  const pillHalfW = size * 0.29;
  const pillHalfH = size * 0.115;
  const pillRadius = pillHalfH;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const idx = (y * size + x) * 4;

      const boxDist = sdRoundedBox(dx, dy, boxHalf, boxHalf, boxRadius);
      const boxAlpha = 1 - smoothstep(-0.7, 0.7, boxDist);
      if (boxAlpha <= 0) continue;

      // Pure OLED black base
      blendPixel(rgba, idx, 8, 8, 10, Math.round(boxAlpha * 255));

      // Subtle machined rim around the squircle
      const rimWidth = Math.max(1, size * 0.025);
      const rimDist = Math.abs(boxDist + rimWidth * 0.5);
      const rimAlpha = 1 - smoothstep(0, rimWidth * 0.9, rimDist);
      if (rimAlpha > 0) {
        const topHighlight = dy < 0 ? 0.18 : 0.1;
        blendPixel(rgba, idx, 255, 255, 255, Math.round(rimAlpha * boxAlpha * 255 * topHighlight));
      }

      // Centered bright Dynamic Island pill
      const pillDist = sdRoundedBox(dx, dy, pillHalfW, pillHalfH, pillRadius);
      const pillAlpha = 1 - smoothstep(-0.65, 0.65, pillDist);
      if (pillAlpha > 0) {
        blendPixel(rgba, idx, 245, 245, 247, Math.round(pillAlpha * 245));
      }

      // Left indicator dot inside pill (#0A84FF)
      const dotDist = Math.hypot(dx + pillHalfW * 0.52, dy) - size * 0.042;
      const dotAlpha = 1 - smoothstep(-0.55, 0.55, dotDist);
      if (dotAlpha > 0) {
        blendPixel(rgba, idx, 10, 132, 255, Math.round(dotAlpha * 255));
      }
    }
  }
  return encodePng(size, size, rgba);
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

const tray16 = renderTrayIcon(16);
const tray32 = renderTrayIcon(32);
fs.writeFileSync(path.join(RESOURCES_DIR, 'tray.png'), tray16);
fs.writeFileSync(path.join(RESOURCES_DIR, 'tray@2x.png'), tray32);

const icoSizes = [16, 32, 48, 256];
const icoEntries = icoSizes.map((size) => ({ size, buffer: renderAppIcon(size) }));
fs.writeFileSync(path.join(RESOURCES_DIR, 'icon.png'), icoEntries[icoEntries.length - 1].buffer);
fs.writeFileSync(path.join(RESOURCES_DIR, 'icon.ico'), encodeIco(icoEntries));

console.log('Generated tray.png, tray@2x.png, icon.png, and icon.ico in resources/');
