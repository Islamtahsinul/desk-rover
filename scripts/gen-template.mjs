#!/usr/bin/env node
// Pip (DR-1) desk rover chassis cutting template (Rev C).
// Reads data/design.json (chassis.plates, parts, checks, build) and data/steps.json (stage "cut-chassis")
// and writes a true 1:1 template on A4 portrait:
//   templates/chassis-template.svg     page 1 (sheet 1 plates)
//   templates/chassis-template-2.svg   page 2 (sheet 2 plates)  - one page per sheet (chassis.sheets, chassis.sheetMm)
//   templates/chassis-template.json    manifest (pages, plates, placements) for the checker and the guide
// Units: 1 SVG user unit = 1 mm (width="210mm" height="297mm" viewBox="0 0 210 297").
// Outlines, holes, cut-outs, part marks, joint edges, the test bar, the material and cutting words and the how-to
// text all come from the data. Each page's parts must fit on one bought sheet with the page's left edge on the
// sheet's edge (checked here and by scripts/check-diagrams.mjs).
// Usage: node scripts/gen-template.mjs [--quiet]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUIET = process.argv.includes('--quiet');
const readJson = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
const design = readJson('data/design.json');
let steps = null;
try { steps = readJson('data/steps.json'); } catch { steps = null; }
const FILES = { design, steps };
const chassis = design.chassis;
const META = design.meta || {};
const PARTS = new Map((design.parts || []).map((p) => [p.partId, p]));

// ------------------------------------------------------------------ page constants (layout, not design data)
const PAGE = { w: 210, h: 297 };
const SAFE = 8;                 // no content closer than this to a paper edge
const CROSS = 6;                // alignment crosses sit this far in from each edge
const GAP = 6;                  // clear space between plates (room for the knife)
const COL_W = 52;               // right-hand info column (holds the 50 mm square)
const TITLE_H = 40;
const T = chassis.thicknessMm;
const BAR = chassis.templateScaleBarMm;           // 100 mm test bar (data)
const SQUARE = BAR / 2;                           // 50 mm check square (half the bar)
const SCALE_CHECK = (design.checks || {})['template-scale'] || null;
const DRILL = (design.build || {}).drillMm;
// fix round (USER-17): a hole sized for an M3 screw (3.0-3.5 mm in the data) is labelled "M3", the word the Stage 1
// step and the key use ("Drill every hole marked M3 at <drillMm> mm"); any other hole keeps its size in mm
const M3_HOLE = (d) => Number(d) >= 3 && Number(d) <= 3.5;
const holeLabel = (d) => (M3_HOLE(d) ? 'M3' : fmt(d));
const HAS_M3 = (chassis.plates || []).some((p) => (p.holes || []).some((h) => M3_HOLE(h.diaMm)));
const HAS_OTHER_HOLES = (chassis.plates || []).some((p) => (p.holes || []).some((h) => !M3_HOLE(h.diaMm)));
const REV_DATE = (design.meta || {}).revDate || (design.meta || {}).runDate;
// words for the sheet and the cutting method, from chassis.material and chassis.tool (Rev C: plywood + hand saw)
const MATERIAL = String(chassis.material || '');
const SHEET_WORD = /plywood|\bply\b/i.test(MATERIAL) ? 'plywood sheet' : /foam/i.test(MATERIAL) ? 'foam sheet' : /acrylic/i.test(MATERIAL) ? 'acrylic sheet' : 'sheet';
const TOOL = String(chassis.tool || '');
const SHEET_MM = Array.isArray(chassis.sheetMm) && chassis.sheetMm.length === 2 ? chassis.sheetMm.slice() : null;
// key lines stay within 25 characters so the key fits the column beside the plates
const CUT_KEY = /saw/i.test(TOOL) ? ['Cut line: saw outside it,', 'then sand or file to it'] : /knife/i.test(TOOL) ? ['Cut line: knife + ruler,', 'several light passes'] : ['Cut line', 'cut along it'];
const CUTOUT_KEY = /drill inside/i.test(TOOL) ? ['Cut out: drill inside,', 'then knife and file'] : ['Cut out and remove', '(slot, window, notch)'];
const INK = '#1A1A1A', ACCENT = '#FF6B35', MARK = '#2B6CB0', MARK_FILL = '#DCEBFA', UNDER = '#6F6F6F', HATCH = '#9A9A9A', SOFT = '#555555';
const FONT = "'Segoe UI', Arial, Helvetica, sans-serif";

if (!Array.isArray(chassis.plates) || !chassis.plates.length) throw new Error('design.chassis.plates is empty');
if (!(BAR > 0)) throw new Error('design.chassis.templateScaleBarMm missing');

// ------------------------------------------------------------------ small helpers
const fmt = (n) => { const r = Math.round(n * 100) / 100; return Object.is(r, -0) ? '0' : String(r); };
const f2 = (n) => (Math.round(n * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shortName = (s) => String(s || '').split(' (')[0].trim();
const textW = (s, fs, bold = false) => String(s).length * fs * (bold ? 0.6 : 0.55);
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'with', 'in', 'on', 'at', 'and', '+', 'under', 'from', 'into', 'all']);
function wrap(s, max) {
  const words = String(s).split(/\s+/).filter(Boolean); const lines = []; let cur = '';
  for (const w of words) { if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { lines.push(cur); cur = w; } }
  if (cur) lines.push(cur);
  return lines;
}
function clip(s, max) {
  if (s.length <= max) return s;
  let words = s.slice(0, max + 1).split(/\s+/); words.pop();
  while (words.length > 1 && STOP.has(words[words.length - 1].toLowerCase())) words.pop();
  return words.join(' ');
}
// contract 0.1 token resolver (for the how-to text taken from steps.json)
function resolveToken(tok) {
  const m = /^([A-Za-z]+)\.(.+)$/.exec(tok.trim()); if (!m) return undefined;
  let cur = FILES[m[1]]; if (cur == null) return undefined;
  for (const s of m[2].match(/[^.[\]]+|\[[^\]]*\]/g) || []) {
    if (cur == null) return undefined;
    if (s.startsWith('[')) { const inner = s.slice(1, -1); if (/^\d+$/.test(inner)) cur = cur[+inner]; else { const k = inner.indexOf('='); const f = inner.slice(0, k), v = inner.slice(k + 1); cur = Array.isArray(cur) ? cur.find((x) => x && String(x[f]) === v) : undefined; } }
    else cur = cur[s];
  }
  return cur;
}
const resolveText = (s) => String(s).replace(/\{\{([^}]+)\}\}/g, (all, t) => { const v = resolveToken(t); if (v === undefined || v === null) throw new Error('unresolved token ' + all); return String(v); });

const DEG = Math.PI / 180;
const AX = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
function axisOf(s) {
  const m = /^\s*([+-])\s*([XYZ])/.exec(String(s));
  if (!m) throw new Error('bad plate axis ' + s);
  return m[1] === '-' ? AX[m[2]].map((x) => -x) : AX[m[2]].slice();
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => a.map((x) => x * k);
function matMul(A, B) { return A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j])); }
function rotMat(r) { // Three.js Euler XYZ: M = Rx * Ry * Rz (contract 0.2)
  const [a, b, c] = (r || [0, 0, 0]).map((x) => x * DEG);
  const Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
  const Rz = [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]];
  return matMul(matMul(Rx, Ry), Rz);
}
function partCorners(p) {
  const M = rotMat(p.rotationDeg); const h = p.sizeMm.map((s) => s / 2); const out = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const l = [sx * h[0], sy * h[1], sz * h[2]];
    out.push(add(M.map((row) => dot(row, l)), p.position));
  }
  return out;
}
function bboxUV(pts) {
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const [u, v] of pts) { uMin = Math.min(uMin, u); uMax = Math.max(uMax, u); vMin = Math.min(vMin, v); vMax = Math.max(vMax, v); }
  return { uMin, uMax, vMin, vMax, w: uMax - uMin, h: vMax - vMin };
}
function pointInPoly(u, v, poly) { let inside = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside; } return inside; }

// ------------------------------------------------------------------ plates, frames, part marks, joint edges
const frameOf = (pl) => ({ U: axisOf(pl.frame.u), V: axisOf(pl.frame.v), N: axisOf(pl.frame.normal), O: pl.frame.originMm });
const toUVN = (fr, pt) => { const d = sub(pt, fr.O); return [dot(d, fr.U), dot(d, fr.V), dot(d, fr.N)]; };
const toWorld = (fr, u, v, n) => add(add(add(fr.O, scale(fr.U, u)), scale(fr.V, v)), scale(fr.N, n));
const xzPlates = chassis.plates.filter((pl) => pl.frame.plane === 'xz');
const lowestXz = xzPlates.reduce((a, b) => (a && a.frame.originMm[1] <= b.frame.originMm[1] ? a : b), null);
const plateTitle = (pl) => shortName((PARTS.get(pl.partId) || {}).name || pl.name);
// words that name a plate in a part's mount text ("on the lid", "head front", "base plate")
const GENERIC = new Set(['plate', 'deck', 'left', 'right', 'brain', 'the', 'a', 'cut', 'flap']);
const plateWords = (pl) => plateTitle(pl).toLowerCase().split(/[\s,]+/).filter((w) => w && !GENERIC.has(w));
const mentions = (text, words) => words.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(text || ''));

