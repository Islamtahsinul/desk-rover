#!/usr/bin/env node
// Pip (DR-1) desk rover Build Guide: generator and checker for guide/**.
//
//   node guide/build-guide.mjs                          writes Build-Guide.html (project root) and guide/slots.json
//   node guide/build-guide.mjs --check                  builds in memory, runs every check, and confirms both files
//                                                       on disk are current (exit 0 = all passed)
//   node guide/build-guide.mjs --check --strict-figures also fails while a figure slot has no rendered image
//
// Inputs: guide/template.html (page shell + CSS), guide/stages/stage-<n>.json (STOP box placement, technique notes,
// extra items per stage), guide/pages/front.json + back.json (authored text), data/*.json (every number),
// diagrams/*.svg and templates/*.svg (embedded unchanged), docs/IDE-Settings.md (IDE pages), guide/figures/* (renders
// rendered from Rover-3D.html; see guide/slots.json). Placeholders: {{file.path|filter}}, file = design | wiring | steps
// | bomSpec | parts | tools | safety | guide | page, path grammar as docs/CONTRACTS-DATA.md 0.1. A placeholder that does
// not resolve stops the build. No browser is launched here: page fit is estimated; scripts/print-pdfs.mjs renders the PDF.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const ARGV = process.argv.slice(2);
const CHECK = ARGV.includes('--check');
const STRICT_FIG = ARGV.includes('--strict-figures');
const DEBUG = ARGV.includes('--debug');
const argValue = (name) => { const i = ARGV.indexOf(name); return i >= 0 && ARGV[i + 1] ? path.resolve(ARGV[i + 1]) : null; };
const DATA_DIR = argValue('--data');   // optional: read data/*.json from this folder (mutation tests)
const GUIDE_DIR = argValue('--guide'); // optional: read the guide sources (template, stages, pages) from this folder
const OUT_HTML = path.join(ROOT, 'Build-Guide.html');
const OUT_SLOTS = path.join(HERE, 'slots.json');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

const problems = [];
const warnings = [];
const fail = (m) => problems.push(m);
const warn = (m) => warnings.push(m);
const results = []; // [{id, ok, detail}]
const result = (id, ok, detail) => results.push({ id, ok, detail });
const PAGES = []; // filled in section 6: { id, kind, html, estH, ... }
let html = '';

// =====================================================================================================================
// 1. Load
// =====================================================================================================================
function readText(file, optional = false) {
  let p = path.join(ROOT, file);
  if (DATA_DIR && file.startsWith('data/')) p = path.join(DATA_DIR, file.slice(5));
  if (GUIDE_DIR && file.startsWith('guide/') && !file.startsWith('guide/figures/')) p = path.join(GUIDE_DIR, file.slice(6));
  if (!existsSync(p)) { if (!optional) fail(`missing file ${file}`); return null; }
  return readFileSync(p, 'utf8').replace(/^﻿/, '');
}
function readJson(file, optional = false) {
  const t = readText(file, optional);
  if (t == null) return null;
  try { return JSON.parse(t); } catch (e) { fail(`${file}: not valid JSON (${e.message})`); return null; }
}

const D = {
  design: readJson('data/design.json'),
  wiring: readJson('data/wiring.json'),
  steps: readJson('data/steps.json'),
  bomSpec: readJson('data/bom-spec.json'),
  parts: readJson('data/parts.json'),
  tools: readJson('data/tools.json'),
  safety: readJson('data/safety.json', true),
};
const DIAG = readJson('diagrams/diagrams.json', true);
const TPLMETA = readJson('templates/chassis-template.json', true);
const TEMPLATE = readText('guide/template.html');
const FRONT = readJson('guide/pages/front.json');
const BACK = readJson('guide/pages/back.json');
const IDE_MD = readText('docs/IDE-Settings.md', true);
if (problems.length) finish();

const { design, wiring, steps, bomSpec, parts, tools } = D;
const stages = steps.stages;
const EXTRA = new Map();
for (const st of stages) {
  const ex = readJson(`guide/stages/stage-${st.n}.json`);
  if (ex && (ex.n !== st.n || ex.id !== st.id)) fail(`guide/stages/stage-${st.n}.json: n/id ${ex.n}/${ex.id} do not match steps.json ${st.n}/${st.id}`);
  EXTRA.set(st.n, ex || { uses: [], stopAfter: {}, notes: [] });
}
if (problems.length) finish();

// schemas and revision
const SCHEMAS = { design: 'pip-design/1', wiring: 'pip-wiring/1', steps: 'pip-steps/1', bomSpec: 'pip-bomspec/1', parts: 'pip-parts/1', tools: 'pip-tools/1' };
const REV = design.meta.rev;
for (const [k, schema] of Object.entries(SCHEMAS)) {
  if (D[k].schema !== schema) fail(`data ${k}: schema "${D[k].schema}" is not "${schema}"`);
  if (!D[k].meta || D[k].meta.rev !== REV) fail(`data ${k}: rev "${D[k].meta && D[k].meta.rev}" is not the design rev "${REV}"`);
}
if (D.safety && D.safety.meta && D.safety.meta.rev !== REV) warn(`data/safety.json is rev ${D.safety.meta.rev}, design is rev ${REV}`);
result('data-revs', !problems.length, `all data files at rev ${REV}`);

const partById = new Map(design.parts.map((p) => [p.partId, p]));
const lineById = new Map(parts.lines.map((l) => [l.lineId, l]));
const bomById = new Map(bomSpec.lines.map((l) => [l.lineId, l]));
const toolById = new Map(tools.lines.map((t) => [t.toolId, t]));
const connById = new Map(wiring.connections.map((c) => [c.id, c]));
const plateById = new Map(design.chassis.plates.map((p) => [p.plateId, p]));
const checksData = design.checks;

// =====================================================================================================================
// 2. Placeholders and markup
// =====================================================================================================================
const G = {}; // computed values, filled in section 4 ({{guide.*}})
const PAGE_REFS = new Set();
const ROOTS = { design, wiring, steps, bomSpec, parts, tools, safety: D.safety, guide: G };
const NUMWORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const num = (v) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`"${v}" is not a number`); return n; };
const arr = (v) => { if (!Array.isArray(v)) throw new Error('not a list'); return v; };
const capFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const numWord = (n) => (Number.isInteger(n) && n >= 0 && n < NUMWORDS.length ? NUMWORDS[n] : String(n));
function dur(min) {
  const h = Math.floor(min / 60), m = Math.round(min - h * 60);
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
const FILTERS = {
  gbp: (v) => num(v).toFixed(2),
  int: (v) => String(Math.round(num(v))),
  dur: (v) => dur(num(v)),
  hours: (v) => String(Math.round(num(v) / 6) / 10),
  join: (v) => arr(v).join(', '),
  x: (v) => arr(v).join(' x '),
  range: (v) => { const a = arr(v); if (a.length !== 2) throw new Error('range needs two items'); return `${a[0]} to ${a[1]}`; },
  count: (v) => String(arr(v).length),
  word: (v) => numWord(num(v)),
  Word: (v) => capFirst(numWord(num(v))),
  lower: (v) => String(v).toLowerCase(),
};

function splitPath(p) {
  const segs = []; let cur = ''; let depth = 0;
  for (const ch of p) {
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    if (ch === '.' && depth === 0) { segs.push(cur); cur = ''; } else cur += ch;
  }
  segs.push(cur);
  return segs;
}
function getPath(rootObj, p) {
  let v = rootObj;
  for (const seg of splitPath(p)) {
    const m = seg.match(/^([^[\]]+)((?:\[[^\]]*\])*)$/);
    if (!m) throw new Error(`bad path segment "${seg}"`);
    if (v == null || typeof v !== 'object' || !(m[1] in v)) throw new Error(`no "${m[1]}"`);
    v = v[m[1]];
    for (const sel of m[2].match(/\[[^\]]*\]/g) || []) {
      const inner = sel.slice(1, -1);
      if (/^\d+$/.test(inner)) {
        if (!Array.isArray(v) || Number(inner) >= v.length) throw new Error(`no item ${inner}`);
        v = v[Number(inner)];
      } else {
        const eq = inner.indexOf('=');
        if (eq < 1 || !Array.isArray(v)) throw new Error(`bad selector ${sel}`);
        const f = inner.slice(0, eq), val = inner.slice(eq + 1);
        const hit = v.find((x) => x && String(x[f]) === val);
        if (hit === undefined) throw new Error(`no item with ${f}=${val}`);
        v = hit;
      }
    }
  }
  return v;
}
const TOKEN = /\{\{\s*([A-Za-z]+)\.([^{}|]+?)\s*(?:\|\s*([A-Za-z]+)\s*)?\}\}/g;
function tx(text, where) {
  if (text == null) return '';
  return String(text).replace(TOKEN, (all, file, p, filter) => {
    try {
      if (file === 'page') { PAGE_REFS.add(p); return `@@PAGE:${p}@@`; }
      if (!(file in ROOTS) || ROOTS[file] == null) throw new Error(`unknown file "${file}"`);
      const v = getPath(ROOTS[file], p);
      if (filter) {
        const f = FILTERS[filter];
        if (!f) throw new Error(`unknown filter "${filter}"`);
        return f(v);
      }
      if (v === null || v === undefined) throw new Error('the value is null');
      if (typeof v === 'object') throw new Error('the value is a list or object (add a filter)');
      return String(v);
    } catch (e) {
      fail(`unresolved placeholder ${all} in ${where}: ${e.message}`);
      return all;
    }
  });
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const typo = (t) => String(t).replace(/->/g, '→').replace(/>=/g, '≥').replace(/<=/g, '≤').replace(/\bGBP ?(?=\d)/g, '£');
// data text written for engineers: drop references to data paths and field names before the reader sees it
// (fix round: also a bracket that names a project file or script, for example "(scripts/check-design.mjs ...)")
// and internal review references ("fix round BUY-02; ", "QA finding ELEC-01 (blocker): "), which mean nothing to the reader
const cleanData = (t) => typo(String(t).replace(/\s*\((?:[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9-]+)+|[a-z]+[A-Z][A-Za-z0-9]*)(?:[:,][^)]*)?\)/g, '')
  .replace(/\s*\([^()]*(?:\b(?:scripts|data|docs|research|qa)\/|\.(?:mjs|json)\b)[^()]*\)/g, '')
  .replace(/\bfix round (?:[A-Z]+-\d+(?:\/[A-Z]+-\d+)*)[;:,]?\s*/g, '').replace(/\bQA finding [A-Z]+-\d+(?:\s*\([^)]*\))?:\s*/g, '')
  .replace(/\(\s*\)/g, '')).replace(/\s{2,}/g, ' ').trim();
