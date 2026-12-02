#!/usr/bin/env node
// Pip (DR-1) desk rover wiring diagrams (Rev C).
// Reads data/wiring.json (connections, colours, breadboard), data/design.json (parts, pins) and data/steps.json
// (stages) and writes, on A4 portrait (1 user unit = 1 mm):
//   diagrams/wiring.svg          the whole rover, every connection
//   diagrams/stage-<n>.svg       stage n: wires fitted up to stage n; the ones added in stage n glow, older ones fade
//   diagrams/diagrams.json       manifest: files, wire ids per stage, routes, holes, rails, drawn pins, router warnings
// Every wire element carries data-wire-id. Wires are routed once on a 0.5 mm grid (A*): no two wires run on top
// of each other or side by side closer than 1 mm, crossings are square, and holes are never crossed.
// Pins, printed pin labels, holes, which rail is inner or outer, colours and stages come from the data; only the
// page layout (where each box sits, and which side of a pin each of its wires leaves from) lives here.
// Usage: node scripts/gen-wiring-svg.mjs [--quiet]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUIET = process.argv.includes('--quiet');
const readJson = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
const design = readJson('data/design.json');
const wiring = readJson('data/wiring.json');
const steps = readJson('data/steps.json');
const META = design.meta || {};
const REV_DATE = META.revDate || META.runDate;
const PARTS = new Map((design.parts || []).map((p) => [p.partId, p]));
const CONN = wiring.connections || [];
const COLOURS = wiring.colours || {};
const STAGES = (steps.stages || []).slice().sort((a, b) => a.n - b.n);
const BBID = (wiring.breadboard && wiring.breadboard.partId) || 'bb';
const BBPART = PARTS.get(BBID);
const BANK_OUT = (design.powerBudget && design.powerBudget.bankOutputs) || [];
const outputFor = (camera) => BANK_OUT.find((b) => !!b.cameraAddOn === camera && b.avgA > 0);

