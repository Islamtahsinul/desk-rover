// Validates data/design.json, wiring.json, steps.json, bom-spec.json (and parts.json / tools.json if present)
// against docs/CONTRACTS-DATA.md. Usage (from the project root):  node scripts/validate-design.mjs [--preview] [--data <dir>]
// --data <dir>: validate a copy of the data files (for mutation tests); records always come from research/.
// Exit 0 = pass. Reads research/records-*.json only to check that record ids exist.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = process.argv.includes('--preview');
const DATA_ARG = process.argv.includes('--data') ? process.argv[process.argv.indexOf('--data') + 1] : null;
const DATA_DIR = DATA_ARG ? path.resolve(DATA_ARG) : path.join(ROOT, 'data');
const errs = [], warns = [];
const E = (m) => errs.push(m), Wn = (m) => warns.push(m);
const load = (f, optional = false) => {
  const p = path.join(DATA_DIR, f);
  if (!fs.existsSync(p)) { if (!optional) E(`missing data/${f}`); return null; }
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { E(`data/${f}: ${e.message}`); return null; }
};
const design = load('design.json'), wiring = load('wiring.json'), steps = load('steps.json'), bom = load('bom-spec.json');
const partsJ = load('parts.json', true), toolsJ = load('tools.json', true);
if (!design || !wiring || !steps || !bom) { console.error(errs.join('\n')); process.exit(1); }

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/, PIN = /^[A-Za-z0-9_+]+$/;
const is3 = (a) => Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === 'number' && Number.isFinite(x));
const REV = 'C'; // current Design Basis revision (docs/CONTRACTS-DATA.md change log)
for (const [f, j, s] of [['design', design, 'pip-design/1'], ['wiring', wiring, 'pip-wiring/1'], ['steps', steps, 'pip-steps/1'], ['bom-spec', bom, 'pip-bomspec/1'], ['parts', partsJ, 'pip-parts/1'], ['tools', toolsJ, 'pip-tools/1']]) {
  if (!j) continue;
  if (j.schema !== s) E(`${f}: schema must be ${s}`);
  const mine = ['design', 'wiring', 'steps', 'bom-spec'].includes(f);
  if (!j.meta || j.meta.name !== 'Pip' || j.meta.runDate !== '2026-11-29') E(`${f}: meta {name:'Pip', runDate:'2026-11-29'} required`);
  else if (j.meta.rev !== REV) { if (mine) E(`${f}: meta.rev must be '${REV}'`); else Wn(`${f}: still rev ${j.meta.rev} (the buyer regenerates it for Rev ${REV})`); }
}

// ---------------- records
const REC = new Set();
const HAVE_RECORDS = fs.existsSync(path.join(ROOT, 'research')); // the research records are not in the public repo
if (!HAVE_RECORDS) Wn('research/ records not present: record-id checks skipped');
for (const f of HAVE_RECORDS ? fs.readdirSync(path.join(ROOT, 'research')).filter((n) => /^records-.*.json$/.test(n)) : []) { // Rev C: every records file (scout, swap, value engineering, Rev C)
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'research', f), 'utf8')); for (const r of j.records || j) REC.add(r.id);
}