function faceWords(pl) {
  if (pl.frame.plane === 'xz') return { up: 'FRONT', face: 'top face up', paper: 'top', onWord: '', underWord: 'under: ' };
  if (pl.frame.plane === 'xy') return { up: 'TOP', face: 'seen from behind', paper: 'back', onWord: 'front: ', underWord: 'behind: ' };
  return { up: 'TOP', face: 'seen from the side', paper: 'either', onWord: '', underWord: '' };
}

function marksFor(pl) {
  const fr = frameOf(pl); const bb = bboxUV(pl.outline); const plateBoxArea = bb.w * bb.h;
  const holeIds = (pl.holes || []).map((h) => h.id);
  const cand = [];
  // chassis parts that other parts may rest on (for "stacked" marks: the bank on the bed rails)
  const tops = [];
  for (const p of design.parts || []) {
    if (!p.onRover || p.partId === pl.partId || p.subsystem !== 'chassis' || !Array.isArray(p.position)) continue;
    const uvn = partCorners(p).map((c) => toUVN(fr, c));
    tops.push({ id: p.partId, nTop: Math.max(...uvn.map((q) => q[2])), box: bboxUV(uvn.map((q) => [q[0], q[1]])) });
  }
  for (const p of design.parts || []) {
    if (!p.onRover || p.partId === pl.partId || p.virtual) continue;
    if (p.subsystem === 'fixings' || p.subsystem === 'bench') continue; // screws and standoffs: their holes already mark them
    if (!Array.isArray(p.sizeMm) || !Array.isArray(p.position)) continue;
    const uvn = partCorners(p).map((c) => toUVN(fr, c));
    const fb = bboxUV(uvn.map((q) => [q[0], q[1]]));
    const nMin = Math.min(...uvn.map((q) => q[2])), nMax = Math.max(...uvn.map((q) => q[2]));
    const ix = Math.min(fb.uMax, bb.uMax) - Math.max(fb.uMin, bb.uMin), iy = Math.min(fb.vMax, bb.vMax) - Math.max(fb.vMin, bb.vMin);
    if (ix <= 0 || iy <= 0) continue;
    const area = fb.w * fb.h;
    if (area < 30) continue;                      // too small to see
    if (ix * iy < 0.5 * area) continue;           // mostly off this plate
    if (ix * iy > 0.6 * plateBoxArea) continue;   // simply covers the whole plate
    const holeMatch = holeIds.some((id) => id === p.partId || id.startsWith(p.partId + '-'));
    // a part that touches this face belongs here unless its mount text names a different plate (the bump button
    // sits on the head front, 0.5 mm above the base: it is not marked on the base)
    const named = mentions(p.mount, plateWords(pl));
    const namesOther = chassis.plates.some((o) => o !== pl && mentions(p.mount, plateWords(o)));
    const belongs = p.subsystem === 'chassis' || holeMatch || named || !namesOther;
    // a part whose mount text names this plate may sit a few layers of foam tape off its face (Rev C: the camera
    // stack on 2 layers); anything else must touch it
    const touchingTop = belongs && nMin >= T - 1.5 && nMin <= T + (named ? 3.5 : 1.5);
    const stacked = !touchingTop && nMin > T && nMin <= T + 3.5 && tops.some((t) => Math.abs(t.nTop - nMin) <= 0.6 &&
      Math.min(t.box.uMax, fb.uMax) > Math.max(t.box.uMin, fb.uMin) && Math.min(t.box.vMax, fb.vMax) > Math.max(t.box.vMin, fb.vMin));
    let rel = null;
    if (touchingTop || stacked) rel = 'on';
    else if (belongs && nMax <= 1.5 && nMax >= -1.5) rel = 'under';      // touching the other face
    else if (nMax <= 1.5 && (holeMatch || pl === lowestXz)) rel = 'under'; // hangs below on screws / under the base
    else if (nMin < 0 && nMax > T && pl === lowestXz) rel = 'through';    // passes through (wheels, head)
    if (!rel) continue;
    const box = { uMin: Math.max(fb.uMin, bb.uMin), uMax: Math.min(fb.uMax, bb.uMax), vMin: Math.max(fb.vMin, bb.vMin), vMax: Math.min(fb.vMax, bb.vMax) };
    cand.push({ partId: p.partId, name: shortName(p.name), rel, box, area, holeMatch, chassis: p.subsystem === 'chassis', stacked });
  }
  // a part hidden inside another part's mark (motor inside its bracket) is dropped; the screwed part wins
  const out = [];
  for (const m of cand) {
    if (m.chassis) { out.push(m); continue; }
    const hiddenBy = cand.find((o) => o !== m && !o.chassis && o.rel === m.rel && (o.holeMatch && !m.holeMatch) && (() => {
      const ix = Math.min(o.box.uMax, m.box.uMax) - Math.max(o.box.uMin, m.box.uMin), iy = Math.min(o.box.vMax, m.box.vMax) - Math.max(o.box.vMin, m.box.vMin);
      return ix > 0 && iy > 0 && ix * iy > 0.7 * Math.min(m.area, o.area);
    })());
    if (!hiddenBy) out.push(m);
  }
  return out;
}

// outline edges that sit on another plate's face: "head side", "base side"
function jointEdges(pl) {
  const fr = frameOf(pl); const out = [];
  const n = pl.outline.length;
  for (let i = 0; i < n; i++) {
    const a = pl.outline[i], b = pl.outline[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 8) continue;
    const A = toWorld(fr, a[0], a[1], T / 2), B = toWorld(fr, b[0], b[1], T / 2);
    for (const other of chassis.plates) {
      if (other === pl) continue;
      const of = frameOf(other);
      const ua = toUVN(of, A), ub = toUVN(of, B);
      const onFace = (q) => Math.abs(q[2]) <= 0.6 || Math.abs(q[2] - T) <= 0.6;
      if (!onFace(ua) || !onFace(ub)) continue;
      const mid = [(ua[0] + ub[0]) / 2, (ua[1] + ub[1]) / 2];
      if (!pointInPoly(mid[0], mid[1], other.outline)) continue;
      out.push({ i, a, b, with: other.plateId, word: plateTitle(other).split(/[\s,]+/)[0].toLowerCase() + ' side' });
      break;
    }
  }
  return out;
}

// ------------------------------------------------------------------ placement (u,v) -> page (x,y)
// rot 0: upright (v up the page). -90: turned clockwise (v points right). 90: anticlockwise. 180: upside down.
function placer(bb, rot, X, Y) {
  if (rot === 0) return ([u, v]) => [X + (u - bb.uMin), Y + (bb.vMax - v)];
  if (rot === -90) return ([u, v]) => [X + (v - bb.vMin), Y + (u - bb.uMin)];
  if (rot === 90) return ([u, v]) => [X + (bb.vMax - v), Y + (bb.uMax - u)];
  if (rot === 180) return ([u, v]) => [X + (bb.uMax - u), Y + (v - bb.vMin)];
  throw new Error('rot must be 0, 90, -90 or 180');
}
const rotSize = (bb, rot) => (rot === 0 || rot === 180 ? [bb.w, bb.h] : [bb.h, bb.w]);
const vDir = (rot) => ({ 0: [0, -1], '-90': [1, 0], 90: [-1, 0], 180: [0, 1] })[String(rot)];

const LABEL_BAND = 7.5; // reserved under small plates for their title
const SIDE_BAND = 7.5;  // reserved beside tall narrow plates (title reads upward)
const SMALL_TITLE = 2.8, SMALL_SUB = 2.1;
const plateNeedsOutsideLabel = (bb) => bb.w < 60 || bb.h < 40;

function plateItem(pl) {
  const bb = bboxUV(pl.outline);
  const title = plateTitle(pl);
  const sub = `cut 1 · ${fmt(bb.w)} x ${fmt(bb.h)}`;
  return { pl, bb, title, sub, outside: plateNeedsOutsideLabel(bb) };
}
function labelMode(it, rot) {
  const [w, h] = rotSize(it.bb, rot);
  if (!it.outside) return { mode: 'inside', W: w, H: h };
  const tw = Math.max(textW(it.title, SMALL_TITLE, true), textW(it.sub, SMALL_SUB)) + 1;
  if (w >= tw) return { mode: 'below', W: w, H: h + LABEL_BAND };
  if (h >= tw + 2) return { mode: 'side', W: w + SIDE_BAND, H: h };
  return { mode: 'below', W: Math.max(w, tw), H: h + LABEL_BAND };
}

