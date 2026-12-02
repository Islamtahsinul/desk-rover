#!/usr/bin/env node
// Pip (DR-1) desk rover diagram checks (Rev C).
// 1. Both generators run cleanly (exit 0, no layout or router warnings).
// 2. diagrams/wiring.svg: A4, well-formed, every wiring.json connection exactly once (data-wire-id), colours as in the data.
// 3. diagrams/stage-<n>.svg: exactly the wires with stage <= n; the glowing ones are exactly steps.json wiresAdded of n;
//    parts added in stage n glow, later parts are ghosted.
// 4. Routes: no two wires share a stretch of line, no wire crosses a breadboard hole that is not its own end, every
//    wire ends on its own drawn pin.
// 5. Rev C data rules on the map: breadboard rails inner/outer and +/- as the data says; module pins carry their printed
//    names and two-row modules (HW-627) keep their physical row order; the camera add-on USB lead joins only camera
//    parts, stays off the breadboard and is named; keep-empty holes are marked and free.
// 6. templates/chassis-template*.svg: 210 x 297 mm, viewBox in mm, 100 mm test bar + 50 mm square on every page,
//    every design.json plate exactly once, outlines/holes/cut-outs true to scale (re-derived here independently),
//    inside the printable area, no two plates overlapping, each page's parts on one bought sheet, wording from the
//    data (material, tool, revision), and every part taped on a plate face marked there.
// Exit 0 = all passed, 1 = something failed. Usage: node scripts/check-diagrams.mjs [--no-generate]
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.join(ROOT, p);
const readJson = (p) => JSON.parse(readFileSync(rel(p), 'utf8'));
const results = [];
function check(name, fn) {
  let bad = [];
  try { const r = fn(); if (Array.isArray(r)) bad = r; else if (r === false) bad = ['failed']; }
  catch (e) { bad = ['threw: ' + (e && e.message ? e.message : e)]; }
  results.push({ name, ok: bad.length === 0, bad });
}