// ---------------- design.parts
const PART = new Map();
const SUBS = new Set(['brain', 'drive', 'sensing', 'face', 'power', 'wiring', 'chassis', 'fixings', 'bench']);
const SRC = new Set(['Measured', 'Datasheet', 'Listing', 'Estimate']);
for (const p of design.parts || []) {
  if (!ID.test(p.partId || '')) E(`part id "${p.partId}" not kebab-case`);
  if (PART.has(p.partId)) E(`duplicate partId ${p.partId}`);
  PART.set(p.partId, p);
  if (!SUBS.has(p.subsystem)) E(`${p.partId}: subsystem ${p.subsystem}`);
  for (const k of ['owned', 'cameraAddOn', 'onRover']) if (typeof p[k] !== 'boolean') E(`${p.partId}: ${k} must be boolean`);
  if (p.qty !== 1) E(`${p.partId}: qty must be 1 (instances)`);
  if (!is3(p.sizeMm)) E(`${p.partId}: sizeMm`);
  if (!SRC.has(p.sizeSource)) E(`${p.partId}: sizeSource ${p.sizeSource}`);
  if (p.onRover) {
    if (!is3(p.position)) E(`${p.partId}: position`);
    if (!is3(p.rotationDeg)) E(`${p.partId}: rotationDeg`);
    if (!p.explode || !is3(p.explode.dir) || !(p.explode.distMm > 0) || !Number.isInteger(p.explode.order)) E(`${p.partId}: explode {dir, distMm>0, order}`);
    else { const L = Math.hypot(...p.explode.dir); if (Math.abs(L - 1) > 0.02 && L > 0) Wn(`${p.partId}: explode.dir not unit (${L.toFixed(2)}) - renderers normalise`); }
    if (typeof p.massG !== 'number') E(`${p.partId}: massG`);
  }
  const seen = new Set();
  for (const pin of p.pins || []) {
    if (!PIN.test(pin.name || '')) E(`${p.partId}: pin name "${pin.name}"`);
    if (seen.has(pin.name)) E(`${p.partId}: duplicate pin ${pin.name}`); seen.add(pin.name);
    if (!is3(pin.local)) E(`${p.partId}.${pin.name}: local`);
  }
}
const pinOf = (ref) => { const m = /^([a-z0-9-]+)\.([A-Za-z0-9_+]+)$/.exec(ref || ''); if (!m) return null; const p = PART.get(m[1]); if (!p) return null; return (p.pins || []).find((x) => x.name === m[2]) ? { part: p, pin: m[2] } : null; };

// ---------------- pin map
const FORB = new Set(design.forbiddenGpio || []);
const CAM = new Set(design.cameraPinsS3Cam || []);
const gpios = new Set(), fnames = new Set();
for (const m of design.pinMap || []) {
  if (FORB.has(m.gpio)) E(`pinMap ${m.signal}: GPIO${m.gpio} is forbidden`);
  if (CAM.has(m.gpio) && !/I2C/.test(m.signal)) E(`pinMap ${m.signal}: GPIO${m.gpio} is a camera pin on the S3-CAM`);
  if (gpios.has(m.gpio)) E(`pinMap: GPIO${m.gpio} used twice`); gpios.add(m.gpio);
  if (fnames.has(m.firmwareName)) E(`pinMap: firmwareName ${m.firmwareName} twice`); fnames.add(m.firmwareName);
  if (!pinOf(m.brainPin)) E(`pinMap ${m.signal}: brainPin ${m.brainPin} missing`);
  if (!pinOf(m.to)) E(`pinMap ${m.signal}: to ${m.to} missing`);
  if (m.adc && !/^ADC1/.test(m.adc)) E(`pinMap ${m.signal}: analog must be ADC1 (Wi-Fi on)`);
}
for (const n of [0, 3, 45, 46, 19, 20, 35, 36, 37, 43, 44, 38, 48]) if (!FORB.has(n)) E(`forbiddenGpio missing ${n}`);

