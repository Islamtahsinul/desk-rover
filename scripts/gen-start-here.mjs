#!/usr/bin/env node
// Pip (DR-1) desk rover START-HERE.html generator. One A4 page, no script, strict CSP, offline.
//
//   node scripts/gen-start-here.mjs           writes START-HERE.html at the project root
//   node scripts/gen-start-here.mjs --check   builds in memory; exit 1 if START-HERE.html on disk is stale
//
// Every number comes from data/*.json (parts.json and tools.json totals, steps.json, design.json): nothing is typed
// here. Style follows the Build Guide cover (dark band, orange rule, Bahnschrift numbers), with numbered sections on
// one A4 sheet on screen and in print.
// Machine-readable hooks for scripts/check-consistency.mjs: data-gbp="<total>" on each cost tile (data-total =
// core | camera | tools | with-camera | spare), data-stages, data-rev, and data-file on each link.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argPath = (name) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : null; };
const ROOT = argPath('--root') || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
const OUT = argPath('--out') || path.join(ROOT, 'START-HERE.html');
const rj = (f) => JSON.parse(readFileSync(path.join(ROOT, f), 'utf8'));

const design = rj('data/design.json'), steps = rj('data/steps.json'), parts = rj('data/parts.json'), tools = rj('data/tools.json');
const T = parts.totals, TT = tools.totals;
const problems = [];
const need = (cond, msg) => { if (!cond) problems.push(msg); };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r2 = (n) => Math.round(n * 100) / 100;
const money = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const gbp = (n) => '£' + money(n);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const dayRange = (a, b) => {
  if (a === b) return day(a);
  const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number);
  return ya === yb && ma === mb ? `${Number(a.split('-')[2])}-${day(b)}` : `${day(a)} to ${day(b)}`;
};
const hoursText = (min) => { const h = Math.floor(min / 60), m = min % 60; return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`; };

// ---- facts from data ----
const meta = design.meta;
const rev = meta.rev, revDate = meta.revDate || meta.runDate;
const stageCount = steps.stages.length;
const lastStage = Math.max(...steps.stages.map((s) => s.n));
const totalMin = steps.meta.totalTimeMin ?? steps.stages.reduce((a, s) => a + (s.timeMin || 0), 0);
// The Build Guide overview says "About <design.build.hoursEstimate> hours": use the same figure.
const hoursWork = Number.isFinite(design.build && design.build.hoursEstimate) ? `${design.build.hoursEstimate} hours` : hoursText(totalMin);
const bought = parts.lines.filter((l) => !l.owned);
const coreLines = bought.filter((l) => !l.cameraAddOn), camLines = bought.filter((l) => l.cameraAddOn);
const unverifiedCore = coreLines.filter((l) => l.chosen && l.chosen.evidence !== 'V');
const unverifiedCam = camLines.filter((l) => l.chosen && l.chosen.evidence !== 'V');
const delivB = (T.byShop || []).filter((b) => b.deliveryEvidence === 'B' && b.deliveryGBP > 0).map((b) => b.shop);
const checked = [...new Set([...bought, ...tools.lines.filter((l) => !l.owned)].map((l) => l.chosen && l.chosen.checkedOn).filter(Boolean))].sort();
const spare = r2(T.capGBP - T.coreGBP);
const toolsBought = tools.lines.filter((l) => !l.owned), toolsOwned = tools.lines.filter((l) => l.owned);
const toolShops = [...new Set(toolsBought.map((l) => l.chosen && l.chosen.shop).filter(Boolean))];
const holds = (T.holds || []).map((h) => (parts.lines.find((l) => l.lineId === h.lineId) || {}).name || h.lineId);
const draft = parts.meta && parts.meta.status && parts.meta.status !== 'frozen';
const partsDrawn = design.parts.filter((p) => p.onRover === true && Array.isArray(p.position)).length;
const sketch = (id) => (design.firmware.sketches || []).find((s) => s.id === id);
const ssid = design.firmware.ap.ssidDefault;
const camSplit = T.listMode === 'camera-addon';
// fix round 2026-11-30 (USER-11, BUY-05, USER-17, USER-24, USER-32, APP-009): the two conditions behind the core
// total, the household items on no list, what to copy to your computer, and where to get help
const saleEnds = (T.scenarios || []).find((s) => s.id === 'sale-ends') || null;
const onSale = (l) => !!l.chosen && Number.isFinite(l.chosen.struckPriceGBP) && l.chosen.struckPriceGBP > l.chosen.priceGBP;
const saleCore = coreLines.filter(onSale).length;
const kitronikRide = TT.partsOnThisOrderGBP > 0 && (T.byShop || []).some((b) => b.shop === TT.shop && b.coreLines > 0);
const household = (design.meta.household || []).map((h) => String(h).replace(/\s*\((?!optional)[^)]*\)/g, '').trim());
const drillMm = design.build && design.build.drillMm;
// owned: true lines and tools are priced 0: not included in the price (the builder may already have them)
const BRAND = 'Pip (DR-1) desk rover';
const ownName = (n) => String(n).replace(/\s*\([^)]*\)/g, '').replace(/^Your\s+/i, '').trim();
const notIncluded = [...parts.lines.filter((l) => l.owned), ...toolsOwned].map((l, i) => { const n = ownName(l.name); return i && /^[A-Z][a-z ]/.test(n) ? n.charAt(0).toLowerCase() + n.slice(1) : n; });
const pricesChecked = checked.length ? dayRange(checked[0], checked[checked.length - 1]) : day(revDate);

need(Number.isFinite(T.coreGBP) && Number.isFinite(T.cameraAddOnGBP) && Number.isFinite(TT.totalGBP), 'parts/tools totals missing');
need(!saleCore || (saleEnds && Number.isFinite(saleEnds.coreGBP)), 'sale prices but no sale-ends scenario in parts.json');
need(Number.isFinite(drillMm), 'design.build.drillMm missing');
need(r2(T.coreGBP + T.cameraAddOnGBP) === r2(T.totalGBP), `core + camera add-on (${T.coreGBP} + ${T.cameraAddOnGBP}) != total ${T.totalGBP}`);
for (const id of ['pip-body', 'pip-cam-planc', 'pip-bench']) need(sketch(id), `design.firmware.sketches has no ${id}`);
for (const f of ['Build-Guide.html', 'Build-Guide.pdf', 'Rover-3D.html', 'Shopping-List.csv', 'templates/chassis-template.pdf', 'firmware/README.md']) need(existsSync(path.join(ROOT, f)), `missing ${f}`);
if (problems.length) { console.error('gen-start-here: ' + problems.join('; ')); process.exit(1); }

// ---- page ----
const link = (file, text, cls = 'btn') => `<a class="${cls}" href="${esc(file)}" data-file="${esc(file)}">${text}</a>`;
const verifiedLine = unverifiedCore.length ? `${unverifiedCore.length} part price${unverifiedCore.length > 1 ? 's' : ''} Unverified` : 'Every part price Verified';
const delivLine = delivB.length ? ` ${delivB.join(' and ')} delivery is an Unverified allowance.` : '';
const camTile = camSplit
  ? `A separate list: buy it only if you want live video. With it, the total is <b data-gbp="${money(T.totalGBP)}" data-total="with-camera">${gbp(T.totalGBP)}</b>, over the cap.`
  : `It fits inside the cap with the core parts: total <b data-gbp="${money(T.totalGBP)}" data-total="with-camera">${gbp(T.totalGBP)}</b>.`;

const faceMark = `<svg class="face" viewBox="0 0 64 44" aria-hidden="true"><rect x="1.5" y="1.5" width="61" height="41" rx="5" fill="#0B0E12" stroke="#FF6B35" stroke-width="2"/><rect x="7" y="7" width="50" height="30" rx="2" fill="#000"/><circle cx="23" cy="22" r="8.2" fill="#F4F6F8"/><circle cx="41" cy="22" r="8.2" fill="#F4F6F8"/><circle cx="25" cy="23" r="3.4" fill="#0B0E12"/><circle cx="43" cy="23" r="3.4" fill="#0B0E12"/><path d="M36 10.5 H46" stroke="#F4F6F8" stroke-width="2" stroke-linecap="round"/></svg>`;
const wheelMark = `<svg class="mark" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="11" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="14" cy="14" r="4.2" fill="currentColor"/><path d="M14 1 V7 M14 21 V27 M1 14 H7 M21 14 H27" stroke="currentColor" stroke-width="1.1"/></svg>`;

const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="scripts/gen-start-here.mjs (from data/*.json)">
<title>${esc(BRAND)}: start here</title>
<style>
  /* Same tokens as the Build Guide (guide/template.html). System fonts only: this page is offline too. */
  :root {
    --ink: #15191F; --ink-2: #4E5761; --ink-3: #7C858F; --rule: #A3AAB2; --rule-soft: #D5D9DE;
    --paper: #FFFFFF; --desk: #E6E3DC; --tint: #F1F2F4;
    --accent: #FF6B35; --accent-ink: #B8410F; --accent-soft: #FFEDE4;
    --stop: #B3261E; --stop-bg: #FFF2F0; --go: #1F6F43; --go-bg: #EAF6EF;
    --amber: #C68F00; --amber-ink: #7A5600; --amber-bg: #FFF7DF;
    --f-ui: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
    --f-num: Bahnschrift, "DIN Alternate", "Roboto Condensed", "Arial Narrow", sans-serif;
  }
  * { box-sizing: border-box; }
  html { background: var(--desk); }
  body { margin: 0; padding: 24px 12px; color: var(--ink); font: 400 9.6pt/1.34 var(--f-ui); }
  .sheet { position: relative; width: 210mm; height: 297mm; margin: 0 auto; background: var(--paper); padding: 0 12mm 6mm; overflow: hidden;
           box-shadow: 0 6px 24px rgba(21,25,31,.20), 0 1px 3px rgba(21,25,31,.12); display: flex; flex-direction: column; }
  .cover { background: var(--ink); color: #fff; margin: 0 -12mm; padding: 7mm 12mm 4.6mm; display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3mm solid var(--accent); }
  .cover .k { font: 700 8pt/1 var(--f-ui); letter-spacing: .22em; text-transform: uppercase; color: var(--accent); }
  .cover .word { font: 700 46pt/.86 var(--f-num); letter-spacing: -.01em; margin: 1.6mm 0 1.2mm; }
  .cover .sub { font: 600 12pt/1.2 var(--f-num); color: #E9ECEF; }
  .cover .right { display: flex; flex-direction: column; align-items: flex-end; gap: 2.4mm; text-align: right; font-size: 8pt; color: #C9CED4; line-height: 1.45; }
  .cover .face { width: 25mm; height: 17.2mm; display: block; }
  .cover .brand { display: flex; align-items: center; gap: 2mm; color: #fff; font: 700 10.5pt/1.2 var(--f-num); letter-spacing: .04em; }
  .cover .mark { width: 5.4mm; height: 5.4mm; color: var(--accent); }
  .lead { margin: 3mm 0 0; font-size: 10.4pt; line-height: 1.36; }
  h2 { display: flex; align-items: center; gap: 2.4mm; margin: 2.8mm 0 1.4mm; font: 700 11pt/1.1 var(--f-num); letter-spacing: .02em; text-transform: uppercase; }
  h2 small { font: 400 8.6pt/1 var(--f-ui); letter-spacing: 0; text-transform: none; color: var(--ink-2); }
  h2 .n { display: inline-grid; place-items: center; width: 5.8mm; height: 5.8mm; border-radius: 50%; background: var(--accent); color: #fff; font: 700 10pt/1 var(--f-num); }
  p { margin: 0 0 1.6mm; }
  code { font: 600 .95em/1 Consolas, "Cascadia Mono", monospace; background: var(--tint); padding: 0 .6mm; border-radius: .6mm; }
  .files { display: grid; gap: 1.6mm; }
  .file { display: grid; grid-template-columns: 1fr auto; gap: 4mm; align-items: center; background: var(--tint); border-left: 1.6mm solid var(--ink); border-radius: 1.2mm; padding: 1.8mm 3.6mm; }
  .file .name { font: 700 11pt/1.15 var(--f-num); letter-spacing: .01em; }
  .file .name small { font: 400 8.6pt var(--f-ui); color: var(--ink-2); margin-left: 1.6mm; letter-spacing: 0; }
  .file p { margin: .5mm 0 0; font-size: 9pt; color: var(--ink-2); }
  .file .go { display: flex; gap: 1.6mm; }
  .btn { display: inline-block; padding: 1.8mm 3.4mm; border-radius: .8mm; background: var(--accent); color: #fff; text-decoration: none; font: 700 9.6pt/1.1 var(--f-ui); white-space: nowrap; border: .3mm solid var(--accent-ink); }
  .btn.alt { background: var(--paper); color: var(--accent-ink); }
  .btn:focus-visible { outline: .6mm solid var(--ink); outline-offset: .6mm; }
  .edge { margin: 1.4mm 0 0; font-size: 8.8pt; color: var(--ink-2); }
  .edge b { color: var(--ink); }
  .tiles { display: grid; grid-template-columns: 1.15fr 1fr 1fr; gap: 3mm; }
  .tile { border: .35mm solid var(--ink); border-radius: 1mm; padding: 2.2mm 3.2mm 2.4mm; }
  .tile.core { background: var(--ink); color: #fff; }
  .tile .k { font: 700 7.4pt/1.2 var(--f-ui); letter-spacing: .14em; text-transform: uppercase; color: var(--ink-2); }
  .tile.core .k { color: var(--accent); }
  .tile .v { font: 700 22pt/1 var(--f-num); margin: 1.2mm 0 1mm; }
  .tile .v small { font: 600 9pt var(--f-num); margin-left: 1.6mm; color: var(--ink-3); }
  .tile.core .v small { color: #C9CED4; }
  .tile .d { font-size: 8.5pt; line-height: 1.32; color: var(--ink-2); }
  .tile.core .d { color: #E1E5EA; }
  .tile.core .d b { color: #fff; }
  .warn { margin-top: 2mm; display: grid; grid-template-columns: auto 1fr; gap: 3mm; align-items: baseline; background: var(--stop-bg); border-left: 1.6mm solid var(--stop); padding: 1.6mm 3.4mm; font-size: 9pt; }
  .warn .t { font: 700 8pt/1 var(--f-ui); letter-spacing: .16em; text-transform: uppercase; color: var(--stop); }
  .defs { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 3mm; }
  .def { border-top: .9mm solid var(--rule); padding-top: 1.4mm; font-size: 8.7pt; line-height: 1.3; color: var(--ink-2); }
  .def .t { display: flex; align-items: center; gap: 1.6mm; margin-bottom: 1mm; font: 700 10pt/1.2 var(--f-ui); color: var(--ink); }
  .def.v { border-top-color: var(--go); } .def.b { border-top-color: var(--amber); }
  .tag { display: inline-grid; place-items: center; min-width: 4.6mm; height: 4.6mm; padding: 0 .8mm; border-radius: .7mm; font: 700 8pt/1 var(--f-num); }
  .tag.V { background: var(--go-bg); color: var(--go); border: .3mm solid var(--go); }
  .tag.B { background: var(--amber-bg); color: var(--amber-ink); border: .3mm solid var(--amber); }
  .tag.M { background: var(--tint); color: var(--ink); border: .3mm solid var(--rule); }
  table { width: 100%; border-collapse: collapse; font-size: 8.8pt; }
  th, td { text-align: left; padding: .8mm 2mm; border-bottom: .25mm solid var(--rule-soft); vertical-align: top; }
  td:first-child { width: 31mm; font-weight: 600; white-space: nowrap; }
  td a { color: var(--accent-ink); }
  td small { display: block; font-weight: 400; color: var(--ink-3); font-size: 7.8pt; }
  .pw { margin-top: 2mm; display: grid; grid-template-columns: auto 1fr; gap: 3mm; align-items: baseline; background: var(--amber-bg); border-left: 1.6mm solid var(--amber); padding: 1.6mm 3.4mm; font-size: 8.8pt; }
  .pw .t { font: 700 8pt/1 var(--f-ui); letter-spacing: .16em; text-transform: uppercase; color: var(--amber-ink); }
  .pw.ask { background: var(--accent-soft); border-left-color: var(--accent); }
  .pw.ask .t { color: var(--accent-ink); }
  footer { margin-top: auto; padding-top: 1.6mm; border-top: .3mm solid var(--rule-soft); color: var(--ink-3); font-size: 8pt; display: flex; justify-content: space-between; gap: 4mm; }
  @page { size: A4; margin: 0; }
  @media print {
    html, body { background: #fff; padding: 0; }
    .sheet { box-shadow: none; margin: 0; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<main class="sheet" data-rev="${esc(rev)}" data-stages="${stageCount}">
  <header class="cover">
    <div>
      <div class="k">Start here · Design Rev ${esc(rev)} · ${esc(day(revDate))}</div>
      <div class="word">${esc(meta.name)}</div>
      <div class="sub">${esc(meta.project)}</div>
    </div>
    <div class="right">${faceMark}<div class="brand">${wheelMark}${esc(BRAND)}</div></div>
  </header>

  <p class="lead">${esc(meta.name)} is your desk rover: a small robot with a face. You drive it from your phone. It explores on its own and stops before it can drive off the desk. Everything you need to buy it, build it and run it is in this folder.</p>

  <h2><span class="n">1</span>Open these three files</h2>
  <div class="files">
    <div class="file"><div><div class="name">Build-Guide<small>HTML and PDF</small></div><p>The build: one A4 page per stage, ${stageCount} stages, about ${esc(hoursWork)} of work. Print the PDF at 100%, or keep the page open while you work.</p></div>
      <div class="go">${link('Build-Guide.html', 'Open the guide')}${link('Build-Guide.pdf', 'PDF', 'btn alt')}</div></div>
    <div class="file"><div><div class="name">Rover-3D<small>${partsDrawn} parts in 3D</small></div><p>Click any part to see what it does and costs. Drag to look round.</p></div>
      <div class="go">${link('Rover-3D.html', 'Open the 3D model')}</div></div>
    <div class="file"><div><div class="name">Shopping-List<small>CSV, opens in Excel</small></div><p>Every line to buy, its shop and its link, with the camera add-on and the tools on their own lists.</p></div>
      <div class="go">${link('Shopping-List.csv', 'Open the list')}</div></div>
  </div>
  <p class="edge"><b>Open them in Microsoft Edge:</b> right-click the file, Open with, Microsoft Edge. They work offline; only the shop links use the internet.</p>

  <h2><span class="n">2</span>What it costs<small data-checked="${esc(pricesChecked)}">prices checked ${esc(pricesChecked)}: re-check them on order day</small></h2>
  <div class="tiles">
    <div class="tile core" data-total="core" data-gbp="${money(T.coreGBP)}"><div class="k">Core parts, delivery included</div><div class="v">${gbp(T.coreGBP)}<small>cap ${gbp(T.capGBP)}</small></div>
      <div class="d"><b data-total="spare" data-gbp="${money(spare)}">${gbp(spare)}</b> under the cap${saleCore ? " at today's sale prices" : ''}. ${esc(verifiedLine)}.${esc(delivLine)}</div></div>
    <div class="tile" data-total="camera" data-gbp="${money(T.cameraAddOnGBP)}"><div class="k">Camera add-on</div><div class="v">${gbp(T.cameraAddOnGBP)}</div>
      <div class="d">${camTile}${unverifiedCam.length ? ` ${unverifiedCam.length} Unverified.` : ''}</div></div>
    <div class="tile" data-total="tools" data-gbp="${money(TT.totalGBP)}"><div class="k">Tools, outside the cap</div><div class="v">${gbp(TT.totalGBP)}</div>
      <div class="d">${toolsBought.length} tools from ${esc(toolShops.join(' and '))}, delivery included. ${toolsOwned.length} more are not included.</div></div>
  </div>
  ${saleCore || kitronikRide ? `<div class="warn" data-note="order-day"><span class="t">Careful</span><span>${saleCore ? `<b>Sale prices:</b> if the AliExpress sale ends first, the core is about <b data-total="sale-ends" data-gbp="${money(saleEnds.coreGBP)}">${gbp(saleEnds.coreGBP)}</b>${saleEnds.coreGBP > T.capGBP ? `, over the ${gbp(T.capGBP)} budget: do not pay yet (docs/Release-Note.md)` : ''}. ` : ''}${kitronikRide ? `<b>One ${esc(TT.shop)} order:</b> tools and ${esc(TT.shop)} parts together, or the parts pay ${gbp(TT.deliveryGBP)} more delivery.` : ''}</span></div>` : ''}
  ${draft ? `<div class="warn"><span class="t">Wait</span><span><b>Draft list.</b> Prices were checked ${esc(pricesChecked)}. Lines and prices can still change: re-check every line before you pay${holds.length ? `: the ${esc(holds.join(', ').toLowerCase())} line is on hold` : ''}.</span></div>` : ''}

  <h2><span class="n">3</span>Verified or Unverified?</h2>
  <div class="defs">
    <div class="def v"><div class="t"><span class="tag V">V</span>Verified price</div>Seen on the shop's own page on the check date. Check your basket before you pay.</div>
    <div class="def b"><div class="t"><span class="tag B">B</span>Unverified price</div>From a search result or an allowance (such as delivery). Check it in your basket.</div>
    <div class="def"><div class="t"><span class="tag M">mm</span>Measured, Stated or Estimate</div>Measured or Stated: a ruler, a datasheet or the shop page. Estimate: a best guess.</div>
  </div>

  <h2><span class="n">4</span>Where things are</h2>
  <table>
    <tbody>
      <tr><td>firmware/<small>Pip's code</small></td><td>Copy the <b>firmware</b> folder to your computer and flash with Arduino IDE 2: <a href="Build-Guide.html#ide" data-file="Build-Guide.html">the IDE settings pages of the Build Guide</a>. <code>${esc(sketch('pip-body').id)}</code> runs the DevKitC-1, <code>${esc(sketch('pip-cam-planc').id)}</code> the camera add-on, <code>${esc(sketch('pip-bench').id)}</code> the Stage 0 bench check.</td></tr>
      <tr><td>Not included<small>Not in the price</small></td><td data-not-included="${notIncluded.length}" data-household="${household.length + 2}">${esc(notIncluded.join(', '))}. You may already have them; typical UK prices: see README. <b>From home:</b> ${esc(household.join(', '))}, a heat-proof mat or an old tile to solder on, and a ${esc(drillMm)} mm drill bit.</td></tr>
      <tr><td>${link('templates/chassis-template.pdf', 'templates/', '')}<small>Cutting template</small></td><td>The two 1:1 pages for the plywood parts (also the last two pages of the guide). Print at 100% / Actual size, then measure the test bar.</td></tr>
      <tr><td>diagrams/, docs/</td><td>The wiring maps (also in the guide) and the checks behind every number. You do not need them to build ${esc(meta.name)}.</td></tr>
    </tbody>
  </table>
  <div class="pw"><span class="t">Password</span><span>${esc(meta.name)} makes its own Wi-Fi, <b>${esc(ssid)}</b>. Your Pip password lives only in <code>secrets.h</code> on your computer. Never share, upload or email it, and do not reuse your home Wi-Fi password.</span></div>

  <div class="pw ask"><span class="t">Stuck?</span><span>See <a href="Build-Guide.html#trouble" data-file="Build-Guide.html">Troubleshooting</a>, then ask on the project's GitHub page: stage, STOP box, reading and a photo.</span></div>

  <footer><span>${esc(BRAND)} · Design Rev ${esc(rev)} · ${esc(day(revDate))}</span><span>These files work offline. Nothing you do in them leaves your computer.</span></footer>
</main>
</body>
</html>
`;

if (CHECK) {
  const onDisk = existsSync(OUT) ? readFileSync(OUT, 'utf8') : null;
  if (onDisk !== html) { console.error('gen-start-here --check: START-HERE.html is stale (run node scripts/gen-start-here.mjs)'); process.exit(1); }
  console.log('gen-start-here --check: up to date');
} else {
  writeFileSync(OUT, html, 'utf8');
  console.log(`gen-start-here: START-HERE.html written (core ${gbp(T.coreGBP)}, camera add-on ${gbp(T.cameraAddOnGBP)}, tools ${gbp(TT.totalGBP)}, ${stageCount} stages)`);
}