// ------------------------------------------------------------------ 1. run the generators
const GEN = ['scripts/gen-wiring-svg.mjs', 'scripts/gen-template.mjs'];
const genOut = {};
if (!process.argv.includes('--no-generate')) {
  for (const g of GEN) {
    const r = spawnSync(process.execPath, [rel(g)], { cwd: ROOT, encoding: 'utf8', timeout: 600000 });
    genOut[g] = r;
    check(`generator runs: ${g}`, () => {
      const bad = [];
      if (r.error) bad.push(String(r.error.message || r.error));
      if (r.status !== 0) bad.push(`exit ${r.status}: ${(r.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);
      if (/warning/i.test(r.stdout || '')) bad.push('printed warnings: ' + (r.stdout || '').trim().split('\n').filter((l) => /^\s+-/.test(l)).slice(0, 5).join(' | '));
      return bad;
    });
  }
}

const design = readJson('data/design.json');
const wiring = readJson('data/wiring.json');
const steps = readJson('data/steps.json');
const CONN = wiring.connections || [];
const COLOURS = wiring.colours || {};
const STAGES = (steps.stages || []).slice().sort((a, b) => a.n - b.n);
const PARTS = new Map((design.parts || []).map((p) => [p.partId, p]));
const BB_ID = (wiring.breadboard && wiring.breadboard.partId) || 'bb';
const pidOf = (ref) => String(ref).slice(0, String(ref).indexOf('.'));
const pinOf = (ref) => String(ref).slice(String(ref).indexOf('.') + 1);
const onBoardPart = (p) => !!p && Array.isArray(p.pins) && p.pins.length > 0 && p.pins.every((q) => q.holeOf);
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ------------------------------------------------------------------ tiny SVG reader (no dependencies)
function readSvg(p) { return readFileSync(rel(p), 'utf8'); }
const svgOf = (() => { const cache = new Map(); return (f) => { if (!cache.has(f)) cache.set(f, readSvg(f)); return cache.get(f); }; })();
// the balanced <g>...</g> element that starts at index i (groups may nest)
function groupAt(src, i) {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g; re.lastIndex = i; let depth = 0, m;
  while ((m = re.exec(src))) {
    if (m[0].startsWith('</')) { depth--; if (depth === 0) return src.slice(i, re.lastIndex); }
    else if (!m[1]) depth++;
    else if (depth === 0) return src.slice(i, re.lastIndex);
  }
  return src.slice(i);
}
function wellFormed(src) {
  const bad = []; const stack = [];
  const body = src.replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  const re = /<\/?([A-Za-z][\w:-]*)((?:\s+[\w:-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  let m, last = 0;
  while ((m = re.exec(body))) {
    const between = body.slice(last, m.index);
    if (/[<>]/.test(between)) { bad.push(`stray < or > near offset ${last}`); break; }
    last = re.lastIndex;
    if (m[0].startsWith('</')) { const top = stack.pop(); if (top !== m[1]) { bad.push(`closing </${m[1]}> but open <${top}>`); break; } }
    else if (!m[3]) stack.push(m[1]);
  }
  if (!bad.length && /[<>]/.test(body.slice(last))) bad.push('trailing < or >');
  if (!bad.length && stack.length) bad.push(`unclosed <${stack.join('>, <')}>`);
  return bad;
}
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? m[1] : null; };
const rootTag = (src) => (/<svg\b[^>]*>/.exec(src) || [''])[0];
function a4Checks(src, label) {
  const bad = []; const t = rootTag(src);
  if (attr(t, 'width') !== '210mm') bad.push(`${label}: width is ${attr(t, 'width')}, not 210mm`);
  if (attr(t, 'height') !== '297mm') bad.push(`${label}: height is ${attr(t, 'height')}, not 297mm`);
  const vb = (attr(t, 'viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb[0] !== 0 || vb[1] !== 0 || vb[2] !== 210 || vb[3] !== 297) bad.push(`${label}: viewBox ${attr(t, 'viewBox')} is not "0 0 210 297" (mm)`);
  if (/\b(NaN|undefined|Infinity)\b/.test(src)) bad.push(`${label}: contains NaN/undefined/Infinity`);
  return bad;
}
// groups that carry data-wire-id
function wireElements(src) {
  const out = []; const re = /<g\b[^>]*\sdata-wire-id="([^"]*)"[^>]*>/g; let m;
  while ((m = re.exec(src))) out.push({ id: m[1], tag: m[0], at: m.index });
  return out;
}
const anyWireIdAttr = (src) => (src.match(/\sdata-wire-id="/g) || []).length;

// ------------------------------------------------------------------ 2-4. wiring diagrams
const W_FILE = 'diagrams/wiring.svg';
check('wiring.svg exists, A4 portrait, well-formed', () => {
  if (!existsSync(rel(W_FILE))) return [`${W_FILE} missing`];
  const s = readSvg(W_FILE); return [...a4Checks(s, W_FILE), ...wellFormed(s).map((b) => `${W_FILE}: ${b}`)];
});
check('wiring.svg: every wiring.json connection exactly once', () => {
  const s = readSvg(W_FILE); const els = wireElements(s); const bad = [];
  const count = new Map(); for (const e of els) count.set(e.id, (count.get(e.id) || 0) + 1);
  for (const c of CONN) { const n = count.get(c.id) || 0; if (n !== 1) bad.push(`${c.id}: ${n} elements`); }
  const ids = new Set(CONN.map((c) => c.id));
  for (const id of count.keys()) if (!ids.has(id)) bad.push(`${id}: not in wiring.json`);
  if (anyWireIdAttr(s) !== els.length) bad.push(`${anyWireIdAttr(s) - els.length} data-wire-id attributes sit on non-group elements`);
  return bad;
});
check('wiring.svg: colours, nets and stages as in wiring.json', () => {
  const s = readSvg(W_FILE); const bad = [];
  for (const e of wireElements(s)) {
    const c = CONN.find((z) => z.id === e.id); if (!c) continue;
    if (attr(e.tag, 'data-stage') !== String(c.stage)) bad.push(`${c.id}: data-stage ${attr(e.tag, 'data-stage')} != ${c.stage}`);
    if (attr(e.tag, 'data-net') !== c.net) bad.push(`${c.id}: data-net ${attr(e.tag, 'data-net')} != ${c.net}`);
    if (c.kind === 'leg') continue;
    const end = s.indexOf('</g>', e.at); const inner = s.slice(e.at, end);
    const hex = COLOURS[c.colour];
    if (!hex) { bad.push(`${c.id}: colour "${c.colour}" not in wiring.colours`); continue; }
    if (!inner.includes(`stroke="${hex}"`)) bad.push(`${c.id}: no stroke in ${c.colour} ${hex}`);
  }
  return bad;
});

const manifestOk = existsSync(rel('diagrams/diagrams.json'));
const DM = manifestOk ? readJson('diagrams/diagrams.json') : null;
check('stage SVGs: one per steps.json stage, A4, well-formed', () => {
  const bad = [];
  for (const st of STAGES) {
    const f = `diagrams/stage-${st.n}.svg`;
    if (!existsSync(rel(f))) { bad.push(`${f} missing`); continue; }
    const s = readSvg(f); bad.push(...a4Checks(s, f), ...wellFormed(s).map((b) => `${f}: ${b}`));
  }
  return bad;
});
check('stage SVGs: exactly the wires up to that stage; the new ones are that stage\'s wiresAdded', () => {
  const bad = [];
  for (const st of STAGES) {
    const f = `diagrams/stage-${st.n}.svg`; if (!existsSync(rel(f))) continue;
    const s = readSvg(f); const els = wireElements(s);
    const got = new Map(); for (const e of els) got.set(e.id, (got.get(e.id) || 0) + 1);
    const want = new Set(CONN.filter((c) => c.stage <= st.n).map((c) => c.id));
    for (const id of want) if (got.get(id) !== 1) bad.push(`${f}: ${id} appears ${got.get(id) || 0} times (stage ${CONN.find((c) => c.id === id).stage})`);
    for (const id of got.keys()) if (!want.has(id)) bad.push(`${f}: ${id} is from a later stage or unknown`);
    const isNew = new Set(els.filter((e) => attr(e.tag, 'data-state') === 'new').map((e) => e.id));
    const added = new Set(st.wiresAdded || []);
    for (const id of added) if (!isNew.has(id)) bad.push(`${f}: ${id} (wiresAdded) is not highlighted`);
    for (const id of isNew) if (!added.has(id)) bad.push(`${f}: ${id} is highlighted but not in wiresAdded`);
    for (const e of els) if (attr(e.tag, 'data-state') === 'old' && !(CONN.find((c) => c.id === e.id).stage < st.n)) bad.push(`${f}: ${e.id} faded but not from an earlier stage`);
    if (anyWireIdAttr(s) !== els.length) bad.push(`${f}: stray data-wire-id attributes`);
  }
  // wiresAdded and connection stages agree (the diagrams rely on it)
  for (const c of CONN) { const st = STAGES.find((z) => (z.wiresAdded || []).includes(c.id)); if (!st || st.n !== c.stage) bad.push(`${c.id}: stage ${c.stage} but listed in stage ${st ? st.n : 'none'}`); }
  return bad;
});
check('routes: every routed wire has a route; no two wires share a stretch; no foreign hole crossed', () => {
  if (!DM) return ['diagrams/diagrams.json missing'];
  const bad = [];
  if ((DM.warnings || []).length) bad.push(...DM.warnings.map((w) => 'router: ' + w));
  const routes = DM.routes || {}; const holes = DM.holes || {};
  const segs = [];
  for (const [id, pts] of Object.entries(routes)) {
    if (!Array.isArray(pts) || pts.length < 2) { bad.push(`${id}: empty route`); continue; }
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      const ax = Math.abs(a[0] - b[0]) < 1e-6, ay = Math.abs(a[1] - b[1]) < 1e-6;
      if (!ax && !ay) { bad.push(`${id}: segment ${i} is not square (${a} -> ${b})`); continue; }
      segs.push({ id, i, h: ay, k: ay ? a[1] : a[0], lo: Math.min(ay ? a[0] : a[1], ay ? b[0] : b[1]), hi: Math.max(ay ? a[0] : a[1], ay ? b[0] : b[1]), a, b });
    }
  }
  // overlap: same orientation, same line, overlapping by more than a touch
  const key = (s) => `${s.h ? 'H' : 'V'}${s.k.toFixed(2)}`; const lines = new Map();
  for (const s of segs) { const k = key(s); if (!lines.has(k)) lines.set(k, []); lines.get(k).push(s); }
  for (const list of lines.values()) {
    list.sort((p, q) => p.lo - q.lo);
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length && list[j].lo < list[i].hi; j++) {
      if (list[i].id !== list[j].id && Math.min(list[i].hi, list[j].hi) - list[j].lo > 0.3) bad.push(`${list[i].id} and ${list[j].id} share a line (${list[i].h ? 'y' : 'x'} = ${list[i].k})`);
    }
  }
  // foreign holes: a route may touch only the holes at its own two ends
  const endHoles = (c) => [c.from, c.to].map((r) => { const [p, n] = r.split('.'); if (p === 'bb') return n; const part = (design.parts || []).find((z) => z.partId === p); const q = part && (part.pins || []).find((z) => z.name === n); return q && q.holeOf ? q.holeOf.split('.')[1] : null; }).filter(Boolean);
  for (const [id, pts] of Object.entries(routes)) {
    const c = CONN.find((z) => z.id === id); if (!c) { bad.push(`${id}: route for an unknown wire`); continue; }
    const own = new Set(endHoles(c));
    for (const [hn, xy] of Object.entries(holes)) {
      if (own.has(hn)) continue;
      for (let i = 0; i + 1 < pts.length; i++) {
        const [a, b] = [pts[i], pts[i + 1]];
        const dx = b[0] - a[0], dy = b[1] - a[1]; const L2 = dx * dx + dy * dy;
        const t = L2 ? Math.max(0, Math.min(1, ((xy[0] - a[0]) * dx + (xy[1] - a[1]) * dy) / L2)) : 0;
        if (Math.hypot(xy[0] - (a[0] + t * dx), xy[1] - (a[1] + t * dy)) < 0.7) { bad.push(`${id} crosses hole ${hn}`); break; }
      }
    }
    for (const hn of own) { const xy = holes[hn]; if (!xy) { bad.push(`${id}: end hole ${hn} has no position`); continue; }
      const ends = [pts[0], pts[pts.length - 1]]; if (!ends.some((p) => Math.hypot(p[0] - xy[0], p[1] - xy[1]) < 0.05)) bad.push(`${id}: no route end on its hole ${hn}`); }
  }
  // which wires are routed: everything except legs drawn with their breadboard part
  const legOnBoard = (c) => c.kind === 'leg' && endHoles(c).length > 0;
  for (const c of CONN) if (!legOnBoard(c) && !routes[c.id]) bad.push(`${c.id}: no route`);
  return bad;
});
check('routes: every wire that ends on a box pin ends on its own drawn pin', () => {
  if (!DM) return ['diagrams/diagrams.json missing'];
  const bad = []; const drawn = new Map((DM.pins || []).map((p) => [p.ref, p]));
  for (const c of CONN) {
    const pts = (DM.routes || {})[c.id]; if (!pts) continue;
    for (const [ref, pt] of [[c.from, pts[0]], [c.to, pts[pts.length - 1]]]) {
      const pid = pidOf(ref); if (pid === BB_ID || onBoardPart(PARTS.get(pid))) continue;
      const d = drawn.get(ref); if (!d) { bad.push(`${c.id}: ${ref} is not drawn`); continue; }
      const side = d.edge === 'left' || d.edge === 'right';
      const across = side ? Math.abs(pt[0] - d.x) : Math.abs(pt[1] - d.y), along = side ? Math.abs(pt[1] - d.y) : Math.abs(pt[0] - d.x);
      if (across > 0.05 || along > 2.1) bad.push(`${c.id}: its ${ref === c.from ? 'from' : 'to'} end (${pt}) is not on ${ref} (${d.x}, ${d.y})`);
    }
  }
  return bad;
});

// ------------------------------------------------------------------ 5. Rev C data rules on the map
check('breadboard rails: inner/outer and +/- drawn as the data says (bb pin positions and rails[].side agree)', () => {
  if (!DM) return ['diagrams/diagrams.json missing'];
  const bad = []; const bb = PARTS.get(BB_ID); const rails = (wiring.breadboard || {}).rails || {};
  const lx = {}; for (const q of (bb && bb.pins) || []) { const m = /^(Lp|Ln|Rp|Rn)\d+$/.exec(q.name); if (m && !(m[1] in lx)) lx[m[1]] = q.local[0]; }
  const want = {};
  for (const [side, pair] of [['L', ['Lp', 'Ln']], ['R', ['Rp', 'Rn']]]) {
    const byPos = pair.every((k) => k in lx) ? pair.slice().sort((a, b) => Math.abs(lx[b]) - Math.abs(lx[a]))[0] : null; // outer = further from the centre line
    const byText = pair.find((k) => /outer/i.test((rails[k] || {}).side || '')) || null;
    if (byPos && byText && byPos !== byText) { bad.push(`data disagree: ${side} outer rail is ${byPos} by the bb pin positions but ${byText} by wiring.breadboard.rails`); continue; }
    const outer = byPos || byText; if (!outer) { bad.push(`the data does not say which ${side} rail is the outer one`); continue; }
    want[side] = { outer, inner: pair.find((k) => k !== outer) };
  }
  if (bad.length) return bad;
  const hx = (h) => ((DM.holes || {})[h] || [NaN])[0];
  if (!(hx(`${want.L.outer}1`) < hx(`${want.L.inner}1`) && hx(`${want.L.inner}1`) < hx('a1'))) bad.push(`left rails: ${want.L.outer} must be drawn outside ${want.L.inner}`);
  if (!(hx('j1') < hx(`${want.R.inner}1`) && hx(`${want.R.inner}1`) < hx(`${want.R.outer}1`))) bad.push(`right rails: ${want.R.inner} must be drawn next to column j and ${want.R.outer} outside it`);
  for (const f of [W_FILE, ...STAGES.map((st) => `diagrams/stage-${st.n}.svg`)]) {
    if (!existsSync(rel(f))) continue; const s = readSvg(f);
    for (const k of ['Lp', 'Ln', 'Rp', 'Rn']) {
      const m = new RegExp(`<path\\b[^>]*class="rail-line"[^>]*data-rail="${k}"[^>]*>`).exec(s);
      if (!m) { bad.push(`${f}: no rail line for ${k}`); continue; }
      const r = rails[k] || {}; const plus = /\+/.test(r.side || '') || (!!r.net && !/GND/i.test(r.net));
      if (attr(m[0], 'data-sign') !== (plus ? '+' : '-')) bad.push(`${f}: ${k} drawn ${attr(m[0], 'data-sign')}, the data says ${plus ? '+' : '-'} (${r.net})`);
      if (attr(m[0], 'stroke') !== (plus ? '#D62828' : '#1D4ED8')) bad.push(`${f}: ${k} line is ${attr(m[0], 'stroke')}, not ${plus ? 'red' : 'blue'}`);
      if (attr(m[0], 'data-place') !== (want[k[0]].outer === k ? 'outer' : 'inner')) bad.push(`${f}: ${k} drawn as the ${attr(m[0], 'data-place')} rail`);
    }
  }
  return bad;
});
check('module pins: every wired pin drawn with its printed name; two-row modules (HW-627) in their physical order', () => {
  if (!DM) return ['diagrams/diagrams.json missing'];
  const bad = []; const s = readSvg(W_FILE); const drawn = new Map((DM.pins || []).map((p) => [p.ref, p]));
  const used = new Set(); for (const c of CONN) for (const r of [c.from, c.to]) used.add(r);
  for (const ref of [...used].sort()) {
    const p = PARTS.get(pidOf(ref)); if (!p || p.partId === BB_ID || onBoardPart(p)) continue;
    const q = (p.pins || []).find((z) => z.name === pinOf(ref)); if (!q) { bad.push(`${ref}: no such pin in design.json`); continue; }
    const d = drawn.get(ref); if (!d) { bad.push(`${ref}: wired but not drawn`); continue; }
    const polar = (p.pins || []).some((z) => /^\s*[+-]/.test(z.label || ''));
    let want;
    if (p.virtual) want = '';
    else if (q.header) want = q.gpio != null ? String(q.gpio) : q.label;
    else if (polar) want = /^\s*\+/.test(q.label || '') ? '+' : /^\s*-/.test(q.label || '') ? '−' : '';
    else if ((p.pins || []).every((z) => /^\d+$/.test(z.label || ''))) continue; // unmarked parts (ceramic caps): nothing printed to read
    else want = q.label && q.label.length <= 6 ? q.label : q.name.length >= 2 ? q.name : '';
    if (d.shown !== want) { bad.push(`${ref}: drawn "${d.shown}", printed name "${want}"`); continue; }
    if (want && !new RegExp(`data-pin-ref="${reEsc(xmlEsc(ref))}"[^>]*>${reEsc(xmlEsc(want))}<`).test(s)) bad.push(`${ref}: no "${want}" text on ${W_FILE}`);
  }
  for (const p of PARTS.values()) {
    const rows = [...new Set((p.pins || []).map((z) => z.row).filter(Boolean))]; if (rows.length < 2) continue;
    if ((p.rotationDeg || [0, 0, 0]).some((a) => Math.abs(a) > 1e-9)) { bad.push(`${p.partId}: rotated two-row module (this check expects rotation 0)`); continue; }
    const groups = rows.map((r) => ({ r, pins: p.pins.filter((z) => z.row === r).map((z) => ({ z, d: drawn.get(`${p.partId}.${z.name}`) })) }));
    if (groups.some((g) => g.pins.some((x) => !x.d))) { bad.push(`${p.partId}: not every pin of its rows is drawn`); continue; }
    for (const g of groups) {
      if (new Set(g.pins.map((x) => x.d.x)).size !== 1) bad.push(`${p.partId} row ${g.r}: pins are not on one edge`);
      const front = g.pins.slice().sort((a, b) => b.z.local[2] - a.z.local[2]); // largest local z = front of Pip = top of the page
      for (let i = 1; i < front.length; i++) if (!(front[i].d.y > front[i - 1].d.y)) { bad.push(`${p.partId} row ${g.r}: ${front[i - 1].z.label} must be drawn above ${front[i].z.label} (front at the top)`); break; }
    }
    const meanX = (g) => g.pins.reduce((t, x) => t + x.z.local[0], 0) / g.pins.length;
    const [g1, g2] = groups.slice().sort((a, b) => meanX(a) - meanX(b));
    if (!(g1.pins[0].d.x < g2.pins[0].d.x)) bad.push(`${p.partId}: row ${g2.r} (Pip's right) is not drawn on the right: the module is mirrored`);
  }
  return bad;
});
check('camera add-on: the USB lead joins only camera add-on parts, stays off the breadboard and is named on the map', () => {
  if (!DM) return ['diagrams/diagrams.json missing'];
  const bad = []; const s = readSvg(W_FILE); const B = DM.board || {};
  const cables = CONN.filter((c) => c.kind === 'usb-lead');
  for (const c of cables) {
    for (const r of [c.from, c.to]) { const p = PARTS.get(pidOf(r)); if (!p || !p.cameraAddOn || pidOf(r) === BB_ID) bad.push(`${c.id}: end ${r} is not a camera add-on part`); }
    for (const z of CONN) if (z !== c && z.net === c.net) bad.push(`${c.id}: net ${c.net} is also on ${z.id} (the camera must never join the rover)`);
    const pts = (DM.routes || {})[c.id] || [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      if (Math.max(a[0], b[0]) >= B.leftMm && Math.min(a[0], b[0]) <= B.rightMm && Math.max(a[1], b[1]) >= B.topMm && Math.min(a[1], b[1]) <= B.bottomMm) { bad.push(`${c.id}: route runs over the breadboard`); break; }
    }
    const tag = (DM.cableTags || {})[c.id];
    if (!tag) bad.push(`${c.id}: no name tag on the cable`);
    else if (!s.includes(`>${xmlEsc(tag.text)}<`)) bad.push(`${c.id}: name tag "${tag.text}" is not on ${W_FILE}`);
    const plug = [c.from, c.to].map((r) => PARTS.get(pidOf(r))).find((p) => p && p.isPlug);
    if (!plug) bad.push(`${c.id}: no plug part at either end`);
    else if (tag && !tag.text.startsWith(String(plug.name).split(' (')[0].split(': ')[0])) bad.push(`${c.id}: tag "${tag.text}" does not name ${plug.partId}`);
  }
  if (cables.length && !/>fat black: USB cable</.test(s)) bad.push('the key has no entry for the USB cable');
  return bad;
});
check('breadboard: every keep-empty hole is marked on the map and no wire or leg uses it', () => {
  const bad = []; const s = readSvg(W_FILE);
  const keep = ((wiring.breadboard || {}).keepEmptyHoles) || [];
  const marked = new Set([...s.matchAll(/class="keep-empty" data-hole="([^"]+)"/g)].map((m) => m[1]));
  for (const h of keep) if (!marked.has(h)) bad.push(`${h}: not marked keep-empty`);
  for (const h of marked) if (!keep.includes(h)) bad.push(`${h}: marked keep-empty but not in wiring.breadboard.keepEmptyHoles`);
  const used = new Set();
  for (const c of CONN) for (const r of [c.from, c.to]) if (pidOf(r) === BB_ID) used.add(pinOf(r));
  for (const p of PARTS.values()) if (onBoardPart(p)) for (const q of p.pins) used.add(pinOf(q.holeOf));
  for (const h of keep) if (used.has(h)) bad.push(`${h}: keep-empty, but a wire or a part leg uses it`);
  return bad;
});
check('stage SVGs: parts added in each stage glow; parts of later stages are ghosted', () => {
  const bad = []; const last = Math.max(...CONN.map((c) => c.stage));
  for (const st of STAGES) {
    const f = `diagrams/stage-${st.n}.svg`; if (!existsSync(rel(f))) continue; const s = readSvg(f);
    const glow = new Set([...s.matchAll(/<rect class="module-glow" data-part-id="([^"]+)"/g)].map((m) => m[1]));
    for (const m of s.matchAll(/<g class="module" data-part-id="([^"]+)" data-state="([^"]+)"/g)) {
      const p = PARTS.get(m[1]); const order = p && p.explode ? p.explode.order : 0;
      const want = st.n > last ? 'all' : order === st.n ? 'new' : order < st.n ? 'old' : 'ghost';
      if (m[2] !== want) bad.push(`${f}: ${m[1]} (stage ${order}) is "${m[2]}", should be "${want}"`);
      if ((want === 'new') !== glow.has(m[1])) bad.push(`${f}: ${m[1]} ${glow.has(m[1]) ? 'glows but is not new' : 'is new but does not glow'}`);
    }
    for (const id of st.partsAdded || []) if (PARTS.get(id) && PARTS.get(id).explode && PARTS.get(id).explode.order !== st.n) bad.push(`${id}: in stage ${st.n} partsAdded but explode.order ${PARTS.get(id).explode.order}`);
  }
  return bad;
});

// ------------------------------------------------------------------ 5. chassis template (independent geometry)
const TM = existsSync(rel('templates/chassis-template.json')) ? readJson('templates/chassis-template.json') : null;
const tplFiles = TM ? TM.pages.map((p) => p.file) : ['templates/chassis-template.svg'];
check('template pages: exist, 210 x 297 mm, viewBox in mm, well-formed', () => {
  const bad = [];
  if (!tplFiles.includes('templates/chassis-template.svg')) bad.push('templates/chassis-template.svg is not page 1');
  for (const f of tplFiles) {
    if (!existsSync(rel(f))) { bad.push(`${f} missing`); continue; }
    const s = readSvg(f); bad.push(...a4Checks(s, f), ...wellFormed(s).map((b) => `${f}: ${b}`));
  }
  if (TM && (TM.warnings || []).length) bad.push(...TM.warnings.map((w) => 'layout: ' + w));
  return bad;
});
check(`template: ${design.chassis.templateScaleBarMm} mm test bar and ${design.chassis.templateScaleBarMm / 2} mm square on every page`, () => {
  const bad = []; const L = design.chassis.templateScaleBarMm;
  for (const f of tplFiles) {
    if (!existsSync(rel(f))) continue;
    const s = readSvg(f);
    const gb = /<g\b[^>]*\sid="scale-bar"[^>]*>([\s\S]*?)<\/g>/.exec(s);
    if (!gb) { bad.push(`${f}: no scale bar (id="scale-bar")`); continue; }
    if (attr(gb[0], 'data-length-mm') !== String(L)) bad.push(`${f}: scale bar says ${attr(gb[0], 'data-length-mm')} mm`);
    // the black/white segments must add up to exactly L along one axis
    const rects = [...gb[1].matchAll(/<rect\b[^>]*>/g)].map((m) => ({ x: +attr(m[0], 'x'), y: +attr(m[0], 'y'), w: +attr(m[0], 'width'), h: +attr(m[0], 'height') }));
    const vertical = attr(gb[0], 'data-orientation') === 'vertical';
    const lo = Math.min(...rects.map((r) => (vertical ? r.y : r.x))), hi = Math.max(...rects.map((r) => (vertical ? r.y + r.h : r.x + r.w)));
    if (!(Math.abs(hi - lo - L) < 0.01)) bad.push(`${f}: scale bar spans ${hi - lo} mm, not ${L}`);
    if (!/measure me - if this is not exactly|measure me/i.test(s)) bad.push(`${f}: "measure me" text missing`);
    const gs = /<g\b[^>]*\sid="scale-square"[^>]*>([\s\S]*?)<\/g>/.exec(s);
    if (!gs) { bad.push(`${f}: no 50 mm square (id="scale-square")`); continue; }
    const r0 = /<rect\b[^>]*>/.exec(gs[1]); const w = r0 ? +attr(r0[0], 'width') : NaN, h = r0 ? +attr(r0[0], 'height') : NaN;
    if (!(Math.abs(w - L / 2) < 0.01 && Math.abs(h - L / 2) < 0.01)) bad.push(`${f}: square is ${w} x ${h} mm, not ${L / 2}`);
    if (!/100% \/ Actual size/.test(s)) bad.push(`${f}: "100% / Actual size" instruction missing`);
  }
  return bad;
});

// independent re-implementation of the page placement: rot 0 upright (v up), -90 clockwise, 90 anticlockwise, 180
function placeUV(u, v, bb, rot, X, Y) {
  switch (rot) {
    case 0: return [X + (u - bb.uMin), Y + (bb.vMax - v)];
    case -90: return [X + (v - bb.vMin), Y + (u - bb.uMin)];
    case 90: return [X + (bb.vMax - v), Y + (bb.uMax - u)];
    case 180: return [X + (bb.uMax - u), Y + (v - bb.vMin)];
    default: return null;
  }
}
// a placement must be a rotation, never a mirror (the paper is taped on the stated face)
function isRotation(rot) { return [0, 90, -90, 180].includes(rot); }
function parsePath(d) { return (d.match(/[ML]\s*-?[\d.]+\s+-?[\d.]+/g) || []).map((t) => t.slice(1).trim().split(/\s+/).map(Number)); }
check('template: every design.json plate exactly once, true to scale (outline, holes, cut-outs)', () => {
  const bad = []; const plates = design.chassis.plates || [];
  const seen = new Map();
  for (const f of tplFiles) {
    if (!existsSync(rel(f))) continue;
    const s = readSvg(f);
    for (const m of s.matchAll(/<g\b[^>]*class="plate"[^>]*>/g)) {
      const tag = m[0]; const id = attr(tag, 'data-plate-id');
      seen.set(id, (seen.get(id) || []).concat([{ f, tag, inner: groupAt(s, m.index) }]));
    }
  }
  for (const pl of plates) {
    const got = seen.get(pl.plateId) || [];
    if (got.length !== 1) { bad.push(`${pl.plateId}: drawn ${got.length} times`); continue; }
    const { f, tag, inner } = got[0];
    const rot = Number(attr(tag, 'data-rotate-deg')); const box = (attr(tag, 'data-bbox-mm') || '').split(/\s+/).map(Number);
    if (!isRotation(rot)) { bad.push(`${pl.plateId}: placement ${rot} deg is not a plain rotation`); continue; }
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const [u, v] of pl.outline) { uMin = Math.min(uMin, u); uMax = Math.max(uMax, u); vMin = Math.min(vMin, v); vMax = Math.max(vMax, v); }
    const bb = { uMin, uMax, vMin, vMax };
    const want = pl.outline.map(([u, v]) => placeUV(u, v, bb, rot, box[0], box[1]));
    const cut = /<path\b[^>]*class="cut"[^>]*>/.exec(inner);
    if (!cut) { bad.push(`${pl.plateId}: no cut line`); continue; }
    const got2 = parsePath(attr(cut[0], 'd'));
    if (got2.length !== want.length) bad.push(`${pl.plateId}: cut line has ${got2.length} corners, outline has ${want.length}`);
    else for (let i = 0; i < want.length; i++) if (Math.hypot(got2[i][0] - want[i][0], got2[i][1] - want[i][1]) > 0.011) { bad.push(`${pl.plateId}: corner ${i} at ${got2[i]} should be ${want[i].map((n) => n.toFixed(2))}`); break; }
    // size check that does not depend on the placement at all: edge lengths equal the outline's
    for (let i = 0; i < Math.min(got2.length, want.length); i++) {
      const j = (i + 1) % want.length; const lw = Math.hypot(pl.outline[j][0] - pl.outline[i][0], pl.outline[j][1] - pl.outline[i][1]);
      const lg = Math.hypot(got2[j][0] - got2[i][0], got2[j][1] - got2[i][1]);
      if (Math.abs(lw - lg) > 0.015) { bad.push(`${pl.plateId}: edge ${i} is ${lg.toFixed(2)} mm, design ${lw.toFixed(2)} mm`); break; }
    }
    for (const ho of pl.holes || []) {
      const g = new RegExp(`<g\\b[^>]*data-hole-id="${ho.id}"[^>]*>\\s*<circle\\b[^>]*>`).exec(inner);
      if (!g) { bad.push(`${pl.plateId}: hole ${ho.id} missing`); continue; }
      const c = /<circle\b[^>]*>/.exec(g[0])[0]; const [wx, wy] = placeUV(ho.centre[0], ho.centre[1], bb, rot, box[0], box[1]);
      if (Math.hypot(+attr(c, 'cx') - wx, +attr(c, 'cy') - wy) > 0.011) bad.push(`${pl.plateId}: hole ${ho.id} misplaced`);
      if (Math.abs(+attr(c, 'r') - ho.diaMm / 2) > 0.006) bad.push(`${pl.plateId}: hole ${ho.id} radius ${attr(c, 'r')} != ${ho.diaMm / 2}`);
      // fix round 2026-11-30 (USER-17): an M3 screw hole (3.0-3.5 mm) reads "M3", as the Stage 1 step and the key say;
      // any other hole reads its diameter in mm. Either way the label carries the true size in data-dia-mm.
      const lab = new RegExp(`<text\\b([^>]*data-plate-id="${pl.plateId}"[^>]*data-hole-id="${ho.id}"[^>]*)>([^<]*)<`).exec(svgOf(f));
      const wantLabel = ho.diaMm >= 3 && ho.diaMm <= 3.5 ? 'M3' : String(ho.diaMm);
      if (!lab) bad.push(`${pl.plateId}: hole ${ho.id} has no size label`);
      else {
        if (lab[2] !== wantLabel) bad.push(`${pl.plateId}: hole ${ho.id} labelled "${lab[2]}", want "${wantLabel}" (design ${ho.diaMm} mm)`);
        if (Number(attr(`<text ${lab[1]}>`, 'data-dia-mm')) !== ho.diaMm) bad.push(`${pl.plateId}: hole ${ho.id} label data-dia-mm ${attr(`<text ${lab[1]}>`, 'data-dia-mm')}, design ${ho.diaMm} mm`);
      }
    }
    for (const co of pl.cutouts || []) {
      const p = new RegExp(`<path\\b[^>]*data-cutout-id="${co.id}"[^>]*>`).exec(inner);
      if (!p) { bad.push(`${pl.plateId}: cut-out ${co.id} missing`); continue; }
      const pts = parsePath(attr(p[0], 'd'));
      const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
      const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
      const [sw, sh] = rot === 0 || rot === 180 ? co.sizeMm : [co.sizeMm[1], co.sizeMm[0]];
      if (Math.abs(w - sw) > 0.011 || Math.abs(h - sh) > 0.011) bad.push(`${pl.plateId}: cut-out ${co.id} is ${w.toFixed(2)} x ${h.toFixed(2)}, design ${sw} x ${sh}`);
      const [cx, cy] = placeUV(co.centre[0], co.centre[1], bb, rot, box[0], box[1]);
      if (Math.abs((Math.max(...xs) + Math.min(...xs)) / 2 - cx) > 0.011 || Math.abs((Math.max(...ys) + Math.min(...ys)) / 2 - cy) > 0.011) bad.push(`${pl.plateId}: cut-out ${co.id} misplaced`);
    }
  }
  for (const id of seen.keys()) if (!plates.some((p) => p.plateId === id)) bad.push(`${id}: drawn but not in design.json`);
  return bad;
});
check('template: plates inside the printable area (8 mm), clear of each other and of the info blocks', () => {
  const bad = [];
  for (const f of tplFiles) {
    if (!existsSync(rel(f))) continue;
    const src = svgOf(f);
    const boxes = [...src.matchAll(/<g\b[^>]*class="plate"[^>]*>/g)].map((m) => ({ id: attr(m[0], 'data-plate-id'), b: attr(m[0], 'data-bbox-mm').split(/\s+/).map(Number) }));
    for (const { id, b } of boxes) if (b[0] < 8 - 1e-6 || b[1] < 8 - 1e-6 || b[0] + b[2] > 202 + 1e-6 || b[1] + b[3] > 289 + 1e-6) bad.push(`${f}: ${id} outside the 8 mm printable margin`);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i].b, B = boxes[j].b;
      if (A[0] < B[0] + B[2] + 2 && B[0] < A[0] + A[2] + 2 && A[1] < B[1] + B[3] + 2 && B[1] < A[1] + A[3] + 2) bad.push(`${f}: ${boxes[i].id} and ${boxes[j].id} closer than 2 mm`);
    }
    const page = TM ? TM.pages.find((p) => p.file === f) : null;
    if (page) {
      const info = [[page.square.xMm, page.square.yMm, page.square.sizeMm, page.square.sizeMm], [page.keyBoxMm[0], page.keyBoxMm[1], page.keyBoxMm[2] - page.keyBoxMm[0], page.keyBoxMm[3] - page.keyBoxMm[1]]];
      for (const { id, b } of boxes) for (const q of info) if (b[0] < q[0] + q[2] && q[0] < b[0] + b[2] && b[1] < q[1] + q[3] && q[1] < b[1] + b[3]) bad.push(`${f}: ${id} overlaps an info block`);
      // a page carries only plates of its own foam sheet (a sheet may spill onto a second page)
      for (const { id } of boxes) { const pl = (design.chassis.plates || []).find((p) => p.plateId === id); if (pl && pl.nestOnSheet && pl.nestOnSheet.sheet !== page.sheet) bad.push(`${f}: ${id} belongs to sheet ${pl.nestOnSheet.sheet}, page is sheet ${page.sheet}`); }
    }
  }
  return bad;
});

const SHEET = Array.isArray(design.chassis.sheetMm) ? design.chassis.sheetMm : null;
check(`template: each page's parts fit one bought sheet${SHEET ? ` (${Math.max(...SHEET)} x ${Math.min(...SHEET)} mm)` : ''}, page left edge on its long edge`, () => {
  if (!SHEET) return ['design.chassis.sheetMm missing'];
  const bad = []; const across = Math.min(...SHEET), along = Math.max(...SHEET);
  const sheetsUsed = new Set();
  for (const f of tplFiles) {
    if (!existsSync(rel(f))) continue; const s = svgOf(f);
    const boxes = [...s.matchAll(/<g\b[^>]*class="plate"[^>]*>/g)].map((m) => ({ id: attr(m[0], 'data-plate-id'), sheet: attr(m[0], 'data-sheet'), b: attr(m[0], 'data-bbox-mm').split(/\s+/).map(Number) }));
    if (!boxes.length) continue;
    const maxX = Math.max(...boxes.map((q) => q.b[0] + q.b[2])), maxY = Math.max(...boxes.map((q) => q.b[1] + q.b[3]));
    if (maxX > across + 1e-6) bad.push(`${f}: parts reach ${maxX} mm across the page; the sheet is ${across} mm`);
    if (maxY > along + 1e-6) bad.push(`${f}: parts reach ${maxY} mm down the page; the sheet is ${along} mm`);
    for (const q of boxes) sheetsUsed.add(q.sheet);
  }
  if (design.chassis.sheets && sheetsUsed.size > design.chassis.sheets) bad.push(`the plates use ${sheetsUsed.size} sheets; chassis.sheets is ${design.chassis.sheets}`);
  return bad;
});
check('template: wording follows the data (material, sheet word, cutting tool, revision)', () => {
  const bad = []; const mat = String(design.chassis.material || ''), tool = String(design.chassis.tool || '');
  for (const f of tplFiles) {
    if (!existsSync(rel(f))) continue; const s = svgOf(f);
    const tb = /<g\b[^>]*class="title-block"[^>]*>/.exec(s);
    if (!tb || attr(tb[0], 'data-material') !== xmlEsc(mat)) bad.push(`${f}: the title block does not carry chassis.material`);
    const text = [...s.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]).join(' \n ');
    // a sheet named in another material ("foam sheet", "foam PVC sheet") is stale; "foam tape" and the like are fine
    for (const w of ['foam', 'plywood', 'acrylic', 'PVC', 'MDF']) {
      const hit = new RegExp(`\\b${w}\\b[ \\w]{0,8}?\\bsheets?\\b`, 'i').exec(text);
      if (hit && !new RegExp(`\\b${w}\\b`, 'i').test(mat)) bad.push(`${f}: says "${hit[0]}", but the material is "${mat}"`);
    }
    const ml = /class="material-line">([^<]*)</.exec(s);
    if (!ml || !ml[1].startsWith(xmlEsc(String(mat).split(' (')[0]))) bad.push(`${f}: the material line does not start with "${String(mat).split(' (')[0]}"`);
    const cut = /Cut line:[^\n]*/.exec(text);
    if (!cut) bad.push(`${f}: no cut-line key`);
    else if (/saw/i.test(tool) !== /saw/i.test(cut[0])) bad.push(`${f}: key "${cut[0].trim()}" does not match chassis.tool ("${tool.split(';')[0]}")`);
    if (!text.includes(`Rev ${design.meta.rev}`)) bad.push(`${f}: not marked Rev ${design.meta.rev}`);
  }
  return bad;
});
// independent re-derivation: a part taped or screwed ON a plate face (its mount text names the plate) must be marked there
const DEG = Math.PI / 180;
function rotM(r) { // Euler XYZ, M = Rx * Ry * Rz (contract 0.2)
  const [a, b, c] = (r || [0, 0, 0]).map((x) => x * DEG); const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [[cb * cc, -cb * sc, sb], [sa * sb * cc + ca * sc, -sa * sb * sc + ca * cc, -sa * cb], [-ca * sb * cc + sa * sc, ca * sb * sc + sa * cc, ca * cb]];
}
const axisV = (s) => { const m = /([+-])\s*([XYZ])/.exec(String(s)); const v = [0, 0, 0]; v['XYZ'.indexOf(m[2])] = m[1] === '-' ? -1 : 1; return v; };
check('template: every part taped on a plate face (mount text names the plate) is marked on that plate', () => {
  const bad = []; const T = design.chassis.thicknessMm;
  const GENERIC = new Set(['plate', 'deck', 'left', 'right', 'brain', 'the', 'a', 'cut', 'flap', 'rail']);
  const groups = new Map();
  for (const f of tplFiles) { if (!existsSync(rel(f))) continue; const s = svgOf(f); for (const m of s.matchAll(/<g\b[^>]*class="plate"[^>]*>/g)) groups.set(attr(m[0], 'data-plate-id'), groupAt(s, m.index)); }
  let expected = 0;
  for (const pl of design.chassis.plates || []) {
    if (!['xz', 'xy'].includes(pl.frame.plane)) continue;
    const U = axisV(pl.frame.u), V = axisV(pl.frame.v), N = axisV(pl.frame.normal), O = pl.frame.originMm;
    const us = pl.outline.map((q) => q[0]), vs = pl.outline.map((q) => q[1]);
    const pb = [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)]; const pArea = (pb[2] - pb[0]) * (pb[3] - pb[1]);
    const title = String((PARTS.get(pl.partId) || {}).name || pl.name).split(' (')[0].toLowerCase();
    const words = title.split(/[\s,]+/).filter((w) => /^[a-z]{3,}$/.test(w) && !GENERIC.has(w));
    for (const p of PARTS.values()) {
      if (!p.onRover || p.virtual || p.isPlug || ['fixings', 'bench', 'chassis'].includes(p.subsystem) || !Array.isArray(p.position) || !Array.isArray(p.sizeMm)) continue;
      if (!words.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(p.mount || ''))) continue;
      const M = rotM(p.rotationDeg); const h = p.sizeMm.map((x) => x / 2); const uvn = [];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const l = [sx * h[0], sy * h[1], sz * h[2]]; const w = M.map((row) => row[0] * l[0] + row[1] * l[1] + row[2] * l[2]).map((x, i) => x + p.position[i] - O[i]);
        uvn.push([U, V, N].map((ax) => ax[0] * w[0] + ax[1] * w[1] + ax[2] * w[2]));
      }
      const nMin = Math.min(...uvn.map((q) => q[2]));
      if (nMin < T - 1.5 || nMin > T + 3.5) continue;                          // not resting on this face (tape allowed)
      const fb = [Math.min(...uvn.map((q) => q[0])), Math.min(...uvn.map((q) => q[1])), Math.max(...uvn.map((q) => q[0])), Math.max(...uvn.map((q) => q[1]))];
      const area = (fb[2] - fb[0]) * (fb[3] - fb[1]); if (area < 30 || area > 0.6 * pArea) continue;
      const ix = Math.min(fb[2], pb[2]) - Math.max(fb[0], pb[0]), iy = Math.min(fb[3], pb[3]) - Math.max(fb[1], pb[1]);
      if (ix <= 0 || iy <= 0 || ix * iy < 0.5 * area) continue;
      expected++; if (process.env.CHECK_DIAGRAMS_VERBOSE) console.log(`  expects mark ${pl.plateId} <- ${p.partId}`);
      const g = groups.get(pl.plateId);
      if (!g) { bad.push(`${pl.plateId}: plate not drawn`); continue; }
      if (!new RegExp(`data-mark-part="${reEsc(p.partId)}" data-rel="on"`).test(g)) bad.push(`${pl.plateId}: ${p.partId} sits on it ("${String(p.mount).slice(0, 50)}...") but is not marked`);
    }
  }
  if (!expected) bad.push('no taped-on parts found at all (the check found nothing to check)');
  return bad;
});

// ------------------------------------------------------------------ report
const pass = results.filter((r) => r.ok).length;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
  if (!r.ok) for (const b of r.bad.slice(0, 12)) console.log(`        - ${b}`);
  if (!r.ok && r.bad.length > 12) console.log(`        ... ${r.bad.length - 12} more`);
}
console.log(`check-diagrams: ${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