function overlapsAny(r, rects, gap) { return rects.some((q) => r[0] < q[2] + gap - 1e-6 && q[0] < r[2] + gap - 1e-6 && r[1] < q[3] + gap - 1e-6 && q[1] < r[3] + gap - 1e-6); }
const inside = (r, a) => r[0] >= a.x0 - 1e-6 && r[1] >= a.y0 - 1e-6 && r[2] <= a.x1 + 1e-6 && r[3] <= a.y1 + 1e-6;

// Bottom-left-fill packer: first rotation in the preference list that fits anywhere, at the lowest then leftmost spot
function packPage(items, area, blocked) {
  const placed = blocked.map((b) => b.slice()); const out = [];
  for (const it of items) {
    let best = null;
    for (const rot of it.rots) {
      const [w, h] = rotSize(it.bb, rot); const lm = labelMode(it, rot);
      const xs = new Set([area.x0]), ys = new Set([area.y0]);
      for (const q of placed) { xs.add(q[2] + GAP); xs.add(q[0]); ys.add(q[3] + GAP); ys.add(q[1]); }
      const cands = []; for (const x of xs) for (const y of ys) cands.push([x, y]);
      cands.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      for (const [x, y] of cands) {
        const r = [x, y, x + lm.W, y + lm.H];
        if (inside(r, area) && !overlapsAny(r, placed, GAP)) { best = { rot, x, y, W: lm.W, H: lm.H, w, h, labelMode: lm.mode }; break; }
      }
      if (best) break;
    }
    if (!best) return null;
    placed.push([best.x, best.y, best.x + best.W, best.y + best.H]);
    out.push({ ...it, ...best, plateX: best.labelMode === 'side' ? best.x : best.x + (best.W - best.w) / 2, plateY: best.y });
  }
  return out;
}
function findSpot(w, h, rects, area, prefer = 'right') {
  const xs = new Set([area.x1 - w, area.x0]), ys = new Set([area.y0]);
  for (const q of rects) { xs.add(q[2] + GAP); xs.add(q[0] - GAP - w); xs.add(q[0]); ys.add(q[3] + GAP); }
  const cands = []; for (const x of xs) for (const y of ys) cands.push([x, y]);
  cands.sort((a, b) => a[1] - b[1] || (prefer === 'right' ? b[0] - a[0] : a[0] - b[0]));
  for (const [x, y] of cands) { const r = [x, y, x + w, y + h]; if (inside(r, area) && !overlapsAny(r, rects, GAP)) return r; }
  return null;
}

// ------------------------------------------------------------------ label collision helper
class Labels {
  constructor() { this.boxes = []; this.segs = []; this.soft = []; }
  static hitBox(a, b) { return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]; }
  static segHitsBox([x1, y1, x2, y2], b) {
    let t0 = 0, t1 = 1; const dx = x2 - x1, dy = y2 - y1;
    const p = [-dx, dx, -dy, dy], q = [x1 - b[0], b[2] - x1, y1 - b[1], b[3] - y1];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; continue; }
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return true;
  }
  free(b, bounds, useSoft = false) {
    if (bounds && (b[0] < bounds[0] || b[1] < bounds[1] || b[2] > bounds[2] || b[3] > bounds[3])) return false;
    if (b[0] < SAFE || b[1] < SAFE || b[2] > PAGE.w - SAFE || b[3] > PAGE.h - SAFE) return false;
    for (const q of this.boxes) if (Labels.hitBox(b, q)) return false;
    for (const s of this.segs) if (Labels.segHitsBox(s, b)) return false;
    if (useSoft) for (const s of this.soft) if (Labels.segHitsBox(s, b)) return false;
    return true;
  }
}
const rectSegs = (r) => [[r[0], r[1], r[2], r[1]], [r[2], r[1], r[2], r[3]], [r[2], r[3], r[0], r[3]], [r[0], r[3], r[0], r[1]]];

// ------------------------------------------------------------------ SVG writers
function polyPath(pts) { return 'M' + pts.map(([x, y]) => `${fmt(x)} ${fmt(y)}`).join(' L') + ' Z'; }
function textEl(x, y, s, fs, opts = {}) {
  const a = [`x="${fmt(x)}"`, `y="${fmt(y)}"`, `font-size="${fs}"`];
  if (opts.anchor) a.push(`text-anchor="${opts.anchor}"`);
  if (opts.bold) a.push('font-weight="700"');
  if (opts.italic) a.push('font-style="italic"');
  if (opts.fill) a.push(`fill="${opts.fill}"`);
  if (opts.rotate) a.push(`transform="rotate(${opts.rotate} ${fmt(x)} ${fmt(y)})"`);
  if (opts.cls) a.push(`class="${opts.cls}"`);
  if (opts.data) for (const [k, v] of Object.entries(opts.data)) a.push(`data-${k}="${esc(v)}"`);
  return `<text ${a.join(' ')}>${esc(s)}</text>`;
}
// text block (several lines) at a centre point; returns its box
function blockBox(lines, fs, cx, cy, lh = 1.12) {
  const w = Math.max(...lines.map((l) => textW(l, fs))); const h = lines.length * fs * lh;
  return [cx - w / 2 - 0.4, cy - h / 2 - 0.3, cx + w / 2 + 0.4, cy + h / 2 + 0.3];
}
function blockSvg(lines, fs, cx, cy, opts = {}, lh = 1.12) {
  const h = lines.length * fs * lh; let y = cy - h / 2 + fs * 0.82;
  return lines.map((l) => { const t = textEl(cx, y, l, fs, { ...opts, anchor: 'middle' }); y += fs * lh; return t; }).join('');
}