// ---------------- chassis nesting: each plate inside its sheet, no overlaps on a sheet
{
  const ch = design.chassis || {}; const [SW, SH] = ch.sheetMm || [0, 0]; const boxes = [];
  for (const pl of ch.plates || []) {
    if (!PART.has(pl.partId)) E(`plate ${pl.plateId}: part ${pl.partId} missing`);
    const us = pl.outline.map((q) => q[0]), vs = pl.outline.map((q) => q[1]);
    let w = Math.max(...us) - Math.min(...us), h = Math.max(...vs) - Math.min(...vs);
    if ((pl.nestOnSheet.rotateDeg || 0) % 180 === 90) [w, h] = [h, w];
    const [ox, oy] = pl.nestOnSheet.offsetMm;
    if (ox < 0 || oy < 0 || ox + w > SW || oy + h > SH) E(`plate ${pl.plateId}: ${w} x ${h} at ${ox},${oy} is off the ${SW} x ${SH} sheet`);
    if (!(pl.nestOnSheet.sheet >= 1 && pl.nestOnSheet.sheet <= (ch.sheets || 1))) E(`plate ${pl.plateId}: sheet ${pl.nestOnSheet.sheet} of ${ch.sheets}`);
    for (const b of boxes) if (b.sheet === pl.nestOnSheet.sheet && ox < b.x + b.w && b.x < ox + w && oy < b.y + b.h && b.y < oy + h) E(`plates ${b.id} and ${pl.plateId} overlap on sheet ${b.sheet}`);
    boxes.push({ id: pl.plateId, sheet: pl.nestOnSheet.sheet, x: ox, y: oy, w, h });
  }
}

// ---------------- checks
const CHK = design.checks || {};
for (const [k, c] of Object.entries(CHK)) {
  if (!ID.test(k)) E(`check key ${k}`);
  if (typeof c.unit !== 'string') E(`check ${k}: unit`);
  for (const f of ['min', 'max']) if (!(c[f] === null || typeof c[f] === 'number')) E(`check ${k}: ${f} must be number or null`);
  if (c.min === null && c.max === null) E(`check ${k}: needs min or max`);
}

// ---------------- wiring
const KINDS = new Set(['jumper-mf', 'pigtail-mm', 'bb-link', 'wire-soldered', 'lead', 'leg', 'trace', 'switch-wire', 'usb-lead']); // usb-lead: Rev C camera add-on lead
const NETS = new Map((wiring.nets || []).map((n) => [n.net, n]));
const ALIAS = wiring.netAliases || {};
const canon = (n) => { let x = n, i = 0; while (ALIAS[x] && i++ < 5) x = ALIAS[x]; return x; };
const RAILNET = Object.fromEntries(Object.entries(wiring.breadboard.rails).map(([k, v]) => [k, v.net]));
const HOLE2NODE = new Map();
for (const nd of wiring.breadboard.nodes || []) for (const h of nd.holes) { if (HOLE2NODE.has(h)) E(`breadboard hole ${h} in two nodes`); HOLE2NODE.set(h, nd.net); }
const holeNet = (h) => { const m = /^(Lp|Ln|Rp|Rn)\d+$/.exec(h); if (m) return RAILNET[m[1]]; return HOLE2NODE.get(h) || null; };
const MOTORNET = /^(VM|MOTOR_)/;
const wireIds = new Set();
const holeUse = new Map();
const stageOfWire = new Map();
for (const w of wiring.connections || []) {
  if (!/^w-[a-z0-9-]+$/.test(w.id || '')) E(`wire id ${w.id}`);
  if (wireIds.has(w.id)) E(`duplicate wire ${w.id}`); wireIds.add(w.id); stageOfWire.set(w.id, w.stage);
  if (!KINDS.has(w.kind)) E(`${w.id}: kind ${w.kind}`);
  if (!wiring.colours || !(w.colour in wiring.colours)) E(`${w.id}: colour ${w.colour}`);
  if (!NETS.has(w.net)) E(`${w.id}: net ${w.net} not declared`);
  if (!(Number.isInteger(w.stage) && w.stage >= 0 && w.stage <= 9)) E(`${w.id}: stage`);
  const ends = [...new Set([w.from, w.to, ...(w.positions ? Object.values(w.positions) : [])])]; // a switch wire fitted at its SAFE hole names that hole twice
  for (const e of ends) {
    if (!pinOf(e)) { E(`${w.id}: endpoint ${e} not in design.parts pins`); continue; }
    if (e.startsWith('bb.')) {
      const h = e.slice(3);
      if (w.kind !== 'switch-wire' || e === w.from) { const hn = holeNet(h); if (!hn) E(`${w.id}: hole ${h} is in no breadboard node`); else if (canon(hn) !== canon(w.net) && hn !== w.net) E(`${w.id}: hole ${h} is net ${hn}, wire is ${w.net}`); }
      if (MOTORNET.test(w.net)) E(`${w.id}: motor current on the breadboard`);
      if (!(w.kind === 'switch-wire' && e !== w.from && e !== w.to)) { if (holeUse.has(h)) E(`breadboard hole ${h} used twice (${holeUse.get(h)}, ${w.id})`); holeUse.set(h, w.id); }
    }
  }
  if (w.kind === 'jumper-mf') { if (!(w.lengthMm > 0 && w.runMm != null && w.runMm <= w.lengthMm - 20)) E(`${w.id}: run ${w.runMm} mm needs <= ${w.lengthMm - 20}`); if (/^brain\./.test(w.from) && !w.tag) E(`${w.id}: brain jumper needs a tag`); }
  if (['wire-soldered', 'lead', 'pigtail-mm'].includes(w.kind) && !(w.lengthMm >= (w.runMm || 0) + 10)) E(`${w.id}: cut length ${w.lengthMm} < run ${w.runMm} + 10`);
}
// soldered motor/power nets never use the breadboard; GND branch to the driver only via the star
for (const sp of wiring.starPoints || []) { for (const j of sp.joins) if (!wireIds.has(j)) E(`star ${sp.id}: wire ${j} missing`); if (!PART.has(sp.partId)) E(`star ${sp.id}: part`); }
const drvGnd = (wiring.connections || []).filter((w) => [w.from, w.to].includes('driver.GND') && w.kind !== 'leg');
if (drvGnd.length !== 1) E(`driver.GND must have exactly one wire (the motor return), found ${drvGnd.length}`);
// jumper count vs bom
const nJ = (wiring.connections || []).filter((w) => w.kind === 'jumper-mf').length;
const jl = (bom.lines || []).find((l) => l.lineId === 'jumpers');
if (jl && nJ > jl.qty) E(`wiring uses ${nJ} M-F jumpers, bom jumpers.qty ${jl.qty}`);
if (jl && jl.qty + jl.spares > 40) E('jumpers: more than one pack of 40');
const perColour = {}; for (const c of (wiring.connections || []).filter((x) => x.kind === 'jumper-mf')) perColour[c.colour] = (perColour[c.colour] || 0) + 1;
for (const [c, n] of Object.entries(perColour)) if (n > 4) E(`jumpers: ${n} x ${c}, a 40-pack has 4 of each colour`);