// ------------------------------------------------------------------ helpers
const fmt = (n) => { const r = Math.round(n * 100) / 100; return Object.is(r, -0) ? '0' : String(r); };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// width estimate by character class (Segoe UI-like): capitals are wider, i/l/1 narrow
const textW = (s, fs, bold = false) => {
  let w = 0;
  for (const ch of String(s)) w += /[A-Z]/.test(ch) ? 0.66 : /[mwMW]/.test(ch) ? 0.8 : /[il1.,:;|' ]/.test(ch) ? 0.3 : /[0-9]/.test(ch) ? 0.55 : 0.53;
  return w * fs * (bold ? 1.08 : 1);
};
const shortName = (s) => String(s || '').split(' (')[0].trim();
const splitRef = (ref) => { const i = String(ref).indexOf('.'); return [ref.slice(0, i), ref.slice(i + 1)]; };
function textEl(x, y, s, fs, o = {}) {
  const a = [`x="${fmt(x)}"`, `y="${fmt(y)}"`, `font-size="${fs}"`];
  if (o.anchor) a.push(`text-anchor="${o.anchor}"`);
  if (o.bold) a.push('font-weight="700"');
  if (o.italic) a.push('font-style="italic"');
  if (o.fill) a.push(`fill="${o.fill}"`);
  if (o.rotate) a.push(`transform="rotate(${o.rotate} ${fmt(x)} ${fmt(y)})"`);
  if (o.cls) a.push(`class="${o.cls}"`);
  if (o.extra) a.push(o.extra);
  return `<text ${a.join(' ')}>${esc(s)}</text>`;
}
const INK = '#1A1A1A', SOFT = '#5A5A5A', ACCENT = '#FF6B35', GLOW = '#FFB000', KEEP = '#C0392B';
const FONT = "'Segoe UI', Arial, Helvetica, sans-serif";
// the name printed on the board next to a pin (contract 1.1: pin label = silkscreen); long descriptions fall back to the pin name
const pinText = (label, name) => (label && label.length <= 6 ? label : name && name.length >= 2 ? name : '');

// ------------------------------------------------------------------ page and routing grid
const PAGE = { w: 210, h: 297 };
const G = 0.5;                                  // routing grid (mm)
const GW = Math.round(PAGE.w / G), GH = Math.round(PAGE.h / G), NCELL = GW * GH;
const cOf = (mm) => Math.floor(mm / G + 1e-9);
const mmOf = (c) => (c + 0.5) * G;              // centre of a cell
const snap = (mm) => mmOf(cOf(mm));

// ------------------------------------------------------------------ breadboard rails: inner / outer comes from the data
// The bb part's rail pins give each rail's local x (outer = further from the centre); wiring.breadboard.rails[].side says
// "outer"/"inner" in words. Both must agree; either one alone is enough. (Rev C: Rp is the right INNER rail, as printed.)
const RAIL_KEYS = ['Lp', 'Ln', 'Rp', 'Rn'];
const RAILS = (() => {
  const rails = (wiring.breadboard && wiring.breadboard.rails) || {};
  const lx = {};
  for (const p of (BBPART && BBPART.pins) || []) { const m = /^(Lp|Ln|Rp|Rn)\d+$/.exec(p.name); if (m && !(m[1] in lx)) lx[m[1]] = p.local[0]; }
  const word = (k) => { const s = (rails[k] || {}).side || ''; return /outer/i.test(s) ? 'outer' : /inner/i.test(s) ? 'inner' : null; };
  const out = {};
  for (const [side, pair] of [['L', ['Lp', 'Ln']], ['R', ['Rp', 'Rn']]]) {
    let outer = null;
    if (pair.every((k) => k in lx)) outer = side === 'L' ? (lx[pair[0]] < lx[pair[1]] ? pair[0] : pair[1]) : (lx[pair[0]] > lx[pair[1]] ? pair[0] : pair[1]);
    const byWord = pair.find((k) => word(k) === 'outer') || (pair.find((k) => word(k) === 'inner') ? pair.find((k) => word(k) !== 'inner') : null);
    if (outer && byWord && outer !== byWord) throw new Error(`breadboard rails: the ${BBID} pin positions put ${outer} outside, but wiring.breadboard.rails says ${byWord} is the outer rail`);
    outer = outer || byWord;
    if (!outer) throw new Error(`breadboard rails: cannot tell which of ${pair.join('/')} is the outer rail (no pin positions, no side text)`);
    out[side] = { outer, inner: pair.find((k) => k !== outer) };
  }
  out.order = [out.L.outer, out.L.inner, out.R.inner, out.R.outer];   // left to right across the page
  return out;
})();
const railPlus = (k) => { const r = ((wiring.breadboard && wiring.breadboard.rails) || {})[k] || {}; return /\+/.test(r.side || '') || (!!r.net && !/GND/i.test(r.net)); };

// ------------------------------------------------------------------ breadboard geometry (cells; row 1 = front = top)
const BB = (() => {
  const eC = 209, CP = 7, GAPC = 30, RAILC = 14, RP = 8, R1 = 250;
  const col = {};
  ['e', 'd', 'c', 'b', 'a'].forEach((k, i) => { col[k] = eC - i * CP; });
  ['f', 'g', 'h', 'i', 'j'].forEach((k, i) => { col[k] = eC + GAPC + i * CP; });
  col[RAILS.L.inner] = col.a - RAILC; col[RAILS.L.outer] = col[RAILS.L.inner] - CP;
  col[RAILS.R.inner] = col.j + RAILC; col[RAILS.R.outer] = col[RAILS.R.inner] + CP;
  const left = (col[RAILS.L.outer] - 7) * G, right = (col[RAILS.R.outer] + 8) * G;
  const rowY = (r) => mmOf(R1 + (r - 1) * RP);
  const top = rowY(1) - 6.5, bottom = rowY(30) + 6.5;
  return { col, colX: (k) => mmOf(col[k]), rowY, left, right, top, bottom, RP, CP, GAPC, R1 };
})();
const RAIL_ROW = (k) => k + Math.floor((k - 1) / 5);
function holeXY(name) {
  let m = /^([a-j])(\d+)$/.exec(name);
  if (m) { const r = +m[2]; if (r < 1 || r > 30) return null; return { x: BB.colX(m[1]), y: BB.rowY(r), row: r, col: m[1], rail: null }; }
  m = /^(Lp|Ln|Rn|Rp)(\d+)$/.exec(name);
  if (m) { const k = +m[2]; if (k < 1 || k > 25) return null; return { x: BB.colX(m[1]), y: BB.rowY(RAIL_ROW(k)), row: RAIL_ROW(k), col: m[1], rail: m[1] }; }
  return null;
}
// map a breadboard-local (x, z) in mm (part frame of `bb`) to the page, through the hole grid (not to scale)
const BBCOLS = (() => {
  const loc = {}; for (const p of (BBPART && BBPART.pins) || []) { const h = holeXY(p.name); if (h && !(h.col in loc)) loc[h.col] = p.local[0]; }
  return Object.entries(loc).map(([k, lx]) => ({ lx, px: BB.colX(k) })).sort((a, b) => a.lx - b.lx);
})();
const ROWZ = (() => { // local z of row 1 and the pitch, from two holes in the data
  const pins = ((BBPART && BBPART.pins) || []).map((p) => ({ p, h: holeXY(p.name) })).filter((q) => q.h && !q.h.rail);
  const a = pins.reduce((m, q) => (q.h.row < m.h.row ? q : m), pins[0]), b = pins.reduce((m, q) => (q.h.row > m.h.row ? q : m), pins[0]);
  const pitch = (a.p.local[2] - b.p.local[2]) / (b.h.row - a.h.row);
  return { z1: a.p.local[2] + (a.h.row - 1) * pitch, pitch };
})();
function bbLocalToPage(lx, lz) {
  let px;
  if (lx <= BBCOLS[0].lx) px = BBCOLS[0].px + (lx - BBCOLS[0].lx) * (BBCOLS[1].px - BBCOLS[0].px) / (BBCOLS[1].lx - BBCOLS[0].lx);
  else if (lx >= BBCOLS[BBCOLS.length - 1].lx) { const a = BBCOLS[BBCOLS.length - 2], b = BBCOLS[BBCOLS.length - 1]; px = b.px + (lx - b.lx) * (b.px - a.px) / (b.lx - a.lx); }
  else for (let i = 0; i + 1 < BBCOLS.length; i++) { const a = BBCOLS[i], b = BBCOLS[i + 1]; if (lx >= a.lx && lx <= b.lx) { px = a.px + (lx - a.lx) * (b.px - a.px) / (b.lx - a.lx); break; } }
  const row = 1 + (ROWZ.z1 - lz) / ROWZ.pitch;
  return [px, BB.rowY(1) + (row - 1) * BB.RP * G];
}

// ------------------------------------------------------------------ module layout (page mm). Layout only: pins come from the data.
// edge rules: which box edge each used pin sits on, and in what order. alignRows puts the pins of one edge level with
// breadboard rows. ports: where each wire leaves a pin that carries more than one wire (mm along the edge, keyed by the
// part at the wire's far end); without it the wire whose far end is most nearly level keeps the pin line.
const byLocal = (axis, dir = 1) => (a, b) => dir * (a.local[axis] - b.local[axis]);
const LAYOUT = {
  'cliff-fl': { x: 8, y: 22, w: 24, h: 22, label: 'EDGE SENSOR FL', edge: () => 'right', order: byLocal(2, -1) },
  oled: { x: 37, y: 22, w: 19, h: 17, label: 'OLED', edge: () => 'bottom', order: byLocal(0, 1) },
  tof: { x: 58, y: 22, w: 19, h: 17, label: 'ToF', edge: () => 'bottom', order: byLocal(0, 1) },
  // camera add-on (Rev C): the MB board with the ESP32-CAM on it, front-left like on Pip; its lead runs down the left edge
  'cam-mb': { x: 8, y: 47, w: 20, h: 28, label: 'CAMERA', kind: 'cam', edge: () => 'bottom', order: byLocal(0, 1) },
  'bump-btn': { x: 16, y: 82, w: 16, h: 13, label: 'BUMP BUTTON', edge: () => 'bottom', order: byLocal(0, 1) },
  brain: { x: 77.5, y: 45, w: 28, h: 69, label: 'BRAIN', kind: 'board' },
  'cliff-fr': { x: 178, y: 22, w: 24, h: 22, label: 'EDGE SENSOR FR', edge: () => 'left', order: byLocal(2, -1) },
  // HW-627 (Rev C): row B (N4 N3 GND VCC N2 N1) faces the breadboard, row A (EEP OUT1-OUT4 ULT) faces the motors
  driver: { x: 36, y: 155, w: 18, h: 50, label: 'DRIVER', edge: (p) => (p.local[0] > 0 ? 'right' : 'left'), order: byLocal(2, -1),
    alignRows: { right: [10, 12, 14, 16, 18, 20], left: [10, 12, 14, 16, 18, 20] },
    ports: { GND: { 'star-neg': -1.5, 'cap-drv': 0 }, VCC: { 'cap-drv': 0, 'star-pos': 1.5 } } },
  'cap-drv': { x: 56.1, y: 176.6, w: 11, h: 9.5, label: '1000uF', kind: 'cap', edge: () => 'left', order: byLocal(0, 1), alignRows: { left: [14, 16] } },
  'motor-l': { x: 14, y: 165.5, w: 13, h: 15.5, label: 'LEFT MOTOR', head: 'left', edge: () => 'right', order: byLocal(2, -1), alignRows: { right: [12, 14] } },
  'motor-r': { x: 14, y: 182.5, w: 13, h: 15, label: 'RIGHT MOTOR', head: 'left', edge: () => 'right', order: byLocal(2, -1), alignRows: { right: [16, 18] } },
  'c-mot-l': { x: 29.5, y: 171, w: 3.5, h: 4.5, label: '', kind: 'cap-tiny', edge: () => 'left', order: byLocal(2, -1) },
  'c-mot-r': { x: 29.5, y: 187, w: 3.5, h: 4.5, label: '', kind: 'cap-tiny', edge: () => 'left', order: byLocal(2, -1) },
  'cap-5v': { x: 68.6, y: 225.1, w: 7.5, h: 9, label: '1000uF', kind: 'cap', vertical: true, edge: () => 'right', order: byLocal(0, 1) },
  'star-pos': { x: 47, y: 255, w: 10, h: 9, label: 'STAR +', kind: 'star' },
  'star-neg': { x: 61, y: 255, w: 10, h: 9, label: 'STAR -', kind: 'star' },
  switch: { x: 44, y: 270, w: 12, h: 11, label: 'SWITCH', edge: () => 'top', order: byLocal(2, 1) },
  lead: { x: 60, y: 270, w: 15, h: 11, label: 'USB LEAD', edge: () => 'top', order: byLocal(0, 1),
    note: () => { const o = outputFor(false); return o ? `plug: bank output ${o.output}` : ''; } },
  'cam-lead': { x: 8, y: 270, w: 15, h: 11, label: 'CAM LEAD', edge: () => 'top', order: byLocal(0, 1),
    note: () => { const o = outputFor(true); return o ? `plug: bank output ${o.output}` : ''; } },
  'cliff-r': { x: 178, y: 214, w: 24, h: 22, label: 'EDGE SENSOR REAR', edge: () => 'left', order: byLocal(2, -1) },
};
const STAR_EDGES = ['bottom', 'right', 'top']; // star splice: p1 in (bottom), p2 pigtail (right), p3 branch (top)

// which parts sit on the breadboard (every pin has holeOf) and which are boxes
const usedPins = new Map(); // partId -> Set(pin)
for (const c of CONN) for (const ref of [c.from, c.to]) { const [p, n] = splitRef(ref); if (!usedPins.has(p)) usedPins.set(p, new Set()); usedPins.get(p).add(n); }
const onBoard = (p) => p && Array.isArray(p.pins) && p.pins.length > 0 && p.pins.every((q) => q.holeOf);
for (const id of usedPins.keys()) if (id !== BBID && !PARTS.has(id)) throw new Error(`wiring.json names part "${id}", which is not in design.json`);
const boxParts = [...usedPins.keys()].filter((id) => id !== BBID && !onBoard(PARTS.get(id)));
for (const id of boxParts) if (!LAYOUT[id]) throw new Error(`no diagram layout for wired part "${id}" (add it to LAYOUT in scripts/gen-wiring-svg.mjs)`);

// pin anchors: { partId, pin, x, y, dir:[dx,dy], used }
const MODULES = new Map();
function buildModule(id) {
  const part = PARTS.get(id); const L = LAYOUT[id];
  const box = { x0: snap(L.x) - G / 2, y0: snap(L.y) - G / 2 };
  box.x1 = box.x0 + Math.round(L.w / G) * G; box.y1 = box.y0 + Math.round(L.h / G) * G;
  const pins = [];
  const used = usedPins.get(id) || new Set();
  if (L.kind === 'board') {
    // the brain: J1 on the left edge, J3 on the right; position counted from the USB end at the bottom
    const all = part.pins || []; const maxPos = Math.max(...all.map((q) => q.pos || 0));
    const pitchC = 5; const bottomC = cOf(box.y1) - 4;
    for (const q of all) {
      if (!q.header || !q.pos) throw new Error(`${id}.${q.name}: a board pin needs header and pos`);
      const yc = bottomC - (q.pos - 1) * pitchC;
      const left = q.header === 'J1';
      pins.push({ partId: id, pin: q.name, label: q.label, pos: q.pos, header: q.header, gpio: q.gpio, x: left ? box.x0 : box.x1, y: mmOf(yc), dir: left ? [-1, 0] : [1, 0], used: used.has(q.name), edge: left ? 'left' : 'right' });
    }
    box.maxPos = maxPos; box.pitchC = pitchC; box.bottomC = bottomC;
  } else if (L.kind === 'star') {
    const all = (part.pins || []).slice().sort(byLocal(2, 1));
    all.forEach((q, i) => {
      const e = STAR_EDGES[Math.min(i, 2)];
      const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
      const at = e === 'bottom' ? [snap(cx), box.y1, [0, 1]] : e === 'top' ? [snap(cx), box.y0, [0, -1]] : [box.x1, snap(cy), [1, 0]];
      pins.push({ partId: id, pin: q.name, label: q.label, x: at[0], y: at[1], dir: at[2], used: used.has(q.name), edge: e });
    });
  } else {
    const all = (part.pins || []).slice();
    const groups = {};
    for (const q of all) { const e = L.edge(q); (groups[e] = groups[e] || []).push(q); }
    // plain boxes carry their name strip along the top (unless pins use the top edge): side pins start below it
    const headTop = !L.kind && L.head !== 'left' && !all.some((q) => L.edge(q) === 'top');
    for (const [e, list] of Object.entries(groups)) {
      list.sort(L.order);
      const n = list.length;
      const horiz = e === 'top' || e === 'bottom';
      const start = horiz ? box.x0 : box.y0 + (headTop ? 4.5 : 0);
      const span = horiz ? box.x1 - box.x0 : box.y1 - start;
      if (L.alignRows && L.alignRows[e] && L.alignRows[e].length < n) throw new Error(`${id}: LAYOUT alignRows.${e} has ${L.alignRows[e].length} rows for ${n} pins`);
      list.forEach((q, i) => {
        let along;
        if (L.alignRows && L.alignRows[e] && L.alignRows[e][i] != null) along = BB.rowY(L.alignRows[e][i]);
        else along = snap(start + span * (i + 1) / (n + 1));
        if (!horiz && headTop && along < box.y0 + 4.5) throw new Error(`${id}.${q.name}: pin at y ${along} sits on the box's name strip: move the box or its alignRows`);
        const x = horiz ? along : e === 'left' ? box.x0 : box.x1;
        const y = horiz ? (e === 'top' ? box.y0 : box.y1) : along;
        if (!horiz && (y <= box.y0 || y >= box.y1)) throw new Error(`${id}.${q.name}: pin at y ${y} lies outside its box (${box.y0}-${box.y1}): move the box or its alignRows`);
        const dir = e === 'left' ? [-1, 0] : e === 'right' ? [1, 0] : e === 'top' ? [0, -1] : [0, 1];
        pins.push({ partId: id, pin: q.name, label: q.label, row: q.row || null, x, y, dir, used: used.has(q.name), edge: e });
      });
    }
  }
  MODULES.set(id, { id, part, L, box, pins });
}
for (const id of boxParts) buildModule(id);

// ------------------------------------------------------------------ obstacle grid
const HARD = new Int32Array(NCELL);        // 0 free, 1 box/label, 2+k = disc of hole k
const COST = new Float32Array(NCELL);      // extra cost per cell
const OCCH = new Int16Array(NCELL), OCCV = new Int16Array(NCELL);
const HALOH = new Uint8Array(NCELL), HALOV = new Uint8Array(NCELL);
const idx = (cx, cy) => cy * GW + cx;
function fillRect(x0, y0, x1, y1, fn) {
  const a = Math.max(0, cOf(x0)), b = Math.min(GW - 1, cOf(x1 - 1e-6)), c = Math.max(0, cOf(y0)), d = Math.min(GH - 1, cOf(y1 - 1e-6));
  for (let y = c; y <= d; y++) for (let x = a; x <= b; x++) fn(idx(x, y));
}
// page margin
fillRect(0, 0, PAGE.w, 6, (i) => { HARD[i] = 1; }); fillRect(0, PAGE.h - 6, PAGE.w, PAGE.h, (i) => { HARD[i] = 1; });
fillRect(0, 0, 6, PAGE.h, (i) => { HARD[i] = 1; }); fillRect(PAGE.w - 6, 0, PAGE.w, PAGE.h, (i) => { HARD[i] = 1; });
// boxes (with a half-cell margin) and the one-line notes under some of them
for (const m of MODULES.values()) {
  fillRect(m.box.x0 - 0.25, m.box.y0 - 0.25, m.box.x1 + 0.25, m.box.y1 + 0.25, (i) => { HARD[i] = 1; });
  m.note = m.L.note ? m.L.note() : '';
  if (m.note) fillRect(m.box.x0, m.box.y1, m.box.x1 + 8, m.box.y1 + 4.5, (i) => { HARD[i] = 1; });
  if (m.L.kind === 'board') fillRect(m.box.x0, m.box.y0 - 5.2, m.box.x1, m.box.y0 - 0.3, (i) => { HARD[i] = 1; });
}
// a soft band round every box: the fat USB cable keeps clear of boxes where it can (room for its name tag)
const NEAR = new Float32Array(NCELL);
for (const m of MODULES.values()) fillRect(m.box.x0 - 2.0, m.box.y0 - 2.0, m.box.x1 + 2.0, m.box.y1 + 2.0, (i) => { if (!HARD[i]) NEAR[i] = 0.8; });
// breadboard: all holes are discs, labels are hard, the board costs a little to wander over
const HOLES = []; const HOLEIDX = new Map();
for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) for (let r = 1; r <= 30; r++) HOLES.push(k + r);
for (const k of RAIL_KEYS) for (let n = 1; n <= 25; n++) HOLES.push(k + n);
HOLES.forEach((h, k) => { HOLEIDX.set(h, k); });
fillRect(BB.left, BB.top, BB.right, BB.bottom, (i) => { COST[i] += 0.5; });
HOLES.forEach((h, k) => {
  const p = holeXY(h); const R = 0.9;
  fillRect(p.x - R, p.y - R, p.x + R, p.y + R, (i) => { const cx = (i % GW + 0.5) * G, cy = (Math.floor(i / GW) + 0.5) * G; if (Math.hypot(cx - p.x, cy - p.y) <= R + 1e-6) HARD[i] = 2 + k; });
});
// row numbers (left: between the inner rail and a; right: between j and the inner rail), column letters above row 1 and below row 30
const BOARD_LABELS = [];
for (let r = 1; r <= 30; r++) {
  for (const x of [(BB.colX(RAILS.L.inner) + BB.colX('a')) / 2, (BB.colX('j') + BB.colX(RAILS.R.inner)) / 2]) BOARD_LABELS.push({ x, y: BB.rowY(r), s: String(r), fs: 1.7, bold: r % 5 === 0 || r === 1 });
}
for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) for (const y of [BB.top + 3.3, BB.bottom - 2.2]) BOARD_LABELS.push({ x: BB.colX(k), y, s: k, fs: 1.9, bold: true });
// board titles sit below the board, clear of wires
const BOARD_TITLE = { x: (BB.left + BB.right) / 2, y: BB.bottom + 3.2 };
fillRect(BB.left, BB.bottom + 0.6, BB.right, BB.bottom + 4.2, (i) => { if (!HARD[i]) HARD[i] = 1; });
// the ARM wire note sits under the board title (positions from the data)
const ARM_NOTES = [];
for (const c of CONN.filter((z) => z.kind === 'switch-wire' && z.positions)) {
  const s = `ARM wire from ${splitRef(c.from)[1]}: drawn on SAFE (${splitRef(c.positions.safe)[1]}), dashed = ARMED (${splitRef(c.positions.armed)[1]})`;
  const n = { id: c.id, x: BOARD_TITLE.x, y: BOARD_TITLE.y + 3.0 + ARM_NOTES.length * 2.6, s, fs: 1.7 };
  ARM_NOTES.push(n);
  const w = textW(s, n.fs) / 2;
  fillRect(n.x - w - 0.3, n.y - 1.6, n.x + w + 0.3, n.y + 0.8, (i) => { if (!HARD[i]) HARD[i] = 1; });
}
// the bottom-right band carries the overflow of the stage list (and the bench panel in Stage 0): keep wires out
const LIST_BANDS = [{ x: 84, y: 256.5, w: 58, h: 32 }, { x: 145, y: 256.5, w: 57, h: 32 }];
fillRect(82, 252.5, PAGE.w, PAGE.h, (i) => { HARD[i] = 1; });
for (const b of BOARD_LABELS) { const w = textW(b.s, b.fs) / 2 + 0.2; fillRect(b.x - w, b.y - b.fs * 0.5, b.x + w, b.y + b.fs * 0.5, (i) => { if (!HARD[i]) HARD[i] = 1; }); }

