// Shared texture atlas for every part (one albedo atlas, one emissive atlas at half size, one 16 x 1 finish map).
// Node-safe: textures are THREE.DataTexture filled by plain JS painters (no canvas).
// Regions (pixels, origin bottom-left, albedo atlas 1024 x 1024; the emissive atlas uses the same layout at 1/2):
//   white   plain white: untextured primitives sample its centre, so their vertex colour shows as it is
//   glow-*  small blocks: white albedo, coloured emissive (LEDs)
//   oled    the 128 x 64 OLED face (2x in the albedo atlas, 1x in the emissive atlas)
//   grain   plywood face grain (neutral grey, the part colour tints it), 512 px = GRAIN_MM
//   plyEdge 3-ply laminations across the sheet thickness (v = 0 bottom face .. 1 top face)
//   bb      the half-size breadboard top: holes, rail stripes, labels (from the data's hole grid)
//   label   "YOUR POWER BANK"
//   modS3 / modCam  etching on the ESP32 module shields
// Text and the face are handed: their quads get UVs from viewerBasis() so they read the right way round on screen
// even though core mirrors the world in X (app/CONTRACTS.md 1.2).

import * as THREE from 'three';
import { FINISHES, FINISH_NAMES, FINISH_COUNT } from './geo.js';
import { glyph, GLYPH_W, GLYPH_H } from './font.js';

export const ATLAS_PX = 1024;
export const EMISSIVE_PX = 512;
export const GRAIN_MM = 220;
export const REGIONS = Object.freeze({
  white: { x: 0, y: 0, w: 64, h: 64 },
  'glow-red': { x: 64, y: 0, w: 16, h: 16 }, 'glow-green': { x: 80, y: 0, w: 16, h: 16 }, 'glow-blue': { x: 96, y: 0, w: 16, h: 16 },
  'glow-white': { x: 112, y: 0, w: 16, h: 16 }, 'glow-amber': { x: 128, y: 0, w: 16, h: 16 },
  plyEdge: { x: 160, y: 0, w: 64, h: 64 },
  oled: { x: 256, y: 0, w: 256, h: 128 },
  label: { x: 512, y: 0, w: 256, h: 64 },
  modS3: { x: 768, y: 0, w: 128, h: 64 },
  modCam: { x: 896, y: 0, w: 128, h: 64 },
  bb: { x: 0, y: 160, w: 256, h: 389 },
  desk: { x: 256, y: 160, w: 256, h: 256 },
  grain: { x: 512, y: 512, w: 512, h: 512 }
});

const INSET = 1.5;
/** Atlas UV of region-local (u, v) in 0..1 (inset 1.5 px so mipmaps do not bleed into the next region). */
export function regionUV(name, u, v) {
  const r = REGIONS[name] || REGIONS.white;
  const cu = Math.min(1, Math.max(0, u)), cv = Math.min(1, Math.max(0, v));
  return [(r.x + INSET + cu * (r.w - 2 * INSET)) / ATLAS_PX, (r.y + INSET + cv * (r.h - 2 * INSET)) / ATLAS_PX];
}
const centre = (name) => regionUV(name, 0.5, 0.5);
export const WHITE_UV = centre('white');
export const GLOW_UV = Object.freeze({ red: centre('glow-red'), green: centre('glow-green'), blue: centre('glow-blue'), white: centre('glow-white'), amber: centre('glow-amber') });

// ---------------------------------------------------------------- orientation of handed textures
/**
 * Screen-right and screen-up directions (DATA frame) for a viewer looking at a face whose outward normal is `n`
 * (data frame), with `up` as the screen-up hint. Accounts for core's X mirror: a texture mapped with u along
 * `right` and v along `up` reads normally on screen. Checked in test/models/textures.test.js with a real camera.
 */