// ---------------- bom-spec
const LINES = new Map();
const PLANS = new Set(['aliexpress-choice', 'aliexpress-seller', 'kitronik-with-tools', 'uk-other', 'owned']);
for (const l of bom.lines || []) {
  if (!ID.test(l.lineId || '')) E(`bom line id ${l.lineId}`);
  if (LINES.has(l.lineId)) E(`duplicate bom line ${l.lineId}`); LINES.set(l.lineId, l);
  if (!PLANS.has(l.shopPlan)) E(`${l.lineId}: shopPlan ${l.shopPlan}`);
  for (const pid of l.partIds || []) if (!PART.has(pid)) E(`${l.lineId}: part ${pid} missing`);
  for (const r of [...(l.preferredRecordIds || []), ...(l.alternativeRecordIds || []), ...(l.ukAlternativeRecordIds || [])]) if (HAVE_RECORDS && !REC.has(r)) E(`${l.lineId}: record ${r} not found`);
  if (l.owned && (l.preferredRecordIds || []).length) E(`${l.lineId}: owned line has records`);
  if (!l.owned && !(l.preferredRecordIds || []).length) E(`${l.lineId}: bought line needs preferredRecordIds`);
  if (l.preferredRecordIds && l.preferredRecordIds.includes('ali-013')) E('ali-013 (OV3660) must never be chosen');
  for (const k of ['owned', 'cameraAddOn', 'critical']) if (typeof l[k] !== 'boolean') E(`${l.lineId}: ${k}`);
  if (!Number.isInteger(l.qty) || l.qty < 1) E(`${l.lineId}: qty`);
}
for (const p of PART.values()) {
  if (p.virtual || p.bomLineId == null) { if (!p.virtual && p.subsystem !== 'chassis' && p.bomLineId == null) E(`${p.partId}: bomLineId null but not virtual/chassis`); continue; }
  const l = LINES.get(p.bomLineId); if (!l) { E(`${p.partId}: bomLineId ${p.bomLineId} missing`); continue; }
  if (!l.partIds.includes(p.partId)) E(`${p.partId}: not listed in bom line ${l.lineId}`);
  if (l.cameraAddOn !== p.cameraAddOn) E(`${p.partId}: cameraAddOn differs from bom line ${l.lineId}`);
}