function markup(plainText) {
  let h = esc(typo(plainText));
  h = h.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
  h = h.replace(/\[([^\]]+)\]\((#[a-z0-9-]+)\)/g, '<a class="xref" href="$2">$1</a>');
  return h;
}
const T = (text, where) => markup(tx(text, where)); // placeholders, then markup
const plain = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, 'x').replace(/@@PAGE:[a-z0-9-]+@@/g, '00')
  .replace(/\*\*/g, '').replace(/`/g, '').replace(/\[([^\]]+)\]\(#[a-z0-9-]+\)/g, '$1');

// =====================================================================================================================
// 3. Page-fit estimates (no browser here). Widths follow Segoe UI closely enough to catch an overflowing page.
// =====================================================================================================================
const PT = 25.4 / 72;
// Segoe UI advance widths (em), rounded up a little; anything unknown counts as wide.
const EM = {
  a: 0.53, b: 0.58, c: 0.47, d: 0.58, e: 0.53, f: 0.31, g: 0.58, h: 0.56, i: 0.25, j: 0.25, k: 0.5, l: 0.25, m: 0.85,
  n: 0.56, o: 0.58, p: 0.58, q: 0.58, r: 0.36, s: 0.43, t: 0.34, u: 0.56, v: 0.48, w: 0.71, x: 0.47, y: 0.48, z: 0.44,
  A: 0.67, B: 0.61, C: 0.66, D: 0.75, E: 0.54, F: 0.51, G: 0.74, H: 0.77, I: 0.3, J: 0.39, K: 0.62, L: 0.49, M: 0.94,
  N: 0.79, O: 0.81, P: 0.59, Q: 0.81, R: 0.63, S: 0.56, T: 0.57, U: 0.75, V: 0.66, W: 0.99, X: 0.63, Y: 0.6, Z: 0.6,
  ' ': 0.28, '.': 0.25, ',': 0.22, ':': 0.25, ';': 0.25, '!': 0.27, '?': 0.43, "'": 0.2, '"': 0.36, '(': 0.31, ')': 0.31,
  '[': 0.31, ']': 0.31, '-': 0.39, '–': 0.5, '/': 0.4, '+': 0.69, '=': 0.69, '%': 0.83, '£': 0.58, '×': 0.69, '·': 0.25, '&': 0.84,
};
function chEm(c) { if (c in EM) return EM[c]; if (c >= '0' && c <= '9') return 0.58; return 0.7; }
function textW(s, pt, bold = false) { let e = 0; for (const c of String(s)) e += chEm(c); return e * pt * PT * (bold ? 1.06 : 1) * 1.02; }
function nLines(text, wMm, pt, bold = false) {
  const t = plain(text).trim();
  if (!t) return 0;
  const sp = textW(' ', pt, bold);
  let lines = 1; let cur = 0;
  for (const w of t.split(/\s+/)) {
    let ww = textW(w, pt, bold);
    if (cur > 0 && cur + sp + ww <= wMm) { cur += sp + ww; continue; }
    if (cur > 0) lines++;
    while (ww > wMm) { lines++; ww -= wMm; }
    cur = ww;
  }
  return lines;
}
const LH = (pt, f = 1.3) => pt * PT * f;
const CONTENT = { w: 190, h: 272 }; // inside the page padding, above the footer
const FILL = 0.96; // pages are filled to this share of CONTENT.h: room for the estimate's error
const BAND = { gap: 3.4, minH: 30, maxH: 66, listPt: 8, listLh: 1.3 };
// stage layouts, tried in order until the page fits: density index, figure width, map thumbnail width (mm)
// (fix round 2026-11-30: d5 and the 40 mm figure are a last resort for the longer Rev C fix-round step texts)
const LAYOUTS = [
  { d: 0, fig: 76, thumb: 29.5 }, { d: 1, fig: 76, thumb: 29.5 }, { d: 1, fig: 62, thumb: 27 }, { d: 2, fig: 62, thumb: 27 },
  { d: 2, fig: 52, thumb: 25 }, { d: 3, fig: 52, thumb: 25 }, { d: 3, fig: 44, thumb: 23 }, { d: 4, fig: 44, thumb: 23 }, { d: 4, fig: 40, thumb: 22 },
];
const STAGE_HDR_H = 26.6;
const DOHD_H = 5.4;
const STOP_CHROME = 4.6; // border + padding + list-item margins of one STOP box (mm)
const NOTE_CHROME = 3.8;
const DENSITY = [
  { cls: 'd1', step: 9.8, stop: 8.9, note: 8.7, lh: 1.33, gap: 1.0, slh: 1.26 },
  { cls: 'd2', step: 9.3, stop: 8.5, note: 8.3, lh: 1.3, gap: 0.8, slh: 1.24 },
  { cls: 'd3', step: 8.8, stop: 8.1, note: 7.9, lh: 1.27, gap: 0.65, slh: 1.22 },
  { cls: 'd4', step: 8.5, stop: 7.8, note: 7.7, lh: 1.24, gap: 0.5, slh: 1.2 },
  { cls: 'd5', step: 8.2, stop: 7.6, note: 7.5, lh: 1.21, gap: 0.4, slh: 1.18 },
];
const DENSITY_CSS = DENSITY.map((d) => `  .page.${d.cls} ol.do > li.s { font-size: ${d.step}pt; line-height: ${d.lh}; margin-bottom: ${d.gap}mm; }
  .page.${d.cls} .stop { font-size: ${d.stop}pt; line-height: ${d.slh}; }
  .page.${d.cls} .note { font-size: ${d.note}pt; line-height: ${d.slh}; }`).join('\n');

// =====================================================================================================================
// 4. Computed values ({{guide.*}}) and data cross-checks
// =====================================================================================================================
G.code = String(design.meta.project || '').split(' ')[0];
G.rev = REV;
G.revDate = design.meta.revDate || design.meta.runDate;
G.stageCount = stages.length;
G.lastStage = stages[stages.length - 1].n;
G.totalTimeMin = stages.reduce((a, s) => a + s.timeMin, 0);
if (steps.meta.totalTimeMin !== G.totalTimeMin) warn(`steps.meta.totalTimeMin ${steps.meta.totalTimeMin} differs from the stage sum ${G.totalTimeMin}`);
G.edgeSensors = design.parts.filter((p) => p.bomLineId === 'edge-sensors' && p.onRover).length;
G.edgeWord = capFirst(numWord(G.edgeSensors));
const pricedChosen = [...parts.lines, ...tools.lines].filter((l) => !l.owned && l.chosen && l.chosen.checkedOn).map((l) => l.chosen.checkedOn).sort();
G.pricesChecked = pricedChosen.length ? (pricedChosen[0] === pricedChosen.at(-1) ? pricedChosen[0] : `${pricedChosen[0]} to ${pricedChosen.at(-1)}`) : design.meta.runDate;
const PT_ = parts.totals;
G.capGBP = PT_.capGBP;
G.coreGBP = PT_.coreGBP.toFixed(2);
G.cameraGBP = PT_.cameraAddOnGBP.toFixed(2);
G.toolsGBP = tools.totals.totalGBP.toFixed(2);
G.capSpareGBP = (PT_.capGBP - PT_.coreGBP).toFixed(2);
const capValues = { 'parts.totals.capGBP': PT_.capGBP, 'design.checks.basket-core.max': checksData['basket-core'] && checksData['basket-core'].max, 'bomSpec.rules.capGBP': bomSpec.rules.capGBP, 'design.cost.capGBP': design.cost.capGBP };
const capSet = new Set(Object.values(capValues));
if (capSet.size !== 1) fail(`the parts cap differs across the data: ${JSON.stringify(capValues)}`);
result('one-cap', capSet.size === 1, `cap £${PT_.capGBP} in parts, checks, bom-spec and cost`);

// printed pin rows (the s0-pins chart): label without its remark in brackets
const pinLabel = (pin) => String(pin.label || pin.name).replace(/\s*\(.*\)\s*$/, '');
function pinRow(partId, row) {
  const p = partById.get(partId);
  if (!p) { fail(`pin chart: no part ${partId}`); return []; }
  return (p.pins || []).filter((q) => !row || q.row === row).map(pinLabel);
}
const PIN_CHART = [
  { id: 'oled', title: 'OLED', pins: pinRow('oled') },
  { id: 'driver-a', title: 'Driver, row A', pins: pinRow('driver', 'A') },
  { id: 'driver-b', title: 'Driver, row B', pins: pinRow('driver', 'B') },
  { id: 'tof', title: 'ToF (VL53L0X)', pins: pinRow('tof') },
  { id: 'edge', title: 'Edge sensor (any one)', pins: pinRow('cliff-fl') },
];
G.pins = { oled: PIN_CHART[0].pins.join(' '), driverA: PIN_CHART[1].pins.join(' '), driverB: PIN_CHART[2].pins.join(' '), tof: PIN_CHART[3].pins.join(' '), edge: PIN_CHART[4].pins.join(' ') };
G.printedPins = PIN_CHART.reduce((a, r) => a + r.pins.length, 0);
const pp = checksData['printed-pins'];
result('pin-chart', !!pp && pp.min === G.printedPins && pp.max === G.printedPins, `pin chart lists ${G.printedPins} printed names; checks.printed-pins = ${pp && pp.min}`);
if (!pp || pp.min !== G.printedPins) fail(`pin chart has ${G.printedPins} names but design.checks.printed-pins is ${pp && pp.min}`);

// sums: the shopping list must add up to the totals it prints
const coreLines = parts.lines.filter((l) => !l.owned && !l.cameraAddOn);
const camLines = parts.lines.filter((l) => !l.owned && l.cameraAddOn);
const ownedLines = parts.lines.filter((l) => l.owned);
const boughtTools = tools.lines.filter((t) => !t.owned);
const ownedTools = tools.lines.filter((t) => t.owned);
const round2 = (v) => Math.round(v * 100) / 100;
const shops = PT_.byShop;
const coreSum = round2(coreLines.reduce((a, l) => a + l.chosen.priceGBP, 0) + shops.reduce((a, s) => a + (s.coreDeliveryGBP || 0), 0));
const camSum = round2(camLines.reduce((a, l) => a + l.chosen.priceGBP, 0) + shops.reduce((a, s) => a + (s.cameraDeliveryGBP || 0), 0));
const toolSum = round2(boughtTools.reduce((a, t) => a + t.chosen.priceGBP, 0) + (tools.totals.deliveryGBP || 0));
const sumsOk = Math.abs(coreSum - PT_.coreGBP) < 0.005 && Math.abs(camSum - PT_.cameraAddOnGBP) < 0.005 && Math.abs(toolSum - tools.totals.totalGBP) < 0.005;
if (!sumsOk) fail(`shopping sums do not match the totals: core ${coreSum} vs ${PT_.coreGBP}, camera ${camSum} vs ${PT_.cameraAddOnGBP}, tools ${toolSum} vs ${tools.totals.totalGBP}`);
result('sums', sumsOk, `core £${coreSum}, camera add-on £${camSum}, tools £${toolSum} add up line by line`);
if (PT_.coreGBP > PT_.capGBP) warn(`the core basket £${PT_.coreGBP} is over the £${PT_.capGBP} cap`);

// Fix round 2026-11-30 (USER-11, BUY-05, USER-23): the two conditions behind the core total, from data.
// (1) sale prices: lines whose card shows a struck (pre-sale) price, and the parts.json "sale-ends" scenario;
// (2) the Kitronik parts ride on the tools order: on their own they would also pay the tools order's delivery.
const money2 = (v) => Number(v).toFixed(2);
const scenario = (id) => (PT_.scenarios || []).find((s) => s.id === id) || null;
const saleEnds = scenario('sale-ends');
const onSale = (l) => Number.isFinite(l.chosen.struckPriceGBP) && l.chosen.struckPriceGBP > l.chosen.priceGBP;
G.saleLines = coreLines.filter(onSale).length;
G.saleEndsCoreGBP = saleEnds ? money2(saleEnds.coreGBP) : null;
G.saleEndsCameraGBP = saleEnds ? money2(saleEnds.cameraAddOnGBP) : null;
if (G.saleLines && !saleEnds) fail('parts.json has sale prices but no "sale-ends" scenario: the order-day notes need it');
if (saleEnds && !(saleEnds.coreGBP > PT_.capGBP)) fail(`front.json saleNote says the sale-ends core (£${saleEnds.coreGBP}) is over the cap (£${PT_.capGBP}): it is not; reword the note`);
const TT_ = tools.totals;
const kitronikRide = TT_.partsOnThisOrderGBP > 0 && shops.some((s) => s.shop === TT_.shop && s.coreLines > 0);
G.kitronikAloneExtraGBP = kitronikRide ? money2(TT_.deliveryGBP) : null;
G.coreWithoutToolsOrderGBP = kitronikRide ? money2(PT_.coreGBP + TT_.deliveryGBP) : null;
if (kitronikRide && !(PT_.coreGBP + TT_.deliveryGBP > PT_.capGBP)) fail(`front.json kitronikNote says the parts-only ${TT_.shop} order puts the core over the cap: it does not (£${money2(PT_.coreGBP + TT_.deliveryGBP)}); reword the note`);
const camSet = camLines.find((l) => l.lineId === 'camera') || camLines[0] || null;
G.camSetGBP = camSet ? money2(camSet.chosen.priceGBP) : null;
G.camSetWasGBP = camSet && onSale(camSet) ? money2(camSet.chosen.struckPriceGBP) : null;
// parcels: one per shop order, plus one per seller-shipped line (its own parcel, not the Choice parcel)
const parcelsOf = (lines) => new Set(lines.map((l) => (l.chosen.sellerShipped ? `seller:${l.lineId}` : l.chosen.shop))).size;
G.coreParcels = parcelsOf(coreLines);
G.allParcels = parcelsOf([...coreLines, ...camLines]);
if (G.allParcels !== PT_.parcels) warn(`parcels: the guide counts ${G.allParcels} (core ${G.coreParcels}), parts.json totals.parcels says ${PT_.parcels}`);
// delivery times: the basket's shop file (research/basket-shops.json "days"); shown as the shops' own figures
const SHOPFACTS = readJson(existsSync(path.join(ROOT, 'data/shops.json')) ? 'data/shops.json' : 'research/basket-shops.json', true);
G.days = new Map();
if (SHOPFACTS && SHOPFACTS.shops) for (const s of shops) { const d = (SHOPFACTS.shops[s.shop] || {}).days; if (d) G.days.set(s.shop, String(d).replace(/^(\d+-\d+)(?! ?days?\b)/, '$1 days')); }
if (kitronikRide && SHOPFACTS && SHOPFACTS.shops && SHOPFACTS.shops[TT_.shop] && Number.isFinite(SHOPFACTS.shops[TT_.shop].sheetOrderGBP)) {
  const kit = shops.find((s) => s.shop === TT_.shop);
  const want = SHOPFACTS.shops[TT_.shop].sheetOrderGBP, got = round2((kit.coreDeliveryGBP || 0) + TT_.deliveryGBP);
  if (Math.abs(want - got) > 0.005) warn(`${TT_.shop} order delivery: parts £${kit.coreDeliveryGBP} + tools £${TT_.deliveryGBP} = £${got}, research/basket-shops.json says £${want}`);
}
G.benchLinks = (wiring.benchSetup && wiring.benchSetup.links || []).length;

// =====================================================================================================================
// 5. Components
// =====================================================================================================================
const money = (v) => Number(v).toFixed(2);
const TAG_TITLE = { V: 'Verified price', B: 'Unverified price', X: 'Check manually' };
// owned: true lines and tools are priced 0 and are not included in the price (you may already have them)
const BRAND = 'Pip (DR-1) desk rover';
const OWN_MARK = ' (not included)';
const ownName = (n) => String(n).replace(/\s*\((?:not included|yours)\)/gi, '').replace(/\((?:not included|your)[;,]?\s+/i, '(').trim();
const tag = (ev) => (ev === 'owned' ? '<span class="tag own">not included</span>' : `<span class="tag ${esc(ev)}" title="${esc(TAG_TITLE[ev] || ev)}">${esc(ev)}</span>`);
const LINKS = []; // every shop link rendered: {kind, id, href}
function shopLink(kind, id, url) {
  if (!url) return '';
  LINKS.push({ kind, id, href: url });
  // fix round (USER-23): an AliExpress link prints its full item number (on paper: aliexpress.com/item/<number>.html)
  const ali = String(url).match(/aliexpress\.com\/item\/(\d+)\.html/i);
  let shown = ali ? `item ${ali[1]}` : url.replace(/^https?:\/\/(www\.)?/, '').replace(/\?.*$/, '').replace(/\.html$/, '').replace(/\/products\//, '/').replace(/\/item\//, '/');
  if (shown.length > 46) shown = shown.slice(0, 45) + '…';
  return `<a class="lnk" href="${esc(url)}" target="_blank" rel="noopener noreferrer" data-link="${kind}:${esc(id)}">${esc(shown)}</a>`;
}
const swatch = (colour) => `<i class="sw" style="background:${esc((wiring.colours || {})[colour] || '#fff')}"></i>`;

// Tables: one source of truth for column widths, used by the browser (col widths) and by the page-fit estimate.
function makeTable({ cols, head, rows, pt = 8.1, cls = '' }) {
  const width = (i, span = 1) => cols.slice(i, i + span).reduce((a, c) => a + c.w, 0);
  const rowH = (r) => {
    if (r.h) return r.h;
    let i = 0; let max = 1;
    for (const c of r.cells) {
      const span = c.span || 1;
      const w = width(i, span) - 2.9;
      let ln = 0;
      for (const m of c.measure || [{ text: c.text != null ? c.text : plain(c.html || ''), pt: c.pt || pt, bold: c.bold }]) ln += nLines(m.text, w, m.pt || pt, m.bold) * ((m.pt || pt) / pt);
      max = Math.max(max, ln);
      i += span;
    }
    return max * LH(pt, 1.28) + 1.3;
  };
  const headH = head ? LH(6.9, 1.28) * Math.max(...head.map((h, i) => nLines(h, cols[i].w - 2.9, 6.9, true))) + 1.3 : 0;
  const colgroup = `<colgroup>${cols.map((c) => `<col style="width:${c.w}mm">`).join('')}</colgroup>`;
  const headHtml = head ? `<thead><tr>${head.map((h, i) => `<th${cols[i].cls ? ` class="${cols[i].cls}"` : ''}>${h}</th>`).join('')}</tr></thead>` : '';
  const rowHtml = (r) => {
    let i = 0;
    const cells = r.cells.map((c) => {
      const span = c.span || 1;
      const cl = c.cls != null ? c.cls : (span === 1 ? cols[i].cls : '');
      i += span;
      return `<td${span > 1 ? ` colspan="${span}"` : ''}${cl ? ` class="${cl}"` : ''}>${c.html != null ? c.html : esc(typo(c.text))}</td>`;
    }).join('');
    return `<tr${r.cls ? ` class="${r.cls}"` : ''}${r.attrs || ''}>${cells}</tr>`;
  };
  const render = (subset) => `<table class="t ${cls}">${colgroup}${headHtml}<tbody>${subset.map(rowHtml).join('')}</tbody></table>`;
  const heights = rows.map(rowH);
  return {
    rows, heights, headH,
    h: headH + heights.reduce((a, b) => a + b, 0) + 3.0,
    html: render(rows),
    // split into chunks that fit `first` mm, then `rest` mm per page (header repeated)
    chunks(first, rest) {
      const out = []; let cur = []; let curH = headH + 3.0; let lim = first;
      rows.forEach((r, k) => {
        if (cur.length && curH + heights[k] > lim) { out.push(cur); cur = []; curH = headH + 3.0; lim = rest; }
        cur.push(r); curH += heights[k];
      });
      if (cur.length) out.push(cur);
      return out.map((sub) => ({ html: render(sub), h: headH + 3.0 + sub.reduce((a, r) => a + heights[rows.indexOf(r)], 0) }));
    },
  };
}
const block = (html, h) => ({ html, h });
// an id goes on the h2 itself (an empty span inside the flex h2 added a gap after its orange bar)
const h2 = (text, id = null) => ({ ...block(`<h2${id ? ` id="${id}"` : ''}>${text}</h2>`, LH(11, 1.15) + 3.6), keep: true });
const para = (html, pt = 9.4, w = CONTENT.w, cls = '') => block(`<p${cls ? ` class="${cls}"` : ''}>${html}</p>`, nLines(html, w, pt) * LH(pt, 1.34) + 1.6);
function rulesList(items, kind = '', pt = 8.6, w = CONTENT.w) {
  const html = `<ul class="rules ${kind}">${items.map((t) => `<li>${t}</li>`).join('')}</ul>`;
  return block(html, items.reduce((a, t) => a + nLines(t, w - 4.2, pt) * LH(pt, 1.34) + 0.9, 0) + 2);
}
// Checkbox lists (ul.items): since the fix round each item (box + label) is one inline-block, so a box never ends a
// line without its label; a label longer than the line wraps inside its own block. Lines are counted the same way.
const ITEM_EXTRA_MM = 2.5 + 1.1 + 2; // the box, its gap and the item's right margin (guide/template.html .items li)
function itemLines(labels, wMm, pt) {
  let lines = 0; let cur = 0;
  for (const raw of labels) {
    const t = plain(raw).trim();
    const w = textW(t, pt) + ITEM_EXTRA_MM;
    if (w <= wMm) {
      if (cur > 0 && cur + w > wMm) { lines++; cur = 0; }
      cur += w;
    } else {
      if (cur > 0) lines++;
      lines += nLines(t, wMm - ITEM_EXTRA_MM, pt);
      cur = 0;
    }
  }
  return lines + (cur > 0 ? 1 : 0);
}
function checkList(items, pt = 9, w = CONTENT.w, attrs = () => '') {
  const html = `<ul class="check">${items.map((t, i) => `<li${attrs(i)}>${t}</li>`).join('')}</ul>`;
  return block(html, items.reduce((a, t) => a + nLines(t, w - 7, pt) * LH(pt, 1.34) + 1.4, 0) + 2);
}
function noteBox(kind, title, html, pt = 8.6, w = CONTENT.w) {
  const k = { tip: 'Tip', warn: 'Careful', hold: 'Wait' }[kind] || 'Note';
  const inner = `<span class="k">${k}</span>${title ? `<b>${esc(title)}.</b> ` : ''}${html}`;
  return block(`<div class="note ${kind}">${inner}</div>`, nLines(`${k} ${title || ''} ${html}`, w - 3.2 - 4.8, pt) * LH(pt, 1.28) + 2.0);
}
function pageHeader(kicker, title, metaHtml = '') {
  return block(`<header class="ph"><div><div class="k">${kicker}</div><h1>${title}</h1></div><div class="meta">${metaHtml}</div></header>`, 20.5);
}
// Footer: two rows that never wrap (fix round, USER-30); the second row carries the contact line (USER-32).
const footHtml = (n, total) => `<footer class="foot"><span><b>${esc(design.meta.name)} ${esc(G.code)}</b> · Build Guide · Rev ${esc(REV)} · p. ${n} of ${total}</span>`
  + `<span>Core <b>£${G.coreGBP}</b> incl. delivery (cap £${esc(G.capGBP)}) · Camera add-on £${G.cameraGBP} · Tools £${G.toolsGBP}</span>`
  + `<span>${esc(FRONT.overview.footContact)} (p. ${pageRef('overview')})</span>`
  + `<span>Prices checked ${esc(G.pricesChecked)} – check before you buy</span></footer>`;

// Figure slots (renders from Rover-3D.html) -----------------------------------------------------------------------
const SLOTS = [];
const FIG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'svg'];
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
function findFigure(slotId) {
  for (const ext of FIG_EXT) {
    const f = `guide/figures/${slotId}.${ext}`;
    if (existsSync(path.join(ROOT, f))) return { file: f, ext };
  }
  return null;
}
// height of a figure caption (.fig .cap: 6.8 pt, padding 0.7 mm, a top rule) at a figure width: a drawn figure
// keeps its bottom labels clear of the caption (fix round: at 40 mm wide the bank box caption takes two lines)
const capH = (caption, wMm) => nLines(plain(tx(caption, 'caption')), wMm - 3.2, 6.8) * LH(6.8, 1.25) + 1.8;
function figureSlot({ id, pageId, wMm, hMm, caption, view, step, fallbackHtml, note, render = true }) {
  const found = findFigure(id);
  SLOTS.push({ id, pageId, file: found ? found.file : `guide/figures/${id}.png`, status: found ? 'filled' : (fallbackHtml ? (render ? 'drawn-fallback' : 'drawn') : 'missing'), needsRender: render && !found,
    widthMm: round2(wMm), heightMm: round2(hMm), px: [Math.round(wMm / 25.4 * 200), Math.round(hMm / 25.4 * 200)], step, view, caption, note });
  const cap = caption ? `<span class="cap">${caption}</span>` : '';
  if (found) {
    const buf = readFileSync(path.join(ROOT, found.file));
    const uri = `data:${MIME[found.ext]};base64,${buf.toString('base64')}`;
    return `<div class="fig" data-slot="${id}" style="width:${wMm.toFixed(1)}mm;height:${hMm.toFixed(1)}mm"><img src="${uri}" alt="${esc(plain(caption || id))}">${cap}</div>`;
  }
  if (fallbackHtml) return `<div class="fig" data-slot="${id}" data-fallback="drawn" style="width:${wMm.toFixed(1)}mm;height:${hMm.toFixed(1)}mm">${fallbackHtml}${cap}</div>`;
  return `<div class="fig empty" data-slot="${id}" data-missing="1" style="width:${wMm.toFixed(1)}mm;height:${hMm.toFixed(1)}mm"><div class="ph3"><b>See it in 3D</b>Open Rover-3D.html and pick Stage ${esc(step)}.</div>${cap}</div>`;
}

// Embedded SVG (diagrams and templates): ids prefixed so several files can share one page ------------------------
const SYMBOLS = [];
function loadSvg(file, prefix) {
  const s = readText(file, true);
  if (!s) return null;
  const m = s.replace(/<\?xml[^>]*\?>\s*/, '').replace(/<!DOCTYPE[^>]*>\s*/i, '').match(/<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/);
  if (!m) { fail(`${file}: no <svg> root`); return null; }
  const attrs = m[1]; let body = m[2];
  if (/<script\b|<foreignObject\b|\son[a-z]+\s*=/i.test(body)) fail(`${file}: active content inside the SVG`);
  if (/\s(?:href|xlink:href|src)\s*=\s*["'](?!#)/i.test(body)) fail(`${file}: the SVG refers to an outside file`);
  if (/url\(\s*['"]?(?!#)/i.test(body) || /@import/i.test(body)) fail(`${file}: the SVG refers to an outside file`);
  for (const idm of [...new Set([...body.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]))]) {
    body = body.split(`id="${idm}"`).join(`id="${prefix}-${idm}"`).split(`url(#${idm})`).join(`url(#${prefix}-${idm})`).split(`href="#${idm}"`).join(`href="#${prefix}-${idm}"`);
  }
  const title = ((body.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '').trim();
  body = body.replace(/<title>[\s\S]*?<\/title>\s*/, '').replace(/<desc>[\s\S]*?<\/desc>\s*/, '');
  const vb = (attrs.match(/viewBox="([^"]+)"/) || [])[1] || '0 0 210 297';
  const ff = (attrs.match(/font-family="([^"]+)"/) || [])[1];
  const rev = (s.match(/Rev ([A-Z])\b/) || [])[1] || null;
  return { file, vb, ff, body, title, rev };
}
function addSymbol(svg, symId) {
  SYMBOLS.push(`<symbol id="${symId}" viewBox="${svg.vb}"><g${svg.ff ? ` font-family="${svg.ff}"` : ''}>${svg.body}</g></symbol>`);
  return symId;
}

// Generated figures (drawn here from data) -------------------------------------------------------------------------
const f1 = (v) => (Math.round(v * 100) / 100).toString();
function bankBoxSvg(wMm, hMm) {
  const c = (id) => checksData[id] || {};
  const L = c('bank-length').max, Wd = c('bank-width').max, Tmax = c('bank-thickness').max, Tmin = c('bank-thickness').min, M = c('bank-mass').max;
  const c30 = Math.cos(Math.PI / 6);
  const P = (x, y, z) => [(x - y) * c30, (x + y) * 0.5 - z];
  const pts = []; for (const x of [0, L]) for (const y of [0, Wd]) for (const z of [0, Tmax]) pts.push(P(x, y, z));
  const minX = Math.min(...pts.map((p) => p[0])), maxX = Math.max(...pts.map((p) => p[0])), minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
  // label size (mm) for the figure width; narrow figures shrink it so the longest label line still fits (fix round)
  const longest = Math.max(`L up to ${L} mm · W up to ${Wd} mm`.length, `T ${Tmin} to ${Tmax} mm · at most ${M} g`.length);
  const fs = Math.min(3, Math.max(2.3, wMm / 19), (wMm - 4) / (longest * 0.56));
  const padX = 5, padT = 4 + fs * 1.6, padB = fs * 2.9 + 3;
  const s = Math.min((wMm - 2 * padX) / (maxX - minX), (hMm - padT - padB) / (maxY - minY));
  const ox = padX + ((wMm - 2 * padX) - (maxX - minX) * s) / 2 - minX * s, oy = padT - minY * s;
  const Q = (x, y, z) => { const p = P(x, y, z); return [ox + p[0] * s, oy + p[1] * s]; };
  const poly = (list, fill, extra = '') => `<polygon points="${list.map((q) => q.map(f1).join(',')).join(' ')}" fill="${fill}" ${extra}/>`;
  const top = [Q(0, 0, Tmax), Q(L, 0, Tmax), Q(L, Wd, Tmax), Q(0, Wd, Tmax)];
  const sideA = [Q(0, Wd, 0), Q(L, Wd, 0), Q(L, Wd, Tmax), Q(0, Wd, Tmax)];
  const sideB = [Q(L, 0, 0), Q(L, Wd, 0), Q(L, Wd, Tmax), Q(L, 0, Tmax)];
  const dash = 'stroke="#FF6B35" stroke-width="0.45" stroke-dasharray="1.4 0.9" stroke-linejoin="round"';
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const letter = (q, t, dx, dy) => `<circle cx="${f1(q[0] + dx)}" cy="${f1(q[1] + dy)}" r="${f1(fs * 0.62)}" fill="#15191F"/><text x="${f1(q[0] + dx)}" y="${f1(q[1] + dy + fs * 0.33)}" text-anchor="middle" font-size="${f1(fs * 0.85)}" font-weight="700" fill="#FFFFFF">${t}</text>`;
  const a = mid(Q(0, Wd, 0), Q(L, Wd, 0)), b = mid(Q(L, Wd, 0), Q(L, 0, 0)), v = mid(Q(L, Wd, 0), Q(L, Wd, Tmax));
  const y1 = hMm - fs * 1.75 - 1.2, y2 = hMm - 1.4;
  return `<svg viewBox="0 0 ${f1(wMm)} ${f1(hMm)}" xmlns="http://www.w3.org/2000/svg" font-family="Bahnschrift, 'Segoe UI', Arial, sans-serif" role="img" aria-label="Bank size limits" style="height:${f1(hMm)}mm">
<rect width="${f1(wMm)}" height="${f1(hMm)}" fill="#FFFFFF"/>
<text x="2.4" y="${f1(fs + 1.6)}" font-size="${f1(fs)}" font-weight="700">YOUR BANK MUST FIT</text>
${poly(sideA, '#E9EBEE', dash)}${poly(sideB, '#DADDE2', dash)}${poly(top, '#F5F6F7', dash)}
${letter(a, 'L', -fs * 0.9, fs * 1.2)}${letter(b, 'W', fs * 0.9, fs * 1.2)}${letter(v, 'T', fs * 1.3, 0)}
<text x="2.4" y="${f1(y1)}" font-size="${f1(fs)}" font-weight="700">L up to ${esc(L)} mm · W up to ${esc(Wd)} mm</text>
<text x="2.4" y="${f1(y2)}" font-size="${f1(fs)}" font-weight="700">T ${esc(Tmin)} to ${esc(Tmax)} mm · at most ${esc(M)} g</text>
</svg>`;
}
function frontViewSvg(wMm, hMm) {
  const env = design.envelope;
  const Wt = env.footprintMm.x, Ht = env.heightMm;
  const padL = 10, padR = 6, padT = 5, padB = 10;
  const s = Math.min((wMm - padL - padR) / Wt, (hMm - padT - padB) / Ht);
  const cx = padL + (wMm - padL - padR) / 2, gy = hMm - padB;
  const X = (x) => cx - x * s; // front view: Pip's right side is on your left
  const Y = (y) => gy - y * s;
  const shapes = [];
  const rect = (x0, x1, y0, y1, fill, extra = '') => `<rect x="${f1(Math.min(X(x0), X(x1)))}" y="${f1(Y(Math.max(y0, y1)))}" width="${f1(Math.abs(x1 - x0) * s)}" height="${f1(Math.abs(y1 - y0) * s)}" fill="${fill}" stroke="#15191F" stroke-width="0.3" ${extra}/>`;
  const box = (p) => { const [x, y, z] = p.position; const [a, b, c] = p.sizeMm; return { x0: x - a / 2, x1: x + a / 2, y0: y - b / 2, y1: y + b / 2, zf: z + c / 2 }; };
  const add = (zf, svg) => shapes.push({ zf, svg });
  for (const id of ['lid', 'base']) {
    const pl = plateById.get(id); const prt = partById.get(id); if (!pl || !prt) continue;
    const us = pl.outline.map((q) => q[0]), vs = pl.outline.map((q) => q[1]);
    const y0 = pl.frame.originMm[1];
    add(pl.frame.originMm[2] + Math.max(...vs), rect(Math.min(...us), Math.max(...us), y0, y0 + design.chassis.thicknessMm, prt.colour || '#D8B98A'));
  }
  for (const id of ['wheel-l', 'wheel-r']) { const p = partById.get(id); if (!p) continue; const b = box(p); add(b.zf, rect(b.x0, b.x1, b.y0, b.y1, p.colour || '#1B1B1B', 'rx="1"')); }
  for (const id of ['cliff-fl', 'cliff-fr']) { const p = partById.get(id); if (!p) continue; const b = box(p); add(b.zf, rect(b.x0, b.x1, b.y0, b.y1, p.colour || '#1F4FA8')); }
  for (const id of ['head', 'bumper']) {
    const pl = plateById.get(id); const prt = partById.get(id); if (!pl || !prt) continue;
    const [ox, oy, oz] = pl.frame.originMm;
    const pts = pl.outline.map((q) => `${f1(X(ox + q[0]))},${f1(Y(oy + q[1]))}`).join(' ');
    add(oz + design.chassis.thicknessMm, `<polygon points="${pts}" fill="${prt.colour || '#D8B98A'}" stroke="#15191F" stroke-width="0.35" stroke-linejoin="round"/>`);
  }
  const oled = partById.get('oled');
  if (oled) {
    const b = box(oled); const w = b.x1 - b.x0; const ey = (b.y0 + b.y1) / 2; const r = w * 0.17;
    const eye = (ex) => `<circle cx="${f1(X(ex))}" cy="${f1(Y(ey))}" r="${f1(r * s)}" fill="#FFFFFF"/><circle cx="${f1(X(ex) + r * s * 0.25)}" cy="${f1(Y(ey) - r * s * 0.2)}" r="${f1(r * s * 0.45)}" fill="#15191F"/><circle cx="${f1(X(ex) + r * s * 0.42)}" cy="${f1(Y(ey) - r * s * 0.42)}" r="${f1(r * s * 0.15)}" fill="#FFFFFF"/>`;
    add(b.zf, rect(b.x0, b.x1, b.y0, b.y1, oled.colour || '#101418', 'rx="0.6"') + eye(b.x0 + w * 0.27) + eye(b.x1 - w * 0.27));
  }
  const tof = partById.get('tof');
  if (tof) { const b = box(tof); add(b.zf, rect(b.x0, b.x1, b.y0, b.y1, tof.colour || '#5B2C83') + rect(-2.5, -0.8, b.y0 + 3, b.y1 - 3, '#111111') + rect(0.8, 2.5, b.y0 + 3, b.y1 - 3, '#111111')); }
  const cam = partById.get('cam-board');
  if (cam) {
    const b = box(cam); const w = b.x1 - b.x0, hgt = b.y1 - b.y0;
    const lx = (b.x0 + b.x1) / 2, ly = b.y1 - hgt * 0.3;
    add(b.zf, rect(b.x0, b.x1, b.y0, b.y1, cam.colour || '#1E1E1E', 'stroke-dasharray="1.2 0.7"')
      + `<circle cx="${f1(X(lx))}" cy="${f1(Y(ly))}" r="${f1(w * 0.2 * s)}" fill="#3B4048" stroke="#9AA0A8" stroke-width="0.3"/><circle cx="${f1(X(lx))}" cy="${f1(Y(ly))}" r="${f1(w * 0.09 * s)}" fill="#0B0D10"/>`
      + `<text x="${f1(X(lx))}" y="${f1(Y(b.y0) + 3.2)}" text-anchor="middle" font-size="2.2" fill="#4E5761">camera add-on</text>`);
  }
  shapes.sort((a, b) => a.zf - b.zf);
  const xL = X(Wt / 2), xR = X(-Wt / 2), yTop = Y(Ht);
  const dimY = gy + 5.2, dimX = xL - 4.5;
  return `<svg viewBox="0 0 ${f1(wMm)} ${f1(hMm)}" xmlns="http://www.w3.org/2000/svg" font-family="Bahnschrift, 'Segoe UI', Arial, sans-serif" role="img" aria-label="Front view of Pip">
<rect width="${f1(wMm)}" height="${f1(hMm)}" fill="#FFFFFF"/>
<rect x="0" y="${f1(gy)}" width="${f1(wMm)}" height="${f1(hMm - gy)}" fill="#EFEDE8"/>
<line x1="0" y1="${f1(gy)}" x2="${f1(wMm)}" y2="${f1(gy)}" stroke="#15191F" stroke-width="0.5"/>
${shapes.map((x) => x.svg).join('\n')}
<g stroke="#B8410F" stroke-width="0.3" fill="none"><line x1="${f1(xL)}" y1="${f1(dimY)}" x2="${f1(xR)}" y2="${f1(dimY)}"/><line x1="${f1(xL)}" y1="${f1(dimY - 1.4)}" x2="${f1(xL)}" y2="${f1(dimY + 1.4)}"/><line x1="${f1(xR)}" y1="${f1(dimY - 1.4)}" x2="${f1(xR)}" y2="${f1(dimY + 1.4)}"/>
<line x1="${f1(dimX)}" y1="${f1(gy)}" x2="${f1(dimX)}" y2="${f1(yTop)}"/><line x1="${f1(dimX - 1.4)}" y1="${f1(yTop)}" x2="${f1(dimX + 1.4)}" y2="${f1(yTop)}"/><line x1="${f1(dimX - 1.4)}" y1="${f1(gy)}" x2="${f1(dimX + 1.4)}" y2="${f1(gy)}"/></g>
<text x="${f1((xL + xR) / 2)}" y="${f1(dimY + 3.6)}" text-anchor="middle" font-size="2.8" font-weight="700" fill="#B8410F">${esc(Wt)} mm</text>
<text x="${f1(dimX - 1.6)}" y="${f1((gy + yTop) / 2)}" text-anchor="middle" font-size="2.8" font-weight="700" fill="#B8410F" transform="rotate(-90 ${f1(dimX - 1.6)} ${f1((gy + yTop) / 2)})">${esc(Ht)} mm</text>
</svg>`;
}
const LOGO = `<svg viewBox="0 0 34 13" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M1 10.2 H22.6 V12.6" fill="none" stroke="#FFFFFF" stroke-width="1.1"/><rect x="11.2" y="4.6" width="8.4" height="4.2" rx="1.2" fill="#FF6B35"/><circle cx="13.4" cy="9.4" r="1.25" fill="#FFFFFF"/><circle cx="17.6" cy="9.4" r="1.25" fill="#FFFFFF"/><rect x="21.2" y="2.4" width="1.1" height="6.6" fill="#FFFFFF"/><circle cx="16.6" cy="6.5" r="0.7" fill="#15191F"/><circle cx="14.4" cy="6.5" r="0.7" fill="#15191F"/></svg>`;

// =====================================================================================================================
// 6. Pages. Each page = { id, kind, html (inner, with @@PAGE:x@@ refs), estH }
// =====================================================================================================================
const addPage = (p) => { PAGES.push(p); return p; };
const pageRef = (id) => `@@PAGE:${id}@@`;
function flowPages(baseId, kicker, title, blocks, { cls = '', firstExtra = null } = {}) {
  // fills A4 pages in order; a block that does not fit starts a new page with a "continued" header
  const out = [];
  let cur = []; let h = 0; let k = 0;
  let hs = [];
  const start = () => { const hd = pageHeader(kicker, k === 0 ? title : `${title} <span class="c">(continued)</span>`, k === 0 && firstExtra ? firstExtra : ''); cur = [hd.html]; h = hd.h; hs = [Math.round(hd.h)]; };
  const close = () => { out.push(addPage({ id: k === 0 ? baseId : `${baseId}-${k + 1}`, kind: 'text', cls, html: cur.join('\n'), estH: h, blocks: hs })); k++; };
  start();
  const lim = CONTENT.h * FILL;
  blocks.forEach((b, bi) => {
    const next = blocks[bi + 1];
    if (b.keep && next && h + b.h + Math.min(next.h, 30) > lim && cur.length > 1) { close(); start(); }
    if (b.split && h + b.h > lim) { // splittable table: fill the rest of this page, continue on the next
      const parts2 = b.split(lim - h - 2, lim - 22);
      parts2.forEach((pc, i) => { if (i > 0) { close(); start(); } cur.push(pc.html); h += pc.h; hs.push('T' + Math.round(pc.h)); });
      return;
    }
    if (h + b.h > lim && cur.length > 1) { close(); start(); }
    cur.push(b.html); h += b.h; hs.push(Math.round(b.h));
  });
  close();
  return out;
}

// ---------- 6.1 Overview -------------------------------------------------------------------------------------------
function overviewPage() {
  const O = FRONT.overview;
  const heroW = 104, heroH = 82;
  // the render gets its own caption; the drawn front view keeps heroCaption.
  const heroCaption = findFigure('hero') && O.heroRenderCaption ? O.heroRenderCaption : O.heroCaption;
  const hero = figureSlot({ id: 'hero', pageId: 'overview', wMm: heroW, hMm: heroH, caption: T(heroCaption, 'overview hero'), step: G.lastStage,
    view: { preset: 'home', step: G.lastStage }, fallbackHtml: frontViewSvg(heroW, heroH - 5), note: 'Hero render of the finished Pip (camera add-on fitted). Until it exists the page shows a front view drawn from design.json.' });
  const does = `<ul class="does">${O.does.map((t, i) => `<li>${T(t, `overview does ${i + 1}`)}</li>`).join('')}</ul>`;
  const core = PT_; const tt = tools.totals;
  const allV = coreLines.every((l) => l.chosen.evidence === 'V');
  const delivB = shops.filter((s) => s.coreDeliveryGBP > 0 && s.deliveryEvidence === 'B').map((s) => s.shop);
  // fix round (USER-11): the core tile says the total is at sale prices; the tools tile says why one Kitronik order
  const tiles = `<div class="tiles">
  <div class="tile core"><div class="k">Core parts, delivery included</div><div class="v">£${money(core.coreGBP)}<small>cap £${esc(core.capGBP)}</small></div><div class="d">${allV ? 'Every part price Verified' : 'Some prices Unverified'}${delivB.length ? ` (${esc(delivB.join(', '))} delivery is an allowance)` : ''}. £${G.capSpareGBP} under the cap${G.saleLines ? `, ${T(O.coreTileNote, 'overview core tile')}` : ''}.</div></div>
  <div class="tile"><div class="k">Camera add-on</div><div class="v">£${money(core.cameraAddOnGBP)}</div><div class="d">A separate list, with the core order. Bought later on its own: £${money(core.cameraAddOnAloneGBP)}.</div></div>
  <div class="tile"><div class="k">Tools (outside the cap)</div><div class="v">£${money(tt.totalGBP)}</div><div class="d">${kitronikRide ? T(O.toolsTile, 'overview tools tile') : 'Delivery included.'}</div></div>
</div>`;
  const stageRows = stages.map((s) => ({ cells: [{ html: esc(s.n), cls: 'sn' }, { html: `<a class="xref" href="#stage-${s.n}">${esc(s.title)}</a>`, text: s.title }, { text: dur(s.timeMin), cls: 'n' }, { html: pageRef(`stage-${s.n}`), text: '00', cls: 'n' }] }));
  // the Stage column is wide enough for its header on one line (it wrapped as "STA / GE" at 8 mm)
  const stTable = makeTable({ cols: [{ w: 12, cls: 'c' }, { w: 64 }, { w: 17, cls: 'n' }, { w: 10, cls: 'n' }], head: ['Stage', 'What you do', 'Time', 'Page'], rows: stageRows, pt: 8, cls: 'stages' });
  // fix round (USER-30): the not-included list here is a plain line (the checklist with boxes is on the shopping pages)
  const ownedNames = [...ownedLines.map((l) => shortName(l.name)), ...ownedTools.map((t) => shortName(t.name))];
  const own = `<p class="own-line">${ownedNames.map((n) => esc(n)).join(' · ')}.${O.ownedNote ? ` ${T(O.ownedNote, 'overview owned note')}` : ''} <a class="xref" href="#owned">Tick them on page ${pageRef('owned')}</a>.</p>`;
  const orderBits = [G.saleLines ? T(O.saleNote, 'overview sale note') : '', kitronikRide ? T(O.kitronikNote, 'overview kitronik note') : ''].filter(Boolean);
  const leftW = 103, rightW = CONTENT.w - leftW - 5;
  const order = orderBits.length ? noteBox('warn', O.orderTitle, orderBits.join(' '), 8.4, CONTENT.w) : block('', 0);
  const use = O.use.map((t, i) => T(t, `overview use ${i + 1}`));
  const contact = T(O.contact, 'overview contact');
  const html = `<div class="cover"><div><div class="k">${esc(O.kicker)} · Rev ${esc(REV)} · ${esc(G.revDate)}</div><div class="word">${esc(design.meta.name)}</div><div class="sub">${T(O.subtitle, 'overview subtitle')}</div><div class="tag-line">${T(O.tagline, 'overview tagline')}</div></div>
<div class="brand">${LOGO}<b>${esc(BRAND)}</b><br>Project ${esc(G.code)}<br>Design Rev ${esc(REV)}</div></div>
<div class="grid-fig">${hero}<div style="flex:1"><h3>What Pip does</h3>${does}</div></div>
<div style="height:3mm"></div>
${tiles}
${order.html ? `<div class="ov-order">${order.html}</div>` : ''}
<div class="cols2" style="grid-template-columns: ${leftW}mm 1fr"><div><h3>The stages <span class="c">· ${T(O.time, 'overview time')}</span></h3>${stTable.html}<div class="contact" id="contact"><h3>${esc(O.contactTitle)}</h3><p>${contact}</p></div></div>
<div><h3>${esc(O.ownedTitle)}</h3>${own}<h3>Size and weight</h3><p style="font-size:8.3pt">${T(O.size, 'overview size')}</p><h3>How to use this guide</h3><ul class="rules" style="font-size:8.3pt">${use.map((t) => `<li>${t}</li>`).join('')}</ul></div></div>`;
  // estimate: the cover, hero, tiles and order note, then the taller of the two columns
  const h3H = LH(7.9, 1.2) + 1;
  const leftH = h3H + stTable.h + 1.4 + h3H + nLines(contact, leftW - 5, 8.1) * LH(8.1, 1.32) + 2.6;
  const rightH = 3 * h3H + nLines(`${ownedNames.join(' · ')}.${O.ownedNote ? ` ${plain(tx(O.ownedNote, 'm'))}` : ''} Tick them on page 00.`, rightW, 8.3) * LH(8.3, 1.34) + 1.6 + nLines(plain(T(O.size, 'm')), rightW, 8.3) * LH(8.3, 1.34) + 1.6
    + use.reduce((a, t) => a + nLines(t, rightW - 4.2, 8.3) * LH(8.3, 1.34) + 0.6, 0) + 2;
  const estH = 46 + 4 + Math.max(heroH, 80) + 3 + 30 + order.h + Math.max(leftH, rightH);
  addPage({ id: 'overview', kind: 'text', html, estH, blocks: [Math.round(order.h), Math.round(leftH), Math.round(rightH)] });
}

// ---------- 6.2 Shopping list ----------------------------------------------------------------------------------------
// fix round (USER-23): the price column is the line total and says so (15 mm holds "£ TOTAL" on one line)
const SHOP_COLS = [{ w: 6, cls: 'c' }, { w: 47 }, { w: 61 }, { w: 17 }, { w: 15, cls: 'n' }, { w: 9, cls: 'c' }, { w: 35 }];
const SHOP_HEAD = ['', 'Item', 'Pick this', 'Buy', '£ total', 'Tag', 'Link'];
function deliveryText(shop, ev, basis) {
  const sheet = /sheet/i.test(basis || '') && shop === 'Kitronik';
  return `Delivery${sheet ? ': the sheet-material charge on the tools order' : ''}${ev === 'B' ? ' (an allowance: check your basket)' : ''}`;
}
function buyText(c) { return c.packQty > 1 ? `${c.packs} pack${c.packs > 1 ? 's' : ''} of ${c.packQty}` : String(c.packs); }
// shop option text without the shop's internal variant number (it is in the link)
const variantText = (v) => String(v || '').replace(/\s*\(variant \d+\)/gi, '').replace(/,?\s*variant \d+/gi, '').trim();
function partRow(l) {
  const c = l.chosen;
  const hold = l.hold ? `<span class="sm"><span class="tag H">ON HOLD</span> Wait for the frozen list before you pay.</span>` : '';
  // single units bought beyond the count Pip uses are spares: say so next to "uses" (the Buy column alone gave no reason)
  const spare = c.packQty === 1 && c.unitsBought > l.qty ? c.unitsBought - l.qty : 0;
  const uses = `· uses ${l.qty}${spare ? ` · ${spare} spare` : ''}`;
  const lnote = (FRONT.shop.lineNotes || {})[l.lineId];
  const lnoteHtml = lnote ? `<span class="sm">${T(lnote, `shop line note ${l.lineId}`)}</span>` : '';
  return {
    attrs: ` data-line="${esc(l.lineId)}"`,
    cells: [
      { html: '<i class="box"></i>', text: '' },
      { html: `<b>${esc(l.name)}</b> <span class="u">${esc(uses)}</span>${hold}${lnoteHtml}`, measure: [{ text: `${l.name} ${uses}`, bold: true }].concat(l.hold ? [{ text: 'ON HOLD Wait for the frozen list before you pay.', pt: 7.2 }] : []).concat(lnote ? [{ text: plain(tx(lnote, 'm')), pt: 7.2 }] : []) },
      { text: variantText(c.variant) },
      { text: buyText(c) },
      { text: money(c.priceGBP), cls: 'n' },
      { html: tag(c.evidence), text: 'V' },
      { html: shopLink('part', l.lineId, c.url), text: 'x' },
    ],
  };
}
function shopPages() {
  const S = FRONT.shop;
  const blocks = [];
  if (parts.meta.status !== 'frozen') blocks.push(block(`<div class="banner">${T(S.draft, 'shop draft')}</div>`, nLines(S.draft, 184, 8.8) * LH(8.8) + 5.6));
  blocks.push(para(T(S.intro, 'shop intro'), 8.8));
  const rows = [];
  for (const s of shops) {
    const lines = coreLines.filter((l) => l.chosen.shop === s.shop);
    if (!lines.length) continue;
    const dl = s.coreDeliveryGBP || 0;
    rows.push({ cls: 'grp', cells: [{ span: 7, html: `${esc(s.shop)}<span class="r">${lines.length} line${lines.length > 1 ? 's' : ''} · £${money(s.coreLinesGBP)} + delivery £${money(dl)} = £${money(s.coreLinesGBP + dl)}</span>`, text: s.shop }] });
    // fix round (USER-23): a shop that shows ex-VAT and inc-VAT prices gets one plain line about which to use
    const exVat = lines.some((l) => l.chosen.shopShowsExVat) && S.exVatNote ? ` ${S.exVatNote}` : '';
    if (S.shopNotes[s.shop] || exVat) rows.push({ cls: 'sub', cells: [{ span: 7, html: T(`${S.shopNotes[s.shop] || ''}${exVat}`.trim(), `shop note ${s.shop}`) }] });
    for (const l of lines) rows.push(partRow(l));
    rows.push({ cls: 'sub', cells: [{ html: '', text: '' }, { span: 3, html: deliveryText(s.shop, s.deliveryEvidence, s.coreDeliveryBasis || s.deliveryBasis) }, { text: money(dl), cls: 'n' }, { html: tag(s.deliveryEvidence || 'V'), text: 'V' }, { html: '', text: '' }] });
  }
  rows.push({ cls: 'sum big', cells: [{ span: 4, html: `Core parts total, delivery included <span class="sm">Cap £${esc(PT_.capGBP)}: £${G.capSpareGBP} to spare. The camera add-on is not in this total.</span>`, measure: [{ text: 'Core parts total, delivery included', bold: true }, { text: 'Cap: to spare. The camera add-on is not in this total.', pt: 7.2 }] }, { text: money(PT_.coreGBP), cls: 'n' }, { span: 2, text: coreLines.every((l) => l.chosen.evidence === 'V') ? 'all part prices V' : 'some B' }] });
  const t = makeTable({ cols: SHOP_COLS, head: SHOP_HEAD, rows, pt: 7.9 });
  blocks.push({ html: t.html, h: t.h, split: (a, b) => t.chunks(a, b) });
  blocks.push(noteBox('warn', 'Order day', T([G.saleLines ? S.orderDaySale : '', S.orderDay].filter(Boolean).join(' '), 'shop order day'), 8.6));
  // fix round (USER-23): when the parcels should come (the shops' own figures), to plan Stage 0 parts B and C
  const dayBits = shops.filter((s) => G.days.has(s.shop) && (s.coreLines || s.cameraLines)).map((s) => `<b>${esc(s.shop)}:</b> ${esc(G.days.get(s.shop))}`);
  if (dayBits.length) blocks.push(para(`<b>${esc(S.daysTitle)}.</b> ${T(S.daysIntro, 'shop days intro')} ${dayBits.join(' · ')}. ${T(S.daysPlan, 'shop days plan')}`, 8.6));

  // camera add-on
  if (camLines.length) {
    blocks.push(h2('Camera add-on'));
    blocks.push(para(T(S.cameraIntro, 'shop camera intro') + (PT_.listMode === 'camera-addon' ? ` Core + camera add-on = £${money(PT_.totalGBP)}, over the £${esc(PT_.capGBP)} cap, so it stays a separate list.` : ''), 8.8));
    const crow = [];
    for (const l of camLines) crow.push(partRow(l));
    for (const s of shops) {
      if (!s.cameraLines) continue;
      if ((s.cameraDeliveryGBP || 0) > 0) crow.push({ cls: 'sub', cells: [{ html: '', text: '' }, { span: 3, html: `Delivery it adds at ${esc(s.shop)}${s.deliveryEvidence === 'B' ? ' (an allowance: check your basket)' : ''}` }, { text: money(s.cameraDeliveryGBP), cls: 'n' }, { html: tag(s.deliveryEvidence || 'B'), text: 'B' }, { html: '', text: '' }] });
    }
    crow.push({ cls: 'sum', cells: [{ span: 4, text: 'Camera add-on, with the core order' }, { text: money(PT_.cameraAddOnGBP), cls: 'n' }, { span: 2, text: '' }] });
    crow.push({ cls: 'sub', cells: [{ span: 4, text: 'Or later, on its own (its own delivery)' }, { text: money(PT_.cameraAddOnAloneGBP), cls: 'n' }, { span: 2, text: '' }] });
    const ct = makeTable({ cols: SHOP_COLS, head: SHOP_HEAD, rows: crow, pt: 7.9 });
    blocks.push(block(ct.html, ct.h));
    // fix round (USER-11): the set's sale price and its seller risk, from parts.json (they were only in the CSV flags)
    // the sale: from the record's struck price when it has one, else from the shop check's "Sale price:" flag, but only
    // if that flag names today's price; the sale-ends figure only when the data's scenario prices the add-on higher
    const camFlags = camSet ? (camSet.flags || []).map((f) => String(f).replace(/^(?:Verifier|Shop check|Check) \([^)]*\):\s*/, '')) : [];
    const risk = camFlags.find((f) => /^Seller risk:/i.test(f));
    const saleFlag = camSet ? camFlags.find((f) => /^Sale price:/i.test(f) && f.includes(`GBP ${money2(camSet.chosen.priceGBP)}`)) : null;
    const camSaleEndsHigher = !!saleEnds && saleEnds.cameraAddOnGBP > PT_.cameraAddOnGBP + 0.005;
    const saleBits = [];
    if (G.camSetWasGBP) saleBits.push(T(S.cameraSaleWas, 'shop camera sale'));
    else if (saleFlag) saleBits.push(esc(cleanData(saleFlag.replace(/\s*The add-on is priced on its own list[^.]*\.?\s*$/i, ''))));
    if (camSaleEndsHigher) saleBits.push(T(S.cameraSaleEnds, 'shop camera sale ends'));
    if (saleBits.length) saleBits.push(T(S.cameraReprice, 'shop camera reprice'));
    const camBits = [...saleBits, risk ? esc(cleanData(risk)) : ''].filter(Boolean);
    if (camBits.length) blocks.push(noteBox('warn', S.cameraRiskTitle, camBits.join(' '), 8.6));
  }
  // tools
  blocks.push(h2('Tools'));
  // when every tool is needed from the same stage, say it once in the intro instead of on every row
  const toolStages = [...new Set(boughtTools.map((tl) => tl.neededFromStage))];
  const oneStage = toolStages.length === 1 ? toolStages[0] : null;
  blocks.push(para(T(S.toolsIntro, 'shop tools intro') + (oneStage != null ? ` You need them all from Stage ${esc(oneStage)}.` : ''), 8.8));
  const trow = boughtTools.map((tl) => {
    const c = tl.chosen;
    const from = oneStage == null ? `<span class="sm">From Stage ${esc(tl.neededFromStage)}</span>` : '';
    return { attrs: ` data-tool="${esc(tl.toolId)}"`, cells: [{ html: '<i class="box"></i>', text: '' }, { html: `<b>${esc(tl.name)}</b>${from}`, measure: [{ text: tl.name, bold: true }].concat(from ? [{ text: 'From Stage 0', pt: 7.2 }] : []) }, { text: c.variant === 'only one option' ? (c.title || tl.name) : variantText(c.variant) }, { text: String(c.packs || 1) }, { text: money(c.priceGBP), cls: 'n' }, { html: tag(c.evidence), text: 'V' }, { html: shopLink('tool', tl.toolId, c.url), text: 'x' }] };
  });
  const tt = tools.totals;
  trow.push({ cls: 'sub', cells: [{ html: '', text: '' }, { span: 3, html: `Delivery: one ${esc(tt.shop || '')} order${tt.partsOnThisOrderGBP ? ', which also carries the Kitronik parts' : ''}` }, { text: money(tt.deliveryGBP), cls: 'n' }, { html: tag('V'), text: 'V' }, { html: '', text: '' }] });
  trow.push({ cls: 'sum', cells: [{ span: 4, text: 'Tools total, delivery included (outside the cap)' }, { text: money(tt.totalGBP), cls: 'n' }, { span: 2, text: '' }] });
  const tt2 = makeTable({ cols: SHOP_COLS, head: SHOP_HEAD, rows: trow, pt: 7.9 });
  blocks.push(block(tt2.html, tt2.h));
  // not included in the price (owned: true, priced 0)
  blocks.push(h2(esc(S.ownedTitle), 'owned'));
  const ownedNames = [...ownedLines.map((l) => `${ownName(l.name)}${l.qty > 1 ? ` ×${l.qty}` : ''}`), ...ownedTools.map((t) => ownName(t.name))];
  blocks.push(block(`<p style="font-size:8.6pt">${T(S.owned, 'shop owned')}</p><ul class="items">${ownedNames.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`, nLines(plain(tx(S.owned, 'm')), CONTENT.w, 8.6) * LH(8.6) + itemLines(ownedNames, CONTENT.w, 8) * LH(8, 1.3) + 6));
  // fix round (USER-17): the household items the stages ask for (design.meta.household) and the few extras on no list
  const household = [...(design.meta.household || []).map((h) => capFirst(String(h))), ...(S.householdExtra || []).map((x, i) => tx(x, `shop household extra ${i + 1}`))];
  if (household.length) {
    blocks.push(block(`<h3 id="household">${esc(S.householdTitle)}</h3><p style="font-size:8.6pt">${T(S.householdIntro, 'shop household intro')}</p><ul class="items" data-household="${household.length}">${household.map((n) => `<li>${markup(n)}</li>`).join('')}</ul>`,
      LH(7.9, 1.2) + 1 + LH(8.6) + 1.6 + itemLines(household, CONTENT.w, 8) * LH(8, 1.3) + 4));
  }
  const parcelText = G.allParcels > G.coreParcels ? `${G.coreParcels} parcels (+${G.allParcels - G.coreParcels} with the camera add-on)` : `${G.coreParcels} parcels`;
  flowPages('shop', `Before you order · prices checked ${esc(G.pricesChecked)}`, esc(S.title), blocks, { firstExtra: `Status: ${esc(parts.meta.status)}<br>${esc(String(PT_.shops.length))} shops, ${esc(parcelText)}` });
}

// ---------- 6.3 Goods-in ---------------------------------------------------------------------------------------------
function goodsInPage() {
  const S = FRONT.goodsIn;
  const cols = [{ w: 6, cls: 'c' }, { w: 46 }, { w: 22 }, { w: 116 }];
  const rows = [];
  const seen = new Set();
  const add = (id, name, shop, text, attrs) => {
    seen.add(id);
    const body = text == null ? null : T(text, `goods-in ${id}`);
    if (body == null) fail(`goods-in: no check text for ${id}`);
    rows.push({ attrs, cells: [{ html: '<i class="box"></i>', text: '' }, { html: `<b>${esc(name)}</b>`, text: name, bold: true }, { text: shop }, { html: body || '', text: plain(body || '') }] });
  };
  rows.push({ cls: 'grp', cells: [{ span: 4, text: 'Core parts' }] });
  for (const l of coreLines) add(l.lineId, `${l.name}${l.chosen.unitsBought > 1 ? ` ×${l.chosen.unitsBought}` : ''}`, l.chosen.shop, S.rows[l.lineId], ` data-goods="${esc(l.lineId)}"`);
  if (camLines.length) { rows.push({ cls: 'grp', cells: [{ span: 4, text: 'Camera add-on (if you bought it)' }] }); for (const l of camLines) add(l.lineId, l.name, l.chosen.shop, S.rows[l.lineId], ` data-goods="${esc(l.lineId)}"`); }
  rows.push({ cls: 'grp', cells: [{ span: 4, text: 'Tools' }] });
  for (const t of boughtTools) add(t.toolId, t.name, t.chosen.shop, S.rows[t.toolId], ` data-goods="${esc(t.toolId)}"`);
  const ownedCount = ownedLines.filter((l) => /resistor|button/i.test(l.name) || l.lineId.startsWith('resistors') || l.lineId === 'buttons');
  rows.push({ cls: 'grp', cells: [{ span: 4, text: 'Not included' }] });
  rows.push({ cells: [{ html: '<i class="box"></i>', text: '' }, { span: 2, html: `<b>${T(S.ownedRow, 'goods-in owned')}</b>`, text: plain(S.ownedRow) }, { text: ownedCount.map((l) => `${l.name}: ${l.qty}`).join(' · ') }] });
  const t = makeTable({ cols, head: ['', 'Part', 'From', 'Check this'], rows, pt: 7.9 });
  const extra = Object.keys(S.rows).filter((k) => !seen.has(k));
  if (extra.length) warn(`goods-in rows for lines that are not bought: ${extra.join(', ')}`);
  result('goods-in-coverage', [...coreLines, ...camLines, ...boughtTools].every((l) => S.rows[l.lineId || l.toolId]), 'every bought line has a goods-in check');
  flowPages('goods-in', 'When the parcels come', esc(S.title), [para(T(S.intro, 'goods-in intro'), 8.8), { html: t.html, h: t.h, split: (a, b) => t.chunks(a, b) }]);
}

// ---------- 6.4 Tools and safety ---------------------------------------------------------------------------------------
function safetyPage() {
  const S = FRONT.safety;
  const colW = (CONTENT.w - 5) / 2;
  const sec = S.sections.map((s, i) => {
    const items = s.rules.map((r, k) => T(r, `safety ${s.title} ${k + 1}`));
    const b = rulesList(items, s.kind === 'red' ? 'red' : '', 8.7, colW);
    return { html: `<div><h2>${esc(s.title)}</h2>${b.html}</div>`, h: b.h + LH(11, 1.15) + 4.2 };
  });
  const left = [], right = []; let hl = 0, hr = 0;
  for (const s of sec) { if (hl <= hr) { left.push(s.html); hl += s.h; } else { right.push(s.html); hr += s.h; } }
  const intro = para(T(S.intro, 'safety intro'), 9.4);
  const head = pageHeader('Read once before Stage 0', esc(S.title));
  addPage({ id: 'safety', kind: 'text', html: `${head.html}${intro.html}<div class="cols2"><div>${left.join('')}</div><div>${right.join('')}</div></div>`, estH: head.h + intro.h + Math.max(hl, hr) });
}

// ---------- 6.5 Stage pages ------------------------------------------------------------------------------------------
function shortName(name) {
  return String(name).replace(/\s*\([^)]*\)/g, '').replace(/:\s*camera add-on$/i, '').replace(/,\s*(front-left|front-right|rear|left|right)$/i, '').replace(/\s+(FL|FR|RL|RR)$/, '').trim();
}
const several = (n, one, many) => (n > 1 ? `${many} ×${n}` : one);
function lineLabel(lineId) {
  const l = lineById.get(lineId) || bomById.get(lineId);
  if (!l) { fail(`unknown parts line "${lineId}"`); return { label: lineId, owned: false }; }
  return { label: l.name || l.key || lineId, owned: !!l.owned };
}
function householdItem(prefix) {
  const hit = (design.meta.household || []).find((h) => h.toLowerCase().startsWith(prefix.toLowerCase()));
  if (!hit) { fail(`household item "${prefix}" is not in design.meta.household`); return prefix; }
  return capFirst(hit.replace(/\s*\((?!optional)[^)]*\)/g, '').trim());
}
function commonWords(names) {
  const split = names.map((n) => n.split(' '));
  const out = [];
  for (let i = 0; i < split[0].length; i++) { const w = split[0][i]; if (split.every((x) => x[i] === w)) out.push(w); else break; }
  return out.join(' ');
}
function stageItems(stage, ex) {
  const items = []; // {label, own}
  const groups = new Map();
  for (const id of stage.partsAdded) {
    const p = partById.get(id);
    if (!p) { fail(`stage ${stage.n}: part ${id} is not in design.parts`); continue; }
    const key = p.virtual ? 'virtual' : (p.bomLineId || id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const usedLines = new Set();
  for (const [key, ps] of groups) {
    if (key === 'virtual') {
      const names = ps.map((p) => shortName(p.name));
      const common = commonWords(names) || names[0];
      items.push({ label: `${common}${ps.length > 1 ? `s ×${ps.length}` : ''} (you make them)` });
      continue;
    }
    usedLines.add(key);
    const { label, owned } = lineLabel(key);
    const names = ps.map((p) => shortName(p.name));
    const counts = new Map(); for (const n of names) counts.set(n, (counts.get(n) || 0) + 1);
    const list = () => [...counts].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ');
    let text;
    if (key === 'sheet') text = `Plywood parts: ${list()}`;
    else if (key === 'm3-kit') text = `From the M3 kit: ${list()}`;
    else if (owned) text = counts.size === 1 ? `${names[0]}${ps.length > 1 ? ` ×${ps.length}` : ''}` : `${shortName(label)} ×${ps.length}`;
    else if (ps.length > 1 && (lineById.get(key) || {}).qty === 1) text = `${shortName(label)}: ${names.join(' + ')}`;
    else text = `${shortName(label)}${ps.length > 1 ? ` ×${ps.length}` : ''}`;
    const camera = ps.some((p) => p.cameraAddOn);
    items.push({ label: `${text}${owned ? OWN_MARK : ''}${camera ? ' (camera add-on)' : ''}`, own: owned });
  }
  // wires
  const kinds = {};
  for (const wid of stage.wiresAdded) { const c = connById.get(wid); if (!c) { fail(`stage ${stage.n}: wire ${wid} is not in wiring.json`); continue; } kinds[c.kind] = (kinds[c.kind] || 0) + 1; }
  if (kinds['jumper-mf']) items.push({ label: several(kinds['jumper-mf'], 'M-F jumper', 'M-F jumpers') });
  const links = (kinds['bb-link'] || 0) + (kinds['switch-wire'] || 0);
  if (links) items.push({ label: `${several(links, 'Breadboard jumper', 'Breadboard jumpers')}${OWN_MARK}`, own: true });
  if (kinds['pigtail-mm']) items.push({ label: `${several(kinds['pigtail-mm'], 'Pigtail', 'Pigtails')} (from male-male jumpers)`, own: true });
  // extra uses
  for (const u of ex.uses || []) {
    const [kind, id, ...rest] = String(u).split(':');
    const extraText = rest.join(':');
    if (kind === 'line') {
      if (usedLines.has(id) && !extraText) continue;
      const { label, owned } = lineLabel(id);
      const sn = shortName(label);
      items.push({ label: `${sn}${extraText ? `: ${tx(extraText, `stage ${stage.n} uses`)}` : ''}${owned ? OWN_MARK : ''}`, own: owned });
    } else if (kind === 'household') items.push({ label: householdItem(id), own: true });
    else if (kind === 'text') items.push({ label: tx([id, ...rest].join(':'), `stage ${stage.n} uses`) });
    else fail(`stage ${stage.n}: bad "uses" entry ${u}`);
  }
  return items;
}
function stageTools(stage) {
  return stage.tools.map((id) => {
    const t = toolById.get(id);
    if (!t) { fail(`stage ${stage.n}: tool ${id} is not in tools.json`); return id; }
    return capFirst(shortName(t.name).replace(/^Your /, ''));
  });
}
function limitBadge(chk, passText) {
  if (!chk) return null;
  const unit = String(chk.unit || '').split(' ')[0];
  const u = unit === 'ohm' ? 'Ω' : unit;
  const { min, max } = chk;
  const has = (v) => v == null || new RegExp(`(^|[^0-9.])${String(Math.abs(v)).replace('.', '\\.')}([^0-9]|$)`).test(passText);
  if (!has(min) || !has(max)) return null;
  if (unit === 'GBP') return max != null ? `≤ £${max}` : `≥ £${min}`;
  if (min != null && max != null && min === max) return `${min} of ${max}`;
  if (min != null && max != null && min === -max) return `±${max} ${u}`;
  if (min == null && max === 0) return `0 ${u}`;
  if (min != null && max != null) return `${min}–${max} ${u}`;
  if (min != null) return `≥ ${min} ${u}`;
  return `≤ ${max} ${u}`;
}
function decorate(html, stage) {
  let h = html.replace(/\b([Bb]ackup page)((?: f\d)?)/g, (m, a, b) => `<a class="xref" href="#${b ? `fb-${b.trim()}` : 'backup'}">${a}${b} → p. ${pageRef('backup')}</a>`);
  h = h.replace(/\bthe pin chart\b/g, `<a class="xref" href="#pin-chart">the pin chart → p. ${pageRef('bench')}</a>`);
  if (stage.wiresAdded.length) h = h.replace(/\b(see the map|on the map)\b/g, `<a class="xref" href="#map-${stage.n}">$1 → p. ${pageRef(`map-${stage.n}`)}</a>`);
  return h;
}
const STOP_SEEN = [];
function stopHtml(st, stage, d) {
  const chk = st.limitRef ? checksData[st.limitRef] : null;
  if (st.limitRef && !chk) fail(`STOP ${st.id}: limitRef ${st.limitRef} is not in design.checks`);
  const where = `steps stage ${stage.n} STOP ${st.id}`;
  const check = tx(st.check, where), how = tx(st.how, where), pass = tx(st.pass, where), failT = tx(st.fail, where);
  const lim = limitBadge(chk, pass);
  STOP_SEEN.push({ id: st.id, stage: stage.n, limitRef: st.limitRef, hasNumber: /\d/.test(pass), pass });
  const html = `<li class="x"><div class="stop" id="stop-${esc(st.id)}" data-stop="${esc(st.id)}"${st.limitRef ? ` data-limit="${esc(st.limitRef)}"` : ''}>`
    + `<div class="top"><span class="lbl">STOP</span><span class="what"><b>${markup(check)}</b><span class="how"> · ${decorate(markup(how), stage)}</span></span>${lim ? `<span class="lim" title="GO reading">${esc(lim)}</span>` : ''}<span class="ok"><i></i>OK</span></div>`
    + `<div class="gn"><span class="go"><span class="k">GO</span>${decorate(markup(pass), stage)}</span><span class="ng"><span class="k">IF NOT</span>${decorate(markup(failT), stage)}</span></div></div></li>`;
  const inner = CONTENT.w - 4.4;
  const l1 = nLines(`STOP ${check} · ${how}`, inner - 11 - (lim ? textW(lim, d.stop * 1.02, true) + 5.4 : 0) - 9.5, d.stop);
  const l2 = nLines(`GO ${pass} | IF NOT ${failT}`, inner, d.stop);
  return { html, h: (l1 + l2) * LH(d.stop, d.slh) + STOP_CHROME };
}
function noteHtml(nt, stage, d) {
  const k = { tip: 'Tip', warn: 'Careful', hold: 'Wait' }[nt.kind] || 'Note';
  const body = decorate(T(nt.text, `guide/stages/stage-${stage.n}.json note "${nt.title}"`), stage);
  const html = `<li class="x"><div class="note ${esc(nt.kind)}"><span class="k">${k}</span><b>${esc(tx(nt.title, 'note title'))}${/[.?!]$/.test(nt.title) ? '' : '.'}</b> ${body}</div></li>`;
  return { html, h: nLines(`${k}  ${nt.title}. ${plain(body)}`, CONTENT.w - 7.6, d.note) * LH(d.note, d.slh) + NOTE_CHROME };
}
function noteApplies(nt) {
  if (!nt.when) return true;
  if (nt.when.hold) { const l = lineById.get(nt.when.hold); return !!(l && l.hold); }
  return true;
}
function stageBody(stage, ex, d) {
  const out = [];
  const stopsAfter = new Map(); const notesAfter = new Map(); const notesBefore = new Map();
  const ids = new Set(stage.stop.map((s) => s.id));
  for (const k of Object.keys(ex.stopAfter || {})) if (!ids.has(k)) fail(`guide/stages/stage-${stage.n}.json: stopAfter names ${k}, which is not a STOP box of this stage`);
  // fix round 2026-11-30: steps.json now places each STOP box itself (stop[].afterStep, CONTRACTS-DATA change log), so
  // the guide follows the data; guide/stages stopAfter is only a fallback for a box without afterStep, and is still checked
  for (const st of stage.stop) {
    const g = (ex.stopAfter || {})[st.id];
    if (g != null && (g < 1 || g > stage.steps.length)) fail(`stage ${stage.n}: STOP ${st.id} placed after step ${g}, which does not exist`);
    let a = Number.isInteger(st.afterStep) ? st.afterStep : g;
    if (Number.isInteger(st.afterStep) && g != null && g !== st.afterStep) warn(`stage ${stage.n}: STOP ${st.id}: guide/stages says after step ${g}, steps.json afterStep ${st.afterStep} (the data wins)`);
    if (a == null) { warn(`stage ${stage.n}: STOP ${st.id} has no place in steps.json or guide/stages (shown after the last step)`); a = stage.steps.length; }
    if (a < 1 || a > stage.steps.length) { fail(`stage ${stage.n}: STOP ${st.id} placed after step ${a}, which does not exist`); a = stage.steps.length; }
    if (!stopsAfter.has(a)) stopsAfter.set(a, []);
    stopsAfter.get(a).push(st);
  }
  // a note sits before/after a step number, or (robust when the data renumbers steps) before/after the first step whose
  // text contains beforeText/afterText
  const stepWith = (s) => stage.steps.findIndex((t) => String(t).includes(s)) + 1;
  for (const nt of ex.notes || []) {
    if (!noteApplies(nt)) continue;
    // a step number, when given, must exist even if a text anchor places the note
    const num = nt.before != null ? nt.before : nt.after;
    if (num != null && (num < (nt.before != null ? 1 : 0) || num > stage.steps.length)) { fail(`stage ${stage.n}: note "${nt.title}" is placed at step ${num}, which does not exist`); continue; }
    const anchorText = nt.beforeText != null ? nt.beforeText : nt.afterText;
    if (anchorText != null && !stepWith(anchorText)) { fail(`stage ${stage.n}: note "${nt.title}" is anchored to the text "${anchorText}", which no step contains`); continue; }
    const isBefore = nt.beforeText != null || (nt.afterText == null && nt.before != null);
    const k = nt.beforeText != null ? stepWith(nt.beforeText) : nt.afterText != null ? stepWith(nt.afterText) : num;
    if (k == null || k < (isBefore ? 1 : 0) || k > stage.steps.length) { fail(`stage ${stage.n}: note "${nt.title}" is placed at step ${k}, which does not exist`); continue; }
    const m = isBefore ? notesBefore : notesAfter;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(nt);
  }
  stage.steps.forEach((raw, i) => {
    const k = i + 1;
    for (const nt of notesBefore.get(k) || []) out.push(noteHtml(nt, stage, d));
    let t = tx(raw, `steps stage ${stage.n} step ${k}`);
    let pill = '';
    const m = t.match(/^([A-Z])\.\s+(.*)$/); // "A. Before you order: ..." = a sub-session of the stage
    if (m) {
      const rest = m[2]; const c = rest.indexOf(':');
      let head = ''; let body = rest;
      if (c > 0 && c < 45) { head = rest.slice(0, c); body = capFirst(rest.slice(c + 1).trim()); }
      pill = `<span class="ss"><b>${esc(m[1])}</b>${esc(head)}</span>`;
      t = body;
    }
    const html = `<li class="s${pill ? ' first' : ''}" data-step="${k}"><span class="n">${k}</span>${pill}${decorate(markup(t), stage)}</li>`;
    out.push({ html, h: nLines(`${pill ? `${plain(pill)} xx ` : ''}${t}`, CONTENT.w - 9.6, d.step) * LH(d.step, d.lh) + d.gap + (pill && k > 1 ? 1.2 : 0) });
    for (const nt of notesAfter.get(k) || []) out.push(noteHtml(nt, stage, d));
    for (const st of stopsAfter.get(k) || []) out.push(stopHtml(st, stage, d));
  });
  return out;
}
function stagePage(stage) {
  const ex = EXTRA.get(stage.n);
  const items = stageItems(stage, ex);
  const toolsList = stageTools(stage);
  const hasMap = stage.wiresAdded.length > 0 && !!MAPS.get(stage.n);
  const hasSheet = ex.sheet === 'bench';
  const before = (stage.before || []).map((b) => tx(b, `steps stage ${stage.n} before`)).join(' ');
  const listLine = LH(BAND.listPt, BAND.listLh);
  const leftH = (w) => 2 * (LH(7.9, 1.2) + 1) + (itemLines(items.map((x) => x.label), w, BAND.listPt) + itemLines(toolsList, w, BAND.listPt)) * listLine + 3.4
    + (before ? nLines(`Before you start: ${before}`, w, BAND.listPt) * listLine + 1.2 : 0);
  // try the layouts in order; the first that fits the page wins, and the figure takes the room that is left
  const target = CONTENT.h * FILL;
  let pick = null;
  for (let li = 0; li < LAYOUTS.length; li++) {
    const L = LAYOUTS[li]; const d = DENSITY[L.d];
    const mark = STOP_SEEN.length;
    const b = stageBody(stage, ex, d);
    const bodyH = b.reduce((a, x) => a + x.h, 0);
    const side = hasMap || hasSheet ? L.thumb + BAND.gap : 0;
    const lw = CONTENT.w - L.fig - BAND.gap - side;
    const need = Math.max(leftH(lw), BAND.minH);
    const fixed = STAGE_HDR_H + 2.4 + DOHD_H + bodyH;
    const last = li === LAYOUTS.length - 1;
    if (DEBUG) console.log(`DEBUG layout stage ${stage.n} try ${li} ${d.cls}/fig${L.fig}: body ${Math.round(bodyH)} + band ${Math.round(need)} + fixed ${Math.round(STAGE_HDR_H + 2.4 + DOHD_H)} = ${Math.round(fixed + need)} of ${Math.round(target)}`);
    if (fixed + need <= target || last) {
      const bandH = Math.max(need, Math.min(BAND.maxH, target - fixed));
      if (fixed + need > target) warn(`stage ${stage.n} may not fit one A4 page (about ${Math.round(fixed + need - target)} mm over at the densest layout)`);
      pick = { L, d, body: b, bodyH, bandH, lw };
      break;
    }
    STOP_SEEN.length = mark; // forget the records of a rejected layout
  }
  const { L, d, body, bodyH, bandH } = pick;
  const figH = bandH;
  const view = stage.view || null;
  let figure;
  if (ex.figure && ex.figure.kind === 'bank-box') {
    figure = figureSlot({ id: `stage-${stage.n}`, pageId: `stage-${stage.n}`, wMm: L.fig, hMm: figH, caption: T(ex.figure.caption, `stage ${stage.n} caption`), step: stage.n, view,
      fallbackHtml: bankBoxSvg(L.fig, figH - capH(ex.figure.caption, L.fig)), render: false, note: 'Stage 0 has no 3D parts yet: the page draws the bank size limits from design.checks (no render needed).' });
  } else {
    figure = figureSlot({ id: `stage-${stage.n}`, pageId: `stage-${stage.n}`, wMm: L.fig, hMm: figH, caption: T((ex.figure && ex.figure.caption) || stage.goal, `stage ${stage.n} caption`), step: stage.n, view,
      note: `Rover-3D at step ${stage.n}, the steps.json view` });
  }
  let sideHtml = '';
  if (hasMap) {
    const tw = Math.min(L.thumb, figH * 210 / 297), th = tw * 297 / 210;
    sideHtml = `<a class="thumb" href="#map-${stage.n}" style="width:${tw.toFixed(1)}mm;height:${th.toFixed(1)}mm"><svg viewBox="0 0 210 297" role="img" aria-label="Wiring map, stage ${stage.n}"><use href="#sym-map-${stage.n}"/></svg><span class="lbl">Wiring map <i>p. ${pageRef(`map-${stage.n}`)}</i><br>${stage.wiresAdded.length} new</span></a>`;
  } else if (hasSheet) {
    sideHtml = `<a class="card" href="#bench" style="width:${L.thumb}mm;height:${figH.toFixed(1)}mm"><b>Bench sheet</b>Next page: bench jumpers, pin chart and your board's pins. p. ${pageRef('bench')}</a>`;
  }
  const title = tx(stage.title, `steps stage ${stage.n} title`);
  const goal = tx(stage.goal, `steps stage ${stage.n} goal`);
  const html = `<header class="sh"><div class="num"><small>Stage</small>${esc(stage.n)}</div>`
    + `<div class="tt"><h1${title.length > 36 ? ' class="long"' : ''}>${markup(title)}</h1><div class="goal"><b>Done when:</b> ${markup(goal)}</div></div>`
    + `<div class="meta"><span class="pill" data-time="${esc(stage.timeMin)}"><i>TIME</i>${esc(dur(stage.timeMin))}</span><span>Stage ${esc(stage.n)} of ${esc(G.lastStage)}</span><span>${esc(design.meta.name)} ${esc(G.code)} · Rev ${esc(REV)}</span></div></header>`
    + `<div class="band" style="min-height:${bandH.toFixed(1)}mm"><div class="need">`
    + (before ? `<p class="before"><b>Before you start:</b> ${markup(before)}</p>` : '')
    + `<h3>You need <span class="c">· tick as you lay them out</span></h3><ul class="items" data-parts="${items.length}">${items.map((x) => `<li${x.own ? ' class="own"' : ''}>${markup(x.label)}</li>`).join('')}</ul>`
    + `<h3>Tools</h3><ul class="items" data-tools="${toolsList.length}">${toolsList.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`
    + `${sideHtml}${figure}</div>`
    + `<h3 class="dohd"><span>Do this</span><span class="c">${stage.steps.length} steps · ${stage.stop.length} STOP boxes</span></h3>`
    + `<ol class="do">${body.map((x) => x.html).join('\n')}</ol>`;
  addPage({ id: `stage-${stage.n}`, kind: 'stage', cls: d.cls, html, estH: STAGE_HDR_H + bandH + 2.4 + DOHD_H + bodyH, stage: stage.n, density: `${d.cls}/fig${L.fig}`,
    counts: { parts: items.length, tools: toolsList.length, steps: stage.steps.length, stops: stage.stop.length } });
}

// ---------- 6.6 Stage 0 bench sheet ----------------------------------------------------------------------------------
function pinText(ref) {
  const [pid, pin] = String(ref).split('.');
  const p = partById.get(pid);
  const q = p && (p.pins || []).find((x) => x.name === pin);
  if (!p || !q) return ref;
  if (pid === 'brain') return q.gpio != null ? `DevKitC-1 GPIO${q.gpio} (label ${pinLabel(q)}, ${q.header} pin ${q.pos})` : `DevKitC-1 ${pinLabel(q)} (${q.header} pin ${q.pos})`;
  return `${shortName(p.name).replace(/^0\.96 in /, '')} ${pinLabel(q)}`;
}
function benchPage() {
  const B = BACK.bench;
  const bs = wiring.benchSetup;
  const wr = bs.links.map((l) => ({ cells: [{ html: '<i class="box"></i>', text: '' }, { text: pinText(l.from) }, { text: l.to }, { html: `${swatch(l.colour)}${esc(l.colour)}`, text: l.colour }] }));
  const wt = makeTable({ cols: [{ w: 7, cls: 'c' }, { w: 80 }, { w: 70 }, { w: 33 }], head: ['', 'From (socket end)', 'To (pin end, on the MB-102)', 'Colour'], rows: wr, pt: 8 });
  const chartRows = PIN_CHART.map((r) => ({ attrs: ` data-chart="${r.id}"`, cells: [{ html: `<b>${esc(r.title)}</b>`, text: r.title, bold: true }, { html: r.pins.map((p) => `<span style="white-space:nowrap;margin-right:3.2mm"><i class="box"></i> ${esc(p)}</span>`).join(' '), text: r.pins.map((p) => `[] ${p}`).join('   ') }] }));
  const ct = makeTable({ cols: [{ w: 44 }, { w: 146 }], head: ['Module', `Printed pins, in order (${G.printedPins} in all)`], rows: chartRows, pt: 8.6 });
  const brain = partById.get('brain');
  const used = (brain.pins || []).slice().sort((a, b) => (a.header === b.header ? a.pos - b.pos : a.header < b.header ? -1 : 1));
  const useOf = (q) => {
    const pm = design.pinMap.find((x) => x.brainPin === `brain.${q.name}`);
    if (pm) return (BACK.pins.signals[pm.signal] || pm.signal);
    return BACK.pins.power[q.name] || q.name;
  };
  // the used header pins, J1 beside J3, counted from the USB end
  const byHeader = (h) => used.filter((q) => q.header === h);
  const heads = [...new Set(used.map((q) => q.header))].sort();
  if (heads.length !== 2) fail(`the brain pins name ${heads.length} headers; the bench sheet expects two`);
  const j1 = byHeader(heads[0]), j3 = byHeader(heads[1]);
  const hrows = [];
  for (let i = 0; i < Math.max(j1.length, j3.length); i++) {
    const cell = (q) => (q ? [{ html: '<i class="box"></i>', text: '' }, { text: String(q.pos), cls: 'n' }, { html: `<b>${esc(pinLabel(q))}</b>`, text: pinLabel(q) }, { text: useOf(q) }]
      : [{ text: '' }, { text: '' }, { text: '' }, { text: '' }]);
    hrows.push({ cells: [...cell(j1[i]), ...cell(j3[i])] });
  }
  const hcols = [{ w: 6, cls: 'c' }, { w: 10, cls: 'n' }, { w: 13 }, { w: 66 }];
  const ht = makeTable({ cols: [...hcols, ...hcols], head: ['', esc(heads[0]), 'Label', 'Pip uses it for', '', esc(heads[1]), 'Label', 'Pip uses it for'], rows: hrows, pt: 7.7 });
  const rail = para(`<b>Breadboard rails, as printed:</b> ${Object.entries(wiring.breadboard.rails).map(([k, v]) => `<b>${esc(k)}</b> ${esc(v.net)}, ${esc(v.side)}`).join(' · ')}`, 8.2);
  // fix round (USER-22): where the board sits, which rows, split rails; the jumper note is the guide's own (the data
  // note also named the not-included breadboard jumpers, which the bench does not use)
  const blocks = [
    para(T(B.intro, 'bench intro'), 8.8),
    rulesList((B.layout || []).map((t, i) => T(t, `bench layout ${i + 1}`)), '', 8.4),
    h2(esc(B.wiringTitle)), block(wt.html, wt.h), para(`${T(B.benchNote, 'bench note')} Power: ${esc(bs.power)}.`, 8.2),
    h2(esc(B.pinsTitle), 'pin-chart'), para(T(B.pinsIntro, 'bench pins intro'), 8.6), block(ct.html, ct.h), rail,
    h2(esc(B.headerTitle)), para(T(B.headerIntro, 'bench header intro'), 8.6), block(ht.html, ht.h),
    para(`<b>${esc(B.ideTitle)}:</b> the IDE settings, <a class="xref" href="#ide">page ${pageRef('ide')}</a> (board ${esc(design.firmware.board.ideSettings.Board)}).`, 8.6),
  ];
  const pagesOut = flowPages('bench', 'Backing sheet · Stage 0', esc(B.title), blocks);
  if (pagesOut.length > 1) warn(`the bench sheet runs to ${pagesOut.length} pages`);
}

// ---------- 6.7 Map sheets -------------------------------------------------------------------------------------------
const MAPS = new Map();
function loadMaps() {
  const files = DIAG && Array.isArray(DIAG.files) ? DIAG.files : [];
  for (const st of stages) {
    const entry = files.find((f) => f.stage === st.n);
    if (!entry) { if (st.wiresAdded.length) fail(`diagrams/diagrams.json has no file for stage ${st.n}`); continue; }
    if (!st.wiresAdded.length) continue;
    const svg = loadSvg(entry.file, `m${st.n}`);
    if (!svg) { fail(`missing ${entry.file}`); continue; }
    if (svg.rev && svg.rev !== REV) fail(`${entry.file} is Rev ${svg.rev}, the data is Rev ${REV}: regenerate the diagrams`);
    MAPS.set(st.n, { ...svg, symId: addSymbol(svg, `sym-map-${st.n}`) });
  }
  const all = files.find((f) => f.stage === 'all');
  if (all) {
    const svg = loadSvg(all.file, 'mall');
    if (svg) {
      if (svg.rev && svg.rev !== REV) fail(`${all.file} is Rev ${svg.rev}, the data is Rev ${REV}`);
      MAPS.set('all', { ...svg, symId: addSymbol(svg, 'sym-map-all') });
    }
  } else fail('diagrams/diagrams.json has no whole-rover wiring file');
}
function mapPage(n) {
  const m = MAPS.get(n);
  addPage({ id: n === 'all' ? 'wiring' : `map-${n}`, kind: 'sheet', html: `<svg class="full" viewBox="0 0 210 297" role="img" aria-label="${esc(m.title)}"><use href="#${m.symId}"/></svg>`, estH: 0, mapOf: n });
}

// ---------- 6.8 Backup pages -----------------------------------------------------------------------------------------
function backupPage() {
  const B = BACK.backup;
  const list = design.safety.finalChecklist || [];
  if (checksData['final-checklist'] && checksData['final-checklist'].min !== list.length) fail(`safety.finalChecklist has ${list.length} lines but checks.final-checklist is ${checksData['final-checklist'].min}`);
  const blocks = [para(T(B.intro, 'backup intro'), 9.4), h2(esc(B.checklistTitle)), para(T(B.checklistIntro, 'backup checklist'), 8.8),
    checkList(list.map((t) => esc(capFirst(t))), 9.2, CONTENT.w, (i) => ` data-check="${i + 1}"`),
    para(`Date: ______________ &nbsp; Lines passed: ____ of ${esc(list.length)}`, 9.2)];
  blocks.push(h2(esc(B.fallbackTitle)));
  const fr = design.fallbacks.map((f) => ({ attrs: ` id="fb-${esc(f.id.split('-')[0])}"`, cells: [{ html: `<b>${esc(f.id.split('-')[0])}</b>`, text: f.id.split('-')[0], bold: true }, { text: capFirst(cleanData(f.when)) }, { text: cleanData(f.what) }] }));
  const ft = makeTable({ cols: [{ w: 24 }, { w: 70 }, { w: 96 }], head: ['Backup', 'When', 'What to do'], rows: fr, pt: 8.1 });
  blocks.push(block(ft.html, ft.h));
  blocks.push(h2(esc(B.stopWorkTitle)));
  blocks.push(checkList(B.stopWork.map((t, i) => T(t, `backup stop work ${i + 1}`)), 9));
  flowPages('backup', 'Backup pages', esc(B.title), blocks);
}

// ---------- 6.9 Pin map ------------------------------------------------------------------------------------------------
function namedIds(t) {
  return String(t).replace(/\b(?:under|crossed by the link) ([a-z0-9-]+)\b/g, (m, id) => {
    const p = partById.get(id); if (p) return `under the ${shortName(p.name).replace(/^./, (c) => c.toLowerCase())}`;
    const c = connById.get(id); if (c) return `crossed by the link ${String(c.from).replace(/^bb\./, '')} to ${String(c.to).replace(/^bb\./, '')}`;
    return m;
  });
}
function pinsPage() {
  const P = BACK.pins;
  const rows = [];
  const jumperFor = (ref) => wiring.connections.find((c) => c.from === ref && c.kind === 'jumper-mf');
  const holeWords = (h) => {
    if (!h) return '';
    const m = String(h).match(/^bb\.([a-j])(\d+)$/);
    if (m) return `${m[1] <= 'e' ? 'left' : 'right'} row ${m[2]} (${m[1]}${m[2]})`;
    const r = String(h).match(/^bb\.(Lp|Ln|Rp|Rn)(\d+)$/);
    if (r) { const rail = wiring.breadboard.rails[r[1]]; return `${rail ? `${rail.net} rail, ${rail.side.split(' (')[0]}` : r[1]} (${r[1]}${r[2]})`; }
    return h;
  };
  for (const pm of design.pinMap) {
    const j = jumperFor(pm.brainPin);
    const to = String(pm.to);
    const far = (() => { const [pid, pin] = to.split('.'); const p = partById.get(pid); const q = p && (p.pins || []).find((x) => x.name === pin); return p && q && pid !== 'bb' ? `${shortName(p.name).replace(/^0\.96 in /, '')} ${pinLabel(q)}` : ''; })();
    rows.push({ cells: [{ html: `<b>${esc(P.signals[pm.signal] || pm.signal)}</b>${far ? `<span class="sm">${esc(far)}</span>` : ''}`, measure: [{ text: P.signals[pm.signal] || pm.signal, bold: true }].concat(far ? [{ text: far, pt: 7.2 }] : []) }, { text: String(pm.gpio), cls: 'n' }, { text: `${pm.boardPos.brain.header} · ${pm.boardPos.brain.posFromUsb}` }, { html: j ? `${swatch(j.colour)}${esc(j.colour)}` : '', text: j ? j.colour : '' }, { text: j ? j.tag || '' : '' }, { text: j ? holeWords(j.to) : '' }] });
  }
  for (const pw of design.powerPins) {
    const j = jumperFor(`brain.${pw.pin}`);
    rows.push({ cls: 'sub', cells: [{ html: `<b>${esc(P.power[pw.pin] || pw.pin)}</b><span class="sm">pin ${esc(pinLabel((partById.get('brain').pins || []).find((q) => q.name === pw.pin) || { name: pw.pin }))}</span>`, measure: [{ text: P.power[pw.pin] || pw.pin, bold: true }, { text: 'pin 3V3', pt: 7.2 }] }, { text: '–', cls: 'n' },{ text: `${pw.header} · ${pw.posFromUsb}` }, { html: j ? `${swatch(j.colour)}${esc(j.colour)}` : '', text: j ? j.colour : '' }, { text: j ? j.tag || '' : '' }, { text: j ? holeWords(j.to) : '' }] });
  }
  const t = makeTable({ cols: [{ w: 56 }, { w: 13, cls: 'n' }, { w: 20 }, { w: 21 }, { w: 20 }, { w: 60 }], head: ['Signal', 'GPIO', 'Header · pin', 'Jumper', 'Tag', 'Breadboard'], rows, pt: 8 });
  const railText = Object.entries(wiring.breadboard.rails).map(([k, v]) => `<b>${esc(k)}</b> ${esc(v.net)}, ${esc(v.side)}`).join(' · ');
  const blocks = [para(T(P.intro, 'pins intro'), 8.8), block(t.html, t.h), h2(esc(P.railsTitle)), para(railText, 8.4),
    h2(esc(P.keepTitle)), para((wiring.breadboard.keepEmpty || []).map((t) => esc(namedIds(t))).join(' · '), 8.4)];
  blocks.push(h2(esc(P.neverTitle)), para(`<b>GPIO ${design.forbiddenGpio.map(esc).join(', ')}</b>. ${T(P.neverNote, 'pins never')}`, 8.8));
  blocks.push(h2(esc(P.spareTitle)), para(`GPIO ${(design.pinBudget.sparePins || []).map(esc).join(', ')} (${esc(design.pinBudget.spare)} spare).`, 8.8));
  blocks.push(h2(esc(P.cameraTitle)), para(`${esc(design.cameraBoard ? design.cameraBoard.board : '')}: ${T(P.cameraNote, 'pins camera')} Fixed address ${esc(design.firmware.camera ? design.firmware.camera.ip : '')}.`, 8.8));
  flowPages('pins', 'Backup pages', esc(P.title), blocks);
}

// ---------- 6.10 Power budget --------------------------------------------------------------------------------------------
function powerPage() {
  const P = BACK.power; const pb = design.powerBudget;
  const or = pb.bankOutputs.map((o) => ({ cells: [{ html: `<b>${esc(o.output)}</b>`, text: String(o.output) }, { text: cleanData(o.feeds) }, { text: String(o.avgA), cls: 'n' }, { text: String(o.peakA), cls: 'n' }, { text: String(o.limitA), cls: 'n' }, { text: `${o.pctOf2A} %`, cls: 'n' }] }));
  const ot = makeTable({ cols: [{ w: 14 }, { w: 108 }, { w: 17, cls: 'n' }, { w: 17, cls: 'n' }, { w: 17, cls: 'n' }, { w: 17, cls: 'n' }], head: ['Output', 'Feeds', 'Average A', 'Peak A', 'Limit A', 'Of rating'], rows: or, pt: 8 });
  const lr = pb.loads.map((l) => ({ cells: [{ text: cleanData(l.what) }, { text: String(l.avgA), cls: 'n' }, { text: String(l.peakA), cls: 'n' }, { text: cleanData(l.rail) }, { text: String(l.output), cls: 'n' }] }));
  const lt = makeTable({ cols: [{ w: 104 }, { w: 14, cls: 'n' }, { w: 14, cls: 'n' }, { w: 44 }, { w: 14, cls: 'n' }], head: ['Load', 'Avg A', 'Peak A', 'Rail', 'Output'], rows: lr, pt: 7.6 });
  const fr = pb.faultCases.map((f) => ({ cells: [{ text: capFirst(cleanData(f.case)) }, { text: String(f.output1A), cls: 'n' }, { text: cleanData(f.note || '') }] }));
  const ft = makeTable({ cols: [{ w: 84 }, { w: 20, cls: 'n' }, { w: 86 }], head: ['Case', `Output ${esc(pb.bankOutputs[0].output)}, A`, 'Note'], rows: fr, pt: 7.8 });
  const blocks = [para(T(P.intro, 'power intro'), 9),
    h2(esc(P.outputsTitle)), block(ot.html, ot.h), h2(esc(P.loadsTitle)), block(lt.html, lt.h),
    h2(esc(P.regTitle)), para(T(P.reg, 'power reg'), 8.8),
    h2(esc(P.runtimeTitle)), para(T(P.runtime, 'power runtime'), 8.8),
    h2(esc(P.rulesTitle)), rulesList([...pb.rules, `Brownout detector: ${pb.brownoutDetector}.`].map((r) => esc(cleanData(r))), '', 7.9),
    h2(esc(P.faultsTitle)), block(ft.html, ft.h),
  ];
  flowPages('power', 'Backup pages', esc(P.title), blocks);
}

// ---------- 6.11 IDE settings (from docs/IDE-Settings.md) -----------------------------------------------------------------
function mdToBlocks(src) {
  const lines = src.split(/\r?\n/);
  const out = []; let i = 0;
  const isSpecial = (l) => /^(#{1,6}\s|\||>|\d+\.\s|[-*]\s)/.test(l);
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { out.push({ t: 'h', level: m[1].length, text: m[2] }); i++; continue; }
    if (/^\|/.test(l)) { const rows = []; while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]); out.push({ t: 'table', rows }); continue; }
    if (/^>/.test(l)) { const ps = []; while (i < lines.length && /^>/.test(lines[i])) ps.push(lines[i++].replace(/^>\s?/, '')); out.push({ t: 'quote', text: ps.join(' ') }); continue; }
    if (/^\d+\.\s/.test(l) || /^[-*]\s/.test(l)) {
      const ordered = /^\d+\.\s/.test(l); const items = [];
      while (i < lines.length && (ordered ? /^\d+\.\s/ : /^[-*]\s/).test(lines[i])) {
        let it = lines[i++].replace(/^(\d+\.|[-*])\s+/, '');
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !isSpecial(lines[i].trim())) it += ' ' + lines[i++].trim();
        items.push(it);
      }
      out.push({ t: ordered ? 'ol' : 'ul', items }); continue;
    }
    const ps = []; while (i < lines.length && lines[i].trim() && !isSpecial(lines[i])) ps.push(lines[i++].trim());
    out.push({ t: 'p', text: ps.join(' ') });
  }
  return out;
}
function idePages() {
  const P = BACK.ide;
  const blocks = [];
  // fix round (USER-24): what to copy to your computer comes first (the pack folder also holds the compile toolchain)
  if (P.copy) blocks.push(noteBox('tip', P.copyTitle, T(P.copy, 'ide copy'), 8.6));
  if (!IDE_MD) { warn('docs/IDE-Settings.md is missing: the IDE pages show the board menu from design.json only'); }
  const md = IDE_MD ? mdToBlocks(IDE_MD) : [];
  for (const b of md) {
    if (b.t === 'h' && b.level === 1) continue;
    if (b.t === 'h') blocks.push(h2(markup(b.text)));
    else if (b.t === 'p') blocks.push(para(markup(b.text), 8.8));
    else if (b.t === 'quote') blocks.push(noteBox('warn', '', markup(b.text.replace(/^\*\*STOP\.\*\*\s*/, '')), 8.6));
    else if (b.t === 'ol' || b.t === 'ul') {
      const html = `<${b.t} style="margin:0 0 2mm;padding-left:6mm;font-size:8.8pt">${b.items.map((x) => `<li style="margin-bottom:0.8mm">${markup(x)}</li>`).join('')}</${b.t}>`;
      blocks.push(block(html, b.items.reduce((a, x) => a + nLines(x, CONTENT.w - 6, 8.8) * LH(8.8, 1.34) + 0.8, 0) + 2));
    } else if (b.t === 'table') {
      const cells = (r) => r.replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim());
      const rowsRaw = b.rows.filter((r) => !/^\|\s*:?-{2,}/.test(r));
      const head = cells(rowsRaw[0]);
      const n = head.length;
      const w = n === 2 ? [70, 120] : n === 3 ? [50, 50, 90] : Array(n).fill(CONTENT.w / n);
      const t = makeTable({ cols: w.map((x) => ({ w: x })), head: head.map(markup), rows: rowsRaw.slice(1).map((r) => ({ cells: cells(r).map((c) => ({ html: markup(c), text: c })) })), pt: 8 });
      blocks.push(block(t.html, t.h));
    }
  }
  if (!md.length) {
    const ir = Object.entries(design.firmware.board.ideSettings).map(([k, v]) => ({ cells: [{ text: k }, { text: v }] }));
    const it = makeTable({ cols: [{ w: 70 }, { w: 120 }], head: ['Tools menu', 'Setting'], rows: ir, pt: 8 });
    blocks.push(block(it.html, it.h));
  }
  blocks.push(para(`<span style="color:#4E5761">${T(P.source, 'ide source')}</span>`, 7.8));
  flowPages('ide', 'Backup pages · your computer', esc(P.title), blocks);
}

