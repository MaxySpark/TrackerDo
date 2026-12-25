#!/usr/bin/env node
/**
 * Generates crisp, anti-aliased PNG splash screens for iOS PWA (`apple-touch-startup-image`)
 * in both Light (#ebedf1) and Dark (#0b0d14) themes, plus a 180x180 Apple Touch Icon.
 *
 * Zero external dependencies — uses Node's built-in `zlib` to emit valid, well-compressed PNGs.
 * Usage: node scripts/generate-pwa-splash.mjs
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = process.cwd();
const SPLASH_DIR = path.join(ROOT, "apps", "web", "public", "splash");
const IMAGES_DIR = path.join(ROOT, "apps", "web", "public", "images");

fs.mkdirSync(SPLASH_DIR, { recursive: true });
fs.mkdirSync(IMAGES_DIR, { recursive: true });

// Complete matrix of modern iOS devices (iPhone SE -> iPhone 16 Pro Max & iPad Mini -> iPad Pro 13")
export const IOS_SPLASH_SPECS = [
  // iPhones (portrait)
  { name: "iphone-16-pro-max", w: 440, h: 956, dpr: 3, orientation: "portrait" },
  { name: "iphone-16-pro", w: 402, h: 874, dpr: 3, orientation: "portrait" },
  { name: "iphone-15-pro-max", w: 430, h: 932, dpr: 3, orientation: "portrait" },
  { name: "iphone-15-pro", w: 393, h: 852, dpr: 3, orientation: "portrait" },
  { name: "iphone-14-plus", w: 428, h: 926, dpr: 3, orientation: "portrait" },
  { name: "iphone-14", w: 390, h: 844, dpr: 3, orientation: "portrait" },
  { name: "iphone-13-mini", w: 375, h: 812, dpr: 3, orientation: "portrait" },
  { name: "iphone-11-pro-max", w: 414, h: 896, dpr: 3, orientation: "portrait" },
  { name: "iphone-11", w: 414, h: 896, dpr: 2, orientation: "portrait" },
  { name: "iphone-8-plus", w: 414, h: 736, dpr: 3, orientation: "portrait" },
  { name: "iphone-se-3", w: 375, h: 667, dpr: 2, orientation: "portrait" },
  { name: "iphone-se-1", w: 320, h: 568, dpr: 2, orientation: "portrait" },
  // iPads (portrait)
  { name: "ipad-mini-6", w: 744, h: 1133, dpr: 2, orientation: "portrait" },
  { name: "ipad-10-2", w: 810, h: 1080, dpr: 2, orientation: "portrait" },
  { name: "ipad-air-11", w: 820, h: 1180, dpr: 2, orientation: "portrait" },
  { name: "ipad-pro-11", w: 834, h: 1194, dpr: 2, orientation: "portrait" },
  { name: "ipad-pro-12-9", w: 1024, h: 1366, dpr: 2, orientation: "portrait" },
  { name: "ipad-pro-13", w: 1032, h: 1376, dpr: 2, orientation: "portrait" },
];

// CRC32 table for PNG chunk checksums
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodeRgbaToPng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB (smaller & opaque — required for iOS splash/touch icons)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Use Sub filter (type 1) per scanline for very fast, high compression on flat/gradient areas
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 1; // Sub filter
    const rowIn = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowIn + x * 4;
      const out = rowOut + 1 + x * 3;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      if (x === 0) {
        raw[out] = r;
        raw[out + 1] = g;
        raw[out + 2] = b;
      } else {
        const prev = rowIn + (x - 1) * 4;
        raw[out] = (r - rgba[prev]) & 0xff;
        raw[out + 1] = (g - rgba[prev + 1]) & 0xff;
        raw[out + 2] = (b - rgba[prev + 2]) & 0xff;
      }
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// Signed distance to a rounded rectangle centered at (0,0) with half-extents (bx, by) and radius r
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Distance from point (px, py) to line segment (ax, ay)-(bx, by)
function distToSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function blendPixel(buf, idx, r, g, b, alpha) {
  if (alpha <= 0) return;
  if (alpha >= 1) {
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = 255;
    return;
  }
  const inv = 1 - alpha;
  buf[idx] = Math.round(r * alpha + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = 255;
}

/**
 * Renders the TrackerDo logo mark centered at (cx, cy) with size `iconSize` px.
 * Matches public/images/trackerdo-logo.svg (viewBox 0 0 128 128):
 *   - Squircle: rect 0..128, rx=30, fill #6647f0
 *   - Mint bar: M30 46 H56, stroke #6ee7b7, strokeWidth 14, round cap
 *   - Checkmark: M30 74 L48 92 L98 38, stroke #ffffff, strokeWidth 14, round cap/join
 */