export function viewerBasis(n, up = [0, 1, 0]) {
  const nd = new THREE.Vector3(-n[0], n[1], n[2]).normalize();
  let ud = new THREE.Vector3(-up[0], up[1], up[2]).normalize();
  if (Math.abs(nd.dot(ud)) > 0.99) ud = new THREE.Vector3(0, 0, 1);
  const f = nd.clone().negate();
  const rd = new THREE.Vector3().crossVectors(f, ud).normalize();
  const uo = new THREE.Vector3().crossVectors(rd, f).normalize();
  return { right: [-rd.x, rd.y, rd.z], up: [-uo.x, uo.y, uo.z] };
}

/**
 * UV function for a flat textured patch on a part: centre `c` and outward normal `nLocal` in the part's local frame,
 * size w x h (mm). The part's rotationDeg is taken into account, so the picture reads upright in the world.
 */
export function patchUV(part, c, nLocal, w, h, upWorld = null) {
  const r = part.rotationDeg || [0, 0, 0];
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * Math.PI / 180, r[1] * Math.PI / 180, r[2] * Math.PI / 180, 'XYZ'));
  const nW = new THREE.Vector3(...nLocal).applyQuaternion(q);
  const upHint = upWorld || (Math.abs(nW.y) > 0.9 ? [0, 0, nW.y > 0 ? 1 : -1] : [0, 1, 0]);
  const b = viewerBasis(nW.toArray(), upHint);
  const qi = q.clone().invert();
  const R = new THREE.Vector3(...b.right).applyQuaternion(qi), U = new THREE.Vector3(...b.up).applyQuaternion(qi);
  return (p) => {
    const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    return [(d[0] * R.x + d[1] * R.y + d[2] * R.z) / w + 0.5, (d[0] * U.x + d[1] * U.y + d[2] * U.z) / h + 0.5];
  };
}

// ---------------------------------------------------------------- painter
class Painter {
  constructor(size) { this.size = size; this.px = new Uint8Array(size * size * 4); }
  set(x, y, c, a = 1) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    const i = (y * this.size + x) * 4, p = this.px;
    if (a >= 1) { p[i] = c[0]; p[i + 1] = c[1]; p[i + 2] = c[2]; p[i + 3] = 255; return; }
    p[i] = p[i] + (c[0] - p[i]) * a; p[i + 1] = p[i + 1] + (c[1] - p[i + 1]) * a; p[i + 2] = p[i + 2] + (c[2] - p[i + 2]) * a; p[i + 3] = 255;
  }
  fill(r, c) { for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) this.set(x, y, c); }
  /** Text with its top-left at (x, yTop) in a y-up raster (rows go downwards from yTop). */
  text(str, x, yTop, c, scale = 1) {
    let cx = x;
    for (const ch of String(str).toUpperCase()) {
      const rows = glyph(ch);
      for (let gy = 0; gy < GLYPH_H; gy++) for (let gx = 0; gx < GLYPH_W; gx++) {
        if (rows[gy][gx] !== '#') continue;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) this.set(cx + gx * scale + sx, yTop - gy * scale - sy, c);
      }
      cx += (GLYPH_W + 1) * scale;
    }
  }
}
export const textWidth = (str, scale = 1) => String(str).length * (GLYPH_W + 1) * scale - scale;