// ---------- 6.12 Troubleshooting --------------------------------------------------------------------------------------------
let FACES = null;
function troublePage() {
  const P = BACK.trouble;
  const rows = P.rows.map((r, i) => ({ cells: [{ html: `<b>${T(r.s, `trouble ${i + 1}`)}</b>`, text: plain(tx(r.s, 'm')), bold: true }, { html: T(r.c, `trouble ${i + 1}`), text: plain(tx(r.c, 'm')) }, { html: T(r.f, `trouble ${i + 1}`), text: plain(tx(r.f, 'm')) }] }));
  const t = makeTable({ cols: [{ w: 50 }, { w: 62 }, { w: 78 }], head: ['Symptom', 'Check', 'Fix'], rows, pt: 7.9 });
  const beeps = design.safety.beepCodes.map((b) => {
    const hits = P.beepFix.filter((f) => b.meaning.toLowerCase().includes(f.match.toLowerCase()));
    if (hits.length !== 1) fail(`troubleshooting: beep code "${b.meaning}" matches ${hits.length} fixes in back.json`);
    return { cells: [{ html: `<b>${esc(b.code)}</b>`, text: b.code }, { text: b.meaning }, { html: hits[0] ? T(hits[0].fix, 'beep fix') : '', text: hits[0] ? plain(hits[0].fix) : '' }] };
  });
  const bt = makeTable({ cols: [{ w: 30 }, { w: 60 }, { w: 100 }], head: ['Beeps', 'Means', 'Do this'], rows: beeps, pt: 7.9 });
  const st = design.firmware.face.states; const half = Math.ceil(st.length / 2);
  const fcell = (f) => (f ? [{ html: `<b>${esc(f.state)}</b>`, text: f.state }, { text: [f.eyes, f.beep ? `beep: ${/^[a-z]+\.[a-zA-Z.]+$/.test(f.beep) ? 'its beep code (table above)' : f.beep}` : '', f.after || ''].filter(Boolean).join('; ') }] : [{ text: '' }, { text: '' }]);
  const faces = []; for (let i = 0; i < half; i++) faces.push({ cells: [...fcell(st[i]), ...fcell(st[i + half])] });
  const fct = makeTable({ cols: [{ w: 17 }, { w: 78 }, { w: 17 }, { w: 78 }], head: ['Face', 'Eyes, beep, when', 'Face', 'Eyes, beep, when'], rows: faces, pt: 7.8 });
  FACES = { title: P.facesTitle, table: fct };
  flowPages('trouble', 'Backup pages', esc(P.title), [para(T(P.intro, 'trouble intro'), 9), { html: t.html, h: t.h, split: (a, b) => t.chunks(a, b) }, h2(esc(P.beepsTitle)), block(bt.html, bt.h)]);
}