// on-board components: bodies cost extra (wires may pass over them, but prefer not to)
const BOARD_COMPS = [];
for (const [id] of usedPins) {
  const p = PARTS.get(id); if (!onBoard(p)) continue;
  const legs = p.pins.map((q) => ({ pin: q.name, hole: splitRef(q.holeOf)[1], xy: holeXY(splitRef(q.holeOf)[1]) }));
  for (const l of legs) if (!l.xy) throw new Error(`${id}.${l.pin}: holeOf ${l.hole} is not a breadboard hole`);
  let body;
  const axial = /^(resistor|cap)/.test(p.bomLineId || ''); // resistors and small caps lie between their two holes
  if (legs.length === 2 && axial) {
    const [A, B] = legs.map((l) => l.xy); const dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy);
    const len = Math.max(2.2, Math.min(L - 2.4, L * 0.6)); const ux = dx / L, uy = dy / L; const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
    body = { kind: 'line', a: [mx - ux * len / 2, my - uy * len / 2], b: [mx + ux * len / 2, my + uy * len / 2], width: /^cap/.test(p.bomLineId || '') ? 1.7 : 1.3 };
  } else {
    // footprint from the part box (bb-local x, z) mapped through the hole grid
    const h = p.sizeMm.map((s) => s / 2); const lx = p.position[0] - BBPART.position[0], lz = p.position[2] - BBPART.position[2];
    const c1 = bbLocalToPage(lx - h[0], lz + h[2]), c2 = bbLocalToPage(lx + h[0], lz - h[2]);
    body = { kind: 'box', x0: Math.min(c1[0], c2[0]), y0: Math.min(c1[1], c2[1]), x1: Math.max(c1[0], c2[0]), y1: Math.max(c1[1], c2[1]) };
  }
  BOARD_COMPS.push({ id, part: p, legs, body });
  if (body.kind === 'box') fillRect(body.x0, body.y0, body.x1, body.y1, (i) => { COST[i] += 3; });
  else {
    const [ax, ay] = body.a, [bx, by] = body.b; const n = Math.ceil(Math.hypot(bx - ax, by - ay) / (G / 2));
    for (let s = 0; s <= n; s++) { const x = ax + (bx - ax) * s / n, y = ay + (by - ay) * s / n; fillRect(x - body.width / 2, y - body.width / 2, x + body.width / 2, y + body.width / 2, (i) => { COST[i] += 4; }); }
  }
}

// ------------------------------------------------------------------ what gets routed, in which order
const isBoardLeg = (c) => c.kind === 'leg' && [c.from, c.to].some((r) => onBoard(PARTS.get(splitRef(r)[0])));
const routable = CONN.filter((c) => !isBoardLeg(c));
const rank = (c) => (c.kind === 'wire-soldered' || c.kind === 'lead' ? 0 : c.kind === 'leg' ? 1 : c.kind === 'bb-link' || c.kind === 'switch-wire' ? 2 : 3);
function endpointGuess(ref) {
  const [pid, pin] = splitRef(ref);
  if (pid === BBID) { const h = holeXY(pin); return [h.x, h.y]; }
  const m = MODULES.get(pid); if (m) { const a = m.pins.find((q) => q.pin === pin); if (a) return [a.x, a.y]; }
  const p = PARTS.get(pid); if (onBoard(p)) { const q = p.pins.find((z) => z.name === pin); const h = holeXY(splitRef(q.holeOf)[1]); return [h.x, h.y]; }
  return [0, 0];
}
const est = (c) => { const a = endpointGuess(c.from), b = endpointGuess(c.to); return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]); };
routable.sort((a, b) => rank(a) - rank(b) || est(a) - est(b) || a.id.localeCompare(b.id));

// ------------------------------------------------------------------ ports: where each wire leaves a pin with several wires
const PORT_SLOT = new Map(); // "part.pin|wireId" -> offset (mm) along the edge (down for side edges, right for top/bottom)
(() => {
  const byPin = new Map();
  for (const c of routable) for (const [ref, other] of [[c.from, c.to], [c.to, c.from]]) {
    if (!MODULES.has(splitRef(ref)[0])) continue;
    if (!byPin.has(ref)) byPin.set(ref, []);
    byPin.get(ref).push({ c, other });
  }
  for (const [ref, list] of byPin) {
    const [pid, pin] = splitRef(ref); const m = MODULES.get(pid); const a = m.pins.find((q) => q.pin === pin);
    if (!a) throw new Error(`${ref}: pin is not drawn`);
    const fixed = (m.L.ports || {})[pin];
    if (fixed) {
      for (const { c, other } of list) { const k = splitRef(other)[0]; if (!(k in fixed)) throw new Error(`${ref}: LAYOUT ports gives no slot for the wire to ${k} (${c.id})`); PORT_SLOT.set(`${ref}|${c.id}`, fixed[k]); }
      for (const k of Object.keys(fixed)) if (!list.some(({ other }) => splitRef(other)[0] === k)) throw new Error(`${ref}: LAYOUT ports names ${k}, but no wire joins them`);
      continue;
    }
    if (list.length === 1) { PORT_SLOT.set(`${ref}|${list[0].c.id}`, 0); continue; }
    const side = a.dir[0] !== 0; // side edge: spread along y
    const pos = (other) => { const g = endpointGuess(other); return side ? g[1] : g[0]; };
    const own = side ? a.y : a.x;
    const sorted = list.slice().sort((p, q) => pos(p.other) - pos(q.other) || p.c.id.localeCompare(q.c.id));
    let k0 = 0, best = Infinity;
    sorted.forEach((e, i) => { const d = Math.abs(pos(e.other) - own); if (d < best - 1e-9) { best = d; k0 = i; } });
    sorted.forEach((e, i) => PORT_SLOT.set(`${ref}|${e.c.id}`, (i - k0) * 1.0));
  }
})();

// ------------------------------------------------------------------ endpoints
function endpointOf(ref, conn) {
  const [pid, pin] = splitRef(ref);
  if (pid === BBID) {
    const xy = holeXY(pin); if (!xy) throw new Error(`${conn.id}: bad breadboard hole ${ref}`);
    return { kind: 'hole', ref, hole: pin, x: xy.x, y: xy.y, cell: idx(cOf(xy.x), cOf(xy.y)), holeK: HOLEIDX.get(pin) };
  }
  const p = PARTS.get(pid);
  if (onBoard(p)) { const q = p.pins.find((z) => z.name === pin); if (!q) throw new Error(`${conn.id}: ${ref} is not a pin of ${pid}`); const h = splitRef(q.holeOf)[1]; const xy = holeXY(h); return { kind: 'hole', ref, hole: h, x: xy.x, y: xy.y, cell: idx(cOf(xy.x), cOf(xy.y)), holeK: HOLEIDX.get(h), viaPart: pid }; }
  const m = MODULES.get(pid); if (!m) throw new Error(`${conn.id}: no module for ${ref}`);
  const a = m.pins.find((q) => q.pin === pin); if (!a) throw new Error(`${conn.id}: pin ${ref} is not drawn`);
  const off = PORT_SLOT.get(`${ref}|${conn.id}`) || 0;
  const along = a.dir[0] !== 0 ? [0, 1] : [1, 0];
  const ax = a.x + along[0] * off, ay = a.y + along[1] * off;
  const stubC = [cOf(ax) + a.dir[0] * 2, cOf(ay) + a.dir[1] * 2];
  return { kind: 'pin', ref, x: ax, y: ay, dir: a.dir, cell: idx(stubC[0], stubC[1]), stub: stubC, anchor: [ax, ay], mod: m };
}

// ------------------------------------------------------------------ A* router
const BEND = 5, CROSS = 9, HALO_TURN = 3;
const gScore = new Float32Array(NCELL * 3), seen = new Int32Array(NCELL * 3), came = new Int32Array(NCELL * 3);
let stampNo = 0;
class Heap {
  constructor() { this.k = new Float64Array(1 << 16); this.v = new Int32Array(1 << 16); this.n = 0; }
  push(key, val) {
    if (this.n >= this.k.length) { const k2 = new Float64Array(this.k.length * 2); k2.set(this.k); this.k = k2; const v2 = new Int32Array(this.v.length * 2); v2.set(this.v); this.v = v2; }
    let i = this.n++; this.k[i] = key; this.v[i] = val;
    while (i > 0) { const p = (i - 1) >> 1; if (this.k[p] <= this.k[i]) break; [this.k[p], this.k[i]] = [this.k[i], this.k[p]]; [this.v[p], this.v[i]] = [this.v[i], this.v[p]]; i = p; }
  }
  pop() {
    const v = this.v[0]; this.n--; if (this.n > 0) {
      this.k[0] = this.k[this.n]; this.v[0] = this.v[this.n]; let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let s = i; if (l < this.n && this.k[l] < this.k[s]) s = l; if (r < this.n && this.k[r] < this.k[s]) s = r; if (s === i) break; [this.k[s], this.k[i]] = [this.k[i], this.k[s]]; [this.v[s], this.v[i]] = [this.v[i], this.v[s]]; i = s; }
    }
    return v;
  }
}
function route(start, goal, allowHoles, relaxed, near = null) {
  stampNo++;
  const heap = new Heap();
  const gx = goal % GW, gy = Math.floor(goal / GW);
  const h = (c) => Math.abs((c % GW) - gx) + Math.abs(Math.floor(c / GW) - gy);
  const startStates = start.dir ? [start.cell * 3 + start.dir] : [start.cell * 3 + 1, start.cell * 3 + 2];
  for (const s of startStates) { seen[s] = stampNo; gScore[s] = 0; came[s] = -1; heap.push(h(start.cell), s); }
  const passable = (c, d) => {
    const hd = HARD[c];
    if (hd === 1) return false;
    if (hd >= 2 && !allowHoles.has(hd - 2)) return false;
    if (d === 1 && (OCCH[c] || (!relaxed && HALOH[c]))) return false;
    if (d === 2 && (OCCV[c] || (!relaxed && HALOV[c]))) return false;
    return true;
  };
  let iter = 0;
  while (heap.n > 0) {
    const s = heap.pop(); const c = (s / 3) | 0, d = s % 3;
    if (c === goal) return unwind(s);
    if (++iter > 2500000) break;
    const g0 = gScore[s];
    const x = c % GW, y = (c / GW) | 0;
    for (let m = 0; m < 4; m++) {
      const nx = x + (m === 0 ? 1 : m === 1 ? -1 : 0), ny = y + (m === 2 ? 1 : m === 3 ? -1 : 0);
      if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
      const nd = m < 2 ? 1 : 2; const nc = idx(nx, ny);
      if (!passable(nc, nd)) continue;
      let cost = 1 + COST[nc] + (near ? near[nc] : 0);
      if (d !== 0 && nd !== d) { if (OCCH[c] || OCCV[c]) continue; cost += BEND + ((HALOH[c] || HALOV[c]) ? HALO_TURN : 0); }
      if ((nd === 1 && OCCV[nc]) || (nd === 2 && OCCH[nc])) cost += CROSS;
      const ns = nc * 3 + nd; const g1 = g0 + cost;
      if (seen[ns] === stampNo && gScore[ns] <= g1) continue;
      seen[ns] = stampNo; gScore[ns] = g1; came[ns] = s; heap.push(g1 + h(nc), ns);
    }
  }
  return null;
}
function unwind(s) { const cells = []; while (s !== -1) { cells.push((s / 3) | 0); s = came[s]; } return cells.reverse(); }
function markPath(cells, wireNo) {
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]; const prev = cells[i - 1], next = cells[i + 1];
    const hSeg = (a, b) => a != null && b != null && Math.abs(a - b) === 1;
    const isH = hSeg(prev, c) || hSeg(c, next), isV = (prev != null && Math.abs(prev - c) === GW) || (next != null && Math.abs(next - c) === GW);
    const x = c % GW, y = (c / GW) | 0;
    if (isH) { OCCH[c] = wireNo; if (y > 0) HALOH[c - GW] = 1; if (y < GH - 1) HALOH[c + GW] = 1; }
    if (isV) { OCCV[c] = wireNo; if (x > 0) HALOV[c - 1] = 1; if (x < GW - 1) HALOV[c + 1] = 1; }
    if (!isH && !isV) { OCCH[c] = wireNo; OCCV[c] = wireNo; }
  }
}
// stubs from a pin anchor out to its start cell: straight, owned by the wire
function stubCells(ep) { const out = []; const ac = [cOf(ep.anchor[0]), cOf(ep.anchor[1])]; for (let k = 0; k <= 2; k++) out.push(idx(ac[0] + ep.dir[0] * k, ac[1] + ep.dir[1] * k)); return out; }