const hex3 = (h) => { const n = parseInt(String(h).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
function hash2(x, y) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// ---------------------------------------------------------------- region painters
function paintGrain(P) {
  const r = REGIONS.grain;
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    // grain runs along x (the sheet's long side); streaks wander slowly in y
    const wob = vnoise(x * 0.012, y * 0.05) * 9 + vnoise(x * 0.05, y * 0.2) * 2;
    const ring = Math.sin((y + wob) * 0.42) * 0.5 + 0.5;
    const fine = vnoise(x * 0.35, y * 2.2);
    const blot = vnoise(x * 0.02 + 11, y * 0.03 + 5);
    let L = 0.9 + 0.05 * ring - 0.06 * Math.pow(fine, 3) - 0.04 * Math.max(0, blot - 0.62);
    L = Math.max(0.74, Math.min(1, L));
    P.set(r.x + x, r.y + y, [L * 255, L * 247, L * 236]);
  }
}
function paintDesk(P) {
  // light wood desk: soft, low-contrast grain (it tiles by mirroring, see desk.js)
  const r = REGIONS.desk;
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const wob = vnoise(x * 0.01 + 3, y * 0.04) * 7;
    const ring = Math.sin((y + wob) * 0.3) * 0.5 + 0.5;
    const fine = vnoise(x * 0.3 + 9, y * 1.6);
    const L = 0.955 + 0.025 * ring - 0.02 * fine * fine;
    P.set(r.x + x, r.y + y, [L * 255, L * 252, L * 246]);
  }
}
function paintPlyEdge(P) {
  const r = REGIONS.plyEdge;
  for (let y = 0; y < r.h; y++) {
    const t = y / (r.h - 1); // 0 bottom face .. 1 top face
    const ply = t < 0.33 ? 0 : t < 0.67 ? 1 : 2;
    const glue = Math.abs(t - 0.33) < 0.025 || Math.abs(t - 0.67) < 0.025;
    for (let x = 0; x < r.w; x++) {
      const n = vnoise(x * 0.4, y * 0.15 + ply * 7);
      let L = ply === 1 ? 0.8 + 0.08 * n : 0.92 + 0.06 * n;
      if (glue) L = 0.62;
      P.set(r.x + x, r.y + y, [L * 255, L * 240, L * 220]);
    }
  }
}
function paintGlow(P, E) {
  const cols = { 'glow-red': [255, 40, 30], 'glow-green': [40, 255, 90], 'glow-blue': [60, 120, 255], 'glow-white': [255, 250, 240], 'glow-amber': [255, 170, 40] };
  for (const [name, c] of Object.entries(cols)) {
    P.fill(REGIONS[name], [255, 255, 255]);
    const r = REGIONS[name];
    E.fill({ x: r.x / 2, y: r.y / 2, w: r.w / 2, h: r.h / 2 }, c);
  }
}

/** Pip's idle face on the 128 x 64 OLED: lit(x, y) with x right, y down (as the viewer sees it). Original design. */
export function faceLit(x, y) {
  const eyes = [{ cx: 37, cy: 34, lid: 20, look: [4, 2] }, { cx: 91, cy: 34, lid: 17, look: [4, 2] }];
  for (const e of eyes) {
    const dx = (x - e.cx) / 17, dy = (y - e.cy) / 20;
    const inEye = dx * dx + dy * dy <= 1;
    if (!inEye) continue;
    // relaxed lids: the outer corner a little lower (never the inner one: that reads as cross)
    if (y < e.lid - (x - e.cx) * (e === eyes[0] ? 0.1 : -0.1)) return false;
    const px = e.cx + e.look[0], py = e.cy + e.look[1];
    const dp = Math.hypot(x - px, y - py);
    const gx = px - 3, gy = py - 3;
    if (Math.hypot(x - gx, y - gy) <= 2.2) return true; // glint
    if (dp <= 8) return false; // pupil
    return true;
  }
  // a raised brow over the right eye (curious), a short dash under the left (a cheek)
  if (y >= 5 && y <= 7 && x >= 82 && x <= 102 && Math.abs(y - (7 - (x - 82) * 0.1)) <= 1.1) return true;
  return false;
}
function paintOled(P, E) {
  const r = REGIONS.oled;
  const lit = [226, 236, 255], dark = [9, 11, 15];
  for (let py = 0; py < r.h; py++) for (let px = 0; px < r.w; px++) {
    const ox = Math.floor(px / 2), oy = 63 - Math.floor(py / 2);
    // a hair of gap between OLED pixels when you zoom right in
    const gap = px % 2 === 1 && py % 2 === 0;
    const on = faceLit(ox, oy);
    P.set(r.x + px, r.y + py, on ? (gap ? [180, 192, 214] : lit) : dark);
  }
  for (let py = 0; py < r.h / 2; py++) for (let px = 0; px < r.w / 2; px++) {
    const on = faceLit(px, 63 - py);
    E.set(r.x / 2 + px, r.y / 2 + py, on ? [200, 220, 255] : [0, 0, 0]);
  }
}
function paintLabel(P, bankColour) {
  const r = REGIONS.label;
  const bg = hex3(bankColour || '#3A3F47').map((v) => Math.min(255, v * 1.25 + 8));
  const ink = [236, 238, 240], accent = [255, 107, 53];
  P.fill(r, bg);
  for (let x = r.x + 4; x < r.x + r.w - 4; x++) { P.set(x, r.y + 5, accent); P.set(x, r.y + 6, accent); }
  const s = 'YOUR POWER BANK', scale = 2;
  const tw = textWidth(s, scale);
  P.text(s, r.x + Math.round((r.w - tw) / 2), r.y + 46, ink, scale);
  // a small battery symbol
  const bx = r.x + 10, by = r.y + 52;
  for (let x = 0; x < 18; x++) { P.set(bx + x, by, ink); P.set(bx + x, by + 8, ink); }
  for (let y = 0; y <= 8; y++) { P.set(bx, by + y, ink); P.set(bx + 17, by + y, ink); }
  for (let y = 3; y <= 5; y++) { P.set(bx + 18, by + y, ink); P.set(bx + 19, by + y, ink); }
  for (let x = 2; x < 13; x++) for (let y = 2; y <= 6; y++) P.set(bx + x, by + y, ink);
}
function paintModule(P, name, lines) {
  const r = REGIONS[name];
  P.fill(r, [255, 255, 255]);
  const ink = [150, 152, 156];
  lines.forEach((ln, i) => P.text(ln, r.x + Math.round((r.w - textWidth(ln, 2)) / 2), r.y + r.h - 12 - i * 20, ink, 2));
  for (let x = r.x + 6; x < r.x + r.w - 6; x++) P.set(x, r.y + 8, ink);
}

