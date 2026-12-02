#!/usr/bin/env node
/*
 * Pip (DR-1) desk rover - independent design check, 2026-11-29.
 *
 * Usage (any folder):  node scripts/check-design.mjs [--json <file>] [--all] [--data <dir>]
 *   --json <file>  also write the results as JSON (for qa/).
 *   --all          print every detail line (default: first 12 per check).
 *   --data <dir>   check a copy of the data files instead of data/ (for mutation tests).
 *
 * Reads data/design.json, wiring.json, steps.json and bom-spec.json as defined in docs/CONTRACTS-DATA.md.
 * Every check prints PASS or FAIL with its numbers. Exit 0 = all pass, 1 = any FAIL, 2 = data unreadable.
 * No dependencies. Never writes inside data/. Independent of scripts/validate-design.mjs (no shared code).
 *
 * Optional data fields this checker understands (none exist in Rev A yet; see docs/Check-Report.md):
 *   design.allowedOverlaps[]            { a, b, why }                 declared, intended part overlaps
 *   design.parts[].allowedOverlaps[]    partId strings or { partId, why }
 *   design.powerBudget.regulator3v3     { part, ratingA, source }    the brain board's 3.3 V regulator rating
 *   design.deviationsFromBaseline[]     + { waives: [checkId], acceptedBy }   accepted baseline deviations
 * Rev C (corrections, docs/Check-Report.md section 8): cap 60 (design decision 2026-11-30) and the camera add-on rule;
 *   design.cost.scenarios[].cameraDeliveryGBP   camera add-on delivery (optional, default 0)
 *   design.deviationsFromBaseline[].waives      may name "cost-target" (an accepted miss of the design target)
 *   design.parts[].isPlug                       plug parts are not body (footprint)
 *   camera lines = bom lines holding a cameraAddOn camera board; the brain may itself be the DevKitC-1 (bom line devkitc)
 * Fix round 2026-11-30 (qa ELEC-01, ELEC-03; qa/FIX-LOG-data.md): two new checks, 36 in all.
 *   edge-heading-sweep   every heading 0-89 deg, forward and reverse: a head sees the edge before a support contact leaves the desk,
 *                        or (reverse only) design.safety.reverseRetrace { appliesTo [manual], maxMm <= 100, budgetFactor <= 1, resetOn [turn..] }
 *   motor-input-loss     a lost motor input reads LOW (pull-downs): no state may hold IN1 = IN2 = HIGH; locked = coast; fast decay
 *   design.deviationsFromBaseline[].waives may name "edge-brake" (a coast stop instead of the baseline brake; read by baseline-numbers)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = process.argv.slice(2);
const argOf = (k) => (ARGS.includes(k) ? ARGS[ARGS.indexOf(k) + 1] : null);
const JSON_OUT = argOf('--json');
const SHOW_ALL = ARGS.includes('--all');
const DATA_DIR = argOf('--data') ? path.resolve(argOf('--data')) : path.join(ROOT, 'data'); // --data <dir>: check a copy (used by the checker's own mutation tests)

// ---------------------------------------------------------------- independent limits (design targets + baseline)
const L = {
  forbiddenGpio: [0, 3, 45, 46, 19, 20, 35, 36, 37, 43, 44, 38, 48],
  bankOutputRatingA: 2.0, bankOutputUse: 0.8,
  edgeLeadMinMm: 30, edgeHeightMm: [4, 8],
  comMarginMinMm: 10, brakeMps2: 1.5, g: 9.81,
  footprintMaxMm: { length: 150, width: 110 },     // baseline "about 130-150 x 110 mm" (length along Z, width along X)
  massMaxG: 450,                                     // baseline "< 450 g including the power bank"
  overlapTolMm: 0.3,                                 // thinner overlaps count as touching
  minLigamentMm: 1.5,                                // plate material left between a hole/slot and an edge (3 mm foam PVC, hand cut)
  holeProbeMm: 1.0,                                  // a jumper or leg rises at least this far above a breadboard hole
  routeSlackMm: 10, routeTolMm: 1,                   // contract: runMm = square-cornered route + 10 mm
  jumperEndAllowanceMm: 20,
  costCapGBP: 60, costTargetGBP: 46,                 // cap: design decision of 2026-11-30 (was 50; docs/Check-Report.md section 8)
  safety: { loopHzMin: 200, cmdTimeoutMsMax: 300, rampMsMin: 200, watchdogMsMax: 300, pwmHz: 20000, manualMpsMax: 0.2, exploreMpsMax: 0.15,
            tofHeightMinMm: 40, tofTiltDeg: [5, 11], bulkCapUf: [470, 1000], txDbmMax: 11 },
  consumableLines: ['jumpers', 'heatshrink', 'foam-tape', 'cable-ties'],  // contract section 4: partIds may be empty
};
// ESP32-S3-DevKitC-1 v1.0/v1.1 headers (Espressif user guide), pin 1 at the antenna end. posFromUsb = 23 - pin.
const DEVKITC1 = {
  J1: ['3V3', '3V3', 'RST', '4', '5', '6', '7', '15', '16', '17', '18', '8', '3', '46', '9', '10', '11', '12', '13', '14', '5V', 'GND'],
  J3: ['GND', '43', '44', '1', '2', '42', '41', '40', '39', '38', '37', '36', '35', '0', '45', '48', '47', '21', '20', '19', 'GND', 'GND'],
};
// AI-Thinker ESP32-CAM (baseline D): camera, PSRAM and flash-LED pins never usable by the rover.
const ESP32CAM_RESERVED = [0, 5, 16, 18, 19, 21, 22, 23, 25, 26, 27, 32, 34, 35, 36, 39, 4, 12];

// ---------------------------------------------------------------- load
function loadJson(name, optional = false) {
  const p = path.join(DATA_DIR, name);
  if (!fs.existsSync(p)) { if (optional) return null; throw new Error(`missing data/${name}`); }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
let design, wiring, steps, bom, partsJ, toolsJ;
try {
  design = loadJson('design.json'); wiring = loadJson('wiring.json'); steps = loadJson('steps.json'); bom = loadJson('bom-spec.json');
  partsJ = loadJson('parts.json', true); toolsJ = loadJson('tools.json', true);
} catch (e) { console.error('check-design: cannot read the data: ' + e.message); process.exit(2); }

// ---------------------------------------------------------------- results
const results = [];
function check(group, id, fn) {
  let out;
  try { out = fn(); } catch (e) { out = { ok: false, msg: 'check could not run: ' + e.message }; }
  results.push({ group, id, ok: !!out.ok, msg: out.msg, details: out.details || [] });
}
const f1 = (x) => (typeof x === 'number' && Number.isFinite(x)) ? (Math.round(x * 10) / 10).toString() : String(x);
const f2 = (x) => (typeof x === 'number' && Number.isFinite(x)) ? (Math.round(x * 100) / 100).toFixed(2) : String(x);

// ---------------------------------------------------------------- indexes
const PARTS = new Map((design.parts || []).map((p) => [p.partId, p]));
const ONROVER = (design.parts || []).filter((p) => p.onRover);
const CONN = wiring.connections || [];
const STAGES = steps.stages || [];
const splitRef = (ref) => { const m = /^([a-z0-9-]+)\.([A-Za-z0-9_+]+)$/.exec(ref || ''); return m ? { partId: m[1], pin: m[2] } : null; };
const pinOf = (ref) => { const s = splitRef(ref); if (!s) return null; const part = PARTS.get(s.partId); if (!part) return null; const pin = (part.pins || []).find((q) => q.name === s.pin); return pin ? { part, pin } : null; };
const endsOf = (w) => [w.from, w.to, ...(w.positions ? Object.values(w.positions) : [])].filter(Boolean);

// ---------------------------------------------------------------- geometry
const DEG = Math.PI / 180;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mm = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const mv = (M, v) => M.map((row) => dot(row, v));
const mtv = (M, v) => [0, 1, 2].map((j) => M[0][j] * v[0] + M[1][j] * v[1] + M[2][j] * v[2]);
function rotMat(r) { // Three.js Euler 'XYZ': M = Rx * Ry * Rz
  const [a, b, c] = (r || [0, 0, 0]).map((x) => x * DEG);
  const Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
  const Rz = [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]];
  return mm(mm(Rx, Ry), Rz);
}
const MAT = new Map(ONROVER.map((p) => [p.partId, rotMat(p.rotationDeg)]));
const worldOf = (part, local) => add(mv(MAT.get(part.partId), local), part.position);
const worldPin = (ref) => { const r = pinOf(ref); if (!r || !r.part.onRover) return null; return worldOf(r.part, r.pin.local); };
function boxCorners(p) { const h = p.sizeMm.map((s) => s / 2); const out = []; for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push(worldOf(p, [sx * h[0], sy * h[1], sz * h[2]])); return out; }
function aabbOfPoints(pts) { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (const q of pts) for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], q[i]); mx[i] = Math.max(mx[i], q[i]); } return { min: mn, max: mx }; }
const insideBox = (p, pt, shrink = 0) => { const l = mtv(MAT.get(p.partId), sub(pt, p.position)); return l.every((x, i) => Math.abs(x) < p.sizeMm[i] / 2 - shrink); };

// plates (chassis outlines); only chassis-subsystem parts use the outline as their solid
const AX = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
function axisOf(s) { const m = /^\s*([+-])\s*([XYZ])/.exec(String(s)); if (!m) throw new Error('bad plate axis ' + s); return m[1] === '-' ? AX[m[2]].map((x) => -x) : AX[m[2]].slice(); }
function pointInPoly(u, v, poly) { let inside = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside; } return inside; }
function distPtSeg(px, py, ax, ay, bx, by) { const dx = bx - ax, dy = by - ay; const L2 = dx * dx + dy * dy; let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)); }
function distToPolyEdges(u, v, poly) { let d = Infinity; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, distPtSeg(u, v, poly[j][0], poly[j][1], poly[i][0], poly[i][1])); return d; }
function polyArea(poly) { let a = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]; return a / 2; }
const T = (design.chassis && design.chassis.thicknessMm) || 3;
const SOLID = new Map(), FRAMES = new Map();
for (const pl of (design.chassis && design.chassis.plates) || []) {
  const part = PARTS.get(pl.partId);
  let fr = null;
  try { fr = { pl, U: axisOf(pl.frame.u), V: axisOf(pl.frame.v), N: axisOf(pl.frame.normal), O: pl.frame.originMm }; } catch { continue; }
  FRAMES.set(pl.plateId, fr);
  if (part && part.subsystem === 'chassis' && part.onRover) SOLID.set(pl.partId, fr);
}
function plateUVN(s, pt) { const d = sub(pt, s.O); return [dot(d, s.U), dot(d, s.V), dot(d, s.N)]; }
function insidePlate(s, pt, shrink = 0) {
  const [u, v, n] = plateUVN(s, pt);
  if (n <= shrink || n >= T - shrink) return false;
  if (!pointInPoly(u, v, s.pl.outline)) return false;
  if (shrink > 0 && distToPolyEdges(u, v, s.pl.outline) < shrink) return false;
  for (const c of s.pl.cutouts || []) if (Math.abs(u - c.centre[0]) < c.sizeMm[0] / 2 + shrink && Math.abs(v - c.centre[1]) < c.sizeMm[1] / 2 + shrink) return false;
  for (const h of s.pl.holes || []) if (Math.hypot(u - h.centre[0], v - h.centre[1]) < h.diaMm / 2 + shrink) return false;
  return true;
}
function plateAabb(s) { const pts = []; for (const [u, v] of s.pl.outline) for (const n of [0, T]) pts.push(add(add(add(s.O, s.U.map((x) => x * u)), s.V.map((x) => x * v)), s.N.map((x) => x * n))); return aabbOfPoints(pts); }
const insidePart = (p, pt, shrink) => (SOLID.has(p.partId) ? insidePlate(SOLID.get(p.partId), pt, shrink) : insideBox(p, pt, shrink));
const aabbOf = (p) => (SOLID.has(p.partId) ? plateAabb(SOLID.get(p.partId)) : aabbOfPoints(boxCorners(p)));

// ---------------------------------------------------------------- tokens (independent resolver, contract 0.1)
const FILES = { design, wiring, steps, bomSpec: bom, parts: partsJ, tools: toolsJ };
function resolveToken(tok) {
  const m = /^([A-Za-z]+)\.(.+)$/.exec(tok.trim()); if (!m) return undefined;
  let cur = FILES[m[1]]; if (cur == null) return undefined;
  const segs = m[2].match(/[^.[\]]+|\[[^\]]*\]/g) || [];
  for (const s of segs) {
    if (cur == null) return undefined;
    if (s.startsWith('[')) { const inner = s.slice(1, -1); if (/^\d+$/.test(inner)) cur = cur[+inner]; else { const k = inner.indexOf('='); const f = inner.slice(0, k), v = inner.slice(k + 1); cur = Array.isArray(cur) ? cur.find((x) => x && String(x[f]) === v) : undefined; } }
    else cur = cur[s];
  }
  return cur;
}
const TOKEN_RE = /\{\{([^}]+)\}\}/g;

// ---------------------------------------------------------------- deviations / allowances
function acceptedDeviation(checkId) {
  return (design.deviationsFromBaseline || []).find((d) => Array.isArray(d.waives) && d.waives.includes(checkId) && typeof d.acceptedBy === 'string' && d.acceptedBy.trim());
}
function declaredDeviation(re) { return (design.deviationsFromBaseline || []).find((d) => re.test(`${d.id} ${d.item}`)); }
const ALLOWED = [];
for (const o of design.allowedOverlaps || []) if (o && o.a && o.b) ALLOWED.push({ a: o.a, b: o.b, why: o.why || '' });
for (const p of design.parts || []) for (const q of p.allowedOverlaps || []) ALLOWED.push({ a: p.partId, b: typeof q === 'string' ? q : q.partId, why: (q && q.why) || p.partId + ' declares it' });
const overlapAllowed = (a, b) => ALLOWED.find((o) => (o.a === a && o.b === b) || (o.a === b && o.b === a));

// =====================================================================================================
// 1. PINS
// =====================================================================================================
const PINMAP = design.pinMap || [];
const boardParts = (design.parts || []).filter((p) => (p.pins || []).some((q) => 'gpio' in q));
const gpioWireEnds = []; // { board, gpio, pin, wire }
for (const w of CONN) for (const e of endsOf(w)) { const r = pinOf(e); if (r && boardParts.includes(r.part)) gpioWireEnds.push({ board: r.part.partId, gpio: r.pin.gpio, pin: r.pin.name, wire: w.id }); }

check('pins', 'forbidden-gpio', () => {
  const bad = [];
  for (const m of PINMAP) if (L.forbiddenGpio.includes(m.gpio)) bad.push(`pinMap ${m.signal} uses GPIO${m.gpio}`);
  for (const e of gpioWireEnds) if (L.forbiddenGpio.includes(e.gpio)) bad.push(`${e.wire} lands on ${e.board}.${e.pin} (GPIO${e.gpio})`);
  const listed = new Set(design.forbiddenGpio || []); const missing = L.forbiddenGpio.filter((g) => !listed.has(g));
  if (missing.length) bad.push(`design.forbiddenGpio lacks ${missing.join(', ')}`);
  const nonGpio = gpioWireEnds.filter((e) => e.gpio == null && !/^(3V3|5V|GND)/.test(e.pin)); for (const e of nonGpio) bad.push(`${e.wire} lands on non-GPIO, non-power pin ${e.board}.${e.pin}`);
  return { ok: !bad.length, msg: `${PINMAP.length} pinMap GPIOs [${PINMAP.map((m) => m.gpio).join(', ')}] and ${gpioWireEnds.length} board wire ends checked against ${L.forbiddenGpio.join(',')}: ${bad.length} on a forbidden pin`, details: bad };
});

check('pins', 'camera-board-pins', () => {
  const bad = [], notes = [];
  const cam = new Set(design.cameraPinsS3Cam || []);
  const i2cG = [design.i2c && design.i2c.sdaGpio, design.i2c && design.i2c.sclGpio];
  for (const m of PINMAP) if (cam.has(m.gpio)) {
    if (i2cG.includes(m.gpio) && design.i2c && design.i2c.sharedWithCamera === true) notes.push(`GPIO${m.gpio} ${m.signal} shared with the camera SCCB (declared)`);
    else bad.push(`${m.signal} on camera pin GPIO${m.gpio}`);
  }
  // the camera's own SCCB address must not collide with the bus devices
  const devs = (design.i2c && design.i2c.devices) || [];
  const camDev = devs.find((d) => d.partId === 'camera');
  if (design.i2c && design.i2c.sharedWithCamera && !camDev) bad.push('shared camera bus but no camera device in i2c.devices');
  // camera model must be OV2640 (OV3660/OV5640 answer at 0x3C = the OLED)
  // Correction (Rev C; logged in docs/Check-Report.md section 8): the rule applies to every bom line that buys a camera
  // board. In Rev A/B that was the brain line (S3-CAM board); in Rev C the brain is the owned DevKitC-1 and the camera is an add-on line.
  const camBoards = new Set((design.parts || []).filter((p) => p.cameraAddOn && /cam/i.test(p.key || '')).map((p) => p.partId));
  const camLines = (bom.lines || []).filter((l) => (l.partIds || []).some((pid) => camBoards.has(pid)));
  for (const cl of camLines) {
    if (!(cl.mustMatch || []).some((s) => /OV2640/.test(s) && /NOT/i.test(s))) bad.push(`bom ${cl.lineId} line does not force the OV2640 option`);
    if ((cl.preferredRecordIds || []).includes('ali-013')) bad.push('ali-013 (OV3660) chosen');
  }
  // AI-Thinker ESP32-CAM (architecture D) parts, if any: only power may be wired
  const aiCams = (design.parts || []).filter((p) => /esp32-?cam(?!.*s3)/i.test(`${p.key || ''} ${p.name || ''}`) && !/s3/i.test(`${p.key || ''} ${p.name || ''}`));
  for (const p of aiCams) for (const w of CONN) for (const e of endsOf(w)) { const r = pinOf(e); if (r && r.part === p) { const g = r.pin.gpio; if (g != null && ESP32CAM_RESERVED.includes(g)) bad.push(`${w.id} uses ESP32-CAM reserved GPIO${g}`); } }
  // board peripherals sharing rover pins (S3-CAM notes)
  for (const m of PINMAP) if (/microSD|SD line|\b(status|board|onboard) LED\b/i.test(m.why || '')) notes.push(`GPIO${m.gpio} ${m.signal}: ${/SD/i.test(m.why) ? 'shares a microSD line' : 'shares a board LED'} (noted in pinMap.why)`);
  // no stray wire on a brain GPIO that the pin map does not own
  const mapped = new Set(PINMAP.map((m) => m.gpio));
  for (const e of gpioWireEnds) if (e.board === 'brain' && typeof e.gpio === 'number' && !mapped.has(e.gpio)) bad.push(`${e.wire} lands on brain GPIO${e.gpio}, which is not in pinMap`);
  return { ok: !bad.length, msg: `${cam.size} S3-CAM camera pins [${[...cam].join(',')}]; rover pins on them: ${notes.filter((n) => /SCCB/.test(n)).length} declared SCCB share(s), ${bad.length} conflicts; AI-Thinker ESP32-CAM parts: ${aiCams.length}`, details: [...bad, ...notes.map((n) => 'note: ' + n)] };
});

check('pins', 'gpio-unique', () => {
  const bad = []; const seen = new Map();
  for (const m of PINMAP) { if (seen.has(m.gpio)) bad.push(`GPIO${m.gpio} in ${seen.get(m.gpio)} and ${m.signal}`); seen.set(m.gpio, m.signal); }
  const fn = new Map(); for (const m of PINMAP) { if (fn.has(m.firmwareName)) bad.push(`firmwareName ${m.firmwareName} twice`); fn.set(m.firmwareName, 1); }
  const perPin = new Map(); for (const e of gpioWireEnds) { const k = `${e.board}.${e.pin}`; perPin.set(k, [...(perPin.get(k) || []), e.wire]); }
  for (const [k, ws] of perPin) if (ws.length > 1) bad.push(`${k} carries ${ws.length} wires (${ws.join(', ')})`);
  for (const b of boardParts) { const g = new Map(); for (const q of b.pins) if (typeof q.gpio === 'number') { if (g.has(q.gpio)) bad.push(`${b.partId}: GPIO${q.gpio} listed on two pins`); g.set(q.gpio, q.name); } }
  return { ok: !bad.length, msg: `${seen.size} distinct GPIOs for ${PINMAP.length} signals; ${perPin.size} board pins wired, ${[...perPin.values()].filter((x) => x.length > 1).length} with more than one wire`, details: bad };
});

check('pins', 'i2c-addresses', () => {
  const devs = (design.i2c && design.i2c.devices) || []; const bad = []; const seen = new Map();
  for (const d of devs) { const a = parseInt(d.addr, 16); if (!(a >= 0x08 && a <= 0x77)) bad.push(`${d.name}: address ${d.addr} not a valid 7-bit address`); if (seen.has(a)) bad.push(`${d.addr} used by ${seen.get(a)} and ${d.name}`); seen.set(a, d.name); if (d.partId && !PARTS.has(d.partId)) bad.push(`${d.name}: part ${d.partId} missing`); }
  return { ok: !bad.length && devs.length > 0, msg: `${devs.length} bus devices ${devs.map((d) => `${d.partId}=${d.addr}`).join(', ')}; ${bad.length} clashes`, details: bad };
});

check('pins', 'analog-on-adc1', () => {
  const bad = [], info = [];
  for (const m of PINMAP) {
    const analog = m.dir === 'adc' || (m.adc != null);
    if (!analog) { if (/CLIFF/.test(m.signal)) info.push(`${m.signal} GPIO${m.gpio} is digital (${m.dir}); see deviation dev-edge`); continue; }
    const want = m.gpio >= 1 && m.gpio <= 10 ? `ADC1_CH${m.gpio - 1}` : null;
    if (!want) bad.push(`${m.signal}: GPIO${m.gpio} is not an ADC1 pin (ADC1 = GPIO1-10; ADC2 is unusable with Wi-Fi on)`);
    else if (m.adc !== want) bad.push(`${m.signal}: GPIO${m.gpio} is ${want}, data says ${m.adc}`);
  }
  const n = PINMAP.filter((m) => m.dir === 'adc' || m.adc != null).length;
  return { ok: !bad.length, msg: `${n} analog input(s) [${PINMAP.filter((m) => m.dir === 'adc' || m.adc != null).map((m) => `${m.signal}=GPIO${m.gpio}`).join(', ')}] all on ADC1: ${!bad.length}`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

check('pins', 'devkitc-reference-pinout', () => {
  // Correction (Rev C; docs/Check-Report.md section 8): when the brain itself is the not-included DevKitC-1 (bom line devkitc)
  // there is no separate twin part, so the Espressif table is applied to the brain's own pins.
  const bad = []; const br = PARTS.get('brain'); const dk = PARTS.get('devkitc') || (br && br.bomLineId === 'devkitc' ? br : null);
  if (!dk) return { ok: false, msg: 'no devkitc part' };
  const same = dk === br;
  for (const q of dk.pins || []) {
    const hdr = DEVKITC1[q.header]; if (!hdr) { bad.push(`devkitc.${q.name}: header ${q.header} unknown`); continue; }
    const want = hdr[23 - q.pos - 1];
    const have = typeof q.gpio === 'number' ? String(q.gpio) : q.name.replace(/_.*$/, '');
    if (want !== have) bad.push(`devkitc.${q.name} at ${q.header}/${q.pos} from USB: Espressif layout has ${want}`);
    const zWant = (q.pos - 11.5) * 2.54; if (Math.abs(q.local[2] - zWant) > 0.05) bad.push(`devkitc.${q.name}: local z ${q.local[2]} != pitch position ${f2(zWant)}`);
    if ((q.header === 'J1') !== (q.local[0] < 0)) bad.push(`devkitc.${q.name}: ${q.header} on the wrong side (x ${q.local[0]})`);
  }
  let twin = 0;
  if (br) for (const q of br.pins || []) { const d = (dk.pins || []).find((x) => x.name === q.name); if (!d || d.header !== q.header || d.pos !== q.pos || d.gpio !== q.gpio) bad.push(`brain.${q.name} differs from devkitc (${q.header}/${q.pos})`); else twin++; }
  for (const m of PINMAP) { const bp = m.boardPos || {}; const q = (dk.pins || []).find((x) => x.gpio === m.gpio); if (!q || !bp.devkitc || bp.devkitc.header !== q.header || bp.devkitc.posFromUsb !== q.pos) bad.push(`pinMap ${m.signal}: boardPos.devkitc does not match the devkitc pin`); const b = br && (br.pins || []).find((x) => x.gpio === m.gpio); if (!b || `brain.${b.name}` !== m.brainPin) bad.push(`pinMap ${m.signal}: brainPin ${m.brainPin} is not the brain's GPIO${m.gpio}`); }
  return { ok: !bad.length, msg: same ? `${(dk.pins || []).length} brain pins (the brain is your DevKitC-1 itself) match the Espressif DevKitC-1 header table` : `${(dk.pins || []).length} devkitc pins match the Espressif DevKitC-1 header table; brain = devkitc on ${twin} pins (brain layout itself is an ASSUMPTION until the seller pinout is checked)`, details: bad };
});

// =====================================================================================================
// 2. NETS (connectivity)
// =====================================================================================================
const UF = new Map();
const find = (x) => { if (!UF.has(x)) UF.set(x, x); let r = x; while (UF.get(r) !== r) r = UF.get(r); let y = x; while (UF.get(y) !== r) { const n = UF.get(y); UF.set(y, r); y = n; } return r; };
const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) UF.set(ra, rb); };
const ALIAS = wiring.netAliases || {};
const canon = (n) => { let x = n, i = 0; while (x && ALIAS[x] && i++ < 8) x = ALIAS[x]; return x; };
const starJoinNet = new Map(); // net of a wire joined at a star -> the star's net
for (const sp of wiring.starPoints || []) for (const wid of sp.joins || []) { const w = CONN.find((c) => c.id === wid); if (w && w.net !== sp.net) starJoinNet.set(canon(w.net), canon(sp.net)); }
const netCanon = (n) => { const c = canon(n); return starJoinNet.get(c) || c; };
const BB = wiring.breadboard || {}; const bbId = BB.partId || 'bb';
const holeNet = new Map();
for (const nd of BB.nodes || []) { for (const h of nd.holes) holeNet.set(h, nd.net); for (let i = 1; i < nd.holes.length; i++) unite(`${bbId}.${nd.holes[0]}`, `${bbId}.${nd.holes[i]}`); }
for (const [rail, r] of Object.entries(BB.rails || {})) for (let k = 2; k <= 25; k++) unite(`${bbId}.${rail}1`, `${bbId}.${rail}${k}`);
const railNet = (h) => { const m = /^(Lp|Ln|Rp|Rn)(\d+)$/.exec(h); return m && BB.rails && BB.rails[m[1]] ? BB.rails[m[1]].net : null; };
const bbNetOf = (h) => railNet(h) || holeNet.get(h) || null;
for (const w of CONN) { if (w.kind === 'switch-wire' || w.kind === 'trace') continue; unite(w.from, w.to); }
for (const sp of wiring.starPoints || []) { const p = PARTS.get(sp.partId); if (p) for (let i = 1; i < p.pins.length; i++) unite(`${p.partId}.${p.pins[0].name}`, `${p.partId}.${p.pins[i].name}`); }
const btn = PARTS.get('btn'); if (btn && btn.pins && btn.pins.length === 4) { unite('btn.L1', 'btn.L2'); unite('btn.L3', 'btn.L4'); } // 6x6 tact switch: legs across the gap are tied
const netsOfComp = new Map();
const addNet = (ref, net) => { if (!net) return; const r = find(ref); if (!netsOfComp.has(r)) netsOfComp.set(r, new Map()); const m = netsOfComp.get(r); const c = netCanon(net); m.set(c, [...(m.get(c) || []), ref]); };
for (const w of CONN) { if (w.kind === 'switch-wire' || w.kind === 'trace') continue; addNet(w.from, w.net); addNet(w.to, w.net); }
for (const [h, n] of holeNet) addNet(`${bbId}.${h}`, n);

check('nets', 'no-shorts', () => {
  const bad = [];
  for (const [, m] of netsOfComp) if (m.size > 1) bad.push(`nets ${[...m.keys()].join(' + ')} are joined (e.g. ${[...m.values()].map((v) => v[0]).join(', ')})`);
  return { ok: !bad.length, msg: `${netsOfComp.size} connected groups built from ${CONN.length} connections, breadboard strips/rails, star splices and button legs; ${bad.length} with two different nets`, details: bad };
});

check('nets', 'no-opens', () => {
  const comps = new Map();
  for (const [r, m] of netsOfComp) for (const n of m.keys()) comps.set(n, [...(comps.get(n) || []), r]);
  const bad = [];
  for (const [n, rs] of comps) if (rs.length > 1) bad.push(`net ${n} is split into ${rs.length} islands: ${rs.map((r) => [...netsOfComp.get(r).get(n)].slice(0, 2).join('/')).join(' | ')}`);
  // signal continuity per pinMap row: brain pin <-> far end
  for (const m of PINMAP) { if (!pinOf(m.brainPin) || !pinOf(m.to)) { bad.push(`pinMap ${m.signal}: ${m.brainPin} or ${m.to} not a declared pin`); continue; } if (find(m.brainPin) !== find(m.to)) bad.push(`pinMap ${m.signal}: ${m.brainPin} is not connected to ${m.to}`); }
  const pairs = [['brain.5V', 'star-pos.p1'], ['driver.VCC', 'star-pos.p1'], ['brain.GND_J1', 'star-neg.p1'], ['driver.GND', 'star-neg.p1'], ['lead.GND', 'star-neg.p1'], ['switch.ON', 'star-pos.p1'], ['lead.VBUS', 'switch.COM']];
  for (const [a, b] of pairs) if (pinOf(a) && pinOf(b) && find(a) !== find(b)) bad.push(`${a} not connected to ${b}`);
  return { ok: !bad.length, msg: `${comps.size} nets, each one connected group: ${!bad.filter((b) => /islands/.test(b)).length}; ${PINMAP.length} pinMap signals continuous end to end: ${!bad.filter((b) => /pinMap/.test(b)).length}; 7 power paths checked`, details: bad };
});

check('nets', 'endpoints-declared', () => {
  const bad = [];
  for (const w of CONN) for (const e of endsOf(w)) if (!pinOf(e)) bad.push(`${w.id}: ${e} is not a declared pin`);
  for (const sp of wiring.starPoints || []) for (const j of sp.joins || []) if (!CONN.find((c) => c.id === j)) bad.push(`star ${sp.id}: wire ${j} missing`);
  const n = CONN.reduce((s, w) => s + endsOf(w).length, 0);
  return { ok: !bad.length, msg: `${n} wire ends on ${CONN.length} connections: ${bad.length} not in design.parts[].pins`, details: bad };
});

check('nets', 'switch-wires', () => {
  const bad = []; const sw = CONN.filter((w) => w.kind === 'switch-wire');
  for (const w of sw) {
    const pos = w.positions || {};
    if (!Object.values(pos).includes(w.to)) bad.push(`${w.id}: fitted end ${w.to} is not one of its positions (${Object.entries(pos).map(([k, v]) => `${k} ${v}`).join(', ')})`);
    const fromNet = bbNetOf((w.from || '').replace(/^.*?\./, '')); if (fromNet && netCanon(fromNet) !== netCanon(w.net)) bad.push(`${w.id}: from ${w.from} is net ${fromNet}, wire is ${w.net}`);
    if (pos.safe) { const n = bbNetOf(pos.safe.replace(/^.*?\./, '')); if (netCanon(n) !== 'GND') bad.push(`${w.id}: SAFE position ${pos.safe} is net ${n}, not GND`); }
    if (pos.armed) { const n = bbNetOf(pos.armed.replace(/^.*?\./, '')); if (!/3V3/.test(netCanon(n) || '')) bad.push(`${w.id}: ARMED position ${pos.armed} is net ${n}, not 3V3`); }
  }
  return { ok: !bad.length, msg: `${sw.length} switch wire(s): fitted end matches a position and SAFE=GND / ARMED=3V3`, details: bad };
});

check('nets', 'star-and-motor-current', () => {
  const bad = [];
  for (const w of CONN) if (/^(VM|MOTOR_)/.test(w.net) && endsOf(w).some((e) => e.startsWith(bbId + '.'))) bad.push(`${w.id} (${w.net}) touches the breadboard`);
  const dg = CONN.filter((w) => [w.from, w.to].includes('driver.GND') && w.kind !== 'leg');
  if (dg.length !== 1) bad.push(`driver.GND has ${dg.length} wires (need exactly 1, to the star)`);
  else if (!/^star-neg\./.test(dg[0].from === 'driver.GND' ? dg[0].to : dg[0].from)) bad.push(`driver.GND wire ${dg[0].id} does not go to the GND star`);
  const dv = CONN.filter((w) => [w.from, w.to].includes('driver.VCC') && w.kind !== 'leg');
  if (dv.length !== 1 || !/^star-pos\./.test(dv[0].from === 'driver.VCC' ? dv[0].to : dv[0].from)) bad.push('driver.VCC must have one wire, to the + star');
  const capOk = (cap, a, b) => { const legs = CONN.filter((w) => w.from.startsWith(cap + '.') || w.to.startsWith(cap + '.')); return legs.length === 2 && legs.some((w) => find(w.from) === find(a)) && legs.some((w) => find(w.from) === find(b)); };
  if (!capOk('cap-drv', 'driver.VCC', 'driver.GND')) bad.push('cap-drv is not across driver VCC/GND');
  if (!capOk('cap-5v', 'brain.5V', 'brain.GND_J1')) bad.push('cap-5v is not across the brain 5 V branch');
  for (const s of ['l', 'r']) if (!capOk(`c-mot-${s}`, `motor-${s}.T1`, `motor-${s}.T2`)) bad.push(`c-mot-${s} is not across motor-${s}`);
  return { ok: !bad.length, msg: `motor nets never on the breadboard; driver GND/VCC only to the stars; bulk caps at the driver and the 5 V branch; 100 nF across both motors: ${!bad.length}`, details: bad };
});

check('nets', 'edge-fail-safe-topology', () => {
  const bad = [], info = [];
  const twoLeg = (pid) => CONN.filter((w) => w.kind === 'leg' && (w.from.startsWith(pid + '.') || w.to.startsWith(pid + '.')));
  for (const m of PINMAP.filter((x) => /CLIFF/.test(x.signal))) {
    const comp = find(m.brainPin);
    const parts = (design.parts || []).filter((p) => { const legs = twoLeg(p.partId); return legs.length === 2 && legs.some((w) => find(w.from) === comp); });
    const pu = parts.filter((p) => /^r-/.test(p.partId)).map((p) => { const other = twoLeg(p.partId).find((w) => find(w.from) !== comp); return { p, net: other ? netCanon(other.net) : null }; }).filter((x) => /3V3/.test(x.net || ''));
    const cf = parts.filter((p) => /^c-/.test(p.partId)).map((p) => { const other = twoLeg(p.partId).find((w) => find(w.from) !== comp); return other ? netCanon(other.net) : null; }).filter((n) => n === 'GND');
    if (!pu.length) bad.push(`${m.signal}: no pull-up to 3V3 on the D0 line`); else info.push(`${m.signal}: pull-up ${pu[0].p.partId} to ${pu[0].net}; ${cf.length} cap(s) to GND`);
    if (!cf.length) bad.push(`${m.signal}: no capacitor to GND`);
  }
  const e = (design.safety && design.safety.edge) || {};
  if (e.levelCliff !== 'HIGH') bad.push('safety.edge.levelCliff must be HIGH (broken wire = cliff)');
  if (e.internalPullup !== true) bad.push('safety.edge.internalPullup must be true');
  return { ok: !bad.length, msg: `${PINMAP.filter((x) => /CLIFF/.test(x.signal)).length} edge lines: pull-up to 3V3 + 100 nF to GND each, cliff = HIGH, internal pull-up on`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// =====================================================================================================
// 3. STAGES
// =====================================================================================================
const partStage = new Map(), partStageCount = new Map(), wireStage = new Map(), wireStageCount = new Map();
for (const s of STAGES) { for (const p of s.partsAdded || []) { partStage.set(p, s.n); partStageCount.set(p, (partStageCount.get(p) || 0) + 1); } for (const w of s.wiresAdded || []) { wireStage.set(w, s.n); wireStageCount.set(w, (wireStageCount.get(w) || 0) + 1); } }

check('stages', 'parts-staged', () => {
  const bad = [];
  for (const p of ONROVER) { const c = partStageCount.get(p.partId) || 0; if (c !== 1) bad.push(`${p.partId} is added in ${c} stages`); else if (p.explode && p.explode.order !== partStage.get(p.partId)) bad.push(`${p.partId}: explode.order ${p.explode.order} but added in stage ${partStage.get(p.partId)}`); }
  for (const p of (design.parts || []).filter((x) => !x.onRover)) if (partStageCount.get(p.partId)) bad.push(`${p.partId} is off-rover but added in a stage`);
  for (const [pid] of partStageCount) if (!PARTS.has(pid)) bad.push(`stage lists unknown part ${pid}`);
  return { ok: !bad.length, msg: `${ONROVER.length} on-rover parts, each added in exactly one stage: ${ONROVER.filter((p) => partStageCount.get(p.partId) === 1).length}/${ONROVER.length}`, details: bad };
});

check('stages', 'wires-staged', () => {
  const bad = [];
  for (const w of CONN) { const c = wireStageCount.get(w.id) || 0; if (c !== 1) bad.push(`${w.id} appears in ${c} stages`); else if (wireStage.get(w.id) !== w.stage) bad.push(`${w.id}: stage field ${w.stage} but listed in stage ${wireStage.get(w.id)}`); }
  for (const [wid] of wireStageCount) if (!CONN.find((w) => w.id === wid)) bad.push(`stage lists unknown wire ${wid}`);
  return { ok: !bad.length, msg: `${CONN.length} connections, each in exactly one stage: ${CONN.filter((w) => wireStageCount.get(w.id) === 1).length}/${CONN.length}`, details: bad };
});

check('stages', 'wire-after-its-parts', () => {
  const bad = [];
  for (const w of CONN) {
    const ws = wireStage.get(w.id); if (ws == null) continue;
    for (const e of [w.from, w.to]) { const s = splitRef(e); if (!s) continue; const ps = partStage.get(s.partId); if (ps == null) bad.push(`${w.id} (stage ${ws}): ${s.partId} is never added`); else if (ws < ps) bad.push(`${w.id} fitted in stage ${ws} but ${s.partId} arrives in stage ${ps}`); }
  }
  return { ok: !bad.length, msg: `${CONN.length} connections checked against the stage their two parts arrive: ${bad.length} too early`, details: bad };
});

check('stages', 'stop-numeric-pass', () => {
  const bad = [], info = []; let n = 0;
  const NUM = /(^|[^A-Za-z0-9_.-])(0x[0-9A-Fa-f]+|\d+(\.\d+)?)(?![A-Za-z0-9_])/;
  for (const s of STAGES) for (const st of s.stop || []) {
    n++;
    const toks = [...String(st.pass || '').matchAll(TOKEN_RE)].map((m) => m[1].trim());
    const vals = toks.map((t) => ({ t, v: resolveToken(t) }));
    for (const x of vals) if (x.v === undefined || x.v === null) bad.push(`stage ${s.n} ${st.id}: token {{${x.t}}} does not resolve`);
    const numericTok = vals.some((x) => typeof x.v === 'number');
    const bare = String(st.pass || '').replace(TOKEN_RE, ' ');
    const numericText = NUM.test(bare);
    if (!numericTok && !numericText) bad.push(`stage ${s.n} ${st.id} "${st.check}": pass "${st.pass}" has no number`);
    if (st.limitRef != null) {
      const c = design.checks && design.checks[st.limitRef];
      if (!c) bad.push(`stage ${s.n} ${st.id}: limitRef ${st.limitRef} not in design.checks`);
      else { const own = toks.filter((t) => new RegExp(`^design\\.checks\\.${st.limitRef.replace(/-/g, '\\-')}\\.(min|max)$`).test(t)); if (!own.length) bad.push(`stage ${s.n} ${st.id}: pass text does not show its own limit design.checks.${st.limitRef}`); for (const t of own) if (typeof resolveToken(t) !== 'number') bad.push(`stage ${s.n} ${st.id}: ${t} is not a number`); }
    } else if (numericText && !numericTok) info.push(`stage ${s.n} ${st.id}: yes/no check with a typed count/value ("${st.pass}")`);
  }
  return { ok: !bad.length, msg: `${n} STOP boxes; ${n - bad.filter((b) => /has no number/.test(b)).length} with a numeric pass value; ${bad.filter((b) => /has no number/.test(b)).length} without`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// =====================================================================================================
// 4. POWER
// =====================================================================================================
const PB = design.powerBudget || {};
check('power', 'bank-output-peak', () => {
  const bad = [], info = []; const lim = L.bankOutputRatingA * L.bankOutputUse;
  for (const o of PB.bankOutputs || []) {
    const loads = (PB.loads || []).filter((x) => x.output === o.output);
    const sumPk = loads.reduce((s, x) => s + (x.peakA || 0), 0), sumAv = loads.reduce((s, x) => s + (x.avgA || 0), 0);
    if (loads.length && Math.abs(sumPk - o.peakA) > 0.02) bad.push(`output ${o.output}: stated peak ${o.peakA} A but loads sum to ${f2(sumPk)} A`);
    if (loads.length && Math.abs(sumAv - o.avgA) > 0.02) bad.push(`output ${o.output}: stated average ${o.avgA} A but loads sum to ${f2(sumAv)} A`);
    const pk = Math.max(o.peakA || 0, sumPk);
    if (pk > lim + 1e-9) bad.push(`output ${o.output}: peak ${f2(pk)} A > ${f2(lim)} A (80% of 2 A)`);
    info.push(`output ${o.output}: peak ${f2(pk)} A (${Math.round((pk / L.bankOutputRatingA) * 100)}% of 2 A), average ${f2(Math.max(o.avgA || 0, sumAv))} A`);
    if (o.planC && o.planC.peakA > lim) bad.push(`output ${o.output} Plan C peak ${o.planC.peakA} A > ${f2(lim)} A`);
  }
  for (const fc of PB.faultCases || []) info.push(`fault case "${fc.case}": ${fc.output1A} A${fc.output1A > L.bankOutputRatingA ? ' (over 2 A: relies on the ramp/duty cap in firmware)' : ''}`);
  return { ok: !bad.length && (PB.bankOutputs || []).length > 0, msg: info.slice(0, (PB.bankOutputs || []).length).join('; ') + ` (limit ${f2(lim)} A)`, details: [...bad, ...info.slice((PB.bankOutputs || []).length).map((x) => 'note: ' + x)] };
});

check('power', 'regulator-3v3', () => {
  const loads = PB.loads || [];
  const via = loads.filter((x) => /3V3/.test(x.rail || '') || x.id === 'brain');
  const pk = via.reduce((s, x) => s + (x.peakA || 0), 0), av = via.reduce((s, x) => s + (x.avgA || 0), 0);
  const reg = PB.regulator3v3 || (PARTS.get('brain') || {}).regulator3v3 || null;
  const rating = reg && typeof reg.ratingA === 'number' ? reg.ratingA : null;
  const vin = 5.0, vout = 3.3;
  const txt = `3.3 V regulator load (brain module + ${via.length - 1} 3V3 loads): average ${f2(av)} A, peak ${f2(pk)} A; LDO heat at 5 V in: ${f2((vin - vout) * av)} W average, ${f2((vin - vout) * pk)} W peak`;
  if (rating == null) return { ok: false, msg: txt + '; board rating NOT DECLARED (no powerBudget.regulator3v3.ratingA) - cannot prove the load is within it', details: via.map((x) => `${x.id}: ${x.avgA} A avg / ${x.peakA} A peak (${x.rail})`) };
  return { ok: pk <= rating, msg: txt + `; rating ${rating} A (${reg.part || 'part ?'}, ${reg.source || 'source ?'})` };
});

// =====================================================================================================
// 5. EDGE SENSORS
// =====================================================================================================
check('edges', 'edge-lead-and-height', () => {
  const e = (design.safety && design.safety.edge) || {}; const st = design.stability || {}; const sup = st.support || {};
  const bad = [], info = [];
  const contacts = Object.values(sup).filter((v) => Array.isArray(v));
  if (contacts.length < 3) return { ok: false, msg: 'stability.support needs the wheel and caster contact points' };
  const frontZ = Math.max(...contacts.map((c) => c[2])), rearZ = Math.min(...contacts.map((c) => c[2]));
  const heads = e.headsMm || {};
  const front = Object.entries(heads).filter(([, v]) => v[2] > 0), rear = Object.entries(heads).filter(([, v]) => v[2] < 0);
  if (front.length < 2 || rear.length < 1) bad.push(`need >= 2 front and >= 1 rear edge heads, have ${front.length}/${rear.length}`);
  for (const [k, v] of front) { const lead = v[2] - frontZ; info.push(`${k} lead ${f1(lead)} mm ahead of the wheel contacts`); if (lead < L.edgeLeadMinMm) bad.push(`${k}: lead ${f1(lead)} mm < ${L.edgeLeadMinMm}`); }
  for (const [k, v] of rear) { const lead = rearZ - v[2]; info.push(`${k} lead ${f1(lead)} mm behind the caster contact`); if (lead < L.edgeLeadMinMm) bad.push(`${k}: rear lead ${f1(lead)} mm < ${L.edgeLeadMinMm}`); }
  for (const [k, v] of Object.entries(heads)) if (v[1] < L.edgeHeightMm[0] || v[1] > L.edgeHeightMm[1]) bad.push(`${k}: face ${v[1]} mm above the desk, outside ${L.edgeHeightMm.join('-')} mm`);
  if (!(e.heightMm >= L.edgeHeightMm[0] && e.heightMm <= L.edgeHeightMm[1])) bad.push(`safety.edge.heightMm ${e.heightMm} outside ${L.edgeHeightMm.join('-')}`);
  const tyre = design.geometry && design.geometry.tyreOuterXMm;
  for (const [k, v] of front) { const out = Math.abs(v[0]) - tyre; if (!(out > 0)) bad.push(`${k}: head x ${v[0]} is not outside the tyre (${tyre})`); else info.push(`${k} ${f1(out)} mm outside the tyre`); }
  // heads vs the 3D parts (notes give the head's local x)
  for (const p of ONROVER.filter((x) => x.key === 'ir-tcrt5000')) {
    const m = /IR head at local x = (-?\d+(\.\d+)?)/.exec(p.notes || ''); if (!m) continue;
    const hw = worldOf(p, [+m[1], -p.sizeMm[1] / 2, 0]);
    const key = p.partId.replace(/^cliff-/, ''); const h = heads[key];
    if (h && Math.hypot(...sub(hw, h)) > 1) bad.push(`${p.partId}: 3D head at [${hw.map(f1)}] but headsMm.${key} = [${h}]`);
  }
  // stopping distance inside the lead
  const s = e.stopFrom0p2Mps || {}; const v = (design.safety.speedCapsMps || {}).manual || 0.2;
  const dStop = v * 1000 * (s.reactionMs || 0) / 1000 + (v * v) / (2 * (s.softDecelG || 0.3) * L.g) * 1000 + (s.spotMm || 0);
  const minLead = Math.min(...front.map(([, h]) => h[2] - frontZ));
  if (Math.abs(dStop - (s.totalMm || 0)) > 0.6) bad.push(`stop distance recomputes to ${f1(dStop)} mm, data says ${s.totalMm}`);
  if (dStop >= minLead) bad.push(`stop distance ${f1(dStop)} mm >= front lead ${f1(minLead)} mm`);
  info.push(`stop from ${v} m/s = ${f1(dStop)} mm, ${f1(minLead - dStop)} mm of lead left`);
  return { ok: !bad.length, msg: `front leads >= ${f1(minLead)} mm, rear lead ${rear.length ? f1(rearZ - rear[0][1][2]) : '?'} mm (min ${L.edgeLeadMinMm}); faces ${[...new Set(Object.values(heads).map((h) => h[1]))].join('/')} mm up (window ${L.edgeHeightMm.join('-')}); stop ${f1(dStop)} mm`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// Fix round 2026-11-30 (qa ELEC-03): head-on leads are not enough. Drive straight toward a straight edge at every heading 0-89 deg from
// the edge normal (edge to the right and to the left), forward at the manual cap and reverse at the reverse cap. A head reads CLIFF once
// its spot is spotMm past the edge; Pip then travels the reaction + stopping distance. Every support contact (wheel contact centres,
// caster) must still be on the desk. Where reverse fails, manual reverse must follow a retrace rule (safety.reverseRetrace): it only
// backs Pip along the straight path just driven forward, so every contact returns to ground it stood on moments ago.
check('edges', 'edge-heading-sweep', () => {
  const e = (design.safety && design.safety.edge) || {}; const sup = (design.stability && design.stability.support) || {};
  const S = e.stopFrom0p2Mps || {}; const caps = (design.safety && design.safety.speedCapsMps) || {};
  const heads = Object.entries(e.headsMm || {}).map(([k, h]) => ({ k, x: h[0], z: h[2] }));
  const contacts = Object.entries(sup).filter(([, c]) => Array.isArray(c)).map(([k, c]) => ({ k, x: c[0], z: c[2] }));
  if (heads.length < 3 || contacts.length < 3 || !(S.softDecelG > 0)) return { ok: false, msg: 'needs safety.edge.headsMm, stability.support and stopFrom0p2Mps' };
  const stopTravel = (v) => v * (S.reactionMs || 0) + (v * v) / (2 * S.softDecelG * L.g) * 1000; // mm along the heading after the CLIFF
  const sweep = (dirZ, v) => {
    const rows = [];
    for (let deg = 0; deg <= 89; deg++) for (const side of [1, -1]) {
      const n = [side * Math.sin(deg * DEG), dirZ * Math.cos(deg * DEG)]; // edge normal in Pip's (x, z) frame; travel is along (0, dirZ)
      const p = (q) => q.x * n[0] + q.z * n[1];
      const lead = Math.max(...heads.map(p)), first = heads.find((h) => p(h) === lead).k;
      const worst = contacts.reduce((a, c) => (p(c) > p(a) ? c : a));
      const margin = lead - (S.spotMm || 0) - p(worst) - stopTravel(v) * Math.cos(deg * DEG);
      rows.push({ deg, side, margin, first, worst: worst.k });
    }
    const bad = rows.filter((r) => r.margin < 0);
    const min = rows.reduce((a, r) => (r.margin < a.margin ? r : a));
    return { bad, min, band: bad.length ? [Math.min(...bad.map((r) => r.deg)), Math.max(...bad.map((r) => r.deg))] : null };
  };
  const fwd = sweep(1, caps.manual || 0.2), rev = sweep(-1, caps.reverse || 0.08);
  const bad = [], info = [];
  if (fwd.bad.length) bad.push(`forward at ${caps.manual} m/s: a support contact leaves the desk before any head sees the edge at ${fwd.band[0]}-${fwd.band[1]} deg (worst ${f1(fwd.min.margin)} mm, ${fwd.min.worst})`);
  else info.push(`forward at ${caps.manual} m/s: every heading 0-89 deg stops with >= ${f1(fwd.min.margin)} mm to spare (worst at ${fwd.min.deg} deg, ${fwd.min.worst}, seen first by ${fwd.min.first})`);
  const rr = (design.safety && design.safety.reverseRetrace) || null;
  if (rev.bad.length) {
    info.push(`reverse at ${caps.reverse} m/s: no head sees the edge first at ${rev.band[0]}-${rev.band[1]} deg (worst ${f1(rev.min.margin)} mm, ${rev.min.worst}): needs the retrace rule`);
    const okRule = rr && Array.isArray(rr.appliesTo) && rr.appliesTo.includes('manual') && rr.maxMm > 0 && rr.maxMm <= 100 && rr.budgetFactor > 0 && rr.budgetFactor <= 1 && Array.isArray(rr.resetOn) && rr.resetOn.some((x) => /turn/i.test(x));
    if (!okRule) bad.push(`manual reverse can drop a wheel at ${rev.band[0]}-${rev.band[1]} deg and safety.reverseRetrace is missing or incomplete (appliesTo manual, 0 < maxMm <= 100, 0 < budgetFactor <= 1, reset on any turn)`);
    else info.push(`manual reverse: retrace rule, at most ${rr.maxMm} mm, ${rr.budgetFactor} x the straight forward travel, reset on: ${rr.resetOn.join('; ')}`);
    if (!/retrace|straight path just driven/i.test((design.safety && design.safety.manualReverse) || '')) bad.push('safety.manualReverse does not name the retrace rule');
    const esc = (design.safety && design.safety.escape) || {};
    info.push(`explore/bump/stall escapes reverse up to ${esc.reverseMaxMm} mm right after a front stop with the rear sensor watching (not covered by this sweep; qa-elec simulation: 0 falls in explore runs)`);
  } else info.push(`reverse at ${caps.reverse} m/s: every heading stops with >= ${f1(rev.min.margin)} mm to spare`);
  return { ok: !bad.length, msg: `forward ${fwd.bad.length ? 'FAILS at ' + fwd.band.join('-') + ' deg' : `min margin ${f1(fwd.min.margin)} mm`}; reverse ${rev.bad.length ? `unsafe band ${rev.band.join('-')} deg${bad.length ? '' : ' covered by the retrace rule'}` : `min margin ${f1(rev.min.margin)} mm`}`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// Fix round 2026-11-30 (qa ELEC-01): a loose motor-input jumper leaves that driver input at its default level (the 10k pull-downs on the
// breadboard and the DRV8833's own pull-downs: LOW). No motor state may then turn into drive: no state may hold IN1 = IN2 = HIGH (a lost
// input makes a "brake" full drive), and drive must be fast decay with the idle input LOW (slow decay holds one input HIGH).
check('safety', 'motor-input-loss', () => {
  const s = design.safety || {}; const bad = [], info = [];
  const motorNets = new Set((design.pinMap || []).filter((p) => /^MOTOR_/.test(p.signal)).map((p) => p.bbNode));
  const nodes = ((wiring.breadboard || {}).nodes || []);
  const rails = (wiring.breadboard || {}).rails || {};
  const railNet = (hole) => { const m = /^(Lp|Ln|Rp|Rn)\d+$/.exec(hole); return m && rails[m[1]] ? rails[m[1]].net : null; };
  const nodeNet = (hole) => (nodes.find((n) => (n.holes || []).includes(hole)) || {}).net || null;
  let down = 0, up = 0;
  for (const p of design.parts || []) {
    if (!/^r-/.test(p.partId) || !(p.pins || []).length) continue;
    const nets = p.pins.map((q) => (q.holeOf ? (railNet(q.holeOf.slice(3)) || nodeNet(q.holeOf.slice(3))) : null));
    if (!nets.some((n) => motorNets.has(n))) continue;
    if (nets.includes('GND')) down++; else if (nets.some((n) => /3V3/.test(n || ''))) up++;
  }
  const lost = down >= motorNets.size && !up ? 'LOW' : up >= motorNets.size && !down ? 'HIGH' : 'mixed';
  info.push(`motor inputs ${[...motorNets].join(', ')}: ${down} pull-down(s), ${up} pull-up(s) on the breadboard; the DRV8833 inputs also pull down inside (Datasheet): a lost input reads ${lost === 'HIGH' ? 'HIGH only if the pull-up is at the driver pin' : 'LOW'}`);
  const texts = { lockedState: s.lockedState || '', brakeMode: s.brakeMode || '', decay: s.decay || '' };
  const holdsBothHigh = (t) => /IN1\s*=\s*IN2\s*=\s*HIGH|both inputs HIGH/i.test(t.replace(/never\s+IN1\s*=\s*IN2\s*=\s*HIGH/ig, ''));
  if (lost !== 'HIGH') {
    for (const [k, t] of Object.entries(texts)) if (holdsBothHigh(t)) bad.push(`safety.${k} holds IN1 = IN2 = HIGH: one loose jumper turns it into full drive on that wheel`);
    if (!/coast/i.test(texts.lockedState)) bad.push('safety.lockedState must be coast (both inputs LOW)');
    if (!/fast decay/i.test(texts.decay) || !/IN2\s*=\s*LOW/i.test(texts.decay)) bad.push('safety.decay must be fast decay with the idle input LOW (slow decay holds one input HIGH)');
  }
  const tests = ((s.edge || {}).tests || []).join(' | ');
  if (!/motor-input pull/i.test(tests)) bad.push('safety.edge.tests has no motor-input pull test (8 motor-input jumpers, wheels must stay still)');
  else info.push('motor-input pull test listed in safety.edge.tests');
  return { ok: !bad.length, msg: `lost input reads ${lost === 'HIGH' ? 'HIGH' : 'LOW'}; locked "${texts.lockedState.split(':')[0]}", drive "${texts.decay.split(':')[0]}": ${bad.length ? bad.length + ' unsafe state(s)' : 'no state turns a loose jumper into drive'}`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// =====================================================================================================
// 6. STABILITY
// =====================================================================================================
check('stability', 'com-in-support', () => {
  const st = design.stability || {}; const sup = st.support || {}; const bad = [], info = [];
  const tri = [sup.wheelL, sup.wheelR, sup.caster].map((c) => [c[0], c[2]]);
  // recompute mass and COM from the parts + distributed masses
  let M = 0; const S = [0, 0, 0];
  for (const p of ONROVER) { if (typeof p.massG !== 'number' || !p.position) continue; M += p.massG; for (let i = 0; i < 3; i++) S[i] += p.massG * p.position[i]; }
  for (const d of (design.mass && design.mass.distributed) || []) { M += d.massG; for (let i = 0; i < 3; i++) S[i] += d.massG * d.at[i]; }
  const com = S.map((x) => x / M);
  const stated = design.comMm, statedM = design.mass && design.mass.totalG;
  if (Math.abs(M - statedM) > 1) bad.push(`mass recomputes to ${f1(M)} g, design.mass.totalG ${statedM}`);
  if (Math.hypot(...sub(com, stated)) > 2) bad.push(`COM recomputes to [${com.map(f1)}], design.comMm [${stated}]`);
  const h = st.comHeightMm != null ? st.comHeightMm : stated[1];
  if (Math.abs(h - stated[1]) > 0.5) bad.push(`stability.comHeightMm ${h} != comMm y ${stated[1]}`);
  // signed distance from a point to the triangle edges (positive inside)
  const area = polyArea(tri); const ccw = area > 0 ? tri : [...tri].reverse();
  const margin = (x, z) => Math.min(...ccw.map((a, i) => { const b = ccw[(i + 1) % 3]; const ex = b[0] - a[0], ez = b[1] - a[1]; return (ex * (z - a[1]) - ez * (x - a[0])) / Math.hypot(ex, ez); }));
  const shift = h * L.brakeMps2 / L.g;
  const cases = [['static', 0], [`braking forward at ${L.brakeMps2} m/s2`, +shift], [`braking in reverse at ${L.brakeMps2} m/s2`, -shift]];
  const res = cases.map(([name, dz]) => [name, margin(stated[0], stated[2] + dz)]);
  for (const [name, mg] of res) if (mg < L.comMarginMinMm) bad.push(`${name}: COM ${f1(mg)} mm inside the support triangle (< ${L.comMarginMinMm})`);
  for (const c of st.cases || []) { const mg = margin(stated[0], stated[2] + h * c.decelG); if (Math.abs(mg - c.marginMm) > 0.6) bad.push(`stability case "${c.case}": margin recomputes to ${f1(mg)} mm, data says ${c.marginMm}`); else info.push(`design case "${c.case}" (${c.decelG} g): ${f1(mg)} mm`); }
  return { ok: !bad.length, msg: `stated ${statedM} g, COM [${stated}] (recomputed ${f1(M)} g, [${com.map(f1)}]); margins: ${res.map(([n, m]) => `${n} ${f1(m)} mm`).join(', ')} (min ${L.comMarginMinMm} mm)`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// =====================================================================================================
// 7. GEOMETRY: overlaps, breadboard holes under parts, plate features, footprint
// =====================================================================================================
const OVERLAPS = [];
{
  const tol = L.overlapTolMm; const list = ONROVER.filter((p) => Array.isArray(p.position) && Array.isArray(p.sizeMm));
  const AB = new Map(list.map((p) => [p.partId, aabbOf(p)]));
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j], A = AB.get(a.partId), B = AB.get(b.partId);
    const lo = [0, 1, 2].map((k) => Math.max(A.min[k], B.min[k])), hi = [0, 1, 2].map((k) => Math.min(A.max[k], B.max[k]));
    const ext = [0, 1, 2].map((k) => hi[k] - lo[k]); if (ext.some((e) => e <= tol)) continue;
    const n = ext.map((e) => Math.max(4, Math.min(48, Math.ceil(e / 0.5)))); const hstep = ext.map((e, k) => e / n[k]);
    let cnt = 0; const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let x = 0; x < n[0]; x++) for (let y = 0; y < n[1]; y++) for (let z = 0; z < n[2]; z++) {
      const pt = [lo[0] + (x + 0.5) * hstep[0], lo[1] + (y + 0.5) * hstep[1], lo[2] + (z + 0.5) * hstep[2]];
      if (insidePart(a, pt, tol / 2) && insidePart(b, pt, tol / 2)) { cnt++; for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], pt[k]); mx[k] = Math.max(mx[k], pt[k]); } }
    }
    if (!cnt) continue;
    OVERLAPS.push({ a: a.partId, b: b.partId, vol: cnt * hstep[0] * hstep[1] * hstep[2], size: [0, 1, 2].map((k) => mx[k] - mn[k] + hstep[k]), at: mn.map((v, k) => (v + mx[k]) / 2) });
  }
}
check('geometry', 'part-overlaps', () => {
  const bad = [], ok = [];
  for (const o of OVERLAPS) { const al = overlapAllowed(o.a, o.b); const t = `${o.a} x ${o.b}: ${o.size.map(f1).join(' x ')} mm (~${Math.round(o.vol)} mm3) at [${o.at.map(f1)}]`; if (al && al.why) ok.push(`${t} - allowed: ${al.why}`); else bad.push(t); }
  return { ok: !bad.length, msg: `${ONROVER.length} on-rover parts (plates by outline/cutouts/holes, others by rotated box, ${L.overlapTolMm} mm tolerance): ${OVERLAPS.length} overlapping pairs, ${ok.length} declared allowed, ${bad.length} undeclared (design.allowedOverlaps: ${ALLOWED.length} entries)`, details: [...bad, ...ok.map((x) => 'allowed: ' + x)] };
});

check('geometry', 'breadboard-holes-clear', () => {
  const bb = PARTS.get(bbId); if (!bb) return { ok: false, msg: 'no breadboard part' };
  const bad = []; let n = 0;
  for (const w of CONN) for (const e of endsOf(w)) {
    if (!e.startsWith(bbId + '.')) continue; n++;
    const hw = worldPin(e); if (!hw) continue; const probe = add(hw, [0, L.holeProbeMm, 0]);
    const own = new Set([w.from, w.to].map((x) => splitRef(x).partId));
    for (const p of ONROVER) { if (p.partId === bbId || own.has(p.partId)) continue; if (insidePart(p, probe, 0)) bad.push(`${e.slice(bbId.length + 1)} (${w.id}) is under ${p.partId}`); }
  }
  return { ok: !bad.length, msg: `${n} breadboard hole uses probed ${L.holeProbeMm} mm above the deck: ${bad.length} sit under another part's body`, details: bad };
});

check('geometry', 'plate-features', () => {
  const bad = [], info = []; const lig = L.minLigamentMm;
  const rectDistToSeg = (r, a, b) => { // distance between an axis-aligned rect {cx,cy,w,h} and segment ab (0 if they touch)
    const inR = (p) => Math.abs(p[0] - r.cx) <= r.w / 2 && Math.abs(p[1] - r.cy) <= r.h / 2;
    if (inR(a) || inR(b)) return 0;
    const C = [[r.cx - r.w / 2, r.cy - r.h / 2], [r.cx + r.w / 2, r.cy - r.h / 2], [r.cx + r.w / 2, r.cy + r.h / 2], [r.cx - r.w / 2, r.cy + r.h / 2]];
    const cross = (p, q, s, t) => { const d = (q[0] - p[0]) * (t[1] - s[1]) - (q[1] - p[1]) * (t[0] - s[0]); if (!d) return false; const u = ((s[0] - p[0]) * (t[1] - s[1]) - (s[1] - p[1]) * (t[0] - s[0])) / d; const v = ((s[0] - p[0]) * (q[1] - p[1]) - (s[1] - p[1]) * (q[0] - p[0])) / d; return u >= 0 && u <= 1 && v >= 0 && v <= 1; };
    for (let i = 0; i < 4; i++) if (cross(a, b, C[i], C[(i + 1) % 4])) return 0;
    const dRect = (p) => Math.hypot(Math.max(Math.abs(p[0] - r.cx) - r.w / 2, 0), Math.max(Math.abs(p[1] - r.cy) - r.h / 2, 0));
    return Math.min(dRect(a), dRect(b), ...C.map((c) => distPtSeg(c[0], c[1], a[0], a[1], b[0], b[1])));
  };
  for (const pl of (design.chassis && design.chassis.plates) || []) {
    const poly = pl.outline; const segs = poly.map((p, i) => [poly[(i + poly.length - 1) % poly.length], p]);
    if (polyArea(poly) <= 0) bad.push(`${pl.plateId}: outline is not counter-clockwise`);
    const rects = (pl.cutouts || []).map((c) => ({ id: c.id, cx: c.centre[0], cy: c.centre[1], w: c.sizeMm[0], h: c.sizeMm[1], notch: /notch|open/i.test(c.purpose || '') }));
    for (const h of pl.holes || []) {
      const [u, v] = h.centre, r = h.diaMm / 2;
      if (!pointInPoly(u, v, poly)) { bad.push(`${pl.plateId} hole ${h.id}: centre [${u}, ${v}] is outside the plate`); continue; }
      const edge = distToPolyEdges(u, v, poly) - r;
      if (edge < lig) bad.push(`${pl.plateId} hole ${h.id} (${h.diaMm} mm at [${u}, ${v}]): ${edge < 0 ? 'breaks out of the plate edge by ' + f1(-edge) + ' mm' : 'only ' + f1(edge) + ' mm of material to the edge'} (min ${lig})`);
      for (const c of rects) { const d = Math.hypot(Math.max(Math.abs(u - c.cx) - c.w / 2, 0), Math.max(Math.abs(v - c.cy) - c.h / 2, 0)) - r; if (d < lig) bad.push(`${pl.plateId} hole ${h.id} (${h.purpose || ''}): ${d < 0 ? 'lies inside' : f1(d) + ' mm from'} cutout ${c.id}`); }
    }
    for (const c of rects) {
      const d = Math.min(...segs.map(([a, b]) => rectDistToSeg(c, a, b)));
      const inside = pointInPoly(c.cx, c.cy, poly);
      if (!inside) bad.push(`${pl.plateId} cutout ${c.id}: centre outside the plate`);
      else if (d < lig && !c.notch) bad.push(`${pl.plateId} cutout ${c.id} (${c.w} x ${c.h} at [${c.cx}, ${c.cy}]): ${d === 0 ? 'breaks through the plate edge' : 'only ' + f1(d) + ' mm of material to the edge'} (min ${lig})`);
    }
    if (pl.areaMm2 && Math.abs(polyArea(poly) - pl.areaMm2) > 1) info.push(`${pl.plateId}: outline area ${Math.round(polyArea(poly))} mm2, areaMm2 ${pl.areaMm2}`);
    // plate vs its 3D part box
    const part = PARTS.get(pl.partId);
    if (part && part.subsystem === 'chassis' && part.onRover && SOLID.has(pl.partId)) {
      const A = plateAabb(SOLID.get(pl.partId)), B = aabbOfPoints(boxCorners(part));
      const dmax = Math.max(...[0, 1, 2].map((k) => Math.max(Math.abs(A.min[k] - B.min[k]), Math.abs(A.max[k] - B.max[k]))));
      if (dmax > 0.5) bad.push(`${pl.plateId}: template plate sits ${f1(dmax)} mm away from its 3D part box (plate x ${f1(A.min[0])}..${f1(A.max[0])}, part x ${f1(B.min[0])}..${f1(B.max[0])})`);
    }
    if (part && part.subsystem !== 'chassis') info.push(`${pl.plateId}: cut from the sheet but part ${pl.partId} buys from bom line ${part.bomLineId}`);
  }
  const nH = ((design.chassis && design.chassis.plates) || []).reduce((s, p) => s + (p.holes || []).length, 0), nC = ((design.chassis && design.chassis.plates) || []).reduce((s, p) => s + (p.cutouts || []).length, 0);
  return { ok: !bad.length, msg: `${nH} holes and ${nC} cutouts on ${((design.chassis && design.chassis.plates) || []).length} plates: ${bad.length} break an edge, sit in a cutout, have < ${lig} mm of material, or disagree with the 3D part`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// distance from a point to a part's solid (plates: slab + outline, cutouts ignored = conservative)
function distToPart(p, pt) {
  if (SOLID.has(p.partId)) { const s = SOLID.get(p.partId); const [u, v, n] = plateUVN(s, pt); const dn = Math.max(0, -n, n - T); const dp = pointInPoly(u, v, s.pl.outline) ? 0 : distToPolyEdges(u, v, s.pl.outline); return Math.hypot(dn, dp); }
  const l = mtv(MAT.get(p.partId), sub(pt, p.position)); return Math.hypot(...l.map((x, i) => Math.max(0, Math.abs(x) - p.sizeMm[i] / 2)));
}

check('geometry', 'wheel-clearance', () => {
  const MIN = 1.5; const bad = [], info = [];
  const wheels = ONROVER.filter((p) => /^wheel-/.test(p.partId));
  for (const w of wheels) {
    const R = w.sizeMm[1] / 2, hw = w.sizeMm[0] / 2; const pts = [];
    for (let a = 0; a < 360; a += 5) { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); for (const x of [-hw, -hw / 2, 0, hw / 2, hw]) pts.push([x, R * c, R * s]); for (const r of [R * 0.3, R * 0.6]) for (const x of [-hw, hw]) pts.push([x, r * c, r * s]); }
    const world = pts.map((q) => worldOf(w, q));
    let best = { d: Infinity, id: null };
    for (const p of ONROVER) { if (p === w || !Array.isArray(p.position)) continue; let d = Infinity; for (const q of world) { d = Math.min(d, distToPart(p, q)); if (d === 0) break; } if (d < best.d) best = { d, id: p.partId }; if (d < MIN) bad.push(`${w.partId} (tyre as a ${2 * R} mm cylinder) is ${f1(d)} mm from ${p.partId}`); }
    info.push(`${w.partId}: nearest part ${best.id} at ${f1(best.d)} mm`);
  }
  return { ok: !bad.length && wheels.length === 2, msg: `${wheels.length} wheels, tyre surface vs every other part: min clearance ${info.map((x) => x.replace(/^.*at /, '')).join(' / ')} (need >= ${MIN} mm)`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

check('geometry', 'desk-contacts', () => {
  const bad = []; const contacts = ONROVER.filter((p) => /^wheel-|^caster$/.test(p.partId));
  for (const p of contacts) { const b = aabbOf(p); if (Math.abs(b.min[1]) > 0.5) bad.push(`${p.partId} bottom at ${f1(b.min[1])} mm, not on the desk`); }
  let low = { y: Infinity, id: null };
  for (const p of ONROVER) { if (contacts.includes(p) || !Array.isArray(p.position)) continue; const b = aabbOf(p); if (b.min[1] < low.y) low = { y: b.min[1], id: p.partId }; }
  if (low.y < L.edgeHeightMm[0]) bad.push(`${low.id} hangs ${f1(low.y)} mm above the desk (< ${L.edgeHeightMm[0]} mm)`);
  const sup = (design.stability && design.stability.support) || {};
  const w = ONROVER.filter((p) => /^wheel-/.test(p.partId)); for (const p of w) { const key = p.position[0] < 0 ? 'wheelL' : 'wheelR'; if (sup[key] && (Math.abs(sup[key][0] - p.position[0]) > 0.5 || Math.abs(sup[key][2] - p.position[2]) > 0.5)) bad.push(`stability.support.${key} [${sup[key]}] is not under ${p.partId}`); }
  const c = PARTS.get('caster'); if (c && sup.caster && (Math.abs(sup.caster[0] - c.position[0]) > 0.5 || Math.abs(sup.caster[2] - c.position[2]) > 0.5)) bad.push(`stability.support.caster [${sup.caster}] is not under the caster`);
  return { ok: !bad.length, msg: `${contacts.length} desk contacts at 0 mm (support points match the parts); lowest other part ${low.id} at ${f1(low.y)} mm`, details: bad };
});

check('geometry', 'fastener-clearance', () => {
  const HP = 2.4, RP = 2.8; const bad = [], info = []; let n = 0;
  const fastened = (h) => {
    if (/^tie-|^lens$/.test(h.id) || !/screw|standoff|column|stop|caster|bracket|sensor/i.test(h.purpose || '')) return undefined;
    if (PARTS.has(h.id)) return h.id; const base = h.id.replace(/-\d+$/, ''); if (PARTS.has(base)) return base;
    if (/^stop-/.test(h.id)) return 'rear-stops'; if (/^pillar|^p[fr]$/.test(h.id)) return 'pillar'; return null;
  };
  for (const [, fr] of FRAMES) {
    for (const h of fr.pl.holes || []) {
      const own = fastened(h); if (own === undefined) continue; n++;
      const ownPart = PARTS.get(own); const ownSide = ownPart && ownPart.position ? (plateUVN(fr, ownPart.position)[2] < T / 2 ? 'under' : 'over') : null;
      // on the fastened part's own side, parts already reported as overlapping it (part-overlaps) are not counted twice
      const overlapsOwn = OVERLAPS.filter((o) => o.a === own || o.b === own).map((o) => (o.a === own ? o.b : o.a));
      for (const side of ['under', 'over']) {
        const exempt = new Set([fr.pl.partId, own, ...(side === ownSide ? overlapsOwn : [])]);
        const nn = side === 'under' ? -HP / 2 : T + HP / 2; const hits = new Set();
        for (const r of [0, RP / 2, RP]) for (let a = 0; a < 360; a += r ? 30 : 360) {
          const u = h.centre[0] + r * Math.cos(a * DEG), v = h.centre[1] + r * Math.sin(a * DEG);
          const pt = add(add(add(fr.O, fr.U.map((x) => x * u)), fr.V.map((x) => x * v)), fr.N.map((x) => x * nn));
          for (const p of ONROVER) if (!exempt.has(p.partId) && Array.isArray(p.position) && insidePart(p, pt, 0)) hits.add(p.partId);
        }
        for (const id of hits) bad.push(`${fr.pl.plateId} hole ${h.id} (${h.purpose}): the M3 head/nut ${side} the plate (${HP} mm) sits in ${id}`);
      }
    }
  }
  return { ok: !bad.length, msg: `${n} screw/standoff holes: each M3 head or nut needs ${HP} mm x ${2 * RP} mm on both faces; ${bad.length} land inside another part`, details: [...bad, ...info] };
});

check('geometry', 'footprint', () => {
  // Correction (Rev C; docs/Check-Report.md section 8): plugs are not body. Rev C has a second rear plug (the camera
  // add-on lead, cam-lead); plug parts carry isPlug: true (contract 1.1). 'lead' stays excluded by id as before.
  const body = ONROVER.filter((p) => p.partId !== 'lead' && p.isPlug !== true && Array.isArray(p.position));
  const A = aabbOfPoints(body.flatMap((p) => { const b = aabbOf(p); return [b.min, b.max]; }));
  const W = A.max[0] - A.min[0], Lz = A.max[2] - A.min[2], H = A.max[1] - A.min[1];
  const all = aabbOfPoints(ONROVER.filter((p) => Array.isArray(p.position)).flatMap((p) => { const b = aabbOf(p); return [b.min, b.max]; }));
  const Lp = all.max[2] - all.min[2]; const env = design.envelope || {};
  const bad = [], info = [];
  if (env.footprintMm && (Math.abs(env.footprintMm.x - W) > 1 || Math.abs(env.footprintMm.z - Lz) > 1)) bad.push(`envelope.footprintMm ${env.footprintMm.z} x ${env.footprintMm.x} but parts span ${f1(Lz)} x ${f1(W)}`);
  if (env.heightMm && Math.abs(env.heightMm - A.max[1]) > 1) bad.push(`envelope.heightMm ${env.heightMm} but parts reach ${f1(A.max[1])}`);
  if (env.lengthWithPlugsMm && Math.abs(env.lengthWithPlugsMm - Lp) > 1) bad.push(`envelope.lengthWithPlugsMm ${env.lengthWithPlugsMm} but parts incl. the plug span ${f1(Lp)}`);
  const over = Lz > L.footprintMaxMm.length || W > L.footprintMaxMm.width;
  const acc = acceptedDeviation('footprint'); const dec = declaredDeviation(/footprint/i);
  if (over && !acc) bad.push(`footprint ${f1(Lz)} x ${f1(W)} mm exceeds the baseline ${L.footprintMaxMm.length} x ${L.footprintMaxMm.width} mm by ${f1(Math.max(0, Lz - L.footprintMaxMm.length))} x ${f1(Math.max(0, W - L.footprintMaxMm.width))} mm` + (dec ? ` (declared deviation ${dec.id}, not yet accepted: add waives ["footprint"] + acceptedBy)` : ' (no deviation declared)'));
  if (over && acc) info.push(`over the baseline, accepted by ${acc.acceptedBy} (${acc.id})`);
  return { ok: !bad.length, msg: `footprint ${f1(Lz)} long x ${f1(W)} wide x ${f1(A.max[1])} high mm (${f1(Lp)} long with the plug); baseline <= ${L.footprintMaxMm.length} x ${L.footprintMaxMm.width} mm`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

check('geometry', 'mass-baseline', () => {
  const m = design.mass && design.mass.totalG; const mv2 = design.mass && design.mass.totalWithVerifiedBankG;
  const acc = acceptedDeviation('mass'); const dec = declaredDeviation(/mass/i);
  const over = m > L.massMaxG;
  return { ok: !over || !!acc, msg: `mass ${m} g with the 260 g envelope bank (${mv2} g with the verified 232 g bank); baseline < ${L.massMaxG} g` + (over ? (acc ? ` - over, accepted by ${acc.acceptedBy}` : dec ? ` - over by ${f1(m - L.massMaxG)} g (declared deviation ${dec.id}, not yet accepted: add waives ["mass"] + acceptedBy)` : ' - over, no deviation declared') : '') };
});

check('geometry', 'bank-drawer-fit', () => {
  const env = design.bankEnvelope || {}; const sz = env.sizeMm || [0, 0, 0]; const bad = [];
  const base = SOLID.get('base'), lid = SOLID.get('lid');
  const cols = ONROVER.filter((p) => /^col-/.test(p.partId)); const stops = PARTS.get('rear-stops'); const gus = ONROVER.filter((p) => /^gusset/.test(p.partId));
  if (!base || !lid || !cols.length) return { ok: false, msg: 'base, lid or drawer columns missing' };
  const yClear = lid.O[1] - (base.O[1] + T);
  const innerX = Math.min(...cols.map((c) => Math.abs(c.position[0]) - c.sizeMm[0] / 2));
  const front = gus.length ? Math.min(...gus.map((g) => aabbOf(g).min[2])) : Infinity; const rear = stops ? aabbOf(stops).max[2] : -Infinity;
  const zClear = front - rear;
  if (yClear < sz[1]) bad.push(`drawer height ${f1(yClear)} mm < bank ${sz[1]} mm`);
  if (2 * innerX < sz[0]) bad.push(`columns leave ${f1(2 * innerX)} mm < bank width ${sz[0]} mm`);
  if (zClear < sz[2]) bad.push(`stops leave ${f1(zClear)} mm < bank length ${sz[2]} mm`);
  return { ok: !bad.length, msg: `drawer clear space ${f1(2 * innerX)} wide x ${f1(yClear)} high x ${f1(zClear)} long mm for a ${sz[0]} x ${sz[1]} x ${sz[2]} mm bank (side gap ${f1(innerX - sz[0] / 2)} mm each)`, details: bad };
});

// =====================================================================================================
// 8. WIRE ROUTES
// =====================================================================================================
check('wiring', 'route-lengths', () => {
  const bad = [], info = []; let n = 0, worst = null;
  for (const w of CONN) {
    if (!(w.runMm > 0)) continue;
    const a = worldPin(w.from), b = worldPin(w.to); if (!a || !b) continue; n++;
    const man = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    const minRun = man + L.routeSlackMm;
    if (w.runMm < minRun - L.routeTolMm) bad.push(`${w.id}: runMm ${w.runMm} < geometric minimum ${f1(minRun)} (pins ${f1(man)} mm apart square-cornered + ${L.routeSlackMm})`);
    if (w.kind === 'jumper-mf') { const room = w.lengthMm - L.jumperEndAllowanceMm; if (w.runMm > room) bad.push(`${w.id}: run ${w.runMm} mm > ${room} mm usable on a ${w.lengthMm} mm jumper`); if (!worst || w.runMm > worst.runMm) worst = w; }
    if (['wire-soldered', 'lead', 'pigtail-mm'].includes(w.kind) && !(w.lengthMm >= w.runMm + 10)) bad.push(`${w.id}: cut ${w.lengthMm} mm < run ${w.runMm} + 10`);
  }
  const b = design.build || {}; const cut = CONN.filter((w) => w.kind === 'wire-soldered' && /^(red|black)$/.test(w.colour));
  for (const col of ['red', 'black']) { const s = cut.filter((w) => w.colour === col).reduce((t, w) => t + w.lengthMm, 0); const decl = b.spareCoreUseMm && b.spareCoreUseMm[col]; if (decl != null && decl !== s) bad.push(`spare ${col} core: wires need ${s} mm, build.spareCoreUseMm.${col} = ${decl}`); if (b.leadSpareMm != null && s > b.leadSpareMm) bad.push(`spare ${col} core: ${s} mm > ${b.leadSpareMm} mm left on the lead`); info.push(`${col} spare core used ${s} of ${b.leadSpareMm} mm`); }
  const leadUse = CONN.filter((w) => w.kind === 'lead'); for (const col of ['red', 'black']) { const s = leadUse.filter((w) => w.colour === col).reduce((t, w) => t + w.lengthMm, 0); if (b.leadCutMm != null && s > b.leadCutMm) bad.push(`plug end ${col}: ${s} mm > leadCutMm ${b.leadCutMm}`); }
  return { ok: !bad.length, msg: `${n} routed wires: run >= square-cornered pin distance + ${L.routeSlackMm} mm; longest jumper run ${worst ? worst.runMm + ' mm (' + worst.id + ')' : '-'} vs ${worst ? worst.lengthMm - L.jumperEndAllowanceMm : '-'} mm usable`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// =====================================================================================================
// 9. BOM
// =====================================================================================================
check('bom', 'lines-map-to-parts', () => {
  const bad = []; const LINES = new Map((bom.lines || []).map((l) => [l.lineId, l]));
  for (const l of bom.lines || []) {
    if (!(l.partIds || []).length && !L.consumableLines.includes(l.lineId)) bad.push(`line ${l.lineId} has no partIds and is not a contract consumable (${L.consumableLines.join(', ')})`);
    for (const pid of l.partIds || []) { const p = PARTS.get(pid); if (!p) { bad.push(`line ${l.lineId}: part ${pid} does not exist`); continue; } if (p.bomLineId !== l.lineId) bad.push(`line ${l.lineId} lists ${pid}, whose bomLineId is ${p.bomLineId}`); if (p.owned !== l.owned) bad.push(`${pid}: owned ${p.owned} but line ${l.lineId} owned ${l.owned}`); if (p.cameraAddOn !== l.cameraAddOn) bad.push(`${pid}: cameraAddOn ${p.cameraAddOn} but line ${l.lineId} ${l.cameraAddOn}`); }
  }
  for (const p of design.parts || []) {
    if (p.virtual) { if (p.bomLineId != null) bad.push(`virtual ${p.partId} has bomLineId ${p.bomLineId}`); continue; }
    if (p.bomLineId == null) { bad.push(`${p.partId}: no bomLineId`); continue; }
    const l = LINES.get(p.bomLineId); if (!l) bad.push(`${p.partId}: bom line ${p.bomLineId} missing`); else if (!(l.partIds || []).includes(p.partId)) bad.push(`${p.partId}: not listed in line ${l.lineId}`);
  }
  for (const pl of (design.chassis && design.chassis.plates) || []) { const p = PARTS.get(pl.partId); if (p && p.bomLineId !== 'sheet') bad.push(`plate ${pl.plateId} (part ${pl.partId}) buys from ${p.bomLineId}, contract: chassis plates point at the sheet line`); }
  return { ok: !bad.length, msg: `${(bom.lines || []).length} bom lines, ${(design.parts || []).length} parts: every partId exists and points back; ${bad.length} mismatches`, details: bad };
});

check('bom', 'cost-cap-and-target', () => {
  const c = design.cost || {}; const bad = [], info = [];
  const lines = c.lines || []; const core = lines.filter((l) => !l.cameraAddOn).reduce((s, l) => s + l.lineGBP, 0), cam = lines.filter((l) => l.cameraAddOn).reduce((s, l) => s + l.lineGBP, 0);
  for (const l of lines) if (Math.abs(l.unitGBP * l.packs - l.lineGBP) > 0.011) bad.push(`${l.lineId}: ${l.unitGBP} x ${l.packs} != ${l.lineGBP}`);
  const sc = (c.scenarios || []).find((s) => s.id === 'as-cited');
  if (!sc) return { ok: false, msg: 'no as-cited scenario' };
  // Correction (Rev C; docs/Check-Report.md section 8): the camera add-on may carry its own delivery (cameraDeliveryGBP,
  // optional, default 0), and the cap rule is the design target's: one list if core + camera <= cap, otherwise the camera is a separate add-on
  // list and the core alone must be <= cap. Rev A/B kept the camera inside the cap, so "total <= cap" was the same rule there.
  const camDel = sc.cameraDeliveryGBP || 0;
  const total = core + cam + sc.deliveryGBP + camDel, coreTot = core + sc.deliveryGBP;
  if (Math.abs(total - sc.totalGBP) > 0.011) bad.push(`as-cited total recomputes to ${f2(total)}, data ${sc.totalGBP}`);
  if (Math.abs(coreTot - sc.coreGBP) > 0.011) bad.push(`as-cited core recomputes to ${f2(coreTot)}, data ${sc.coreGBP}`);
  if (Math.abs(cam + camDel - sc.cameraAddOnGBP) > 0.011) bad.push(`as-cited camera add-on recomputes to ${f2(cam + camDel)}, data ${sc.cameraAddOnGBP}`);
  const v = lines.filter((l) => l.evidence === 'V').reduce((s, l) => s + l.lineGBP, 0); if (Math.abs(v - c.verifiedGBP) > 0.011) bad.push(`verified lines sum ${f2(v)}, data ${c.verifiedGBP}`);
  if (total > L.costCapGBP) { if (coreTot > L.costCapGBP) bad.push(`as-cited core £${f2(coreTot)} > £${L.costCapGBP} cap (camera add-on mode: total £${f2(total)})`); else info.push(`as cited: core + camera £${f2(total)} > £${L.costCapGBP}, so the camera is a separate add-on list; core £${f2(coreTot)} <= £${L.costCapGBP}`); }
  // Correction (Rev B; logged in docs/Check-Report.md section 7): sale-ends-h2 is the cost panel's declared worst case (review-cost.md
  // "Sale ends (H2)": every line at its card struck price; it busts the cap for every concept). Its core may exceed the cap ONLY if its coreUnderCap flag
  // says so and an order-day STOP box gates the core basket at the cap. Every other scenario must still keep the core under the cap.
  const basketGate = STAGES.some((st) => (st.stop || []).some((b) => { const k = b.limitRef && design.checks && design.checks[b.limitRef]; return !!k && k.unit === 'GBP' && k.max === L.costCapGBP && /core/i.test(k.quantity || '') && String(b.pass || '').includes(`{{design.checks.${b.limitRef}.max}}`); }));
  for (const s of c.scenarios || []) {
    if (s.coreGBP > L.costCapGBP) { if (s.id === 'sale-ends-h2' && s.coreUnderCap === false && basketGate) info.push(`${s.id}: core £${f2(s.coreGBP)} > £${L.costCapGBP} in the cost panel worst case (H2): gated by an order-day core-basket STOP box`); else bad.push(`scenario ${s.id}: core £${s.coreGBP} > £${L.costCapGBP}`); }
    if ((s.totalGBP > L.costCapGBP) !== !s.underCap) bad.push(`scenario ${s.id}: underCap flag wrong`); info.push(`${s.id}: core £${f2(s.coreGBP)} + camera £${f2(s.cameraAddOnGBP)} = £${f2(s.totalGBP)}`);
  }
  // Correction (Rev C): the target applies to what is ordered under the cap (the whole order in one-list mode, the core in camera add-on
  // mode); a miss passes only with an accepted deviation that waives "cost-target" (same mechanism as footprint and mass).
  const tgtBase = total <= L.costCapGBP ? total : coreTot;
  if (tgtBase > L.costTargetGBP) { const acc = acceptedDeviation('cost-target'); const t = `as-cited ${total <= L.costCapGBP ? 'total' : 'core'} £${f2(tgtBase)} misses the £${L.costTargetGBP} design target by £${f2(tgtBase - L.costTargetGBP)}`; if (acc) info.push(`${t} - accepted by ${acc.acceptedBy} (${acc.id})`); else bad.push(`${t} (core alone £${f2(coreTot)})`); }
  return { ok: !bad.length, msg: `as cited: core £${f2(coreTot)} + camera £${f2(cam + camDel)} = £${f2(total)} (cap £${L.costCapGBP}, target £${L.costTargetGBP}); Verified £${f2(v)}, Unverified £${f2(core + cam - v)}`, details: [...bad, ...info.map((x) => 'note: ' + x)] };
});

// =====================================================================================================
// 10. SAFETY, FIRMWARE AND NETWORK BASELINE
// =====================================================================================================
check('safety', 'baseline-numbers', () => {
  const s = design.safety || {}, fw = design.firmware || {}, S = L.safety; const bad = [];
  const t = (cond, txt) => { if (!cond) bad.push(txt); };
  t(s.loopHz >= S.loopHzMin, `loopHz ${s.loopHz} < ${S.loopHzMin}`);
  t(s.commandTimeoutMs <= S.cmdTimeoutMsMax, `commandTimeoutMs ${s.commandTimeoutMs} > ${S.cmdTimeoutMsMax}`);
  t(s.watchdogMs <= S.watchdogMsMax && s.watchdogPanic === true, `watchdog ${s.watchdogMs} ms / panic ${s.watchdogPanic}`);
  t(s.rampMs >= S.rampMsMin, `rampMs ${s.rampMs} < ${S.rampMsMin}`);
  const caps = s.speedCapsMps || {}; t(caps.manual <= S.manualMpsMax && caps.explore <= S.exploreMpsMax, `speed caps manual ${caps.manual} / explore ${caps.explore}`);
  t(fw.ledc && fw.ledc.motors && fw.ledc.motors.freqHz === S.pwmHz, `motor PWM ${fw.ledc && fw.ledc.motors && fw.ledc.motors.freqHz} Hz != ${S.pwmHz}`);
  // baseline "brake (not coast) on a cliff"; fix round (qa ELEC-01): an accepted deviation may waive "edge-brake" (coast stop inside the
  // front lead: checked by edge-lead-and-height and edge-heading-sweep; no braking state: motor-input-loss)
  t((/brake/i.test(s.brakeMode || '') && /edge[^.]*brake/i.test(s.brakeMode || '')) || !!acceptedDeviation('edge-brake'), 'edge stop must be a brake, not coast (or an accepted deviation waiving "edge-brake")');
  const ob = s.obstacle || {}; t(ob.heightMm >= S.tofHeightMinMm && ob.tiltUpDeg >= S.tofTiltDeg[0] && ob.tiltUpDeg <= S.tofTiltDeg[1], `ToF ${ob.heightMm} mm up, tilt ${ob.tiltUpDeg} deg`);
  t(ob.stopMm > 0 && ob.slowMm > ob.stopMm, 'obstacle slow/stop distances');
  t(/ON/i.test(PB.brownoutDetector || '') && (s.boot || []).some((b) => /brownout detector ON/i.test(b)), 'brownout detector must stay ON');
  t((s.motorsOffUntil || []).some((x) => /floor/i.test(x)), 'motors off until the floor is seen');
  for (const k of [/300 ms|sequence number/i, /disconnect/i, /hidden/i, /lifted/i]) t((s.stopOn || []).some((x) => k.test(x)), `stopOn lacks ${k}`);
  t(/book/i.test(s.firstEdgeTests || ''), 'first edge tests off a book on the floor');
  t(fw.ap && fw.ap.txPowerDbm <= S.txDbmMax, `Wi-Fi TX ${fw.ap && fw.ap.txPowerDbm} dBm`);
  t(fw.stream && fw.stream.frameSize === 'QVGA', 'stream QVGA');
  const lc = fw.ledc || {}; const ch = [lc.camera && lc.camera.channel, ...((lc.motors && lc.motors.channels) || []), lc.buzzer && lc.buzzer.channel].filter((x) => x != null);
  t(new Set(ch).size === ch.length, `LEDC channels reused: ${ch.join(',')}`);
  const tm = (c) => Math.floor(c / 2) % 4; // arduino-esp32 3.x: timer = (channel / 2) % 4
  if (lc.motors) (lc.motors.channels || []).forEach((c, i) => t(tm(c) === lc.motors.timers[i] && tm(c) !== (lc.camera && lc.camera.timer), `motor channel ${c} -> timer ${tm(c)} (data ${lc.motors.timers[i]}, camera timer ${lc.camera && lc.camera.timer})`));
  if (lc.buzzer) t(tm(lc.buzzer.channel) === lc.buzzer.timer && ![lc.camera && lc.camera.timer, ...((lc.motors && lc.motors.timers) || [])].includes(lc.buzzer.timer), `buzzer channel ${lc.buzzer.channel} shares a timer`);
  const bulk = (design.parts || []).filter((p) => /^cap-(drv|5v)$/.test(p.partId)); t(bulk.length === 2, 'bulk caps at the driver and 5 V');
  const capLine = (bom.lines || []).find((l) => l.lineId === 'cap-bulk'); if (capLine) { const uf = +((/(\d+)\s*uF/i.exec(capLine.variantToChoose || '') || [])[1]); t(uf >= S.bulkCapUf[0] && uf <= S.bulkCapUf[1], `bulk cap ${uf} uF outside ${S.bulkCapUf.join('-')}`); }
  return { ok: !bad.length, msg: `loop ${s.loopHz} Hz, timeout ${s.commandTimeoutMs} ms, watchdog ${s.watchdogMs} ms, ramp ${s.rampMs} ms, caps ${caps.manual}/${caps.explore} m/s, PWM ${fw.ledc && fw.ledc.motors && fw.ledc.motors.freqHz} Hz, ToF ${ob.heightMm} mm/${ob.tiltUpDeg} deg, TX ${fw.ap && fw.ap.txPowerDbm} dBm, LEDC ch [${ch.join(',')}]: ${bad.length} off-baseline`, details: bad };
});

check('safety', 'network-policy', () => {
  const fw = design.firmware || {}; const bad = [];
  const ap = fw.ap || {}; const sec = fw.secrets || {};
  if (!/WPA2/.test(ap.security || '')) bad.push(`AP security ${ap.security}`);
  if (!(ap.maxStations >= 1)) bad.push('maxStations');
  if (!/secrets\.h/.test(sec.file || '') || !/gitignored/i.test(sec.file || '')) bad.push('passphrase must live in a gitignored secrets.h');
  if (!(sec.minLength >= 8)) bad.push(`secret minLength ${sec.minLength} < 8`);
  if (!/#error/.test(sec.rule || '')) bad.push('no #error until secrets.h is set');
  const forb = (fw.forbidden || []).join(' | ');
  for (const k of [/brownout/i, /station/i, /OTA/i, /mDNS/i, /credential/i]) if (!k.test(forb)) bad.push(`firmware.forbidden lacks ${k}`);
  if (!(fw.wifiRules || []).some((r) => /WIFI_AP/.test(r) && /no station/i.test(r))) bad.push('wifiRules must keep the S3 in AP mode only');
  let leak = 0;
  for (const f of fs.readdirSync(DATA_DIR)) { if (!f.endsWith('.json')) continue; const t = fs.readFileSync(path.join(DATA_DIR, f), 'utf8'); if (/"(password|passphrase|psk|wifiPassword|apPassword)"\s*:\s*"[^"]+"/i.test(t) || /PIP_AP_PASSPHRASE\s*["']?\s*[:=]\s*["'][^"']+["']/.test(t)) { leak++; bad.push(`data/${f} holds something that looks like a credential value`); } }
  return { ok: !bad.length, msg: `AP ${ap.security} "${ap.ssidDefault}", max ${ap.maxStations} station(s), secret in ${sec.file} (>= ${sec.minLength} chars, #error until set); forbidden list covers brownout/station/OTA/mDNS/credentials; credential-like values in data/: ${leak}`, details: bad };
});

// =====================================================================================================
// REPORT
// =====================================================================================================
const pass = results.filter((r) => r.ok).length, fail = results.length - pass;
const lines = [];
lines.push(`Pip DR-1 Rev ${(design.meta && design.meta.rev) || '?'} - independent design check (scripts/check-design.mjs), data ${(design.meta && design.meta.runDate) || '?'}`);
let lastGroup = '';
for (const r of results) {
  if (r.group !== lastGroup) { lines.push(`-- ${r.group}`); lastGroup = r.group; }
  lines.push(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id}: ${r.msg}`);
  const det = r.ok ? r.details.filter((d) => /^note:|^allowed:/.test(d)) : r.details;
  const shown = SHOW_ALL ? det : det.slice(0, 12);
  for (const d of shown) lines.push(`        - ${d}`);
  if (shown.length < det.length) lines.push(`        ... ${det.length - shown.length} more (use --all)`);
}
lines.push(`SUMMARY: ${results.length} checks, ${pass} PASS, ${fail} FAIL -> exit ${fail ? 1 : 0}`);
console.log(lines.join('\n'));
if (JSON_OUT) {
  const out = path.isAbsolute(JSON_OUT) ? JSON_OUT : path.join(ROOT, JSON_OUT);
  if (path.relative(path.join(ROOT, 'data'), out).startsWith('..') && path.relative(DATA_DIR, out).startsWith('..')) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify({ tool: 'scripts/check-design.mjs', dataRev: design.meta && design.meta.rev, runDate: design.meta && design.meta.runDate, pass, fail, results }, null, 2)); }
  else console.error('refusing to write inside data/');
}
process.exit(fail ? 1 : 0);