const ROUTES = new Map(); const WARN = [];
// reserve every pin stub first so wires never run through another pin's exit
const EP = new Map();
for (const c of routable) EP.set(c.id, { from: endpointOf(c.from, c), to: endpointOf(c.to, c) });
for (const [, e] of EP) for (const ep of [e.from, e.to]) if (ep.kind === 'pin') for (const cell of stubCells(ep)) { OCCH[cell] = OCCH[cell] || -1; OCCV[cell] = OCCV[cell] || -1; }
let wireNo = 0;
for (const c of routable) {
  wireNo++;
  const { from, to } = EP.get(c.id);
  const own = [from, to].filter((e) => e.kind === 'pin').flatMap((e) => stubCells(e));
  for (const cell of own) { if (OCCH[cell] === -1) OCCH[cell] = 0; if (OCCV[cell] === -1) OCCV[cell] = 0; }
  const allow = new Set([from, to].filter((e) => e.kind === 'hole').map((e) => e.holeK));
  const start = { cell: from.cell, dir: from.kind === 'pin' ? (from.dir[0] !== 0 ? 1 : 2) : 0 };
  const near = c.kind === 'usb-lead' ? NEAR : null;
  let cells = route(start, to.cell, allow, false, near);
  if (!cells) { cells = route(start, to.cell, allow, true, near); if (cells) WARN.push(`${c.id}: routed with relaxed spacing`); }
  if (!cells) { WARN.push(`${c.id}: no route found (drawn straight)`); cells = null; }
  const pts = [];
  if (from.kind === 'pin') pts.push(from.anchor);
  if (cells) for (const cell of cells) pts.push([mmOf(cell % GW), mmOf((cell / GW) | 0)]);
  else { pts.push([from.x, from.y]); pts.push([to.x, to.y]); }
  if (to.kind === 'pin') pts.push(to.anchor);
  if (from.kind === 'hole' && cells) pts[0] = [from.x, from.y];
  if (to.kind === 'hole' && cells) pts[pts.length - 1] = [to.x, to.y];
  if (cells) markPath([...(from.kind === 'pin' ? stubCells(from).reverse() : []), ...cells, ...(to.kind === 'pin' ? stubCells(to) : [])].filter((v, i, a) => i === 0 || v !== a[i - 1]), wireNo);
  ROUTES.set(c.id, simplify(pts));
  for (const cell of own) { if (!OCCH[cell]) OCCH[cell] = wireNo; if (!OCCV[cell]) OCCV[cell] = wireNo; }
}
function simplify(pts) {
  const out = [];
  for (const p of pts) {
    if (out.length && Math.abs(out[out.length - 1][0] - p[0]) < 1e-6 && Math.abs(out[out.length - 1][1] - p[1]) < 1e-6) continue;
    out.push(p);
    while (out.length >= 3) {
      const [a, b, c2] = out.slice(-3);
      const col = Math.abs((b[0] - a[0]) * (c2[1] - a[1]) - (b[1] - a[1]) * (c2[0] - a[0])) < 1e-6;
      if (col) out.splice(out.length - 2, 1); else break;
    }
  }
  return out;
}
function roundedPath(pts, r = 0.6) {
  if (pts.length < 2) return '';
  let d = `M${fmt(pts[0][0])} ${fmt(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], [cx, cy] = pts[i + 1];
    const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by); const rr = Math.min(r, l1 / 2, l2 / 2);
    const p1 = [bx - (bx - ax) / l1 * rr, by - (by - ay) / l1 * rr], p2 = [bx + (cx - bx) / l2 * rr, by + (cy - by) / l2 * rr];
    d += ` L${fmt(p1[0])} ${fmt(p1[1])} Q${fmt(bx)} ${fmt(by)} ${fmt(p2[0])} ${fmt(p2[1])}`;
  }
  const z = pts[pts.length - 1]; d += ` L${fmt(z[0])} ${fmt(z[1])}`;
  return d;
}

// ------------------------------------------------------------------ labels for parts and pins
const partLabel = (pid) => (LAYOUT[pid] && LAYOUT[pid].label) || shortName((PARTS.get(pid) || {}).name) || pid;
function endLabel(ref) {
  const [pid, pin] = splitRef(ref);
  if (pid === BBID) return pin;
  const p = PARTS.get(pid);
  if (onBoard(p)) return `${shortName(p.name).split(/[,]/)[0]} ${pin}`;
  const q = (p.pins || []).find((z) => z.name === pin);
  const lab = pid === 'brain' && q && q.gpio != null ? `GPIO${q.gpio}` : pinText(q && q.label, pin);
  return lab ? `${partLabel(pid)} ${lab}` : partLabel(pid);
}
const stageOfPart = (pid) => { const p = PARTS.get(pid); return p && p.explode ? p.explode.order : 0; };
const plugPart = (c) => [c.from, c.to].map((r) => PARTS.get(splitRef(r)[0])).find((p) => p && p.isPlug) || null;
// the camera lead: "Camera lead (USB-A to micro-USB, 50 cm)" from the plug part's name
function cableName(c) {
  const p = plugPart(c); const n = shortName(p ? p.name : 'USB lead'); const i = n.indexOf(': ');
  return i > 0 ? `${n.slice(0, i)} (${n.slice(i + 2)})` : n;
}
function cableOutput(c) {
  const p = plugPart(c); const cam = !!(p && p.cameraAddOn); const o = outputFor(cam); return o ? o.output : null;
}

// cable tags: the name printed along a straight run of each USB lead, on a spot clear of boxes, labels and other wires
const CABLE_TAGS = new Map();
const segHitsRect = (p, q, r) => { // axis-aligned segment p-q against rectangle r = [x0, y0, x1, y1]
  const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]);
  return x0 <= r[2] && x1 >= r[0] && y0 <= r[3] && y1 >= r[1];
};
function tagSpotFree(r, ownId) {
  if (r[0] < 6 || r[1] < 6 || r[2] > PAGE.w - 6 || r[3] > PAGE.h - 6) return false;
  let free = true; fillRect(r[0], r[1], r[2], r[3], (i) => { if (HARD[i] !== 0) free = false; }); if (!free) return false;
  for (const [id, q] of ROUTES) { if (id === ownId) continue; for (let i = 0; i + 1 < q.length; i++) if (segHitsRect(q[i], q[i + 1], r)) return false; }
  return true;
}
for (const c of routable.filter((z) => z.kind === 'usb-lead')) {
  const pts = ROUTES.get(c.id); const text = cableName(c); const fs = 1.6; const tw = textW(text, fs) + 2.4; const th = fs * 1.5;
  const segs = []; for (let i = 0; i + 1 < pts.length; i++) segs.push({ a: pts[i], b: pts[i + 1], L: Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) });
  segs.sort((p, q) => q.L - p.L);
  let got = null;
  for (const s of segs) {
    if (s.L < tw + 4) break;
    const vertical = Math.abs(s.a[0] - s.b[0]) < 1e-6;
    const lo = vertical ? Math.min(s.a[1], s.b[1]) : Math.min(s.a[0], s.b[0]), hi = vertical ? Math.max(s.a[1], s.b[1]) : Math.max(s.a[0], s.b[0]);
    const k = vertical ? s.a[0] : s.a[1]; const mid = (lo + hi) / 2;
    const cands = []; for (let t = lo + tw / 2 + 2; t <= hi - tw / 2 - 2; t += 0.5) cands.push(t);
    cands.sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid));
    for (const t of cands) {
      const x = vertical ? k : t, y = vertical ? t : k; const bw = vertical ? th : tw, bh = vertical ? tw : th;
      const r = [x - bw / 2 - 0.3, y - bh / 2 - 0.3, x + bw / 2 + 0.3, y + bh / 2 + 0.3];
      if (tagSpotFree(r, c.id)) { got = { text, fs, tw, vertical, x, y }; break; }
    }
    if (got) break;
  }
  if (got) CABLE_TAGS.set(c.id, got); else WARN.push(`${c.id}: no clear stretch for the cable name`);
}

// ------------------------------------------------------------------ rendering
const colourOf = (c) => COLOURS[c.colour] || COLOURS.none || '#B0B0B0';
const WIDTH = { 'jumper-mf': 0.55, 'pigtail-mm': 0.55, 'bb-link': 0.5, 'switch-wire': 0.55, 'wire-soldered': 0.75, lead: 0.8, leg: 0.32, trace: 0.3, 'usb-lead': 1.25 };

function wireSvg(c, state) {
  // state: 'all' | 'new' | 'old'
  const col = colourOf(c); const w = WIDTH[c.kind] || 0.5;
  const pts = ROUTES.get(c.id);
  const d = roundedPath(pts);
  const out = [`<g class="wire wire-${c.kind}" data-wire-id="${esc(c.id)}" data-stage="${c.stage}" data-state="${state}" data-net="${esc(c.net)}" data-colour="${esc(c.colour)}"${state === 'old' ? ' opacity="0.3"' : ''}>`];
  if (state === 'new') out.push(`<path d="${d}" fill="none" stroke="${GLOW}" stroke-opacity="0.55" stroke-width="${fmt(w + 2.2)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  if (c.kind !== 'leg') out.push(`<path d="${d}" fill="none" stroke="#FFFFFF" stroke-width="${fmt(w + 0.7)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  out.push(`<path d="${d}" fill="none" stroke="#202020" stroke-width="${fmt(w + 0.3)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  out.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="${fmt(w)}" stroke-linecap="round" stroke-linejoin="round"/>`);
  if (c.kind === 'usb-lead') {
    // a round cable: a thin highlight down its middle, a plug at each end and its name along it
    out.push(`<path d="${d}" fill="none" stroke="#6E6E6E" stroke-width="0.22" stroke-linecap="round" stroke-linejoin="round"/>`);
    for (const [p, q] of [[pts[0], pts[1]], [pts[pts.length - 1], pts[pts.length - 2]]]) {
      const vx = q[0] - p[0], vy = q[1] - p[1]; const L = Math.hypot(vx, vy) || 1; const ux = vx / L, uy = vy / L;
      const cx = p[0] + ux * 1.3, cy = p[1] + uy * 1.3; const along = Math.abs(ux) > Math.abs(uy);
      const wB = along ? 2.6 : 2.0, hB = along ? 2.0 : 2.6;
      out.push(`<rect class="cable-plug" x="${fmt(cx - wB / 2)}" y="${fmt(cy - hB / 2)}" width="${fmt(wB)}" height="${fmt(hB)}" rx="0.4" fill="#3A3A3A" stroke="#111111" stroke-width="0.25"/>`);
    }
    const t = CABLE_TAGS.get(c.id);
    if (t) {
      const bw = t.vertical ? t.fs * 1.5 : t.tw, bh = t.vertical ? t.tw : t.fs * 1.5;
      out.push(`<rect class="cable-tag" x="${fmt(t.x - bw / 2)}" y="${fmt(t.y - bh / 2)}" width="${fmt(bw)}" height="${fmt(bh)}" rx="0.6" fill="#FFFFFF" stroke="#111111" stroke-width="0.25"/>`);
      out.push(textEl(t.vertical ? t.x + t.fs * 0.36 : t.x, t.vertical ? t.y : t.y + t.fs * 0.36, t.text, t.fs, { anchor: 'middle', bold: true, fill: INK, rotate: t.vertical ? -90 : undefined }));
    }
    out.push('</g>');
    return out.join('');
  }
  // ends: dot in a hole, square socket on a jumper's female end, solder blob on soldered ends
  const ends = [[c.from, pts[0], 'from'], [c.to, pts[pts.length - 1], 'to']];
  for (const [ref, p, which] of ends) {
    const [pid] = splitRef(ref);
    const inHole = pid === BBID || onBoard(PARTS.get(pid));
    if (inHole && c.kind !== 'leg') out.push(`<circle cx="${fmt(p[0])}" cy="${fmt(p[1])}" r="0.75" fill="${col}" stroke="#202020" stroke-width="0.25"/>`);
    else if (!inHole && c.kind === 'jumper-mf' && c.endFemale === which) out.push(`<rect x="${fmt(p[0] - 0.8)}" y="${fmt(p[1] - 0.8)}" width="1.6" height="1.6" fill="${col}" stroke="#202020" stroke-width="0.25"/>`);
    else if (!inHole && c.kind !== 'leg') out.push(`<circle cx="${fmt(p[0])}" cy="${fmt(p[1])}" r="0.6" fill="#B8B8B8" stroke="#202020" stroke-width="0.25"/>`);
  }
  out.push('</g>');
  return out.join('');
}