function renderPlate(it, L) {
  const { pl, bb, rot } = it;
  const P = placer(bb, rot, it.plateX, it.plateY);
  const parts = [];
  const pageOutline = pl.outline.map(P);
  const [w, h] = rotSize(bb, rot);
  const plateBox = [it.plateX, it.plateY, it.plateX + w, it.plateY + h];
  for (let i = 0; i < pageOutline.length; i++) { const a = pageOutline[i], b = pageOutline[(i + 1) % pageOutline.length]; L.segs.push([a[0], a[1], b[0], b[1]]); }

  parts.push(`<g class="plate" data-plate-id="${esc(pl.plateId)}" data-part-id="${esc(pl.partId)}" data-rotate-deg="${rot}" data-sheet="${pl.nestOnSheet ? pl.nestOnSheet.sheet : ''}" data-bbox-mm="${fmt(plateBox[0])} ${fmt(plateBox[1])} ${fmt(w)} ${fmt(h)}">`);
  const marks = marksFor(pl);
  for (const m of marks) {
    const c = [[m.box.uMin, m.box.vMin], [m.box.uMax, m.box.vMax]].map(P);
    const r = [Math.min(c[0][0], c[1][0]), Math.min(c[0][1], c[1][1]), Math.max(c[0][0], c[1][0]), Math.max(c[0][1], c[1][1])];
    const under = m.rel !== 'on';
    const style = under ? `fill="none" stroke="${UNDER}" stroke-width="0.3" stroke-dasharray="0.6 0.8"`
      : m.chassis ? `fill="${MARK_FILL}" stroke="${MARK}" stroke-width="0.3" stroke-dasharray="2 1"`
        : m.stacked ? `fill="none" stroke="${MARK}" stroke-width="0.25" stroke-dasharray="4 1.2 1 1.2"`
          : `fill="none" stroke="${MARK}" stroke-width="0.3" stroke-dasharray="2 1"`;
    parts.push(`<rect class="mark ${under ? 'mark-under' : 'mark-on'}" data-mark-part="${esc(m.partId)}" data-rel="${m.rel}" x="${fmt(r[0])}" y="${fmt(r[1])}" width="${fmt(r[2] - r[0])}" height="${fmt(r[3] - r[1])}" ${style}/>`);
    m.pageBox = r;
    for (const s of rectSegs(r)) L.soft.push(s);
  }
  for (const c of pl.cutouts || []) {
    const u0 = c.centre[0] - c.sizeMm[0] / 2, u1 = c.centre[0] + c.sizeMm[0] / 2, v0 = c.centre[1] - c.sizeMm[1] / 2, v1 = c.centre[1] + c.sizeMm[1] / 2;
    const pts = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(P);
    parts.push(`<path class="cutout" data-cutout-id="${esc(c.id)}" d="${polyPath(pts)}" fill="url(#hatch)" stroke="${INK}" stroke-width="0.35"/>`);
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    c.pageBox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  parts.push(`<path class="cut" d="${polyPath(pageOutline)}" fill="none" stroke="${INK}" stroke-width="0.5" stroke-linejoin="round"/>`);
  for (const ho of pl.holes || []) {
    const [x, y] = P(ho.centre); const r = ho.diaMm / 2;
    parts.push(`<g class="hole" data-hole-id="${esc(ho.id)}" data-dia-mm="${ho.diaMm}"><circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(r)}" fill="#FFFFFF" stroke="${INK}" stroke-width="0.35"/><path d="M${fmt(x - r - 0.8)} ${fmt(y)} H${fmt(x + r + 0.8)} M${fmt(x)} ${fmt(y - r - 0.8)} V${fmt(y + r + 0.8)}" stroke="${INK}" stroke-width="0.18"/></g>`);
    L.boxes.push([x - r - 0.8, y - r - 0.8, x + r + 0.8, y + r + 0.8]);
  }
  parts.push('</g>');
  return { svg: parts.join('\n'), marks, P, plateBox };
}

function tryPlace(L, cands, w, h, bounds, useSoft) {
  for (const [cx, cy] of cands) {
    const b = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
    if (L.free(b, bounds, useSoft)) return { cx, cy, b };
  }
  return null;
}
function aroundBox(r, w, h, dists) {
  const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2; const out = [];
  for (const d of dists) {
    out.push([r[2] + d + w / 2, cy], [r[0] - d - w / 2, cy], [cx, r[1] - d - h / 2], [cx, r[3] + d + h / 2],
      [r[2] + d + w / 2, r[1] - d - h / 2], [r[0] - d - w / 2, r[1] - d - h / 2], [r[2] + d + w / 2, r[3] + d + h / 2], [r[0] - d - w / 2, r[3] + d + h / 2]);
  }
  return out;
}
function leader(from, r) {
  // thin line from the label box edge to the nearest point of the mark box
  const cx = (from[0] + from[2]) / 2, cy = (from[1] + from[3]) / 2;
  const px = Math.max(r[0], Math.min(cx, r[2])), py = Math.max(r[1], Math.min(cy, r[3]));
  const qx = Math.max(from[0], Math.min(px, from[2])), qy = Math.max(from[1], Math.min(py, from[3]));
  if (Math.hypot(px - qx, py - qy) < 0.8) return '';
  return `<path class="leader" d="M${fmt(qx)} ${fmt(qy)} L${fmt(px)} ${fmt(py)}" stroke="${SOFT}" stroke-width="0.15"/>`;
}

function plateLabels(it, rp, L, warn) {
  const { pl, rot } = it; const P = rp.P; const out = [];
  const fw = faceWords(pl);
  const [w, h] = rotSize(it.bb, rot);
  const cutBoxes = (pl.cutouts || []).map((c) => c.pageBox);
  const markBoxes = rp.marks.map((m) => m.pageBox);
  for (const b of cutBoxes) L.boxes.push(b);

  // 1. hole diameters (hard: every hole gets its number)
  for (const ho of pl.holes || []) {
    const [x, y] = P(ho.centre); const r = ho.diaMm / 2; const s = holeLabel(ho.diaMm); const fs = ho.diaMm >= 6 ? 2.4 : 2.0;
    const tw = textW(s, fs) + 0.6, th = fs * 1.05;
    const box = [x - r - 0.8, y - r - 0.8, x + r + 0.8, y + r + 0.8];
    const got = tryPlace(L, aroundBox(box, tw, th, [0.3, 1.5, 3.0]), tw, th, null, true) || tryPlace(L, aroundBox(box, tw, th, [0.3, 1.5, 3.0, 5]), tw, th, null, false);
    if (got) { L.boxes.push(got.b); out.push(textEl(got.cx, got.cy + fs * 0.36, s, fs, { anchor: 'middle', cls: 'hole-label', data: { 'plate-id': pl.plateId, 'hole-id': ho.id, 'dia-mm': fmt(ho.diaMm) } })); }
    else warn.push(`${pl.plateId}: no room for the label of hole ${ho.id}`);
  }
  // 2. cut-out labels: kind + size, then what it is for (wrapped)
  for (const c of pl.cutouts || []) {
    const r = c.pageBox; const sw = r[2] - r[0], sh = r[3] - r[1];
    const kind = /notch|open/i.test(c.purpose + c.id) ? 'NOTCH' : /pocket/i.test(c.purpose + c.id) ? 'POCKET' : /window/i.test(c.purpose + c.id) ? 'WINDOW' : Math.min(...c.sizeMm) <= 6 ? 'SLOT' : 'CUT-OUT';
    const l1 = `${kind} ${fmt(c.sizeMm[0])} x ${fmt(c.sizeMm[1])}`;
    const what = clip(String(c.purpose || '').split(/[(:;]/)[0].trim(), 44);
    const fs = 2.0;
    const lines2 = wrap(what, 22);
    const lines = [l1, ...lines2];
    const bw = Math.max(...lines.map((l, i) => textW(l, i ? fs * 0.9 : fs, i === 0))) + 0.8, bh = fs * 1.15 * lines.length + 0.4;
    const insideOk = sw > bw + 1.5 && sh > bh + 1.5;
    const renderAt = (cx, cy, knock) => {
      let y = cy - bh / 2 + fs * 0.85; const s = [];
      if (knock) s.push(`<rect x="${fmt(cx - bw / 2)}" y="${fmt(cy - bh / 2)}" width="${fmt(bw)}" height="${fmt(bh)}" fill="#FFFFFF" opacity="0.92"/>`);
      lines.forEach((l, i) => { s.push(textEl(cx, y, l, i ? fs * 0.9 : fs, { anchor: 'middle', bold: i === 0, cls: 'cutout-label', data: i === 0 ? { 'cutout-id': c.id } : undefined })); y += fs * 1.15; });
      return s.join('');
    };
    if (insideOk) { out.push(renderAt((r[0] + r[2]) / 2, (r[1] + r[3]) / 2, true)); continue; }
    // first try spots clear of part marks; if the label has to sit over a dashed mark, give it a white knock-out
    let got = tryPlace(L, aroundBox(r, bw, bh, [0.6, 2, 4, 7]), bw, bh, null, true), knock = false;
    if (!got) { got = tryPlace(L, aroundBox(r, bw, bh, [0.6, 2, 4, 7, 10]), bw, bh, null, false); knock = !!got; }
    if (got) { L.boxes.push(got.b); out.push(renderAt(got.cx, got.cy, knock)); out.push(leader(got.b, r)); }
    else warn.push(`${pl.plateId}: no room for the label of cut-out ${c.id}`);
  }
  // 3. plate title (inside big plates, beside or under small ones)
  if (!it.outside) {
    const T1 = it.title.toUpperCase(), S1 = `cut 1 · ${fmt(it.bb.w)} x ${fmt(it.bb.h)} mm`;
    // wide variants first, then narrow stacked ones; each line: [text, size, bold, italic]
    const variants = [];
    for (const [tfs, sfs] of [[3.6, 2.3], [3.0, 2.0]]) variants.push([[T1, tfs, true], [S1, sfs], [fw.face, sfs, false, true]]);
    for (const [tfs, sfs] of [[3.2, 2.0], [2.7, 1.8]]) variants.push([...wrap(T1, 10).map((l) => [l, tfs, true]), ['cut 1', sfs], [`${fmt(it.bb.w)} x ${fmt(it.bb.h)} mm`, sfs], ...wrap(fw.face, 12).map((l) => [l, sfs, false, true])]);
    const cands = [];
    for (let kx = 0.1; kx <= 0.901; kx += 0.05) for (let ky = 0.1; ky <= 0.901; ky += 0.05) cands.push([it.plateX + w * kx, it.plateY + h * ky]);
    const pcx = it.plateX + w / 2, pcy = it.plateY + h / 2;
    cands.sort((a, b) => Math.hypot(a[0] - pcx, (a[1] - pcy) * 0.8) - Math.hypot(b[0] - pcx, (b[1] - pcy) * 0.8));
    // never centre the title inside a small mark (it would read as that part's label); big marks (the bank) are fine
    const smallMarks = markBoxes.filter((r) => (r[2] - r[0]) * (r[3] - r[1]) < 0.3 * w * h);
    const notInMark = (c) => !smallMarks.some((r) => c[0] > r[0] && c[0] < r[2] && c[1] > r[1] && c[1] < r[3]);
    let placed = false;
    for (const pass of [true, false]) {
      for (const lines of variants) {
        const tw = Math.max(...lines.map((l) => textW(l[0], l[1], l[2]))) + 1.2;
        const th = lines.reduce((s, l) => s + l[1] * 1.18, 0) + 0.6;
        const got = tryPlace(L, cands.filter(notInMark), tw, th, rp.plateBox, pass);
        if (!got) continue;
        L.boxes.push(got.b);
        let y = got.cy - th / 2 + 0.3 + lines[0][1] * 0.86;
        lines.forEach((l, i) => {
          out.push(textEl(got.cx, y, l[0], l[1], { anchor: 'middle', bold: !!l[2], italic: !!l[3], cls: i === 0 ? 'plate-title' : 'plate-sub', data: i === 0 ? { 'plate-id': pl.plateId } : undefined }));
          if (i + 1 < lines.length) y += l[1] * 0.32 + lines[i + 1][1] * 0.86;
        });
        placed = true; break;
      }
      if (placed) break;
    }
    if (!placed) warn.push(`${pl.plateId}: no room for the title inside the plate`);
  } else if (it.labelMode === 'side') {
    const x1 = it.plateX + w + 3.0, x2 = it.plateX + w + 5.9, cy = it.plateY + h / 2;
    out.push(textEl(x1, cy, it.title, SMALL_TITLE, { anchor: 'middle', bold: true, rotate: -90, cls: 'plate-title', data: { 'plate-id': pl.plateId } }));
    out.push(textEl(x2, cy, it.sub, SMALL_SUB, { anchor: 'middle', rotate: -90, cls: 'plate-sub' }));
    L.boxes.push([it.plateX + w, it.plateY, it.plateX + w + SIDE_BAND, it.plateY + h]);
  } else {
    const cx = it.x + it.W / 2; const y = it.plateY + h + 3.2;
    out.push(textEl(cx, y, it.title, SMALL_TITLE, { anchor: 'middle', bold: true, cls: 'plate-title', data: { 'plate-id': pl.plateId } }));
    out.push(textEl(cx, y + 3.0, it.sub, SMALL_SUB, { anchor: 'middle', cls: 'plate-sub' }));
    L.boxes.push([it.x, it.plateY + h, it.x + it.W, it.plateY + h + LABEL_BAND]);
  }
  // 4. joint edges: which edge meets which plate
  const jointDone = new Set(), jointMissed = new Set();
  for (const j of jointEdges(pl)) {
    const A = P(j.a), B = P(j.b);
    const vertical = Math.abs(A[0] - B[0]) < Math.abs(A[1] - B[1]);
    const fs = 1.9; const s = j.word; const tw = textW(s, fs) + 0.6;
    const pcx = (rp.plateBox[0] + rp.plateBox[2]) / 2, pcy = (rp.plateBox[1] + rp.plateBox[3]) / 2;
    let ok = false;
    // just outside the edge first (the side away from the plate centre), then just inside it; several spots along it
    for (const sideSign of [1, -1]) {
      for (const k of [0.5, 0.35, 0.65, 0.25, 0.75]) {
        const mx = A[0] + (B[0] - A[0]) * k, my = A[1] + (B[1] - A[1]) * k;
        let cx, cy, wB, hB, rotate = 0;
        if (vertical) { const side = (mx < pcx ? -1 : 1) * sideSign; cx = mx + side * 1.6; cy = my; wB = fs * 1.1; hB = tw; rotate = -90; }
        else { const side = (my < pcy ? -1 : 1) * sideSign; cx = mx; cy = my + side * 1.7; wB = tw; hB = fs * 1.1; }
        const b = [cx - wB / 2, cy - hB / 2, cx + wB / 2, cy + hB / 2];
        if (!L.free(b, null, false)) continue;
        L.boxes.push(b);
        out.push(`<g class="joint-edge" data-plate-id="${esc(pl.plateId)}" data-with="${esc(j.with)}">${textEl(cx + (rotate ? fs * 0.36 : 0), cy + (rotate ? 0 : fs * 0.36), s, fs, { anchor: 'middle', italic: true, bold: true, fill: MARK, rotate: rotate || undefined })}</g>`);
        ok = true; break;
      }
      if (ok) break;
    }
    if (ok) jointDone.add(j.with); else jointMissed.add(j.with);
  }
  for (const wth of jointMissed) if (!jointDone.has(wth)) warn.push(`${pl.plateId}: no room for the joint label for ${wth}`);
  // 5. part marks: name inside the box (1 or 2 lines, or turned for tall strips), else beside it with a leader line
  for (const m of rp.marks) {
    const r = m.pageBox; const prefix = m.rel === 'on' ? fw.onWord : m.rel === 'through' ? '' : fw.underWord;
    const s = prefix + m.name; const fill = m.rel === 'on' ? MARK : UNDER;
    const bw = r[2] - r[0], bh = r[3] - r[1];
    const opts = { italic: true, fill, cls: 'mark-label', data: { 'mark-part': m.partId } };
    let done = false;
    for (const fs of [2.0, 1.7]) {
      if (done) break;
      for (const lines of [[s], wrap(s, Math.max(8, Math.ceil(s.length / 2) + 2))]) {
        const bb2 = blockBox(lines, fs, 0, 0); const tw = bb2[2] - bb2[0], th = bb2[3] - bb2[1];
        if (tw + 1.0 > bw || th + 1.0 > bh) continue;
        const cands = [[(r[0] + r[2]) / 2, (r[1] + r[3]) / 2], [(r[0] + r[2]) / 2, r[1] + th / 2 + 0.6], [(r[0] + r[2]) / 2, r[3] - th / 2 - 0.6], [r[0] + tw / 2 + 0.6, r[1] + th / 2 + 0.6], [r[2] - tw / 2 - 0.6, r[3] - th / 2 - 0.6],
          [r[0] + tw / 2 + 0.6, (r[1] + r[3]) / 2], [r[2] - tw / 2 - 0.6, (r[1] + r[3]) / 2], [r[2] - tw / 2 - 0.6, r[1] + th / 2 + 0.6], [r[0] + tw / 2 + 0.6, r[3] - th / 2 - 0.6]];
        const inner = [r[0] + 0.3, r[1] + 0.3, r[2] - 0.3, r[3] - 0.3];
        // the label's own box edges are not obstacles for it
        const own = new Set(rectSegs(r).map((q) => q.join(',')));
        const savedSoft = L.soft; L.soft = savedSoft.filter((q) => !own.has(q.join(',')));
        const got = tryPlace(L, cands, tw, th, inner, true) || tryPlace(L, cands, tw, th, inner, false);
        L.soft = savedSoft;
        if (got) { L.boxes.push(got.b); out.push(blockSvg(lines, fs, got.cx, got.cy, opts)); done = true; break; }
      }
    }
    if (!done && bh > bw * 2.5 && bw >= 2.6) {
      // tall narrow strip (a bed rail): turned text inside it
      const fs = Math.min(2.0, bw - 1.0); const tw = textW(s, fs);
      for (const k of [0.5, 0.3, 0.7, 0.2, 0.8]) {
        const cy = r[1] + bh * k; const b = [r[0] + 0.2, cy - tw / 2, r[2] - 0.2, cy + tw / 2];
        if (b[1] > r[1] && b[3] < r[3] && L.free(b, null, false)) { L.boxes.push(b); out.push(textEl((r[0] + r[2]) / 2 + fs * 0.36, cy, s, fs, { ...opts, anchor: 'middle', rotate: -90 })); done = true; break; }
      }
    }
    if (!done) {
      const fs = 1.8; const lines = textW(s, fs) > 26 ? wrap(s, 18) : [s];
      const bb2 = blockBox(lines, fs, 0, 0); const tw = bb2[2] - bb2[0], th = bb2[3] - bb2[1];
      const got = tryPlace(L, aroundBox(r, tw, th, [0.8, 2.5, 5, 8, 12]), tw, th, null, true) || tryPlace(L, aroundBox(r, tw, th, [0.8, 2.5, 5, 8, 12, 16]), tw, th, null, false);
      if (got) { L.boxes.push(got.b); out.push(blockSvg(lines, fs, got.cx, got.cy, opts)); out.push(leader(got.b, r)); done = true; }
    }
    if (!done) warn.push(`${pl.plateId}: no room for the mark label ${m.partId}`);
  }
  // 6. direction arrow (+v): FRONT for deck plates, TOP for upright ones
  const dv = vDir(rot); const len = 7; const word = fw.up; const afs = 2.2; const tw = textW(word, afs, true);
  const cands = [];
  for (const k of [0.4, 0.34, 0.28, 0.2, 0.12, 0.05]) for (const off of [0, -0.25, 0.25, -0.38, 0.38]) {
    const ax = it.plateX + w / 2 + dv[0] * w * k + (dv[1] !== 0 ? w * off : 0);
    const ay = it.plateY + h / 2 + dv[1] * h * k + (dv[0] !== 0 ? h * off : 0);
    cands.push([ax, ay]);
  }
  let arrowDone = false;
  for (const [ax, ay] of cands) {
    const x1 = ax - dv[0] * len / 2, y1 = ay - dv[1] * len / 2, x2 = ax + dv[0] * len / 2, y2 = ay + dv[1] * len / 2;
    const tx = dv[0] !== 0 ? (dv[0] > 0 ? x1 - 1 - tw : x1 + 1) : ax - tw / 2;
    const ty = dv[1] !== 0 ? (dv[1] < 0 ? y1 + afs + 0.8 : y1 - 0.8) : ay + afs * 0.35;
    const box = [Math.min(x1, x2, tx) - 0.8, Math.min(y1, y2, ty - afs) - 0.8, Math.max(x1, x2, tx + tw) + 0.8, Math.max(y1, y2, ty) + 0.8];
    if (L.free(box, rp.plateBox, true)) {
      L.boxes.push(box);
      out.push(`<g class="dir-arrow" data-plate-id="${esc(pl.plateId)}"><path d="M${fmt(x1)} ${fmt(y1)} L${fmt(x2)} ${fmt(y2)}" stroke="${ACCENT}" stroke-width="0.7" marker-end="url(#arrow)"/>${textEl(tx, ty, word, afs, { bold: true, fill: ACCENT })}</g>`);
      arrowDone = true; break;
    }
  }
  if (!arrowDone && !it.outside) warn.push(`${pl.plateId}: no room for the direction arrow`);
  return out.join('\n');
}

// ------------------------------------------------------------------ page furniture
function defs() {
  return `<defs>
  <pattern id="hatch" patternUnits="userSpaceOnUse" width="1.6" height="1.6" patternTransform="rotate(45)"><rect width="1.6" height="1.6" fill="#FFFFFF"/><line x1="0" y1="0" x2="0" y2="1.6" stroke="${HATCH}" stroke-width="0.35"/></pattern>
  <marker id="arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0 L6 3 L0 6 Z" fill="${ACCENT}"/></marker>
</defs>`;
}
function alignmentMarks() {
  const m = CROSS; const pts = [[m, m], [PAGE.w - m, m], [m, PAGE.h - m], [PAGE.w - m, PAGE.h - m]];
  const svg = pts.map(([x, y], i) => `<g class="align-mark" data-align="${['tl', 'tr', 'bl', 'br'][i]}" data-x-mm="${x}" data-y-mm="${y}"><circle cx="${x}" cy="${y}" r="1.3" fill="none" stroke="${INK}" stroke-width="0.25"/><path d="M${x - 2.4} ${y} H${x + 2.4} M${x} ${y - 2.4} V${y + 2.4}" stroke="${INK}" stroke-width="0.25"/></g>`).join('\n');
  return { svg, across: PAGE.w - 2 * m, down: PAGE.h - 2 * m, pts };
}
function titleBlock(x, y, w, pageNo, pages, sheetNo, nPlates) {
  // the material in short ("3 mm poplar plywood"): the shop and record stay in the data
  const short = shortName(MATERIAL);
  const mat = /\b\d+(\.\d+)?\s*mm\b/.test(short) ? short : `${short}, ${T} mm`;
  const matLine = `${mat} · ${nPlates} part${nPlates === 1 ? '' : 's'}`;
  const matFs = Math.min(2.2, (w - 8.5) / Math.max(1, matLine.length * 0.55));
  const s = [`<g class="title-block" data-page="${pageNo}" data-pages="${pages}" data-material="${esc(MATERIAL)}">`,
    `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${TITLE_H}" rx="1.5" fill="#FFFFFF" stroke="${INK}" stroke-width="0.6"/>`,
    `<rect x="${fmt(x)}" y="${fmt(y)}" width="4" height="${TITLE_H}" fill="${ACCENT}"/>`,
    textEl(x + 6.5, y + 7.2, 'PIP · DR-1', 5.4, { bold: true }),
    textEl(x + 6.5, y + 12.6, 'CHASSIS TEMPLATE', 3.4, { bold: true, fill: ACCENT }),
    textEl(x + 6.5, y + 18, `Page ${pageNo} of ${pages} · ${SHEET_WORD} ${sheetNo}`, 2.6, { bold: true, cls: 'sheet-line' }),
    textEl(x + 6.5, y + 22, matLine, fmt(matFs), { cls: 'material-line' }),
    textEl(x + 6.5, y + 26, 'True size 1:1: print at 100% / Actual size', 2.0),
    textEl(x + 6.5, y + 30, `Design Rev ${META.rev} · ${REV_DATE}`, 2.0, { fill: SOFT }),
    // fix round (USER-17, USER-30): the reader's line names the drill bit; the generator note stays in the source only
    ...(HAS_M3 ? [textEl(x + 6.5, y + 35, `M3 holes: use the ${DRILL} mm bit`, 2.2, { bold: true, cls: 'drill-line' })] : []),
    '<!-- Made by scripts/gen-template.mjs from data/design.json: do not edit by hand, regenerate. -->',
    '</g>'];
  return s.join('\n');
}
function squareBlock(x, y) {
  const s = SQUARE; const lo = SCALE_CHECK ? SCALE_CHECK.min / 2 : null, hi = SCALE_CHECK ? SCALE_CHECK.max / 2 : null;
  const cx = x + s / 2;
  const out = [`<g id="scale-square" class="scale-square" data-size-mm="${s}">`,
    `<rect x="${fmt(x)}" y="${fmt(y)}" width="${s}" height="${s}" fill="none" stroke="${INK}" stroke-width="0.4"/>`,
    `<rect x="${fmt(x + 0.7)}" y="${fmt(y + 0.7)}" width="${fmt(s - 1.4)}" height="${fmt(s - 1.4)}" fill="none" stroke="${ACCENT}" stroke-width="0.25" stroke-dasharray="1 1"/>`,
    textEl(cx, y + 10, 'MEASURE ME', 3.6, { anchor: 'middle', bold: true }),
    textEl(cx, y + 16, `${s} mm square`, 3.0, { anchor: 'middle', bold: true, fill: ACCENT }),
    textEl(cx, y + 22, 'Measure both sides', 2.3, { anchor: 'middle' }),
    textEl(cx, y + 26, 'with the steel ruler.', 2.3, { anchor: 'middle' })];
  if (lo != null) out.push(textEl(cx, y + 31, `Pass: ${f2(lo)} to ${f2(hi)} mm`, 2.3, { anchor: 'middle', bold: true }));
  out.push(textEl(cx, y + 37, 'If this is not exactly', 2.3, { anchor: 'middle' }),
    textEl(cx, y + 40.6, `${s} mm, print again at`, 2.3, { anchor: 'middle' }),
    textEl(cx, y + 44.2, '100% / Actual size', 2.3, { anchor: 'middle', bold: true }),
    textEl(cx, y + 47.6, '(not "Fit to page").', 2.3, { anchor: 'middle' }), '</g>');
  return out.join('\n');
}
function scaleBar(x, y, vertical) {
  const L = BAR; const segs = Math.round(L / 10);
  const out = [`<g id="scale-bar" class="scale-bar" data-length-mm="${L}" data-orientation="${vertical ? 'vertical' : 'horizontal'}">`];
  for (let i = 0; i < segs; i++) {
    const fill = i % 2 === 0 ? INK : '#FFFFFF';
    out.push(vertical ? `<rect x="${fmt(x)}" y="${fmt(y + i * 10)}" width="4" height="10" fill="${fill}" stroke="${INK}" stroke-width="0.2"/>`
      : `<rect x="${fmt(x + i * 10)}" y="${fmt(y)}" width="10" height="4" fill="${fill}" stroke="${INK}" stroke-width="0.2"/>`);
  }
  if (vertical) {
    out.push(`<path class="bar-ends" d="M${fmt(x - 3)} ${fmt(y)} H${fmt(x + 6)} M${fmt(x - 3)} ${fmt(y + L)} H${fmt(x + 6)}" stroke="${ACCENT}" stroke-width="0.35"/>`);
    for (let i = 0; i <= segs; i += 5) out.push(textEl(x - 3.8, y + i * 10 + 0.9, String(i * 10), 2.4, { anchor: 'end', bold: i === segs }));
  } else {
    out.push(`<path class="bar-ends" d="M${fmt(x)} ${fmt(y - 3)} V${fmt(y + 6)} M${fmt(x + L)} ${fmt(y - 3)} V${fmt(y + 6)}" stroke="${ACCENT}" stroke-width="0.35"/>`);
    for (let i = 0; i <= segs; i += 5) out.push(textEl(x + i * 10, y + 10.5, String(i * 10), 2.4, { anchor: 'middle', bold: i === segs }));
  }
  out.push('</g>');
  return out.join('\n');
}
const BAR_NOTE = () => {
  const lo = SCALE_CHECK ? SCALE_CHECK.min : null, hi = SCALE_CHECK ? SCALE_CHECK.max : null;
  return [
    ['TEST BAR', 3.0, true, ACCENT], ['measure me -', 2.3, true], ['if this is not', 2.3, false], [`exactly ${BAR} mm,`, 2.3, false],
    ['print at 100% /', 2.3, true], ['Actual size.', 2.3, true], ['Never "Fit to page".', 2.1, false],
    [lo != null ? `Pass: ${f2(lo)}-${f2(hi)} mm` : '', 2.3, true], ['Measure between', 2.1, false], ['the orange lines.', 2.1, false],
  ].filter((l) => l[0]);
};
const barNote = (x, y) => BAR_NOTE().map((l, i) => textEl(x, y + i * 3.6, l[0], l[1], { bold: l[2], fill: l[3] })).join('\n');
const BAR_NOTE_W = () => Math.max(...BAR_NOTE().map((l) => textW(l[0], l[1], l[2])));

const KEY_ROWS = (am) => [
  ['cut', CUT_KEY[0], CUT_KEY[1]],
  ['hatch', CUTOUT_KEY[0], CUTOUT_KEY[1]],
  ...(HAS_M3 ? [['hole', 'Drill. M3 = screw hole:', `use the ${DRILL} mm drill bit`]] : []),
  ...(HAS_OTHER_HOLES ? [['hole', 'Drill. Number = hole', 'size in mm']] : []),
  ['mark', 'Mark only: a part', 'sits here (no cut)'],
  ['under', 'Part under or behind', 'this face (no cut)'],
  ['joint', 'Edge that meets', 'another part'],
  ['arrow', 'Points to the front', '(or to the top)'],
  ['cross', `Crosses: ${am.across} mm across,`, `${am.down} mm down`],
];
const KEY_W = (am) => 9 + Math.max(...KEY_ROWS(am).map((r) => Math.max(textW(r[1], 2.1), textW(r[2], 2.1))));
const KEY_H = (am) => 7.5 + KEY_ROWS(am).length * 7.2;
function legendBlock(x, y, am) {
  const out = ['<g class="legend">', textEl(x, y + 3, 'KEY', 3.0, { bold: true })];
  let yy = y + 7.5;
  for (const [kind, a, b] of KEY_ROWS(am)) {
    const sx = x, sy = yy - 1.4;
    if (kind === 'cut') out.push(`<path d="M${fmt(sx)} ${fmt(sy)} h7" stroke="${INK}" stroke-width="0.5"/>`);
    if (kind === 'hatch') out.push(`<rect x="${fmt(sx)}" y="${fmt(sy - 1.8)}" width="7" height="3.6" fill="url(#hatch)" stroke="${INK}" stroke-width="0.35"/>`);
    if (kind === 'hole') out.push(`<circle cx="${fmt(sx + 3.5)}" cy="${fmt(sy)}" r="1.6" fill="#FFFFFF" stroke="${INK}" stroke-width="0.35"/><path d="M${fmt(sx + 1.1)} ${fmt(sy)} h4.8 M${fmt(sx + 3.5)} ${fmt(sy - 2.4)} v4.8" stroke="${INK}" stroke-width="0.18"/>`);
    if (kind === 'mark') out.push(`<rect x="${fmt(sx)}" y="${fmt(sy - 1.6)}" width="7" height="3.2" fill="${MARK_FILL}" stroke="${MARK}" stroke-width="0.3" stroke-dasharray="2 1"/>`);
    if (kind === 'under') out.push(`<rect x="${fmt(sx)}" y="${fmt(sy - 1.6)}" width="7" height="3.2" fill="none" stroke="${UNDER}" stroke-width="0.3" stroke-dasharray="0.6 0.8"/>`);
    if (kind === 'joint') out.push(textEl(sx + 3.5, sy + 0.7, 'side', 1.9, { anchor: 'middle', italic: true, bold: true, fill: MARK }));
    if (kind === 'arrow') out.push(`<path d="M${fmt(sx)} ${fmt(sy)} h6" stroke="${ACCENT}" stroke-width="0.7" marker-end="url(#arrow)"/>`);
    if (kind === 'cross') out.push(`<circle cx="${fmt(sx + 3.5)}" cy="${fmt(sy)}" r="1.3" fill="none" stroke="${INK}" stroke-width="0.25"/><path d="M${fmt(sx + 1.1)} ${fmt(sy)} h4.8 M${fmt(sx + 3.5)} ${fmt(sy - 2.4)} v4.8" stroke="${INK}" stroke-width="0.25"/>`);
    out.push(textEl(x + 9, yy - 0.6, a, 2.1));
    if (b) out.push(textEl(x + 9, yy + 2.4, b, 2.1, { fill: SOFT }));
    yy += 7.2;
  }
  out.push('</g>');
  return out.join('\n');
}
// how-to box from steps.json stage "cut-chassis" (the lines that are about the template)
// The sheet plan covers EVERY page (a page may have no room for its own how-to box): which page goes on which
// sheet, and how to lay it so its parts sit on the sheet.
function sheetPlanLine() {
  const plan = new Map();
  pagesOut.forEach((pg, k) => { if (!plan.has(pg.sheet)) plan.set(pg.sheet, []); plan.get(pg.sheet).push(k + 1); });
  if (pagesOut.length < 2 && plan.size < 2) return '';
  const bits = [...plan].map(([s, ps], i) => {
    const who = ps.length > 1 ? `pages ${ps.join(' and ')}` : `page ${ps[0]}`;
    const verb = i === 0 ? (ps.length > 1 ? ' go' : ' goes') : '';
    const share = ps.length > 1 ? ' (cut one page\'s parts, then lay the next page on the rest of that sheet)' : '';
    return `${who}${verb} on ${SHEET_WORD} ${s}${share}`;
  });
  let s = bits.join(', ') + '.'; s = s[0].toUpperCase() + s.slice(1);
  const size = SHEET_MM ? `${SHEET_ALONG} x ${SHEET_ACROSS} mm` : '';
  if (size && pagesOut.every((pg) => pg.fits)) s += ` Each page's parts fit one ${size} sheet: put the page's left edge on the sheet's long edge (the title side may hang over).`;
  return s;
}
function howToLines(pagePlates) {
  const st = steps && Array.isArray(steps.stages) ? steps.stages.find((s) => s.id === 'cut-chassis') : null;
  const src = st ? st.steps.filter((t) => /template|print|tape it|cut each|drill/i.test(t)).slice(0, 4).map(resolveText) : [];
  const extra = [];
  const plan = sheetPlanLine(); if (plan) extra.push(plan);
  if (pagePlates.some((pl) => pl.frame.plane === 'xy')) extra.push(`${pagePlates.filter((pl) => pl.frame.plane === 'xy').map(plateTitle).join(' and ')}: drawn seen from behind, so tape the paper on the BACK face (the front stays clean and the slots land on the right side).`);
  if (pagePlates.some((pl) => pl.frame.plane === 'xz')) extra.push('Deck parts: drawn seen from above, paper on the TOP face, FRONT arrow forward.');
  return [...src, ...extra];
}
function howToBlock(x, y, w, lines) {
  const fs = 2.3; const maxChars = Math.floor((w - 6) / (fs * 0.55));
  const out = ['<g class="how-to">', `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="HOWTO_H" rx="1.2" fill="#FFF7F2" stroke="${ACCENT}" stroke-width="0.4"/>`, textEl(x + 3, y + 5, 'HOW TO USE THIS PAGE', 3.0, { bold: true, fill: ACCENT })];
  let yy = y + 9.5;
  lines.forEach((t, i) => {
    const wl = wrap(t, maxChars - 3);
    out.push(textEl(x + 3, yy, `${i + 1}.`, fs, { bold: true }));
    for (const l of wl) { out.push(textEl(x + 7, yy, l, fs)); yy += fs * 1.3; }
    yy += 0.8;
  });
  const h = yy - y + 1;
  out[1] = out[1].replace('HOWTO_H', fmt(h));
  out.push('</g>');
  return { svg: out.join('\n'), h };
}
const howToHeight = (w, lines) => howToBlock(0, 0, w, lines).h;

// ------------------------------------------------------------------ build the pages
const bySheet = new Map();
for (const pl of chassis.plates) {
  const s = pl.nestOnSheet && pl.nestOnSheet.sheet ? pl.nestOnSheet.sheet : 1;
  if (!bySheet.has(s)) bySheet.set(s, []);
  bySheet.get(s).push(pl);
}
const sheetNos = [...bySheet.keys()].sort((a, b) => a - b);
const colX = PAGE.w - SAFE - COL_W;
// plates stay where the bought sheet is under the paper: the page's left edge on the sheet's long edge
const SHEET_ACROSS = SHEET_MM ? Math.min(...SHEET_MM) : Infinity, SHEET_ALONG = SHEET_MM ? Math.max(...SHEET_MM) : Infinity;
const plateArea = { x0: SAFE + 2, y0: SAFE + 4, x1: Math.min(PAGE.w - SAFE, SHEET_ACROSS), y1: Math.min(PAGE.h - SAFE, SHEET_ALONG) };
const infoArea = { x0: SAFE + 2, y0: SAFE + 4, x1: PAGE.w - SAFE, y1: PAGE.h - SAFE };
const AM = alignmentMarks();
const pagesOut = [];
const warnings = [];

// one page per foam sheet; if a sheet's plates do not fit one page (bigger bank after Stage 0), they spill onto
// extra pages for the same sheet (largest plates first) instead of failing
function packSheet(items) {
  const cb = [colX, plateArea.y0, PAGE.w - SAFE, plateArea.y0 + TITLE_H + 4 + SQUARE];
  const tryInfo = (placed) => {
    const rects = [cb, ...placed.map((it) => [it.x, it.y, it.x + it.W, it.y + it.H])];
    const barW = BAR_NOTE_W() + 2 + 5 + 4 + 0.5, barH = BAR + 4;
    let bar = findSpot(barW, barH, rects, infoArea, 'right'), barVertical = true;
    if (!bar) { bar = findSpot(BAR + 8, 16 + BAR_NOTE().length * 3.6, rects, infoArea, 'right'); barVertical = false; }
    if (!bar) return null;
    rects.push(bar);
    const key = findSpot(KEY_W(AM), KEY_H(AM), rects, infoArea, 'right');
    if (!key) return null;
    rects.push(key);
    return { rects, bar, barVertical, key };
  };
  const pages = []; let left = items.slice();
  while (left.length) {
    let take = left.length, got = null;
    for (; take >= 1; take--) {
      const placed = packPage(left.slice(0, take), plateArea, [cb]);
      const info = placed && tryInfo(placed);
      if (placed && info) { got = { placed, info }; break; }
    }
    if (!got) throw new Error(`plate ${left[0].pl.plateId} does not fit an A4 page even on its own`);
    pages.push(got); left = left.slice(take);
  }
  return pages;
}

for (const s of sheetNos) {
  const items = bySheet.get(s).map(plateItem)
    .sort((a, b) => b.bb.w * b.bb.h - a.bb.w * a.bb.h || a.pl.plateId.localeCompare(b.pl.plateId));
  for (const it of items) it.rots = [0, -90, 90];
  for (const { placed, info } of packSheet(items)) {
  const { rects, bar, barVertical, key } = info;
  pagesOut.push({ sheet: s, items: placed, bar, barVertical, key, rects });
  }
}
// does each page's set of parts fit one bought sheet (page left edge on the sheet's long edge)?
for (const pg of pagesOut) {
  pg.extent = [Math.max(...pg.items.map((it) => it.plateX + rotSize(it.bb, it.rot)[0])), Math.max(...pg.items.map((it) => it.plateY + rotSize(it.bb, it.rot)[1]))];
  pg.fits = !!SHEET_MM && pg.extent[0] <= SHEET_ACROSS + 1e-6 && pg.extent[1] <= SHEET_ALONG + 1e-6;
}
// the how-to box (optional, where there is room) needs the final page count
pagesOut.forEach((pg, i) => {
  if (SHEET_MM && !pg.fits) warnings.push(`page ${i + 1}: its parts reach ${fmt(pg.extent[0])} x ${fmt(pg.extent[1])} mm on the page: they do not fit one ${SHEET_ALONG} x ${SHEET_ACROSS} mm sheet`);
  // every box carries the rules for the whole template (a page may have no box of its own)
  const lines = howToLines(chassis.plates);
  for (const w of [120, 100, 84]) {
    const h = howToHeight(w, lines); const r = findSpot(w, h, pg.rects, infoArea, 'left');
    if (r) { pg.howTo = { r, w, lines }; break; }
  }
});

const nPages = pagesOut.length;
const files = [];
mkdirSync(path.join(ROOT, 'templates'), { recursive: true });
const manifest = {
  schema: 'pip-template/1',
  meta: { name: META.name, rev: META.rev, runDate: META.runDate, revDate: META.revDate || null, generatedBy: 'scripts/gen-template.mjs', source: 'data/design.json' },
  page: { widthMm: PAGE.w, heightMm: PAGE.h, safeMarginMm: SAFE },
  scaleBarMm: BAR, squareMm: SQUARE,
  scaleCheck: SCALE_CHECK ? { min: SCALE_CHECK.min, max: SCALE_CHECK.max, limitRef: 'template-scale' } : null,
  material: chassis.material, thicknessMm: T, drillMm: DRILL, alignCrossesMm: { across: AM.across, down: AM.down },
  pages: [],
};

pagesOut.forEach((pg, idx) => {
  const pageNo = idx + 1;
  const file = pageNo === 1 ? 'templates/chassis-template.svg' : `templates/chassis-template-${pageNo}.svg`;
  const L = new Labels();
  const pageWarn = [];
  const tb = titleBlock(colX, plateArea.y0, COL_W, pageNo, nPages, pg.sheet, pg.items.length);
  const sqY = plateArea.y0 + TITLE_H + 4;
  const sq = squareBlock(colX + (COL_W - SQUARE) / 2, sqY);
  L.boxes.push([colX, plateArea.y0, PAGE.w - SAFE, sqY + SQUARE]);
  let barX, barY, bar, note;
  if (pg.barVertical) { barX = pg.bar[2] - 5; barY = pg.bar[1] + 2; bar = scaleBar(barX, barY, true); note = barNote(pg.bar[0], barY + 4); }
  else { barX = pg.bar[0] + 4; barY = pg.bar[1] + 4; bar = scaleBar(barX, barY, false); note = barNote(pg.bar[0], barY + 16); }
  L.boxes.push(pg.bar, pg.key);
  if (pg.howTo) L.boxes.push(pg.howTo.r);
  for (const [x, y] of AM.pts) L.boxes.push([x - 2.6, y - 2.6, x + 2.6, y + 2.6]);

  const rendered = pg.items.map((it) => ({ it, rp: renderPlate(it, L) }));
  const labelSvgs = rendered.map(({ it, rp }) => plateLabels(it, rp, L, pageWarn));
  const ht = pg.howTo ? howToBlock(pg.howTo.r[0], pg.howTo.r[1], pg.howTo.w, pg.howTo.lines).svg : '';

  const plateIds = pg.items.map((it) => it.pl.plateId);
  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE.w}mm" height="${PAGE.h}mm" viewBox="0 0 ${PAGE.w} ${PAGE.h}" font-family="${FONT}" data-generator="scripts/gen-template.mjs" data-page="${pageNo}" data-pages="${nPages}" data-sheet="${pg.sheet}" data-scale="1:1" data-plates="${plateIds.join(' ')}">`,
    `<title>Pip (DR-1) chassis template, page ${pageNo} of ${nPages} (1:1, A4)</title>`,
    `<desc>Pip (DR-1) desk rover. True-size cutting template for ${esc(chassis.material)}. Print at 100% / Actual size. Plates: ${plateIds.join(', ')}.</desc>`,
    defs(),
    `<rect x="0" y="0" width="${PAGE.w}" height="${PAGE.h}" fill="#FFFFFF"/>`,
    AM.svg,
    ...rendered.map((r) => r.rp.svg),
    ...labelSvgs,
    tb, sq, bar, note, legendBlock(pg.key[0], pg.key[1], AM), ht,
    `</svg>`,
  ].join('\n');
  writeFileSync(path.join(ROOT, file), svg + '\n');
  files.push(file);
  warnings.push(...pageWarn.map((w) => `page ${pageNo}: ${w}`));
  manifest.pages.push({
    page: pageNo, file, sheet: pg.sheet,
    plates: pg.items.map((it) => ({ plateId: it.pl.plateId, partId: it.pl.partId, title: it.title, rotateDeg: it.rot,
      bboxMm: [Number(fmt(it.plateX)), Number(fmt(it.plateY)), Number(fmt(rotSize(it.bb, it.rot)[0])), Number(fmt(rotSize(it.bb, it.rot)[1]))],
      outlineSizeMm: [Number(fmt(it.bb.w)), Number(fmt(it.bb.h))], holes: (it.pl.holes || []).length, cutouts: (it.pl.cutouts || []).length })),
    alignMarksMm: AM.pts, scaleBar: { xMm: Number(fmt(barX)), yMm: Number(fmt(barY)), lengthMm: BAR, orientation: pg.barVertical ? 'vertical' : 'horizontal' },
    square: { xMm: Number(fmt(colX + (COL_W - SQUARE) / 2)), yMm: sqY, sizeMm: SQUARE }, keyBoxMm: pg.key.map((n) => Number(fmt(n))),
    sheetFit: { sheetMm: SHEET_MM, partsExtentMm: pg.extent.map((n) => Number(fmt(n))), fits: pg.fits },
    howTo: pg.howTo ? pg.howTo.lines : [],
  });
});
manifest.warnings = warnings;
writeFileSync(path.join(ROOT, 'templates/chassis-template.json'), JSON.stringify(manifest, null, 2) + '\n');
if (!QUIET) {
  console.log(`gen-template: ${files.length} page(s): ${files.join(', ')}`);
  for (const p of manifest.pages) console.log(`  page ${p.page} (sheet ${p.sheet}): ${p.plates.map((q) => `${q.plateId}@${q.rotateDeg}`).join(', ')}${p.howTo.length ? ' + how-to box' : ''}`);
  if (warnings.length) { console.log(`  ${warnings.length} layout warning(s):`); for (const w of warnings) console.log('   - ' + w); }
}