/**
 * Breadboard top. layout = breadboardLayout() from builders/boards (hole grid in the part's local mm, sizes).
 * Region u runs along local +X, v along local +Z (front at the top of the region: the 'top' view).
 */
function paintBreadboard(P, layout) {
  const r = REGIONS.bb;
  P.fill(r, [246, 246, 243]);
  if (!layout) return;
  const [sx, , sz] = layout.sizeMm;
  const toPx = (x, z) => [r.x + INSET + ((x + sx / 2) / sx) * (r.w - 2 * INSET), r.y + INSET + ((z + sz / 2) / sz) * (r.h - 2 * INSET)];
  const pxPerMm = (r.w - 2 * INSET) / sx;
  // centre channel
  const [gx] = toPx(0, 0);
  for (let y = r.y + 4; y < r.y + r.h - 4; y++) for (let k = -2; k <= 2; k++) P.set(gx + k, y, Math.abs(k) === 2 ? [222, 222, 218] : [205, 205, 200]);
  // rail stripes: red beside a + rail, blue beside a - rail, on the side away from its partner
  for (const rail of layout.rails) {
    const partner = layout.rails.find((q) => q !== rail && Math.sign(q.x) === Math.sign(rail.x));
    const away = partner ? Math.sign(rail.x - partner.x) : Math.sign(rail.x);
    const lx = rail.x + away * 1.45;
    const c = rail.polarity === '+' ? [214, 40, 40] : [29, 78, 216];
    const [z0, z1] = [Math.min(...rail.holes.map((h) => h.z)) - 2, Math.max(...rail.holes.map((h) => h.z)) + 2];
    const [x0p, y0p] = toPx(lx, z0), [, y1p] = toPx(lx, z1);
    for (let y = Math.round(y0p); y <= Math.round(y1p); y++) for (let k = -1; k <= 1; k++) P.set(Math.round(x0p) + k, y, c);
    // + / - sign at both ends
    for (const zz of [z1 + 1.6, z0 - 1.6]) {
      const [tx, ty] = toPx(lx, zz);
      P.text(rail.polarity, Math.round(tx) - 2, Math.round(ty) + 3, c, 1);
    }
  }
  // holes: dark square sockets with a soft rim
  const hole = Math.max(3, Math.round(pxPerMm * 0.95));
  for (const h of layout.holes) {
    const [cx, cy] = toPx(h.x, h.z);
    const x0 = Math.round(cx - hole / 2), y0 = Math.round(cy - hole / 2);
    for (let y = -1; y <= hole; y++) for (let x = -1; x <= hole; x++) {
      const rim = x < 0 || y < 0 || x === hole || y === hole;
      P.set(x0 + x, y0 + y, rim ? [214, 214, 210] : [48, 48, 50]);
    }
  }
  // column letters at both ends, row numbers every 5 rows on both sides
  const ink = [110, 110, 112];
  for (const c of layout.columns) {
    for (const zz of [layout.rowZ(1) + 2.6, layout.rowZ(layout.rowCount) - 2.6]) {
      const [tx, ty] = toPx(c.x, zz);
      P.text(c.name, Math.round(tx) - 2, Math.round(ty) + 3, ink, 1);
    }
  }
  for (let row = 1; row <= layout.rowCount; row++) {
    if (row !== 1 && row % 5 !== 0) continue;
    const label = String(row);
    for (const side of [-1, 1]) {
      const xEdge = side < 0 ? Math.min(...layout.columns.map((c) => c.x)) - 1.05 : Math.max(...layout.columns.map((c) => c.x)) + 1.05;
      const [tx, ty] = toPx(xEdge, layout.rowZ(row));
      const w = textWidth(label, 1);
      P.text(label, Math.round(side < 0 ? tx - w : tx), Math.round(ty) + 3, ink, 1);
    }
  }
}