const KEEP_EMPTY = new Set(((wiring.breadboard || {}).keepEmptyHoles) || []);
function boardSvg(ghost) {
  const out = [`<g class="breadboard" data-part-id="${BBID}"${ghost ? ' opacity="0.18"' : ''}>`];
  out.push(`<rect x="${fmt(BB.left)}" y="${fmt(BB.top)}" width="${fmt(BB.right - BB.left)}" height="${fmt(BB.bottom - BB.top)}" rx="2" fill="#F6F5F1" stroke="#8C8C8C" stroke-width="0.35"/>`);
  // centre trench
  const gx0 = BB.colX('e') + 1.6, gx1 = BB.colX('f') - 1.6;
  out.push(`<rect x="${fmt(gx0)}" y="${fmt(BB.top + 1)}" width="${fmt(gx1 - gx0)}" height="${fmt(BB.bottom - BB.top - 2)}" fill="#ECEAE3"/>`);
  // rails: a red line beside a + rail, a blue line beside a - rail, on the outside of each pair (as printed); signs from the data
  for (const k of RAIL_KEYS) {
    const plus = railPlus(k); const leftSide = k[0] === 'L'; const outer = RAILS[k[0]].outer === k;
    const outward = leftSide ? -1 : 1;
    const x = BB.colX(k) + (outer ? outward : -outward) * 1.45;
    out.push(`<path class="rail-line" data-rail="${k}" data-sign="${plus ? '+' : '-'}" data-place="${outer ? 'outer' : 'inner'}" d="M${fmt(x)} ${fmt(BB.top + 2)} V${fmt(BB.bottom - 2)}" stroke="${plus ? '#D62828' : '#1D4ED8'}" stroke-width="0.35"/>`);
    out.push(textEl(BB.colX(k), BB.top + 3.2, plus ? '+' : '−', 2.6, { anchor: 'middle', bold: true, fill: plus ? '#D62828' : '#1D4ED8' }));
    out.push(textEl(BB.colX(k), BB.bottom - 1.6, plus ? '+' : '−', 2.6, { anchor: 'middle', bold: true, fill: plus ? '#D62828' : '#1D4ED8' }));
  }
  const usedHoles = new Set();
  for (const c of CONN) for (const ref of [c.from, c.to]) { const [pid, pin] = splitRef(ref); if (pid === BBID) usedHoles.add(pin); }
  for (const p of PARTS.values()) if (onBoard(p) && usedPins.has(p.partId)) for (const q of p.pins) usedHoles.add(splitRef(q.holeOf)[1]);
  for (const h of HOLES) {
    const p = holeXY(h); const u = usedHoles.has(h);
    out.push(`<rect x="${fmt(p.x - 0.55)}" y="${fmt(p.y - 0.55)}" width="1.1" height="1.1" rx="0.2" fill="${u ? '#3A3A3A' : '#FFFFFF'}" stroke="${u ? '#3A3A3A' : '#A9A9A9'}" stroke-width="0.18"/>`);
  }
  // holes that must stay empty (a part body sits over them, or a link crosses them): a small red cross
  for (const h of KEEP_EMPTY) {
    const p = holeXY(h); if (!p) continue;
    out.push(`<path class="keep-empty" data-hole="${esc(h)}" d="M${fmt(p.x - 0.45)} ${fmt(p.y - 0.45)} L${fmt(p.x + 0.45)} ${fmt(p.y + 0.45)} M${fmt(p.x + 0.45)} ${fmt(p.y - 0.45)} L${fmt(p.x - 0.45)} ${fmt(p.y + 0.45)}" stroke="${KEEP}" stroke-width="0.24" stroke-linecap="round"/>`);
  }
  for (const b of BOARD_LABELS) out.push(textEl(b.x, b.y + b.fs * 0.35, b.s, b.fs, { anchor: 'middle', bold: b.bold, fill: '#6A6A6A' }));
  out.push(textEl(BOARD_TITLE.x, BOARD_TITLE.y, `${shortName((BBPART || {}).name) || 'Breadboard'} · row 1 = FRONT`, 2.0, { anchor: 'middle', bold: true, fill: SOFT }));
  out.push('</g>');
  return out.join('');
}
function boardCompSvg(bc, state) {
  const p = bc.part; const col = p.colour || '#C9A66B';
  const ghost = state === 'ghost';
  const out = [`<g class="board-part" data-part-id="${esc(bc.id)}"${ghost ? ' opacity="0.15"' : state === 'old' ? ' opacity="0.45"' : ''}>`];
  const legConns = CONN.filter((c) => c.kind === 'leg' && [c.from, c.to].some((r) => splitRef(r)[0] === bc.id));
  if (bc.body.kind === 'line') {
    const [ax, ay] = bc.body.a, [bx, by] = bc.body.b;
    out.push(`<path d="M${fmt(ax)} ${fmt(ay)} L${fmt(bx)} ${fmt(by)}" stroke="#4A4A4A" stroke-width="${fmt(bc.body.width + 0.3)}" stroke-linecap="round"/>`);
    out.push(`<path d="M${fmt(ax)} ${fmt(ay)} L${fmt(bx)} ${fmt(by)}" stroke="${col}" stroke-width="${fmt(bc.body.width)}" stroke-linecap="round"/>`);
  } else {
    out.push(`<rect x="${fmt(bc.body.x0)}" y="${fmt(bc.body.y0)}" width="${fmt(bc.body.x1 - bc.body.x0)}" height="${fmt(bc.body.y1 - bc.body.y0)}" rx="1.2" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-width="0.35" stroke-dasharray="1.2 0.6"/>`);
    // its name, cut back word by word until it fits the body
    let words = shortName(p.name).split(/[,]/)[0].split(' ');
    while (words.length > 1 && textW(words.join(' '), 1.5) > bc.body.x1 - bc.body.x0 - 1.2) words.pop();
    while (words.length > 1 && /^[/&+-]$/.test(words[words.length - 1])) words.pop();
    out.push(textEl((bc.body.x0 + bc.body.x1) / 2, bc.body.y1 - 0.8, words.join(' '), 1.5, { anchor: 'middle', fill: '#3A3A3A', italic: true }));
    // polarity of a two-legged part (+ / - from the pin labels), next to each leg
    for (const l of bc.legs) {
      const q = p.pins.find((z) => z.name === l.pin); const sign = q && /^\s*\+/.test(q.label || '') ? '+' : q && /^\s*-/.test(q.label || '') ? '−' : '';
      if (sign) out.push(textEl(l.xy.x + 1.6, l.xy.y + 0.7, sign, 1.9, { anchor: 'middle', bold: true, fill: sign === '+' ? '#D62828' : '#1D4ED8' }));
    }
  }
  out.push('</g>');
  return { body: out.join(''), legConns };
}
function legSvg(c, bc, state) {
  // a component leg drawn straight from the body end to its hole
  const [pidA, pinA] = splitRef(c.from), [pidB, pinB] = splitRef(c.to);
  const compPin = pidA === bc.id ? pinA : pinB;
  const leg = bc.legs.find((l) => l.pin === compPin); const H = leg.xy;
  let from;
  if (bc.body.kind === 'line') { const a = bc.body.a, b = bc.body.b; from = Math.hypot(a[0] - H.x, a[1] - H.y) < Math.hypot(b[0] - H.x, b[1] - H.y) ? a : b; }
  else from = [Math.max(bc.body.x0 + 0.6, Math.min(H.x, bc.body.x1 - 0.6)), Math.max(bc.body.y0 + 0.6, Math.min(H.y, bc.body.y1 - 0.6))];
  const ghost = state === 'ghost';
  return `<g class="wire wire-leg" data-wire-id="${esc(c.id)}" data-stage="${c.stage}" data-state="${state}" data-net="${esc(c.net)}"${state === 'old' ? ' opacity="0.45"' : ''}${ghost ? ' opacity="0.15"' : ''}>`
    + (state === 'new' ? `<circle cx="${fmt(H.x)}" cy="${fmt(H.y)}" r="1.5" fill="${GLOW}" fill-opacity="0.55"/>` : '')
    + `<path d="M${fmt(from[0])} ${fmt(from[1])} L${fmt(H.x)} ${fmt(H.y)}" stroke="#6E6E6E" stroke-width="0.35"/>`
    + `<circle cx="${fmt(H.x)}" cy="${fmt(H.y)}" r="0.55" fill="#8A8A8A" stroke="#3A3A3A" stroke-width="0.15"/></g>`;
}