// ---------- 6.13 Phone tips + explore ---------------------------------------------------------------------------------------
function explorePage() {
  const P = BACK.phone; const E = BACK.explore;
  const notes = design.firmware.phoneNotes || [];
  const pick = (word) => notes.filter((x) => x.includes(word));
  const both = [...notes.filter((x) => !/Android|iPhone/.test(x)), ...P.both].map((t, i) => T(t, `phone both ${i + 1}`));
  const andr = [...pick('Android').map((x) => capFirst(x.replace(/^Android:\s*/, ''))), ...P.android].map((t, i) => T(t, `phone android ${i + 1}`));
  const ios = [...pick('iPhone').map((x) => capFirst(x.replace(/^iPhone:\s*/, ''))), ...P.iphone].map((t, i) => T(t, `phone iphone ${i + 1}`));
  const colW = (CONTENT.w - 5) / 2;
  const a = rulesList(andr, '', 8.5, colW), b = rulesList(ios, '', 8.5, colW);
  const blocks = [
    block(`<h2 id="phone">${esc(P.title)}</h2>`, LH(11, 1.15) + 4.2),
    rulesList(both, '', 8.6),
    block(`<div class="cols2"><div><h3>Android</h3>${a.html}</div><div><h3>iPhone</h3>${b.html}</div></div>`, Math.max(a.h, b.h) + LH(7.9, 1.2) + 1),
    block(`<h2 id="explore">${esc(E.title)}</h2>`, LH(11, 1.15) + 4.2),
    block('<h3>It can</h3>', LH(7.9, 1.2) + 1), rulesList(E.can.map((t, i) => T(t, `explore can ${i + 1}`)), 'go', 8.6),
    block('<h3>It cannot</h3>', LH(7.9, 1.2) + 1), rulesList(E.cannot.map((t, i) => T(t, `explore cannot ${i + 1}`)), 'red', 8.6),
    block(`<h3>${esc(E.limitsTitle)}</h3>`, LH(7.9, 1.2) + 1), para(T(E.limits, 'explore limits'), 8.6),
    para(T(E.runtime, 'explore runtime'), 8.8),
  ];
  if (FACES) blocks.push(h2(esc(FACES.title)), block(FACES.table.html, FACES.table.h));
  flowPages('explore', 'Backup pages', 'Phone tips and explore mode', blocks);
}