// ---------------- tokens
const FILES = { design, wiring, steps, bomSpec: bom, parts: partsJ, tools: toolsJ };
const resolve = (tok) => {
  const segs = tok.split('.'); const file = segs.shift(); let cur = FILES[file];
  if (cur == null) return undefined;
  // re-join segments split inside [...]
  const parts = []; let buf = '';
  for (const s of segs) { buf = buf ? buf + '.' + s : s; if ((buf.match(/\[/g) || []).length === (buf.match(/\]/g) || []).length) { parts.push(buf); buf = ''; } }
  for (const seg of parts) {
    const m = /^([^[\]]+)((\[[^\]]+\])*)$/.exec(seg); if (!m) return undefined;
    cur = cur?.[m[1]];
    for (const b of (m[2].match(/\[[^\]]+\]/g) || [])) {
      const inner = b.slice(1, -1);
      if (/^\d+$/.test(inner)) cur = cur?.[+inner];
      else { const [f, v] = inner.split('='); cur = Array.isArray(cur) ? cur.find((x) => String(x?.[f]) === v) : undefined; }
    }
    if (cur === undefined) return undefined;
  }
  return cur;
};
const TOK = /\{\{([^}]+)\}\}/g;
const render = (txt, where) => txt.replace(TOK, (_, t) => { const v = resolve(t.trim()); if (v === undefined || v === null || (typeof v !== 'number' && typeof v !== 'string')) { E(`${where}: token {{${t}}} does not resolve to a number/string`); return '??'; } return String(v); });
const TYPED = [[/\b\d+(\.\d+)?\s*mm\b/, 'dimension in mm'], [/(GBP|£)\s*\d/, 'price'], [/\bGPIO\s*\d/, 'pin number']];
const checkTyped = (txt, where) => { const bare = txt.replace(TOK, '{{T}}'); for (const [re, what] of TYPED) if (re.test(bare)) E(`${where}: hand-typed ${what} ("${bare.match(re)[0]}") - use a token`); };