// the drawn pins (for the manifest: the checker compares them with the data)
const DRAWN_PINS = [];
function moduleSvg(m, state) {
  const { box, L, part } = m; const ghost = state === 'ghost';
  const out = [`<g class="module" data-part-id="${esc(m.id)}" data-state="${state}"${ghost ? ' opacity="0.16"' : ''}>`];
  const col = part.colour || '#444444';
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  if (m.note) out.push(textEl(box.x0, box.y1 + 3.2, m.note, 1.7, { fill: SOFT, italic: true }));
  if (L.kind === 'cap' || L.kind === 'cap-tiny') {
    // electrolytic caps: a rounded body that still covers its leg ends (so the + and - marks sit on it)
    const rx = L.kind === 'cap' ? Math.min(2.2, Math.min(w, h) / 2) : Math.min(w, h) / 2;
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(box.y0)}" width="${fmt(w)}" height="${fmt(h)}" rx="${fmt(rx)}" fill="${col}" stroke="#202020" stroke-width="0.3"/>`);
    if (L.label) {
      const vert = !!L.vertical;
      out.push(textEl(box.x0 + w / 2 + (vert ? 0.7 : 0), box.y0 + h / 2 + (vert ? 0 : 0.7), L.label, 1.9, { anchor: 'middle', bold: true, fill: '#FFFFFF', rotate: vert ? -90 : undefined }));
    }
  } else if (L.kind === 'star') {
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(box.y0)}" width="${fmt(w)}" height="${fmt(h)}" rx="2.2" fill="#FFFFFF" stroke="${col}" stroke-width="0.7"/>`);
    out.push(textEl(box.x0 + w / 2, box.y0 + h / 2 + 0.8, L.label, 2.0, { anchor: 'middle', bold: true, fill: col === '#111111' ? '#111111' : col }));
  } else if (L.head === 'left') {
    // name strip down the left side (boxes whose pins fill the right edge)
    const fs = Math.min(2.0, (h - 1) / Math.max(1, L.label.length * 0.6));
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(box.y0)}" width="${fmt(w)}" height="${fmt(h)}" rx="1.2" fill="#FFFFFF" stroke="#202020" stroke-width="0.4"/>`);
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(box.y0)}" width="4" height="${fmt(h)}" rx="1.2" fill="${col}"/><rect x="${fmt(box.x0 + 2.5)}" y="${fmt(box.y0)}" width="1.5" height="${fmt(h)}" fill="${col}"/>`);
    out.push(textEl(box.x0 + 2.75, box.y0 + h / 2, L.label, fs, { anchor: 'middle', bold: true, rotate: -90, fill: lightColour(col) ? '#1A1A1A' : '#FFFFFF' }));
  } else {
    const headBottom = m.pins.some((a) => a.edge === 'top');
    const hy = headBottom ? box.y1 - 4 : box.y0;
    const fs = Math.min(2.2, (w - 1) / Math.max(1, L.label.length * 0.6));
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(box.y0)}" width="${fmt(w)}" height="${fmt(h)}" rx="1.2" fill="#FFFFFF" stroke="#202020" stroke-width="0.4"/>`);
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(hy)}" width="${fmt(w)}" height="4" rx="1.2" fill="${col}"/>`);
    out.push(`<rect x="${fmt(box.x0)}" y="${fmt(headBottom ? hy : hy + 2.5)}" width="${fmt(w)}" height="1.5" fill="${col}"/>`);
    out.push(textEl(box.x0 + w / 2, hy + 2.9, L.label, fs, { anchor: 'middle', bold: true, fill: lightColour(col) ? '#1A1A1A' : '#FFFFFF' }));
  }
  if (L.kind === 'cam') {
    // the camera add-on stack: the camera board plugged on its MB board, camera end up (names from the data)
    const cam = PARTS.get(((design.cameraBoard || {}).partIds || []).find((id) => id !== m.id && !(PARTS.get(id) || {}).isPlug) || '');
    const ix0 = box.x0 + 2.5, ix1 = box.x1 - 2.5, iy0 = box.y0 + 5.5, iy1 = box.y1 - 6.2; const cx = (ix0 + ix1) / 2;
    out.push(`<rect class="cam-board" x="${fmt(ix0)}" y="${fmt(iy0)}" width="${fmt(ix1 - ix0)}" height="${fmt(iy1 - iy0)}" rx="1" fill="${(cam && cam.colour) || '#1E1E1E'}" stroke="#000000" stroke-width="0.25"/>`);
    out.push(`<circle cx="${fmt(cx)}" cy="${fmt(iy0 + 4.2)}" r="2.5" fill="#3A3A3A" stroke="#A0A0A0" stroke-width="0.3"/><circle cx="${fmt(cx)}" cy="${fmt(iy0 + 4.2)}" r="1.25" fill="#0E1A2B"/><circle cx="${fmt(cx - 0.45)}" cy="${fmt(iy0 + 3.7)}" r="0.35" fill="#FFFFFF" opacity="0.8"/>`);
    const l1 = shortName(cam ? cam.name : '').split(' ')[0] || 'camera';
    const l2 = `on ${shortName(part.name).split(' ')[0]}`;
    out.push(textEl(cx, iy0 + 9.4, l1, 1.55, { anchor: 'middle', bold: true, fill: '#FFFFFF' }));
    out.push(textEl(cx, iy0 + 11.6, l2, 1.3, { anchor: 'middle', fill: '#D8D8D8' }));
    out.push(textEl(cx, iy0 + 13.8, 'video only', 1.3, { anchor: 'middle', italic: true, fill: '#FFB000' }));
  }
  if (L.kind === 'board') {
    out.push(textEl(box.x0 + w / 2, box.y0 - 3.1, 'bold number = GPIO; small grey', 1.55, { anchor: 'middle', fill: SOFT, italic: true }));
    out.push(textEl(box.x0 + w / 2, box.y0 - 1.0, 'number = pin no. from the USB end', 1.55, { anchor: 'middle', fill: SOFT, italic: true }));
    out.push(textEl(box.x0 + w / 2, box.y0 + 7.2, shortName(part.name).replace(/ \+ .*/, ''), 1.6, { anchor: 'middle', fill: SOFT }));
    out.push(textEl(box.x0 + 2, box.y0 + 10.5, 'J1', 2.0, { bold: true }));
    out.push(textEl(box.x1 - 2, box.y0 + 10.5, 'J3', 2.0, { anchor: 'end', bold: true }));
    out.push(textEl(box.x0 + w / 2, box.y1 - 1.2, 'USB end (rear)', 1.6, { anchor: 'middle', fill: SOFT, italic: true }));
    out.push(textEl(box.x0 + w / 2, box.y0 + 10.5, 'pin no.', 1.4, { anchor: 'middle', fill: SOFT }));
    // every header position, used ones named
    for (const hdr of ['J1', 'J3']) for (let pos = 1; pos <= box.maxPos; pos++) {
      const y = mmOf(box.bottomC - (pos - 1) * box.pitchC); const left = hdr === 'J1'; const x = left ? box.x0 : box.x1;
      const q = m.pins.find((z) => z.header === hdr && z.pos === pos);
      out.push(`<rect x="${fmt(x - 0.6)}" y="${fmt(y - 0.6)}" width="1.2" height="1.2" fill="${q && q.used ? '#202020' : '#FFFFFF'}" stroke="#7A7A7A" stroke-width="0.15"/>`);
      out.push(textEl(left ? x + 1.2 : x - 1.2, y + 0.55, String(pos), 1.5, { anchor: left ? 'start' : 'end', fill: '#7A7A7A' }));
      if (q) {
        const shown = q.gpio != null ? String(q.gpio) : q.label;
        out.push(textEl(left ? x + 4.2 : x - 4.2, y + 0.7, shown, 2.0, { anchor: left ? 'start' : 'end', bold: q.used, fill: q.used ? INK : '#9A9A9A', extra: `data-pin-ref="${esc(m.id + '.' + q.pin)}"` }));
        DRAWN_PINS.push({ ref: `${m.id}.${q.pin}`, shown, x: Number(fmt(x)), y: Number(fmt(y)), edge: q.edge });
      }
    }
  } else if (L.kind !== 'star') {
    for (const a of m.pins) {
      out.push(`<rect x="${fmt(a.x - 0.6)}" y="${fmt(a.y - 0.6)}" width="1.2" height="1.2" fill="${a.used ? '#202020' : '#FFFFFF'}" stroke="#7A7A7A" stroke-width="0.15"/>`);
      if (L.kind === 'cap' || L.kind === 'cap-tiny') {
        // polarity marks inside the cap, next to each leg (from the pin labels)
        const sign = /^\s*\+/.test(a.label || '') ? '+' : /^\s*-/.test(a.label || '') ? '−' : '';
        if (sign && L.kind === 'cap') {
          const tx = a.edge === 'left' ? a.x + 1.3 : a.edge === 'right' ? a.x - 1.3 : a.x; const ty = a.edge === 'top' ? a.y + 2 : a.edge === 'bottom' ? a.y - 1 : a.y + 0.7;
          out.push(textEl(tx, ty, sign, 2.0, { anchor: 'middle', bold: true, fill: '#FFFFFF', extra: `data-pin-ref="${esc(m.id + '.' + a.pin)}"` }));
        }
        DRAWN_PINS.push({ ref: `${m.id}.${a.pin}`, shown: sign, x: Number(fmt(a.x)), y: Number(fmt(a.y)), edge: a.edge, row: a.row });
        continue;
      }
      const fs = 1.8; const lab = pinText(a.label, a.pin);
      const ref = `${m.id}.${a.pin}`; const extra = `data-pin-ref="${esc(ref)}"`;
      DRAWN_PINS.push({ ref, shown: lab, x: Number(fmt(a.x)), y: Number(fmt(a.y)), edge: a.edge, row: a.row });
      if (!lab) continue;
      // top and bottom pins: names turned to read upward so neighbours never collide
      if (a.edge === 'bottom') out.push(textEl(a.x + fs * 0.36, a.y - 1.3, lab, fs, { anchor: 'start', bold: a.used, fill: a.used ? INK : '#9A9A9A', rotate: -90, extra }));
      else if (a.edge === 'top') out.push(textEl(a.x + fs * 0.36, a.y + 1.3, lab, fs, { anchor: 'end', bold: a.used, fill: a.used ? INK : '#9A9A9A', rotate: -90, extra }));
      else if (a.edge === 'left') out.push(textEl(a.x + 1.3, a.y + 0.65, lab, fs, { bold: a.used, fill: a.used ? INK : '#9A9A9A', extra }));
      else out.push(textEl(a.x - 1.3, a.y + 0.65, lab, fs, { anchor: 'end', bold: a.used, fill: a.used ? INK : '#9A9A9A', extra }));
    }
  } else {
    for (const a of m.pins) { out.push(`<circle cx="${fmt(a.x)}" cy="${fmt(a.y)}" r="0.7" fill="#C8C8C8" stroke="#202020" stroke-width="0.2"/>`); DRAWN_PINS.push({ ref: `${m.id}.${a.pin}`, shown: '', x: Number(fmt(a.x)), y: Number(fmt(a.y)), edge: a.edge }); }
  }
  out.push('</g>');
  return out.join('');
}

function lightColour(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return false;
  const n = parseInt(m[1], 16); const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6;
}