// ---------- 6.14 Why these parts --------------------------------------------------------------------------------------------
function whyPage() {
  const W = BACK.why;
  const rows = parts.lines.filter((l) => !l.owned).map((l) => {
    const why = W.lines[l.lineId];
    if (!why) fail(`why-these-parts: no text for line ${l.lineId}`);
    return { cells: [{ html: `<b>${esc(l.name)}</b>${l.owned ? '<span class="sm">not included</span>' : l.cameraAddOn ? '<span class="sm">camera add-on</span>' : ''}`, measure: [{ text: l.name, bold: true }] }, { text: l.whatItDoes || '' }, { html: why ? T(why, `why ${l.lineId}`) : '', text: why ? plain(tx(why, 'm')) : '' }] };
  });
  const owned = parts.lines.filter((l) => l.owned);
  for (const l of owned) if (!W.lines[l.lineId]) fail(`why-these-parts: no text for line ${l.lineId}`);
  rows.push({ cls: 'sub', cells: [{ html: '<b>Not included</b>', text: 'Not included', bold: true }, { span: 2, html: owned.map((l) => `<b>${esc(shortName(l.name))}:</b> ${T(W.lines[l.lineId] || '', `why ${l.lineId}`)}`).join(' '), text: owned.map((l) => `${shortName(l.name)}: ${plain(tx(W.lines[l.lineId] || '', 'm'))}`).join(' ') }] });
  const t = makeTable({ cols: [{ w: 40 }, { w: 76 }, { w: 74 }], head: ['Part', 'What it does', 'Why this one'], rows, pt: 7.5 });
  // every change that relaxes a target of the first plan (a deviation that waives a requirement), in one table
  const waiving = design.deviationsFromBaseline.filter((d) => d.waives && d.waives.length);
  // plain voice; an internal review reference at the start ("QA finding ELEC-01 (blocker): ...") is dropped
  const voice = (t) => capFirst(cleanData(t).replace(/^QA finding [A-Z]+-\d+(?:\s*\([^)]*\))?:\s*/i, '')).replace(/\b([Cc])lient decision\b/g, (m, c) => (c === 'C' ? 'Design decision' : 'design decision')).replace(/\bthe client's (?:own )?/g, 'the ').replace(/\b[Tt]he client\b/g, 'the design');
  const devTable = (list, first) => makeTable({ cols: [{ w: 28 }, { w: 44 }, { w: 54 }, { w: 64 }], head: ['What', first, 'Now', 'Why'],
    rows: list.map((d) => ({ attrs: ` data-dev="${esc(d.id)}"`, cells: [{ html: `<b>${esc(d.item)}</b>`, text: d.item }, { text: voice(d.baseline) }, { text: voice(d.revA) }, { text: voice(d.why) }] })), pt: 7.7 });
  const built = rulesList(W.built.map((x, i) => T(x, `why built ${i + 1}`)), '', 8.5);
  const blocks = [para(T(W.intro, 'why intro'), 8.8), built, { html: t.html, h: t.h, split: (a, b) => t.chunks(a, b) }];
  if (waiving.length) { const dt = devTable(waiving, 'First plan'); blocks.push(h2(esc(W.devTitle)), para(T(W.devIntro, 'why dev intro'), 8.6), block(dt.html, dt.h)); }
  flowPages('why', 'Backup pages', esc(W.title), blocks);
}

