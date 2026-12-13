// Draws the app icons (a rounded square with a bump outline) and writes PNG files.
// No dependencies: PNG is a header, a deflated pixel stream and CRCs, which node:zlib can do.
// Run: node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BRAND = [0x5b, 0x3c, 0xc4];
const SOFT = [0xff, 0xff, 0xff];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

// Signed distance helpers, evaluated per pixel with 3x3 supersampling for smooth edges.
function coverage(x, y, size, maskable) {
  const u = x / size;
  const v = y / size;
  const inset = maskable ? 0 : 0.0;
  const r = maskable ? 0 : 0.22; // maskable icons fill the whole square; the OS rounds them
  const cx = Math.min(Math.max(u, r), 1 - r);
  const cy = Math.min(Math.max(v, r), 1 - r);
  const inSquare = (u - cx) ** 2 + (v - cy) ** 2 <= r * r + 1e-9 && u >= inset && v >= inset && u <= 1 - inset && v <= 1 - inset;
  if (!inSquare) return { bg: false, fg: false };
  // The mark: the outline of a front-on body with a round bump, drawn as a thick stroke.
  const s = maskable ? 0.72 : 0.86; // keep the mark inside the maskable safe zone
  const mu = (u - 0.5) / s + 0.5;
  const mv = (v - 0.5) / s + 0.5;
  const bump = Math.abs(Math.hypot(mu - 0.5, (mv - 0.58) * 1.0) - 0.2) < 0.045 && mv > 0.36;
  const head = Math.hypot(mu - 0.5, mv - 0.2) < 0.085;
  const shoulders = Math.abs(mv - 0.34) < 0.03 && mu > 0.3 && mu < 0.7;
  return { bg: true, fg: bump || head || shoulders };
}

function png(size, maskable) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const c = coverage(x + (sx + 0.5) / 3, y + (sy + 0.5) / 3, size, maskable);
          n++;
          if (!c.bg) continue;
          const px = c.fg ? SOFT : BRAND;
          r += px[0]; g += px[1]; b += px[2]; a += 255;
        }
      }
      const i = y * (size * 4 + 1) + 1 + x * 4;
      const covered = a / 255;
      raw[i] = covered ? Math.round(r / covered) : 0;
      raw[i + 1] = covered ? Math.round(g / covered) : 0;
      raw[i + 2] = covered ? Math.round(b / covered) : 0;
      raw[i + 3] = Math.round(a / n);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(dir, { recursive: true });
for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['icon-maskable-512.png', 512, true]]) {
  const file = join(dir, name);
  writeFileSync(file, png(size, maskable));
  console.log(`wrote ${name} (${size}x${size}${maskable ? ', maskable' : ''})`);
}