function drawTrackerDoMark(
  buf,
  width,
  height,
  cx,
  cy,
  iconSize,
  { drawSquircle = true, drawShadow = true, isDark = false } = {},
) {
  const scale = iconSize / 128;
  const aa = 1.15; // smooth anti-alias edge width in px
  const pad = Math.ceil(iconSize * 0.9);
  const minX = Math.max(0, Math.floor(cx - pad));
  const maxX = Math.min(width - 1, Math.ceil(cx + pad));
  const minY = Math.max(0, Math.floor(cy - pad));
  const maxY = Math.min(height - 1, Math.ceil(cy + pad));

  const half = iconSize / 2;
  const rx = 30 * scale;
  const strokeHalf = 7 * scale;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const idx = (y * width + x) * 4;

      // Ambient brand glow behind squircle
      if (drawShadow) {
        const glowRadius = iconSize * 1.15;
        const dist = Math.hypot(dx, dy);
        if (dist < glowRadius) {
          const t = 1 - dist / glowRadius;
          const glowAlpha = t * t * (isDark ? 0.22 : 0.13);
          blendPixel(buf, idx, 102, 71, 240, glowAlpha);
        }

        // Soft drop shadow directly under squircle
        const sdShadow = sdRoundedBox(dx, dy - 8 * scale, half, half, rx);
        if (sdShadow < 28 * scale) {
          const s = clamp(1 - (sdShadow + 4 * scale) / (32 * scale), 0, 1);
          const shadowAlpha = s * s * (isDark ? 0.42 : 0.18);
          blendPixel(buf, idx, 15, 18, 32, shadowAlpha);
        }
      }

      // Squircle tile
      if (drawSquircle) {
        const sdBox = sdRoundedBox(dx, dy, half, half, rx);
        if (sdBox < aa) {
          const cov = clamp(0.5 - sdBox / (aa * 2), 0, 1);
          // Subtle vertical gradient inside squircle (#6f52f5 top -> #5c3de6 bottom)
          const gy = clamp((dy + half) / iconSize, 0, 1);
          const r = Math.round(112 - 19 * gy);
          const g = Math.round(82 - 20 * gy);
          const b = Math.round(246 - 14 * gy);
          blendPixel(buf, idx, r, g, b, cov);
        }
      }

      // Local SVG coordinates (0..128)
      const sx = dx / scale + 64;
      const sy = dy / scale + 64;
      if (sx < 14 || sx > 114 || sy < 14 || sy > 114) continue;

      // Mint entry bar: (30,46) -> (56,46)
      const dMint = distToSegment(sx, sy, 30, 46, 56, 46) * scale - strokeHalf;
      if (dMint < aa) {
        const cov = clamp(0.5 - dMint / (aa * 2), 0, 1);
        blendPixel(buf, idx, 110, 231, 183, cov); // #6ee7b7
      }

      // White checkmark: (30,74) -> (48,92) -> (98,38)
      const dCheck1 = distToSegment(sx, sy, 30, 74, 48, 92) * scale - strokeHalf;
      const dCheck2 = distToSegment(sx, sy, 48, 92, 98, 38) * scale - strokeHalf;
      const dCheck = Math.min(dCheck1, dCheck2);
      if (dCheck < aa) {
        const cov = clamp(0.5 - dCheck / (aa * 2), 0, 1);
        blendPixel(buf, idx, 255, 255, 255, cov);
      }
    }
  }
}

function generateSplashImage(width, height, dpr, theme) {
  const isDark = theme === "dark";
  const bg = isDark ? [11, 13, 20] : [235, 237, 241]; // #0b0d14 vs #ebedf1
  const rgba = new Uint8Array(width * height * 4);

  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = bg[0];
    rgba[i + 1] = bg[1];
    rgba[i + 2] = bg[2];
    rgba[i + 3] = 255;
  }

  // Exact match to our animated HTML boot splash: 96px CSS icon centered slightly above midline (-24px CSS)
  const iconSize = Math.round(96 * dpr);
  const cx = width / 2;
  const cy = height / 2 - Math.round(24 * dpr);

  drawTrackerDoMark(rgba, width, height, cx, cy, iconSize, {
    drawSquircle: true,
    drawShadow: true,
    isDark,
  });

  return encodeRgbaToPng(width, height, rgba);
}

function generateAppleTouchIcon180() {
  const size = 180;
  const rgba = new Uint8Array(size * size * 4);
  // Solid full-bleed violet background (iOS clips apple-touch-icon to its own squircle mask)
  for (let y = 0; y < size; y++) {
    const gy = y / (size - 1);
    const r = Math.round(112 - 19 * gy);
    const g = Math.round(82 - 20 * gy);
    const b = Math.round(246 - 14 * gy);
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  drawTrackerDoMark(rgba, size, size, size / 2, size / 2, size, {
    drawSquircle: false,
    drawShadow: false,
    isDark: false,
  });
  return encodeRgbaToPng(size, size, rgba);
}

let totalBytes = 0;
let fileCount = 0;

for (const spec of IOS_SPLASH_SPECS) {
  const pxW = spec.w * spec.dpr;
  const pxH = spec.h * spec.dpr;
  for (const theme of ["light", "dark"]) {
    const filename = `apple-splash-${pxW}x${pxH}-${theme}.png`;
    const outPath = path.join(SPLASH_DIR, filename);
    const png = generateSplashImage(pxW, pxH, spec.dpr, theme);
    fs.writeFileSync(outPath, png);
    totalBytes += png.length;
    fileCount++;
  }
}

const touchIcon = generateAppleTouchIcon180();
fs.writeFileSync(path.join(IMAGES_DIR, "apple-touch-icon-180.png"), touchIcon);
totalBytes += touchIcon.length;
fileCount++;

console.log(
  `Generated ${fileCount} iOS PWA splash & icon PNGs (${(totalBytes / 1024).toFixed(1)} KB total).`,
);