// ---------- 6.15 UK-only alternatives ---------------------------------------------------------------------------------------
function ukPage() {
  const U = BACK.uk;
  const rows = parts.lines.filter((l) => !l.owned).map((l) => {
    const u = l.ukAlternative;
    if (!u) return { cells: [{ html: `<b>${esc(l.name)}</b>`, text: l.name, bold: true }, { span: 4, html: '<span style="color:#7C858F">No Verified UK source that meets the spec.</span>', text: 'No Verified UK source that meets the spec.' }] };
    const pick = u.variant && u.variant !== 'only one option' ? ` (pick: ${u.variant})` : '';
    return { attrs: ` data-uk="${esc(l.lineId)}"`, cells: [{ html: `<b>${esc(l.name)}</b>`, text: l.name, bold: true }, { html: `<b>${esc(u.shop)}</b> · ${esc(u.title || '')}${esc(pick)}`, text: `${u.shop} · ${u.title || ''}${pick}` }, { text: money(u.deliveredGBP), cls: 'n' }, { html: tag(u.evidence), text: 'V' }, { html: shopLink('uk', l.lineId, u.url), text: 'x' }] };
  });
  // '£ delivered' needs about 18 mm in print (it overflowed the 15 mm column into 'Tag').
  const t = makeTable({ cols: [{ w: 40 }, { w: 84 }, { w: 19, cls: 'n' }, { w: 9, cls: 'c' }, { w: 38 }], head: ['Part', 'UK shop and item', '£ delivered', 'Tag', 'Link'], rows, pt: 7.8 });
  const uo = PT_.ukOnly;
  const nameOf = (id) => (lineById.get(id) || { name: id }).name;
  const miss = uo ? [...(uo.missingCoreLines || []), ...(uo.missingCameraLines || [])].map(nameOf) : [];
  const sum = uo ? para(`<b>A UK-only basket</b> (${esc(uo.shops.join(' + '))}, Verified sources only) would cost about <b>£${money(uo.totalGBP)}</b> (core £${money(uo.coreGBP)}), and it still leaves out ${esc(miss.join(', ') || 'nothing')}: no Verified UK source meets the spec for ${miss.length > 1 ? 'those' : 'that'}.`, 8.6) : block('', 0);
  flowPages('uk', 'Backup pages', esc(U.title), [para(T(U.intro, 'uk intro'), 8.8), noteBox('warn', '', T(U.warn, 'uk warn'), 8.6), { html: t.html, h: t.h, split: (a, b) => t.chunks(a, b) }, sum]);
}