const HAS_CABLE = CONN.some((c) => c.kind === 'usb-lead');
function legendSvg(x, y) {
  const out = ['<g class="legend">', textEl(x, y + 3, 'KEY', 3.0, { bold: true })];
  let yy = y + 7;
  const row = (draw, t1, t2) => { out.push(draw(x, yy)); out.push(textEl(x + 9, yy + 0.7, t1, 2.0)); if (t2) out.push(textEl(x + 9, yy + 3.4, t2, 1.8, { fill: SOFT })); yy += t2 ? 6.6 : 4.6; };
  const line = (col, wd) => (x0, y0) => `<path d="M${fmt(x0)} ${fmt(y0)} h7" stroke="#202020" stroke-width="${wd + 0.3}" stroke-linecap="round"/><path d="M${fmt(x0)} ${fmt(y0)} h7" stroke="${col}" stroke-width="${wd}" stroke-linecap="round"/>`;
  const plus = ((wiring.conventions || {}).plusColours || []).join(' / '), minus = ((wiring.conventions || {}).minusColours || []).join(' / ');
  row(line(COLOURS.red || '#D62828', 0.55), `${plus}: + supply`, '(5V or 3V3)');
  row(line(COLOURS.black || '#111111', 0.55), `${minus}: ground (GND)`);
  row(line(COLOURS.yellow || '#FCBF49', 0.55), 'other colours: signals', 'use the colour shown');
  row(line(COLOURS.red || '#D62828', 0.8), 'thick: soldered wire', '(power lead cores)');
  row((x0, y0) => `<path d="M${fmt(x0)} ${fmt(y0)} h7" stroke="#6E6E6E" stroke-width="0.35"/><circle cx="${fmt(x0 + 7)}" cy="${fmt(y0)}" r="0.55" fill="#8A8A8A"/>`, 'thin grey: a part\'s leg');
  row((x0, y0) => `<path d="M${fmt(x0)} ${fmt(y0)} h5" stroke="#202020" stroke-width="0.85"/><path d="M${fmt(x0)} ${fmt(y0)} h5" stroke="${COLOURS.blue || '#1D4ED8'}" stroke-width="0.55"/><circle cx="${fmt(x0 + 5.6)}" cy="${fmt(y0)}" r="0.75" fill="${COLOURS.blue || '#1D4ED8'}" stroke="#202020" stroke-width="0.25"/>`, 'dot: pin end in a hole');
  row((x0, y0) => `<rect x="${fmt(x0)}" y="${fmt(y0 - 0.8)}" width="1.6" height="1.6" fill="${COLOURS.green || '#2A9D8F'}" stroke="#202020" stroke-width="0.25"/><path d="M${fmt(x0 + 1.6)} ${fmt(y0)} h5" stroke="#202020" stroke-width="0.85"/><path d="M${fmt(x0 + 1.6)} ${fmt(y0)} h5" stroke="${COLOURS.green || '#2A9D8F'}" stroke-width="0.55"/>`, 'square: socket end', 'on a module pin');
  row((x0, y0) => `<circle cx="${fmt(x0 + 1)}" cy="${fmt(y0)}" r="0.6" fill="#B8B8B8" stroke="#202020" stroke-width="0.25"/><path d="M${fmt(x0 + 1.6)} ${fmt(y0)} h5" stroke="#202020" stroke-width="1.05"/><path d="M${fmt(x0 + 1.6)} ${fmt(y0)} h5" stroke="${COLOURS.red || '#D62828'}" stroke-width="0.75"/>`, 'grey blob: solder joint');
  if (HAS_CABLE) row((x0, y0) => `<path d="M${fmt(x0 + 1)} ${fmt(y0)} h6" stroke="#202020" stroke-width="1.55" stroke-linecap="round"/><path d="M${fmt(x0 + 1)} ${fmt(y0)} h6" stroke="${COLOURS.black || '#111111'}" stroke-width="1.25" stroke-linecap="round"/><path d="M${fmt(x0 + 1)} ${fmt(y0)} h6" stroke="#6E6E6E" stroke-width="0.22"/><rect x="${fmt(x0)}" y="${fmt(y0 - 1)}" width="2" height="2" rx="0.4" fill="#3A3A3A" stroke="#111111" stroke-width="0.25"/>`, 'fat black: USB cable', 'camera add-on: no wire to Pip');
  row((x0, y0) => `<path d="M${fmt(x0)} ${fmt(y0)} h7" stroke="${GLOW}" stroke-opacity="0.55" stroke-width="2.7" stroke-linecap="round"/><path d="M${fmt(x0)} ${fmt(y0)} h7" stroke="#202020" stroke-width="0.85"/><path d="M${fmt(x0)} ${fmt(y0)} h7" stroke="${COLOURS.purple || '#7B2CBF'}" stroke-width="0.55"/>`, 'glow: new in this stage', 'faded: fitted earlier');
  out.push('</g>');
  return { svg: out.join(''), h: yy - y };
}

function railNoteSvg(x, y) {
  const rails = (wiring.breadboard && wiring.breadboard.rails) || {};
  const out = ['<g class="rail-note">', textEl(x, y + 3, 'BREADBOARD', 2.6, { bold: true })];
  let yy = y + 7;
  out.push(textEl(x, yy, 'Row 1 at the front. a-e = left', 1.9)); yy += 2.8;
  out.push(textEl(x, yy, 'half, f-j = right half.', 1.9)); yy += 2.8;
  out.push(textEl(x, yy, 'Not to scale: drawn wider so', 1.8, { fill: SOFT })); yy += 2.6;
  out.push(textEl(x, yy, 'every wire has its own path.', 1.8, { fill: SOFT })); yy += 3.6;
  out.push(textEl(x, yy, 'Rails, left to right:', 1.85, { bold: true })); yy += 2.8;
  for (const k of RAILS.order) { const r = rails[k] || {}; const sign = railPlus(k) ? '+' : '−'; out.push(textEl(x, yy, `${k} ${sign} ${r.net || '?'}: ${RAILS[k[0]].outer === k ? 'outer' : 'inner'} ${k[0] === 'L' ? 'left' : 'right'}`, 1.85, { fill: railPlus(k) ? '#B71C1C' : '#1D3FA8' })); yy += 2.8; }
  const rp = railPlus(RAILS.R.inner) ? 'inner' : 'outer';
  out.push(textEl(x, yy, `Right-hand +: the ${rp} rail, as printed.`, 1.8, { bold: true, fill: INK })); yy += 3.4;
  if (KEEP_EMPTY.size) {
    out.push(`<path d="M${fmt(x + 0.3)} ${fmt(yy - 1.6)} l1.2 1.2 M${fmt(x + 1.5)} ${fmt(yy - 1.6)} l-1.2 1.2" stroke="${KEEP}" stroke-width="0.3" stroke-linecap="round"/>`);
    out.push(textEl(x + 2.6, yy, `= keep this hole empty (${KEEP_EMPTY.size})`, 1.8)); yy += 3.2;
  }
  const rule = (wiring.conventions || {}).noTinnedWireInBreadboard || '';
  for (const l of wrapText(rule, 30)) { out.push(textEl(x, yy, l, 1.8, { fill: SOFT, italic: true })); yy += 2.6; }
  out.push('</g>');
  return { svg: out.join(''), h: yy - y };
}
function wrapText(s, max) { const out = []; let cur = ''; for (const w of String(s).split(/\s+/).filter(Boolean)) { if (!cur) cur = w; else if ((cur + ' ' + w).length <= max) cur += ' ' + w; else { out.push(cur); cur = w; } } if (cur) out.push(cur); return out; }

// one row per wire; a part's legs are one row ("1k pull-up, front-left: legs in c3, c1"; polarised parts: "+ to ..., - to ...")
function legRowText(pid, conns) {
  const p = PARTS.get(pid);
  const ends = conns.map((c) => {
    const mine = splitRef(c.from)[0] === pid ? c.from : c.to; const other = mine === c.from ? c.to : c.from;
    const q = (p.pins || []).find((z) => z.name === splitRef(mine)[1]);
    return { lab: (q && q.label) || splitRef(mine)[1], other: endLabel(other) };
  });
  if (ends.some((e) => /^\s*[+-]/.test(e.lab))) return `${shortName(p.name)}: ${ends.map((e) => `${e.lab.replace(/^\s*-/, '−')} to ${e.other}`).join(', ')}`;
  return `${shortName(p.name)}: legs ${onBoard(p) || ends.every((e) => /^[a-j]\d+$|^(Lp|Ln|Rp|Rn)\d+$/.test(e.other)) ? 'in' : 'to'} ${ends.map((e) => e.other).join(', ')}`;
}
function listRows(conns) {
  const rows = []; const byPart = new Map();
  for (const c of conns) {
    if (c.kind === 'leg') {
      const pid = splitRef(c.from)[0];
      if (!byPart.has(pid)) { const r = { kind: 'leg', ids: [], pid, conns: [] }; byPart.set(pid, r); rows.push(r); }
      const r = byPart.get(pid); r.ids.push(c.id); r.conns.push(c);
    } else rows.push({ kind: 'wire', ids: [c.id], c });
  }
  return rows.map((r) => {
    if (r.kind === 'wire') {
      const c = r.c; let text = `${endLabel(c.from)} → ${endLabel(c.to)}`;
      if (c.kind === 'switch-wire' && c.positions) text = `ARM wire ${endLabel(c.from)} → ${endLabel(c.to)} (SAFE; ARMED = ${splitRef(c.positions.armed)[1]})`;
      else if (c.kind === 'bb-link') text = `link ${text}`;
      else if (c.kind === 'usb-lead') { const sock = (PARTS.get(splitRef(c.from)[0]).pins || []).find((q) => q.name === splitRef(c.from)[1]); const n = cableOutput(c); text = `${cableName(c)}: ${partLabel(splitRef(c.from)[0])} ${(sock && sock.label) || splitRef(c.from)[1]} → ${n != null ? `bank output ${n}` : endLabel(c.to)}`; }
      else if (c.tag && c.kind === 'jumper-mf' && splitRef(c.from)[0] === 'brain') text = `${text} · tag "${c.tag}"`;
      return { ids: r.ids, col: colourOf(c), text, leg: false };
    }
    return { ids: r.ids, col: '#B0B0B0', text: legRowText(r.pid, r.conns), leg: true };
  });
}
// rows flow through the regions in order (right column first, then the bottom band)
function stageListSvg(regions, conns, title) {
  const out = ['<g class="wire-list">'];
  const rows = listRows(conns);
  let ri = 0; let R = regions[0];
  out.push(textEl(R.x, R.y + 3, title, 2.6, { bold: true, fill: ACCENT }));
  let yy = R.y + 7; const lh = 2.5; const fs = 1.7;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let maxC = Math.floor((R.w - 4.5) / (fs * 0.56)); let lines = wrapText(r.text, maxC).slice(0, 3);
    while (yy + lh * (lines.length - 1) + 0.6 > R.y + R.h) {
      ri++; if (ri >= regions.length) break;
      R = regions[ri]; yy = R.y + 3; maxC = Math.floor((R.w - 4.5) / (fs * 0.56)); lines = wrapText(r.text, maxC).slice(0, 3);
    }
    if (ri >= regions.length) { const L0 = regions[regions.length - 1]; out.push(textEl(L0.x, L0.y + L0.h + 0.5, `+ ${rows.length - i} more: see the map`, 1.7, { fill: SOFT, italic: true })); break; }
    out.push(`<rect x="${fmt(R.x)}" y="${fmt(yy - 1.45)}" width="3.2" height="1.6" rx="0.4" fill="${r.col}" stroke="#202020" stroke-width="0.2" data-list-wire-ids="${esc(r.ids.join(' '))}"/>`);
    lines.forEach((l, k) => out.push(textEl(R.x + 4.2, yy + k * lh, l, fs, { fill: r.leg ? SOFT : INK })));
    yy += lh * lines.length + 0.35;
  }
  out.push('</g>');
  return { svg: out.join(''), usedBands: ri > 0 };
}
// "how to read this map": goes in the bottom band when the stage list does not need it
function howToReadSvg() {
  const tag = (wiring.conventions || {}).tagRule || '';
  const rp = railPlus(RAILS.R.inner) ? 'inner' : 'outer';
  const items = [
    'Top of the page = Pip\'s front. The breadboard sits on the lid, row 1 at the front.',
    'A jumper\'s square end is its socket: push it onto the module pin. The round end is the pin: push it into the hole.',
    `Holes are named column letter + row number (b6). Rail holes: ${RAILS.order.join(', ')} + number (counted from the front). The right-hand + rail is the ${rp} one.`,
    'Module pins carry the names printed on your board: wire by those names.',
    'Wires that cross show a white gap: they are not joined. Only a dot or a solder blob is a joint.',
    tag,
  ].filter(Boolean);
  const out = ['<g class="how-to-read">', textEl(LIST_BANDS[0].x, LIST_BANDS[0].y + 3, 'HOW TO READ THIS MAP', 2.4, { bold: true, fill: ACCENT })];
  let bi = 0, yy = LIST_BANDS[0].y + 7; const fs = 1.75, lh = 2.5;
  for (const [k, t] of items.entries()) {
    let B = LIST_BANDS[bi]; let lines = wrapText(t, Math.floor((B.w - 4) / (fs * 0.56)));
    if (yy + lh * lines.length > B.y + B.h && bi + 1 < LIST_BANDS.length) { bi++; B = LIST_BANDS[bi]; yy = B.y + 3; lines = wrapText(t, Math.floor((B.w - 4) / (fs * 0.56))); }
    out.push(textEl(B.x, yy, `${k + 1}.`, fs, { bold: true }));
    lines.forEach((l, i) => out.push(textEl(B.x + 3.4, yy + i * lh, l, fs)));
    yy += lh * lines.length + 0.7;
  }
  out.push('</g>');
  return out.join('');
}