// ---------------- steps
const TOOL_IDS = new Set([...(design.meta.ownedTools || []), 'soldering-kit', 'side-cutters', 'wire-strippers', 'safety-glasses', 'helping-hands', ...(toolsJ ? toolsJ.lines.map((t) => t.toolId) : [])]);
const ORDER = ['solder-bank-bench', 'cut-chassis', 'motors-wheels', 'power-first-motor', 'flash-body', 'cliff-sensors', 'face-buzzer', 'explore', 'camera-phone', 'final-checks'];
const partStage = new Map(), wireStage = new Map();
(steps.stages || []).forEach((s, i) => {
  if (s.n !== i) E(`stage index ${i} has n ${s.n}`);
  if (s.id !== ORDER[i]) E(`stage ${i} id ${s.id} (expected ${ORDER[i]})`);
  if (!(s.timeMin > 0)) E(`stage ${s.n}: timeMin`);
  if (!Array.isArray(s.steps) || s.steps.length < 1 || s.steps.length > 12) E(`stage ${s.n}: 1-12 steps`);
  for (const t of s.tools || []) if (!TOOL_IDS.has(t)) E(`stage ${s.n}: tool ${t} unknown`);
  for (const p of s.partsAdded || []) { if (!PART.has(p)) E(`stage ${s.n}: part ${p} missing`); if (partStage.has(p)) E(`part ${p} added twice`); partStage.set(p, s.n); }
  for (const w of s.wiresAdded || []) { if (!wireIds.has(w)) E(`stage ${s.n}: wire ${w} missing`); if (wireStage.has(w)) E(`wire ${w} added twice`); wireStage.set(w, s.n); if (stageOfWire.get(w) !== s.n) E(`wire ${w}: stage ${stageOfWire.get(w)} but listed in stage ${s.n}`); }
  if (!s.view || !is3(s.view.position) || !is3(s.view.target)) E(`stage ${s.n}: view`);
  const texts = [['title', s.title], ['goal', s.goal], ...s.steps.map((x, k) => [`step ${k + 1}`, x])];
  for (const st of s.stop || []) { for (const f of ['check', 'how', 'pass', 'fail']) texts.push([`stop ${st.id}.${f}`, st[f]]); if (st.limitRef != null && !CHK[st.limitRef]) E(`stage ${s.n} stop ${st.id}: limitRef ${st.limitRef} not in design.checks`); }
  if (!(s.stop || []).length) E(`stage ${s.n}: needs at least one STOP box`);
  for (const [w, t] of texts) { if (typeof t !== 'string' || !t) { E(`stage ${s.n} ${w}: text missing`); continue; } checkTyped(t, `stage ${s.n} ${w}`); const out = render(t, `stage ${s.n} ${w}`); if (PREVIEW) console.log(`[${s.n}] ${w}: ${out}`); }
});
if ((steps.stages || []).length !== 10) E('steps: exactly 10 stages');
for (const p of PART.values()) if (p.onRover && !partStage.has(p.partId)) E(`on-rover part ${p.partId} is in no stage`);
for (const p of PART.values()) if (p.onRover && partStage.has(p.partId) && p.explode && p.explode.order !== partStage.get(p.partId)) E(`${p.partId}: explode.order ${p.explode.order} != stage ${partStage.get(p.partId)}`);
for (const w of wireIds) if (!wireStage.has(w)) E(`wire ${w} is in no stage`);