// ---------- 6.16 Cutting template -------------------------------------------------------------------------------------------
function templatePages() {
  const pages = TPLMETA && Array.isArray(TPLMETA.pages) ? TPLMETA.pages : [];
  if (!pages.length) { fail('templates/chassis-template.json lists no pages'); return; }
  if (TPLMETA.meta && TPLMETA.meta.rev !== REV) fail(`the cutting template is Rev ${TPLMETA.meta.rev}, the data is Rev ${REV}`);
  for (const p of pages) {
    const svg = loadSvg(p.file, `t${p.page}`);
    if (!svg) { fail(`missing template page ${p.file}`); continue; }
    if (svg.vb.trim() !== '0 0 210 297') fail(`${p.file}: viewBox ${svg.vb} is not a 1:1 A4 page`);
    addPage({ id: `template-${p.page}`, kind: 'sheet', cls: 'tpl', html: `<svg class="full" viewBox="${svg.vb}" width="210mm" height="297mm"${svg.ff ? ` font-family="${svg.ff}"` : ''} role="img" aria-label="${esc(svg.title)}">${svg.body}</svg>`, estH: 0, template: p.page });
  }
}

// =====================================================================================================================
// 7. Assemble
// =====================================================================================================================
loadMaps();
overviewPage();
shopPages();
goodsInPage();
safetyPage();
for (const st of stages) {
  stagePage(st);
  if (EXTRA.get(st.n).sheet === 'bench') benchPage();
  if (MAPS.has(st.n)) mapPage(st.n);
}
backupPage();
if (MAPS.has('all')) mapPage('all');
pinsPage();
powerPage();
idePages();
troublePage();
explorePage();
whyPage();
ukPage();
templatePages();