function header(title, sub, right2) {
  return [`<g class="title">`,
    `<rect x="8" y="7" width="4" height="11" fill="${ACCENT}"/>`,
    textEl(14.5, 12.2, title, 5.0, { bold: true }),
    textEl(14.5, 17.4, sub, 2.6, { fill: SOFT }),
    textEl(202, 11, `Pip (DR-1) desk rover · Rev ${META.rev} · ${REV_DATE}`, 2.2, { anchor: 'end', fill: SOFT }),
    textEl(202, 14.4, right2, 2.0, { anchor: 'end', fill: SOFT }),
    // fix round (USER-30): the generator note is for maintainers, so it lives in the source, not on the printed map
    '<!-- Made by scripts/gen-wiring-svg.mjs from data/wiring.json: do not edit, regenerate. -->',
    '</g>'].join('');
}

// counts by kind, straight from the connections
const KIND_WORDS = [
  ['jumper-mf', 'M-F jumper (20 cm)', 'M-F jumpers (20 cm)'], ['bb-link', 'breadboard link', 'breadboard links'], ['switch-wire', 'ARM wire', 'ARM wires'],
  ['pigtail-mm', 'pigtail', 'pigtails'], ['lead', 'power-lead core', 'power-lead cores'], ['wire-soldered', 'soldered wire', 'soldered wires'],
  ['leg', 'part leg', 'part legs'], ['usb-lead', 'USB cable (camera add-on)', 'USB cables (camera add-on)'], ['trace', 'trace', 'traces'],
];
function countLines() {
  const n = {}; for (const c of CONN) n[c.kind] = (n[c.kind] || 0) + 1;
  const lines = [`${CONN.length} connections in all:`];
  for (const [k, one, many] of KIND_WORDS) if (n[k]) lines.push(`${n[k]} ${n[k] === 1 ? one : many}`);
  for (const k of Object.keys(n)) if (!KIND_WORDS.some((q) => q[0] === k)) lines.push(`${n[k]} ${k}`);
  return lines;
}

function renderPage({ file, stageN, title, sub }) {
  // stageN: null = whole rover (everything in plain colours)
  const include = (c) => stageN == null || c.stage <= stageN;
  const lastWiringStage = Math.max(...CONN.map((c) => c.stage));
  const finished = stageN != null && stageN > lastWiringStage; // wiring done: show it all in full colour
  const stateOf = (c) => (stageN == null || finished ? 'all' : c.stage === stageN ? 'new' : 'old');
  const partState = (pid) => (stageN == null || finished ? 'all' : stageOfPart(pid) <= stageN ? (stageOfPart(pid) === stageN ? 'new' : 'old') : 'ghost');
  const body = [];
  body.push(boardSvg(stageN != null && stageOfPart(BBID) > stageN));
  // modules added in this stage glow too (under the wires, so the wire ends stay visible)
  for (const m of MODULES.values()) if (partState(m.id) === 'new') {
    const b = m.box; body.push(`<rect class="module-glow" data-part-id="${esc(m.id)}" x="${fmt(b.x0 - 1)}" y="${fmt(b.y0 - 1)}" width="${fmt(b.x1 - b.x0 + 2)}" height="${fmt(b.y1 - b.y0 + 2)}" rx="2.2" fill="${GLOW}" fill-opacity="0.35" stroke="${GLOW}" stroke-opacity="0.6" stroke-width="0.8"/>`);
  }
  // board parts and their legs
  const legsOut = [];
  for (const bc of BOARD_COMPS) {
    const st = partState(bc.id);
    const r = boardCompSvg(bc, st);
    body.push(r.body);
    for (const c of r.legConns) if (include(c)) legsOut.push(legSvg(c, bc, stateOf(c)));
  }
  // routed wires: old first, new on top
  const routed = routable.filter(include);
  const order = [...routed.filter((c) => stateOf(c) !== 'new'), ...routed.filter((c) => stateOf(c) === 'new')];
  for (const c of order) body.push(wireSvg(c, stateOf(c)));
  body.push(...legsOut);
  // the ARM wire's other position (not a connection of its own)
  for (const c of CONN.filter((z) => z.kind === 'switch-wire' && z.positions && include(z))) {
    const armed = holeXY(splitRef(c.positions.armed)[1]); const from = holeXY(splitRef(c.from)[1]);
    if (armed && from) body.push(`<g class="wire-alt" data-alt-of="${esc(c.id)}"><path d="M${fmt(from.x)} ${fmt(from.y)} Q${fmt((from.x + armed.x) / 2)} ${fmt(Math.min(from.y, armed.y) - 3)} ${fmt(armed.x)} ${fmt(armed.y)}" fill="none" stroke="#7A7A7A" stroke-width="0.35" stroke-dasharray="0.9 0.6"/>${ARM_NOTES.filter((n) => n.id === c.id).map((n) => textEl(n.x, n.y, n.s, n.fs, { anchor: 'middle', fill: '#6A6A6A', italic: true })).join('')}</g>`);
  }
  // modules on top of their wire stubs
  DRAWN_PINS.length = 0;
  for (const m of MODULES.values()) body.push(moduleSvg(m, partState(m.id)));
  // side panels
  const lg = legendSvg(152, 46);
  const rn = railNoteSvg(152, 46 + lg.h + 2);
  const panelY = 46 + lg.h + 2 + rn.h + 3;
  let list = ''; let bandsUsed = false;
  if (stageN != null) {
    const st = STAGES.find((s) => s.n === stageN);
    const ids = (st && st.wiresAdded) || [];
    const conns = ids.map((id) => CONN.find((c) => c.id === id)).filter(Boolean);
    const rightTop = Math.min(...[...MODULES.values()].filter((m) => m.box.x0 > BB.right && m.box.y0 > panelY).map((m) => m.box.y0), 250);
    if (conns.length) { const r = stageListSvg([{ x: 152, y: panelY, w: 50, h: rightTop - 2 - panelY }, ...LIST_BANDS], conns, `NEW IN STAGE ${stageN} (${conns.length})`); list = r.svg; bandsUsed = r.usedBands; }
    else list = `<g class="wire-list">${textEl(152, panelY + 3, `NO NEW WIRES IN STAGE ${stageN}`, 2.4, { bold: true, fill: ACCENT })}${wrapText(stageN < Math.min(...CONN.map((c) => c.stage)) ? 'Wiring starts in a later stage. Faint parts show where things will go.' : 'All the wiring so far is shown. Nothing new to plug in.', 30).map((l, i) => textEl(152, panelY + 7 + i * 2.8, l, 1.9, { fill: SOFT })).join('')}</g>`;
  } else {
    const lines = countLines();
    list = `<g class="wire-list">${textEl(152, panelY + 3, 'WHOLE ROVER', 2.6, { bold: true, fill: ACCENT })}${lines.map((l, i) => textEl(152, panelY + 7 + i * 2.9, l, 1.9)).join('')}</g>`;
  }
  // bench wiring panel for the stage that sets up the bench check (stage of wiring.benchSetup)
  let bench = '';
  const bs = wiring.benchSetup;
  if (bs && stageN === bs.stage) {
    const bx = 84, by = 252; const out = ['<g class="bench-setup">', textEl(bx, by + 3, 'BENCH CHECK ON THE MB-102 (temporary)', 2.4, { bold: true, fill: ACCENT })];
    let yy = by + 6.6;
    for (const [i, l] of (bs.links || []).entries()) {
      const col = COLOURS[l.colour] || '#999999'; const xx = bx + (i % 2) * 60; if (i % 2 === 0 && i) yy += 2.6;
      out.push(`<rect x="${fmt(xx)}" y="${fmt(yy - 1.5)}" width="3" height="1.6" rx="0.4" fill="${col}" stroke="#202020" stroke-width="0.2" data-bench-link="${i}"/>`);
      out.push(textEl(xx + 4, yy, `${endLabel(l.from)} → ${l.to}`, 1.7));
    }
    yy += 4.2;
    for (const t of [bs.note, bs.power ? `Power: ${bs.power}` : ''].filter(Boolean)) for (const l of wrapText(t, 92)) { if (yy > 287) break; out.push(textEl(bx, yy, l, 1.7, { fill: SOFT, italic: true })); yy += 2.5; }
    out.push('</g>'); bench = out.join('');
  }
  const howTo = !bench && !bandsUsed ? howToReadSvg() : '';
  const svg = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE.w}mm" height="${PAGE.h}mm" viewBox="0 0 ${PAGE.w} ${PAGE.h}" font-family="${FONT}" data-generator="scripts/gen-wiring-svg.mjs" data-stage="${stageN == null ? 'all' : stageN}">`,
    `<title>${esc(title)}</title>`,
    `<desc>Wiring map for Pip (DR-1), generated from data/wiring.json. ${esc(sub)}</desc>`,
    `<rect x="0" y="0" width="${PAGE.w}" height="${PAGE.h}" fill="#FFFFFF"/>`,
    header(title, sub, stageN == null ? 'Whole rover' : `Stage ${stageN} of ${STAGES.length - 1}`),
    ...body, lg.svg, rn.svg, list, bench, howTo,
    `</svg>`].join('\n');
  writeFileSync(path.join(ROOT, file), svg + '\n');
  return { file, wires: CONN.filter(include).map((c) => c.id) };
}

mkdirSync(path.join(ROOT, 'diagrams'), { recursive: true });
const outputs = [];
outputs.push({ stage: 'all', ...renderPage({ file: 'diagrams/wiring.svg', stageN: null, title: 'PIP · WIRING MAP', sub: `Whole rover: all ${CONN.length} connections. Top of the page = Pip's front.` }) });
const pinsDrawn = DRAWN_PINS.slice();
for (const st of STAGES) {
  const nNew = (st.wiresAdded || []).length;
  outputs.push({ stage: st.n, ...renderPage({ file: `diagrams/stage-${st.n}.svg`, stageN: st.n, title: `STAGE ${st.n} · WIRING`, sub: `${st.title}: ${nNew ? `${nNew} new (glowing); earlier ones faded` : 'no new wires'}` }) });
}
const manifest = {
  schema: 'pip-diagrams/1',
  meta: { name: META.name, rev: META.rev, runDate: META.runDate, revDate: META.revDate || null, generatedBy: 'scripts/gen-wiring-svg.mjs', source: ['data/wiring.json', 'data/design.json', 'data/steps.json'] },
  page: { widthMm: PAGE.w, heightMm: PAGE.h }, gridMm: G,
  files: outputs.map((o) => ({ stage: o.stage, file: o.file, wireCount: o.wires.length, wires: o.wires })),
  board: { leftMm: BB.left, rightMm: BB.right, topMm: BB.top, bottomMm: BB.bottom },
  rails: { order: RAILS.order, left: RAILS.L, right: RAILS.R, xMm: Object.fromEntries(RAIL_KEYS.map((k) => [k, Number(fmt(BB.colX(k)))])), keepEmpty: [...KEEP_EMPTY] },
  pins: pinsDrawn,
  ports: Object.fromEntries([...PORT_SLOT].filter(([, v]) => v !== 0)),
  cableTags: Object.fromEntries([...CABLE_TAGS].map(([id, t]) => [id, { text: t.text, xMm: Number(fmt(t.x)), yMm: Number(fmt(t.y)), vertical: t.vertical }])),
  routes: Object.fromEntries([...ROUTES].map(([id, pts]) => [id, pts.map((p) => [Number(fmt(p[0])), Number(fmt(p[1]))])])),
  holes: Object.fromEntries(HOLES.map((h) => { const p = holeXY(h); return [h, [Number(fmt(p.x)), Number(fmt(p.y))]]; })),
  warnings: WARN,
};
writeFileSync(path.join(ROOT, 'diagrams/diagrams.json'), JSON.stringify(manifest, null, 2) + '\n');
if (!QUIET) {
  console.log(`gen-wiring-svg: ${outputs.length} SVG files (wiring.svg + ${STAGES.length} stages), ${routable.length} routed wires, ${CONN.length - routable.length} board legs; rails ${RAILS.order.join(' ')} (left to right)`);
  if (WARN.length) { console.log(`  ${WARN.length} router warning(s):`); for (const w of WARN) console.log('   - ' + w); }
}