// ---------------- Rev C rules (design decision of 2026-11-30, docs/Design-Changes.md): brain, camera add-on, cap, bought-part data
{
  const RECS = new Map();
  for (const f of HAVE_RECORDS ? fs.readdirSync(path.join(ROOT, 'research')).filter((n) => /^records-.*\.json$/.test(n)) : []) { const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'research', f), 'utf8')); for (const r of j.records || j) RECS.set(r.id, r); }
  const LN = new Map((bom.lines || []).map((l) => [l.lineId, l]));
  const prefRec = (lineId) => { const l = LN.get(lineId); return l && (l.preferredRecordIds || []).length ? RECS.get(l.preferredRecordIds[0]) : null; };
  // R1: the brain is the owned DevKitC-1; the ESP32-S3 camera board and its parts are gone
  const br = PART.get('brain');
  if (!br || !br.owned || br.bomLineId !== 'devkitc' || !br.onRover || br.cameraAddOn) E('Rev C R1: brain must be the owned DevKitC-1 on the rover (owned, bomLineId devkitc, not a camera add-on)');
  for (const id of ['devkitc', 'camera', 'camera-lens']) if (PART.has(id)) E(`Rev C R1: part ${id} must be removed`);
  for (const p of PART.values()) if (p.key === 'esp32s3-cam-board') E(`Rev C R1: ${p.partId} is an ESP32-S3 camera board`);
  for (const l of bom.lines || []) if (l.key === 'esp32s3-cam-board') E(`Rev C R1: bom line ${l.lineId} buys an ESP32-S3 camera board`);
  // R2: camera add-on parts, line flags, stage and wiring (power only, from bank output 2)
  const cams = [...PART.values()].filter((p) => p.cameraAddOn);
  if (!cams.some((p) => /esp32-cam/.test(p.key || ''))) E('Rev C R2: no ESP32-CAM camera add-on part');
  const camStage = (steps.stages || []).find((s) => s.id === 'camera-phone');
  for (const p of cams) { if (p.onRover && !(camStage && camStage.partsAdded.includes(p.partId))) E(`Rev C R2: camera add-on part ${p.partId} is not added in the camera stage`); const l = LN.get(p.bomLineId); if (!l || !l.cameraAddOn) E(`Rev C R2: ${p.partId} is on a line not flagged cameraAddOn`); }
  const camIds = new Set(cams.map((p) => p.partId));
  for (const w of wiring.connections || []) {
    const touches = [w.from, w.to].some((e) => camIds.has(String(e).split('.')[0]));
    if (touches && !(w.kind === 'usb-lead' && w.net === 'CAM_USB')) E(`Rev C R2: ${w.id} wires the camera add-on (only its USB lead may touch it)`);
    if (w.net === 'CAM_USB' && [w.from, w.to].some((e) => !camIds.has(String(e).split('.')[0]))) E(`Rev C R2: ${w.id} joins the camera power to the rover`);
    if (w.kind === 'usb-lead') { const plug = [w.from, w.to].map((e) => PART.get(String(e).split('.')[0])).find((p) => p && p.isPlug); const need = w.runMm + (plug ? plug.sizeMm[2] : 0) + 20; if (!(w.lengthMm >= need)) E(`${w.id}: ${w.lengthMm} mm lead < run ${w.runMm} + plug + 20 = ${need} mm`); }
  }
  const pb = design.powerBudget || {};
  if (!(pb.loads || []).some((x) => x.output === 2 && x.cameraAddOn)) E('Rev C R2: the camera add-on load must sit on bank output 2');
  if (!design.firmware || !design.firmware.camera || !/esp32cam/.test(design.firmware.camera.fqbn || '')) E('Rev C R2: firmware.camera (AI-Thinker ESP32-CAM) missing');
  if (!(design.firmware && design.firmware.ap && design.firmware.ap.maxStations >= 2)) E('Rev C R2: the AP needs room for the phone and the camera (maxStations >= 2)');
  // cap: one number everywhere (design decision)
  const cap = design.cost && design.cost.capGBP;
  if (cap !== 60 || bom.rules.capGBP !== cap || !CHK['basket-core'] || CHK['basket-core'].max !== cap) E(`Rev C cap: cost.capGBP ${cap}, bom-spec.rules.capGBP ${bom.rules.capGBP}, checks.basket-core.max ${CHK['basket-core'] && CHK['basket-core'].max} must all be 60`);
  const ac = (design.cost.scenarios || []).find((s) => s.id === 'as-cited');
  if (!ac || ac.coreGBP > cap) E('Rev C cap: as-cited core over the cap');
  else if ((ac.totalGBP <= cap ? 'single' : 'camera-addon') !== (design.cost.cameraAddOn || {}).listMode) E('Rev C cap: cost.cameraAddOn.listMode disagrees with the as-cited totals');
  for (const l of design.cost.lines || []) if (!l.cameraAddOn && l.evidence !== 'V') Wn(`core line ${l.lineId}: preferred record ${l.recordId} is ${l.evidence} (Verified preferred)`);
  // R3: data follows the parts being bought
  const bb = PART.get('bb'); const rx = (r) => { const q = (bb.pins || []).find((x) => new RegExp(`^${r}\\d+$`).test(x.name)); return q ? q.local[0] : null; };
  if (!(rx('Rp') != null && rx('Rn') != null && rx('Rp') > 0 && rx('Rp') < rx('Rn'))) E('Rev C R3: right rails must follow the print (Rp inner, Rn outer)');
  if (!(rx('Lp') != null && rx('Ln') != null && rx('Lp') < rx('Ln'))) E('Rev C R3: left rails must follow the print (Lp outer, Ln inner)');
  const drv = PART.get('driver'); const lay = (prefRec('driver') || {}).pinLayoutFromPhoto;
  if (lay) {
    const pz = (n) => { const q = drv.pins.find((x) => x.name === n); return q ? q.local : null; };
    for (const [a, b] of lay.columns) { const A = pz(a), B = pz(b); if (!A || !B || Math.abs(A[2] - B[2]) > 0.01 || Math.sign(A[0]) === Math.sign(B[0])) E(`Rev C R3: driver pins ${a}/${b} are not a facing pair as on the bought board`); }
    for (const [n, lab] of Object.entries(lay.silkscreen || {})) { const q = drv.pins.find((x) => x.name === n); if (!q || q.label !== lab) E(`Rev C R3: driver pin ${n} label must be the silkscreen "${lab}"`); }
  } else if (HAVE_RECORDS) E('Rev C R3: the driver record has no pinLayoutFromPhoto to check against');
  const oledRec = prefRec('oled'); const order = (PART.get('oled').pins || []).map((q) => q.name).join(' ');
  if (HAVE_RECORDS && (!oledRec || !String(oledRec.specNotes || '').replace(/,/g, '').includes(order))) E(`Rev C R3: OLED pin order "${order}" is not the order stated on the bought listing ${oledRec && oledRec.id}`);
  if (!(design.build.shroudMm * Math.PI >= 2 * (10.2 + 5.8) + 3)) E(`Rev C R3: a ${design.build.shroudMm} mm shroud tube cannot pass a TCRT5000 head (about 32 mm round)`);
  const sheetRec = prefRec('sheet'); if (sheetRec && /ply/.test(sheetRec.key) !== /plywood/i.test(design.chassis.material)) E('Rev C R3: chassis.material must match the sheet being bought');
  for (const pl of design.chassis.plates || []) { const p = PART.get(pl.partId); if (p && p.key !== (LN.get('sheet') || {}).key) E(`Rev C R3: plate ${pl.plateId} key ${p.key} differs from the sheet line key`); }
  const leadRec = prefRec('power-lead'); if (leadRec && !/2 ?A/.test(`${leadRec.title} ${leadRec.specNotes}`)) Wn('power lead record does not state 2 A');
  const steps0 = (steps.stages || [])[0]; if (!steps0.stop.some((s) => s.limitRef === 'printed-pins')) E('Rev C R3: Stage 0 must keep a STOP box on the printed pin orders');
  for (const s of steps.stages || []) for (const t of [s.title, s.goal, ...s.steps, ...s.stop.flatMap((x) => [x.check, x.how, x.pass, x.fail])]) if (/S3-CAM|Plan C|camera board \(OV2640/i.test(t)) E(`stage ${s.n}: text still names the dropped S3 camera board / Plan C: "${t.slice(0, 60)}"`);
}

// ---------------- security: no credential values anywhere in data/
for (const f of fs.readdirSync(DATA_DIR)) {
  if (!f.endsWith('.json')) continue;
  const t = fs.readFileSync(path.join(DATA_DIR, f), 'utf8');
  if (/PIP_AP_PASSPHRASE\s*["']?\s*[:=]\s*["'][^"']{1,}["']/.test(t) || /"(password|passphrase|psk)"\s*:\s*"[^"]+"/i.test(t)) E(`data/${f}: looks like a credential value`);
}

// ---------------- report
if (warns.length) console.log('WARN\n  ' + warns.join('\n  '));
if (errs.length) { console.error('FAIL (' + errs.length + ')\n  ' + errs.join('\n  ')); process.exit(1); }
console.log(`PASS: ${PART.size} parts, ${wireIds.size} connections (${nJ} M-F jumpers), ${LINES.size} bom lines, ${(steps.stages || []).length} stages, ${Object.keys(CHK).length} checks.`);