const PNO = new Map(PAGES.map((p, i) => [p.id, i + 1]));
// in-page anchors that page references may name (the page that holds them, wherever the flow put them)
for (const anchor of ['owned', 'household', 'contact']) {
  const at = PAGES.findIndex((p) => p.html.includes(`id="${anchor}"`));
  if (at >= 0 && !PNO.has(anchor)) PNO.set(anchor, at + 1);
}
const total = PAGES.length;
for (const id of PAGE_REFS) if (!PNO.has(id)) fail(`page reference {{page.${id}}} names no page`);
const bodyHtml = PAGES.map((p, i) => {
  const cls = [...new Set(['page', p.kind, ...String(p.cls || '').split(' ')].filter(Boolean))].join(' ');
  const foot = p.kind === 'sheet' ? (p.template ? '' : `<span class="pno">p. ${i + 1} of ${total}</span>`) : footHtml(i + 1, total);
  return `<section class="${cls}" id="${p.id}" data-page="${i + 1}"${p.stage != null ? ` data-stage="${p.stage}"` : ''}>\n${p.html}\n${foot}\n</section>`;
}).join('\n')
  .replace(/@@PAGE:([a-z0-9-]+)@@/g, (m, id) => (PNO.has(id) ? String(PNO.get(id)) : m));
const fill = (s, marker, value) => { const parts2 = s.split(marker); if (parts2.length !== 2) { fail(`guide/template.html: marker ${marker} must appear exactly once`); return s; } return parts2[0] + value + parts2[1]; };
html = tx(TEMPLATE, 'guide/template.html'); // the shell's own placeholders, before any page is inserted
html = fill(html, '/*@density*/', DENSITY_CSS);
html = fill(html, '<!--@defs-->', `<svg class="defs" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">${SYMBOLS.join('\n')}</svg>`);
html = fill(html, '<!--@pages-->', bodyHtml);

// =====================================================================================================================
// 8. Checks
// =====================================================================================================================
// 8.1 placeholders
const leftovers = html.match(/\{\{[^}]*\}\}|@@[A-Z]+[^@]*@@/g) || [];
result('placeholders', leftovers.length === 0 && !problems.some((p) => p.startsWith('unresolved placeholder')), leftovers.length ? `unresolved: ${[...new Set(leftovers)].slice(0, 6).join(' ')}` : 'every placeholder resolved');
if (leftovers.length) fail(`the output still holds placeholders: ${[...new Set(leftovers)].slice(0, 8).join(' ')}`);

// 8.2 stage pages
{
  const stagePages = PAGES.filter((p) => p.kind === 'stage');
  const okOrder = stagePages.length === stages.length && stagePages.every((p, i) => p.stage === stages[i].n);
  if (!okOrder) fail('stage pages are missing or out of order');
  const bad = [];
  for (const st of stages) {
    const pg = PAGES.find((p) => p.id === `stage-${st.n}`);
    const sec = (html.match(new RegExp(`<section class="[^"]*" id="stage-${st.n}"[\\s\\S]*?</section>`)) || [''])[0];
    const why = [];
    if (!pg || !pg.counts.parts) why.push('no parts');
    if (!pg || !pg.counts.tools) why.push('no tools');
    if (!(st.timeMin > 0) || !/class="pill" data-time="\d+"/.test(sec)) why.push('no time');
    const stopsHere = STOP_SEEN.filter((s) => s.stage === st.n);
    if (!stopsHere.some((s) => s.limitRef && s.hasNumber)) why.push('no STOP box with a number');
    const boxes = (sec.match(/<li class="s[^"]*" data-step=/g) || []).length;
    if (boxes !== st.steps.length || boxes < 1) why.push(`checkboxes ${boxes} of ${st.steps.length}`);
    const stopsRendered = (sec.match(/data-stop="/g) || []).length;
    if (stopsRendered !== st.stop.length) why.push(`STOP boxes ${stopsRendered} of ${st.stop.length}`);
    if (why.length) bad.push(`stage ${st.n}: ${why.join(', ')}`);
  }
  if (bad.length) bad.forEach(fail);
  result('stage-pages', okOrder && !bad.length, `${stages.length} stage pages: each has parts, tools, a time, numbered STOP boxes and checkboxes`);
  // every STOP id once in the whole document
  const ids = stages.flatMap((s) => s.stop.map((x) => x.id));
  const dup = ids.filter((id) => (html.match(new RegExp(`data-stop="${id}"`, 'g')) || []).length !== 1);
  if (dup.length) fail(`STOP boxes not shown exactly once: ${dup.join(', ')}`);
  result('stop-boxes', !dup.length, `${ids.length} STOP boxes, each shown once`);
}

// 8.3 shopping links
{
  const hrefs = [...html.matchAll(/<a class="lnk" href="([^"]+)"[^>]*data-link="([a-z]+):([^"]+)"/g)].map((m) => ({ href: m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"'), kind: m[2], id: m[3] }));
  const bad = [];
  const want = new Map();
  for (const l of [...coreLines, ...camLines]) want.set(`part:${l.lineId}`, l.chosen.url);
  for (const t of boughtTools) want.set(`tool:${t.toolId}`, t.chosen.url);
  for (const l of parts.lines.filter((x) => !x.owned && x.ukAlternative)) want.set(`uk:${l.lineId}`, l.ukAlternative.url);
  const seen = new Map();
  for (const h of hrefs) {
    const key = `${h.kind}:${h.id}`;
    seen.set(key, (seen.get(key) || 0) + 1);
    if (!want.has(key)) bad.push(`${key} is not a bought line`);
    else if (want.get(key) !== h.href) bad.push(`${key} links to ${h.href}, data says ${want.get(key)}`);
  }
  for (const [k] of want) if (seen.get(k) !== 1) bad.push(`${k} shown ${seen.get(k) || 0} times`);
  const otherExternal = [...html.matchAll(/<a\b[^>]*href="(https?:[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&')).filter((u) => ![...want.values()].includes(u));
  if (otherExternal.length) bad.push(`links that are not in the data: ${otherExternal.slice(0, 3).join(' ')}`);
  bad.forEach(fail);
  result('shop-links', !bad.length, `${hrefs.length} shop links match data/parts.json and data/tools.json`);
}

// 8.4 offline and CSP
{
  const bad = [];
  if (!/<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">/.test(html)) bad.push('strict CSP meta missing');
  if (/<script\b/i.test(html)) bad.push('a <script> element');
  if (/<link\b/i.test(html)) bad.push('a <link> element');
  if (/<(iframe|object|embed|audio|video|source|base)\b/i.test(html)) bad.push('an embedding element');
  if (/\ssrc\s*=\s*["'](?!data:)/i.test(html)) bad.push('an element loading an outside file');
  if (/url\(\s*["']?(?!#|data:)/i.test(html)) bad.push('CSS url() to an outside file');
  if (/@import/i.test(html)) bad.push('CSS @import');
  if (/\s(?:xlink:)?href\s*=\s*["'](?!#|https?:)/i.test(html)) bad.push('a link to a local file');
  if (/PIP_AP_PASSPHRASE\s+"[^"]+"/.test(html)) bad.push('a passphrase value');
  bad.forEach(fail);
  result('offline', !bad.length, 'strict CSP, no scripts, no outside files');
}

// 8.5 authored sources: no typed numbers outside placeholders
{
  const allowWords = /\b(?:ESP32(?:-S3|-CAM(?:-MB)?)?|S3|DevKitC-1|N16R8|TCRT5000|VL53L0X|SSD1306|DRV8833|HW-627|N20|OV2640|MB-102|XL830L|PS1240|CH340|CH343|I2C|3V3(?:-[12])?|5V|GND-2|A0|D0|N[1-4]|IN[1-4]|OUT[1-4]|J[13]|10A|IO0|M[23]|1k|10k|A4|1:1|IDE 2|3D|DR-1)\b/g;
  const stageRef = /\b[Ss]tages? (\d)\b/g;
  const stopRef = /\bs\d-[a-z0-9-]+\b/g;
  const fbRef = /\bf\d\b/g;
  const bad = [];
  const lint = (str, where) => {
    if (typeof str !== 'string') return;
    let s = str.replace(TOKEN, ' ');
    s = s.replace(stopRef, (m) => { if (!stages.some((st) => st.stop.some((x) => x.id === m))) bad.push(`${where}: unknown STOP box ${m}`); return ' '; });
    s = s.replace(stageRef, (m, n) => { if (!stages.some((st) => String(st.n) === n)) bad.push(`${where}: no stage ${n}`); return ' '; });
    s = s.replace(fbRef, (m) => { if (!design.fallbacks.some((f) => f.id.startsWith(`${m}-`))) bad.push(`${where}: no fallback ${m}`); return ' '; });
    s = s.replace(allowWords, ' ');
    const m = s.match(/\d+/);
    if (m) bad.push(`${where}: typed number "${m[0]}" in "${str.slice(0, 70)}"`);
  };
  const walk = (v, where) => { if (typeof v === 'string') lint(v, where); else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`)); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (['n', 'after', 'before', 'afterText', 'beforeText', 'id', 'stopAfter', 'uses', 'when', 'about', 'kind', 'match'].includes(k)) { if (k === 'uses') x.filter((u) => /^text:/.test(u)).forEach((u) => lint(u.slice(5), `${where}.uses`)); continue; } walk(x, `${where}.${k}`); } };
  walk(FRONT, 'guide/pages/front.json');
  walk(BACK, 'guide/pages/back.json');
  for (const [n, ex] of EXTRA) walk(ex, `guide/stages/stage-${n}.json`);
  const tplText = TEMPLATE.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ');
  lint(tplText, 'guide/template.html');
  bad.forEach(fail);
  result('no-typed-numbers', !bad.length, 'authored guide text holds no typed price, pin, dimension or time');
}

// 8.6 page fit (estimate)
{
  const over = []; const tight = [];
  for (const p of PAGES) {
    if (p.kind === 'sheet') continue;
    const pct = p.estH / CONTENT.h;
    if (pct > 1.0) over.push(`${p.id} ${Math.round(pct * 100)} %`);
    else if (pct > 0.97) tight.push(`${p.id} ${Math.round(pct * 100)} %`);
  }
  if (tight.length) warn(`pages close to full (estimate): ${tight.join(', ')}`);
  over.forEach((o) => fail(`page may overflow A4 (estimate): ${o}`));
  result('page-fit', !over.length, `${PAGES.filter((p) => p.kind !== 'sheet').length} text pages fit A4 by estimate (${PAGES.filter((p) => p.kind === 'stage').map((p) => `${p.stage}:${p.density}`).join(' ')})`);
}

// 8.7 figure slots
{
  const missing = SLOTS.filter((s) => s.status === 'missing');
  const drawn = SLOTS.filter((s) => s.status === 'drawn-fallback');
  if (missing.length || drawn.length) warn(`figure slots waiting for renders: ${[...missing, ...drawn].map((s) => s.id).join(', ')} (see guide/slots.json)`);
  if (STRICT_FIG && missing.length) fail(`--strict-figures: ${missing.length} figure slots have no render`);
  result('figures', !(STRICT_FIG && missing.length), `${SLOTS.length} figure slots: ${SLOTS.filter((s) => s.status === 'filled').length} rendered, ${SLOTS.filter((s) => s.status === 'drawn').length} drawn from data (final), ${drawn.length} drawn until rendered, ${missing.length} waiting for a render`);
}

// 8.8 holds and draft status (reported, never hidden)
for (const l of parts.lines.filter((x) => x.hold)) warn(`parts line ${l.lineId} is ON HOLD (${l.hold.kind}): the shopping list shows it`);
if (parts.meta.status !== 'frozen') warn(`data/parts.json status is "${parts.meta.status}": the shopping list carries the draft banner`);

// =====================================================================================================================
// 9. Write or compare, then report
// =====================================================================================================================
const slotsJson = JSON.stringify({
  schema: 'pip-guide-slots/1',
  meta: { name: design.meta.name, rev: REV, runDate: design.meta.runDate, revDate: G.revDate, generatedBy: 'guide/build-guide.mjs' },
  howTo: [
    'For each slot render a PNG at the size given (px = 200 dpi), save it as "file", then run node guide/build-guide.mjs and print Build-Guide.html to Build-Guide.pdf.',
    'Stage figures: open Rover-3D.html, then window.__deskRover.setStep(step); setView("stage"); await settle(); screenshot() (the steps.json view). Hero: setStep(last stage); setView("home").',
    'PDF: A4, preferCSSPageSize true, printBackground true, margins 0, scale 1 (the two template pages must print at 1:1).',
  ],
  pdf: { format: 'A4', preferCSSPageSize: true, printBackground: true, marginMm: 0, scale: 1, pages: total, templatePages: PAGES.filter((p) => p.template).map((p) => PNO.get(p.id)) },
  fitCheck: 'After load (screen media), evaluate this in the page; it must return []: (() => { const px = 96 / 25.4; return [...document.querySelectorAll("section.page")].filter((s) => s.getBoundingClientRect().height > 297 * px + 1).map((s) => s.id); })()',
  slots: SLOTS.map((s) => ({ ...s, page: PNO.get(s.pageId) })),
}, null, 2) + '\n';

if (problems.length) finish();
if (CHECK) {
  const onDisk = existsSync(OUT_HTML) ? readFileSync(OUT_HTML, 'utf8') : null;
  const slotsOnDisk = existsSync(OUT_SLOTS) ? readFileSync(OUT_SLOTS, 'utf8') : null;
  const fresh = onDisk === html && slotsOnDisk === slotsJson;
  if (!fresh) fail(`${rel(OUT_HTML)} or ${rel(OUT_SLOTS)} is missing or out of date: run node guide/build-guide.mjs`);
  result('up-to-date', fresh, `${rel(OUT_HTML)} and ${rel(OUT_SLOTS)} match the data`);
} else {
  writeFileSync(OUT_HTML, html, 'utf8');
  writeFileSync(OUT_SLOTS, slotsJson, 'utf8');
}
finish();

function finish() {
  if (DEBUG) for (const p of PAGES) console.log(`DEBUG ${p.id.padEnd(12)} est ${Math.round(p.estH)} mm (${Math.round(p.estH / CONTENT.h * 100)} %) ${p.density || ''} ${p.blocks ? p.blocks.join(' ') : ''}`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(18)} ${r.detail}`);
  for (const w of new Set(warnings)) console.log(`WARN  ${w}`);
  for (const p of new Set(problems)) console.log(`FAIL  ${p}`);
  if (PAGES.length && !problems.length) {
    console.log(`${CHECK ? 'Checked' : 'Built'} ${rel(OUT_HTML)}: ${PAGES.length} A4 pages (${PAGES.filter((p) => p.kind === 'stage').length} stage pages), ${Math.round(html.length / 1024)} KB.`);
  }
  console.log(problems.length ? `RESULT: FAIL (${new Set(problems).size} problems)` : `RESULT: PASS${warnings.length ? ` with ${new Set(warnings).size} warnings` : ''}`);
  process.exit(problems.length ? 1 : 0);
}