// ---------------------------------------------------------------- textures
function dataTexture(px, size, { srgb = true, mip = true } = {}) {
  const t = new THREE.DataTexture(px, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = mip;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.flipY = false;
  t.needsUpdate = true;
  return t;
}

/**
 * Build the three shared textures from the data. opts: { bankColour, breadboard (layout) }.
 * @returns {{ map: THREE.DataTexture, emissive: THREE.DataTexture, finish: THREE.DataTexture }}
 */
export function buildAtlas(opts = {}) {
  const P = new Painter(ATLAS_PX), E = new Painter(EMISSIVE_PX);
  P.fill(REGIONS.white, [255, 255, 255]);
  paintGlow(P, E);
  paintGrain(P);
  paintDesk(P);
  paintPlyEdge(P);
  paintOled(P, E);
  paintLabel(P, opts.bankColour);
  paintModule(P, 'modS3', ['ESP32-S3', 'WROOM-1']);
  paintModule(P, 'modCam', ['ESP32-S', 'WIFI BT']);
  paintBreadboard(P, opts.breadboard || null);
  const map = dataTexture(P.px, ATLAS_PX);
  map.name = 'pip-atlas';
  const emissive = dataTexture(E.px, EMISSIVE_PX);
  emissive.name = 'pip-emissive';
  // finish map: G = roughness, B = metalness (three.js reads roughnessMap.g and metalnessMap.b), sampled via uv1
  const f = new Uint8Array(FINISH_COUNT * 4);
  FINISH_NAMES.forEach((name, i) => { const [r, m] = FINISHES[name]; f[i * 4] = 255; f[i * 4 + 1] = Math.round(r * 255); f[i * 4 + 2] = Math.round(m * 255); f[i * 4 + 3] = 255; });
  const finish = new THREE.DataTexture(f, FINISH_COUNT, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  finish.colorSpace = THREE.NoColorSpace;
  finish.magFilter = finish.minFilter = THREE.NearestFilter;
  finish.generateMipmaps = false;
  finish.channel = 1;
  finish.flipY = false;
  finish.needsUpdate = true;
  finish.name = 'pip-finish';
  return { map, emissive, finish };
}
