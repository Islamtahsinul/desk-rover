// UI browser test: opens the BUILT hand-over file (<project>/Rover-3D.html) at 1366 x 768 in ONE headless browser at
// a time - Chrome, then Edge (or only CHROME_PATH=chrome|edge|<path>) - and drives the real panels with the mouse and
// the keyboard: every drawn part is clicked at its window.__deskRover.screenPoint and its card is checked against
// data/parts.json; the parts tree (one Tab stop, arrow keys), the cost gauge against parts.json / tools.json, the
// build-stage slider and its STOP boxes, explode (and its stagger), the views, Isolate, X-ray, Help, shortcuts,
// the hover tag and the balloon callout, the draw budget (<= 150 calls), a forced WebGL context loss, the no-3D
// page, no stored state, zero console errors and zero requests beyond the file itself.
// App fixes: the draft "Wait" notice and the note by every shop link (APP-002), shortcuts on
// the no-3D page (APP-003), hover following a resting pointer (APP-004), price, label, date and link above the
// fold of every card (APP-005), presets filling 65-80 % of the view (APP-006), no text under 12 px, SVG rule
// numbers included, and no part name cut off in the list (APP-007).
// Expected values are read from data/*.json here (generate, don't copy).
//
// Run from app/:  node build.mjs && node test/browser/ui.mjs        (CHROME_PATH=edge node test/browser/ui.mjs)
// Memory rule: checks >= 2 GB free before EACH launch; one browser at a time, always closed in finally.
// Writes <project>/qa/app-ui-result-<browser>.json and <project>/qa/shots/app-ui-<browser>-*.png.
// Exit: 0 = every check passed in every browser that ran; 1 = a check failed; 4 = not run (memory); a browser that
// cannot launch is reported as SKIPPED (and fails the run if it was the only one asked for).

import puppeteer from 'puppeteer-core';
import { mkdir, writeFile, access, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { money, dateText, evidenceLabel, sizeText, sourceLabel } from '../../src/ui/format.js';
import { resolveTokens } from '../../src/core/tokens.js';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJECT = path.resolve(APP, '..');
const FILE = process.env.ROVER_HTML ? path.resolve(process.env.ROVER_HTML) : path.join(PROJECT, 'Rover-3D.html');
const QA = path.join(PROJECT, 'qa');
const SHOTS = path.join(QA, 'shots');
const BROWSERS = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' };
const VIEWPORT = { width: 1366, height: 768 };
const MAX_CALLS = 150;
const MIN_FREE_GB = 2;

await access(FILE).catch(() => { console.error('No build found at ' + FILE + '. Run node build.mjs first.'); process.exit(2); });
await mkdir(SHOTS, { recursive: true });

// ---- expected values from the data ----
const readJson = async (n) => JSON.parse(await readFile(path.join(PROJECT, 'data', n), 'utf8'));
const design = await readJson('design.json'), wiring = await readJson('wiring.json'), steps = await readJson('steps.json');
const bomSpec = await readJson('bom-spec.json'), parts = await readJson('parts.json'), tools = await readJson('tools.json');
const files = { design, wiring, steps, bomSpec, parts, tools };
const R = (t) => resolveTokens(t, files).text;
const drawn = design.parts.filter((p) => p.onRover === true && Array.isArray(p.position) && Array.isArray(p.sizeMm) && p.explode);
const offRover = design.parts.filter((p) => !drawn.includes(p));
const tubes = wiring.connections.filter((c) => c.kind !== 'leg' && c.kind !== 'trace');
const stages = [...steps.stages].sort((a, b) => a.n - b.n);
const firstStep = stages[0].n, lastStep = stages[stages.length - 1].n;
const partsUpTo = (n) => drawn.filter((p) => p.explode.order <= n).length;
const wiresUpTo = (n) => tubes.filter((c) => c.stage <= n).length;
const lineOf = (p) => parts.lines.find((l) => l.lineId === p.bomLineId) || null;
const T = parts.totals, cap = bomSpec.rules.capGBP;
const supplies = parts.lines.filter((l) => !l.partIds || !l.partIds.length);
const treeRows = design.parts.length + supplies.length + tools.lines.length;
const biggestMover = [...drawn].sort((a, b) => b.explode.distMm - a.explode.distMm)[0];
const orders = drawn.map((p) => p.explode.order);
const lateP = drawn.find((p) => p.explode.order === Math.max(...orders));
const partsDraft = parts.meta.status !== 'frozen', toolsDraft = tools.meta.status !== 'frozen';
const heldNames = [...new Set([...((T.holds || []).filter((h) => h.scope !== 'tools').flatMap((h) => String(h.lineId).split(/,\s*/))), ...parts.lines.filter((l) => l.hold).map((l) => l.lineId)])]
  .map((id) => (parts.lines.find((l) => l.lineId === id) || { name: id }).name.split(' (')[0]);
const earlyP = drawn.find((p) => p.explode.order === Math.min(...orders));

function freeGb() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1MB,1)'], { encoding: 'utf8', timeout: 30000 });
    return parseFloat(String(out).trim().replace(',', '.'));
  } catch { return null; }
}

const wanted = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : ['chrome', 'edge'];
const summary = [];

for (const want of wanted) {
  const name = BROWSERS[want.toLowerCase()] ? want.toLowerCase() : path.basename(want).replace(/\.exe$/i, '');
  const exe = BROWSERS[want.toLowerCase()] || want;
  const free = freeGb();
  if (!(free >= MIN_FREE_GB)) {
    console.error('SKIPPED ' + name + ': free memory is ' + free + ' GB (needs >= ' + MIN_FREE_GB + ' GB).');
    await writeFile(path.join(QA, 'app-ui-result-' + name + '.json'), JSON.stringify({ at: new Date().toISOString(), skipped: true, reason: 'memory', freeGb: free }, null, 2));
    summary.push({ name, skipped: true, reason: 'memory ' + free + ' GB' });
    continue;
  }
  summary.push(await runBrowser(name, exe, free));
}

console.log('\n==== UI test summary ====');
for (const s of summary) console.log(s.skipped ? 'SKIPPED ' + s.name + ': ' + s.reason : s.name + ': ' + s.passed + ' passed, ' + s.failed + ' failed');
const ran = summary.filter((s) => !s.skipped);
if (!ran.length) process.exit(summary.some((s) => /memory/.test(s.reason || '')) ? 4 : 1);
process.exit(ran.some((s) => s.failed) ? 1 : 0);

// =====================================================================================================
async function runBrowser(name, exe, free) {
  const results = [];
  const check = (n, ok, detail) => { results.push({ name: n, ok: !!ok, detail }); console.log('[' + name + '] ' + (ok ? 'PASS ' : 'FAIL ') + n + (detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 400) : '')); };
  const pageUrl = pathToFileURL(FILE).href;
  const consoleErrors = [], pageErrors = [], requests = [], network = [], expectedLost = [];
  let browser;
  const shot = (page, n) => page.screenshot({ path: path.join(SHOTS, 'app-ui-' + name + '-' + n + '.png') });
  const killer = setTimeout(() => { console.error('[' + name + '] UI test timed out after 360 s'); if (browser) browser.process()?.kill('SIGKILL'); process.exit(3); }, 360000);
  function watch(page, tag) {
    page.on('console', (m) => { if (m.type() === 'error') (/CONTEXT_LOST_WEBGL/.test(m.text()) ? expectedLost : consoleErrors).push(tag + ': ' + m.text()); });
    page.on('pageerror', (e) => pageErrors.push(tag + ': ' + String((e && e.message) || e)));
    page.on('request', (r) => {
      const u = r.url();
      requests.push(tag + ' ' + u.slice(0, 100));
      const proto = u.split(':')[0];
      if (!(u.split('#')[0] === pageUrl || proto === 'data' || proto === 'blob')) network.push(tag + ': ' + u.slice(0, 200));
    });
    page.on('requestfailed', (r) => { if (r.url().split('#')[0] !== pageUrl) network.push(tag + ': FAILED ' + r.url().slice(0, 200)); });
  }

  try {
    try {
      browser = await puppeteer.launch({
        executablePath: exe, headless: true, defaultViewport: VIEWPORT,
        args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check',
          '--disable-extensions', '--mute-audio', '--disable-background-networking', '--disable-sync', '--window-size=' + VIEWPORT.width + ',' + VIEWPORT.height]
      });
    } catch (e) {
      console.error('SKIPPED ' + name + ': the browser could not launch: ' + String(e.message || e).slice(0, 200));
      await writeFile(path.join(QA, 'app-ui-result-' + name + '.json'), JSON.stringify({ at: new Date().toISOString(), skipped: true, reason: 'launch failed', error: String(e.message || e) }, null, 2));
      return { name, skipped: true, reason: 'launch failed' };
    }
    check('browser launched', true, { browser: path.basename(exe), version: await browser.version(), freeGb: free });

    // ================= Page 1: WebGL =================
    const page = await browser.newPage();
    watch(page, 'webgl');
    await page.goto(pageUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__deskRover && window.__deskRover.ready === true, { timeout: 30000 });
    const settle = () => page.evaluate(() => window.__deskRover.settle());
    const api = (fn, arg) => page.evaluate(fn, arg);
    const state = () => page.evaluate(() => window.__deskRover.getState());
    await settle();
    const s0 = await state();
    check('ready with WebGL, data rev ' + design.meta.rev, s0.webgl === true && s0.rev === design.meta.rev && s0.step === lastStep, { rev: s0.rev, step: s0.step });

    // ---- layout at 1366 x 768 ----
    const lay = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      const tb = [...document.querySelectorAll('.dr-toolbar button, .dr-toolbar input')].map((e) => e.getBoundingClientRect());
      const small = [];
      for (const el of document.querySelectorAll('.dr-app *')) {
        if (el.closest('[hidden]') || el.closest('.dr-sr') || el.closest('details:not([open]) > :not(summary)')) continue;
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        // SVG text is drawn at its font size times the viewBox scale (the cost rule)
        const svg = el.closest('svg');
        const k = svg && svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width ? svg.getBoundingClientRect().width / svg.viewBox.baseVal.width : 1;
        const px = parseFloat(cs.fontSize) * k;
        if (px < 12) small.push((el.getAttribute('class') || el.tagName) + ' ' + px.toFixed(1) + 'px "' + el.textContent.trim().slice(0, 16) + '"');
      }
      const cut = [...document.querySelectorAll('.dr-tree__name')].filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
      return {
        viewport: r('[data-slot="viewport"]'), left: r('[data-slot="left"]'), right: r('[data-slot="right"]'), bottom: r('[data-slot="bottom"]'), toolbar: r('[data-slot="toolbar"]'),
        scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
        tbRight: Math.max(...tb.map((b) => b.right)),
        // one row = every control's vertical centre within 5 px of the others
        tbTops: Math.max(...tb.map((b) => b.top + b.height / 2)) - Math.min(...tb.map((b) => b.top + b.height / 2)) <= 5 ? 1 : 2,
        small: small.slice(0, 10), smallCount: small.length, cut,
        title: (document.querySelector('[data-role="stage-title"]') || {}).scrollWidth <= (document.querySelector('[data-role="stage-title"]') || {}).clientWidth + 1
      };
    });
    check('layout: the 3D view gets at least 640 x 420 px at 1366 x 768', lay.viewport.w >= 640 && lay.viewport.h >= 420, lay.viewport);
    check('layout: nothing overflows the window', lay.scrollW <= VIEWPORT.width && lay.scrollH <= VIEWPORT.height, { w: lay.scrollW, h: lay.scrollH });
    check('layout: the toolbar fits on one row inside the window', lay.tbRight <= VIEWPORT.width - 4 && lay.tbTops === 1, { right: lay.tbRight, rows: lay.tbTops });
    check('layout: no text smaller than 12 px, the cost-rule numbers included', lay.smallCount === 0, lay.small);
    check('layout: no part name is cut off in the parts list (long names wrap)', lay.cut.length === 0, lay.cut);
    check('layout: the stage title is not cut off', lay.title === true);
    await shot(page, 'home');

    // ---- draw budget, and draw on change only ----
    const budget = await api(async () => { const rs = window.__deskRover; rs.setView('home'); await rs.settle(); await rs.settle(); return rs.stats(); });
    check('draw calls in the home view <= ' + MAX_CALLS, budget.calls > 0 && budget.calls <= MAX_CALLS, { calls: budget.calls, triangles: budget.triangles });
    const idle = await api(async () => {
      const rs = window.__deskRover;
      await rs.settle();
      const a = rs.stats().frame;
      await new Promise((r) => setTimeout(r, 700));
      return { a, b: rs.stats().frame };
    });
    check('draw on change: no frames are drawn while nothing changes', idle.b === idle.a, idle);

    // ---- parts tree: one Tab stop, arrow keys ----
    const tree = await page.evaluate(() => {
      const t = document.querySelector('[role="tree"]');
      const tabbable = [...t.querySelectorAll('button, a, input, select, [tabindex]')].filter((e) => e.tabIndex >= 0);
      return { role: t.getAttribute('role'), tabindex: t.getAttribute('tabindex'), innerTabbable: tabbable.length, rows: t.querySelectorAll('.dr-tree__item').length, keys: [...t.querySelectorAll('[data-key]')].map((e) => e.getAttribute('data-key')) };
    });
    check('parts tree lists every part, supply and tool (' + treeRows + ' rows)', tree.rows === treeRows, tree.rows);
    check('parts tree is ONE Tab stop', tree.tabindex === '0' && tree.innerTabbable === 0, tree);
    const itemKeys = tree.keys.filter((k) => !k.startsWith('group:'));
    const firstPartKey = itemKeys[0], secondPartKey = itemKeys[1];
    const camBefore = (await state()).camera.azimuthDeg;
    await page.focus('[role="tree"]');
    await page.keyboard.press('ArrowDown');
    const k1 = await state();
    await page.keyboard.press('ArrowDown');
    const k2 = await state();
    await page.keyboard.press('ArrowUp');
    const k3 = await state();
    check('tree: Down selects the first part, Down again the next, Up goes back', k1.selection === firstPartKey.slice(5) && k2.selection === secondPartKey.slice(5) && k3.selection === firstPartKey.slice(5), [k1.selection, k2.selection, k3.selection]);
    check('tree: arrow keys in the list do not turn the 3D view', Math.abs(k3.camera.azimuthDeg - camBefore) < 0.01, [camBefore, k3.camera.azimuthDeg]);
    await page.keyboard.press('ArrowLeft'); // to the group
    await page.keyboard.press('ArrowLeft'); // collapse it
    const collapsed = await page.evaluate(() => document.querySelector('.dr-tree__group').getAttribute('aria-expanded'));
    await page.keyboard.press('ArrowRight');
    const expanded = await page.evaluate(() => document.querySelector('.dr-tree__group').getAttribute('aria-expanded'));
    check('tree: Left closes a group, Right opens it', collapsed === 'false' && expanded === 'true', [collapsed, expanded]);
    await page.keyboard.press('End');
    const kEnd = await state();
    const lastKey = itemKeys[itemKeys.length - 1];
    check('tree: End goes to the last row (a tool) and shows its card', kEnd.ui.line === lastKey && kEnd.selection === null, kEnd.ui.line);
    const toolCard = await cardInfo(page);
    const lastTool = tools.lines.find((t) => 'tool:' + t.toolId === lastKey);
    check('tool card: name and price from tools.json', toolCard.kind === 'tool' && toolCard.name === lastTool.name && (lastTool.owned ? toolCard.priceEvidence === 'owned' : toolCard.price === money(lastTool.chosen.priceGBP)), toolCard);

    // a bought tool and a supplies line, by mouse
    const boughtTool = tools.lines.find((t) => !t.owned);
    await clickRow(page, 'tool:' + boughtTool.toolId);
    const bt = await cardInfo(page);
    check('bought tool card: price, shop link (new tab, no referrer), Verified label', bt.price === money(boughtTool.chosen.priceGBP) && bt.href === boughtTool.chosen.url && bt.target === '_blank' && bt.rel === 'noopener noreferrer' && bt.evidence === evidenceLabel(boughtTool.chosen.evidence), bt);
    if (supplies.length) {
      const sl = supplies[0];
      await clickRow(page, 'line:' + sl.lineId);
      const sc = await cardInfo(page);
      check('supplies card (' + sl.lineId + '): price and link from parts.json', sc.kind === 'line' && sc.price === money(sl.chosen.priceGBP) && sc.href === sl.chosen.url, sc);
    }
    // mouse over a part row hovers the part in 3D
    const hoverPart = drawn[0].partId;
    const rowBox = await rowRect(page, 'part:' + hoverPart);
    await page.mouse.move(rowBox.x + 60, rowBox.y + rowBox.h / 2);
    const hv = await state();
    check('pointing at a part row hovers that part in 3D', hv.hover === hoverPart, hv.hover);
    await page.mouse.move(VIEWPORT.width / 2, 4);

    // off-rover parts: selectable from the list, card says so
    for (const p of offRover) {
      await clickRow(page, 'part:' + p.partId);
      const c = await cardInfo(page);
      const st = await state();
      check('off-rover part ' + p.partId + ': selected from the list, card says it is not on Pip', st.selection === p.partId && c.id === p.partId && /Not on Pip/.test(c.text), c.name);
    }
    await api(() => window.__deskRover.select(null));

    // ---- EVERY drawn part: click it at its screen point, check the card against parts.json ----
    const configs = [];
    for (const explode of [0, 1]) for (const xray of [false, true]) for (const view of ['home', 'front', 'rear', 'left', 'right', 'top', 'under']) configs.push({ explode, xray, view });
    const found = new Map();
    let remaining = drawn.map((p) => p.partId);
    for (const cfg of configs) {
      if (!remaining.length) break;
      await setConfig(page, cfg);
      const pts = await page.evaluate(findPoints, remaining);
      for (const id of Object.keys(pts)) {
        const sp = pts[id];
        await page.mouse.click(sp.x, sp.y);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
        const st = await state();
        if (st.selection !== id) continue; // try again in another view
        found.set(id, { cfg, sp });
        const c = await cardInfo(page);
        const p = design.parts.find((x) => x.partId === id);
        const problems = cardProblems(p, c);
        check('click ' + id + ' (' + cfg.view + (cfg.explode ? ', exploded' : '') + (cfg.xray ? ', x-ray' : '') + '): selected, card matches parts.json', problems.length === 0, problems.length ? problems : undefined);
      }
      remaining = remaining.filter((id) => !found.has(id));
    }
    await setConfig(page, { explode: 0, xray: false, view: 'home' });
    // anything still hidden inside Pip: list -> Isolate -> click it on its own
    for (const id of remaining) {
      await clickRow(page, 'part:' + id);
      await page.click('[data-role="isolate"]');
      await settle(); await settle();
      const vp = await rowRectSel(page, '[data-slot="viewport"]');
      await page.mouse.click(vp.x + 14, vp.y + 14); // empty space: clears the selection, keeps the isolation
      await settle();
      const mid = await state();
      const pt = await page.evaluate(findPoints, [id]);
      let ok = false, problems = ['not front-most even when isolated'];
      if (pt[id] && mid.selection === null && mid.ui.isolate === id) {
        await page.mouse.click(pt[id].x, pt[id].y);
        await settle();
        const st = await state();
        ok = st.selection === id;
        const c = await cardInfo(page);
        problems = ok ? cardProblems(design.parts.find((x) => x.partId === id), c) : ['click did not select it'];
      }
      check('click ' + id + ' (isolated): selected, card matches parts.json', ok && problems.length === 0, problems);
      if (ok) found.set(id, { cfg: 'isolate' });
      await page.keyboard.press('i'); // Isolate off (focus is on the canvas)
      await settle();
    }
    check('every drawn part (' + drawn.length + ') was selected by a real click at its screen point', found.size === drawn.length, drawn.filter((p) => !found.has(p.partId)).map((p) => p.partId));
    const afterIso = await state();
    check('Isolate is off again after the loop', !afterIso.ui.isolate, afterIso.ui);

    // ---- callout and hover tag ----
    const big = [...drawn].sort((a, b) => b.sizeMm[0] * b.sizeMm[1] * b.sizeMm[2] - a.sizeMm[0] * a.sizeMm[1] * a.sizeMm[2]).map((p) => p.partId);
    await setConfig(page, { explode: 0, xray: false, view: 'home' });
    const pts = await page.evaluate(findPoints, big.slice(0, 8));
    const hid = Object.keys(pts)[0];
    if (hid) {
      await page.mouse.move(pts[hid].x, pts[hid].y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const tag = await page.evaluate(() => { const t = document.querySelector('[data-role="hover-tag"]'); return { shown: !!t && !t.hidden, text: t ? t.textContent : '' }; });
      const pn = design.parts.find((p) => p.partId === hid).name.split(' (')[0];
      check('hover tag names the part under the pointer (' + hid + ')', tag.shown && tag.text.includes(pn), tag);
      // the 4 px rule: a press that moves 2 px is still a click; one that moves 12 px turns the view instead
      await api(() => window.__deskRover.select(null));
      await page.mouse.move(pts[hid].x, pts[hid].y); await page.mouse.down();
      await page.mouse.move(pts[hid].x + 2, pts[hid].y + 1); await page.mouse.up();
      await settle();
      const small = await state();
      await api(() => window.__deskRover.select(null));
      await page.mouse.move(pts[hid].x, pts[hid].y); await page.mouse.down();
      await page.mouse.move(pts[hid].x + 12, pts[hid].y, { steps: 3 }); await page.mouse.up();
      await settle();
      const dragged = await state();
      const dragUnder = await page.evaluate((p) => { const rs = window.__deskRover; return { hover: rs.getState().hover, under: rs.partAt(p.x + 12, p.y) }; }, pts[hid]);
      check('4 px rule: a 2 px wobble still selects, a 12 px move turns the view and selects nothing', small.selection === hid && dragged.selection === null && dragged.view === null, [small.selection, dragged.selection, dragged.view]);
      check('after a drag, hover is what is under the pointer where it was let go', dragUnder.hover === dragUnder.under, dragUnder);
      // a resting pointer: point at the part, then move the camera by key only (U, then H): hover follows what is under it
      await api(async () => { window.__deskRover.select(null); window.__deskRover.setView('home'); await window.__deskRover.settle(); });
      await page.mouse.move(pts[hid].x + 1, pts[hid].y);
      await page.mouse.move(pts[hid].x, pts[hid].y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const rest0 = await state();
      await page.keyboard.press('u');
      await settle();
      const restU = await page.evaluate((p) => { const rs = window.__deskRover; const t = document.querySelector('[data-role="hover-tag"]'); return { hover: rs.getState().hover, under: rs.partAt(p.x, p.y), tag: t && !t.hidden ? t.textContent : null }; }, pts[hid]);
      await page.keyboard.press('h');
      await settle();
      const restH = await page.evaluate((p) => ({ hover: window.__deskRover.getState().hover, under: window.__deskRover.partAt(p.x, p.y) }), pts[hid]);
      check('hover follows a resting pointer after keys move the camera (U, then H)', rest0.hover === hid && restU.hover === restU.under && (restU.under !== null || restU.tag === null) && restH.hover === restH.under, { before: rest0.hover, afterU: restU, afterH: restH });
      await api(async () => { window.__deskRover.setView('home'); await window.__deskRover.settle(); });
      await page.mouse.click(pts[hid].x, pts[hid].y);
      await settle();
      const co = await page.evaluate((id) => {
        const b = document.querySelector('[data-role="callout"]');
        const vp = document.querySelector('[data-slot="viewport"]').getBoundingClientRect();
        const sp = window.__deskRover.screenPoint(id);
        return { shown: !b.hidden, x: Number(b.dataset.x) + vp.left, y: Number(b.dataset.y) + vp.top, sp, text: b.textContent };
      }, hid);
      check('balloon callout points at the selected part', co.shown && co.sp && Math.hypot(co.x - co.sp.x, co.y - co.sp.y) < 3 && co.text.includes(pn), co);
      await shot(page, 'selected');
    } else check('a big part is front-most for the hover check', false);

    // ---- wires: click one, and open one from a part card ----
    const wirePick = await page.evaluate((ids) => {
      const rs = window.__deskRover, out = [];
      const vp = document.querySelector('[data-slot="viewport"]').getBoundingClientRect();
      const canvas = document.querySelector('canvas.dr-canvas');
      for (const id of ids) {
        const sp = rs.screenPoint(id);
        if (!sp || sp.x < vp.left + 6 || sp.x > vp.right - 6 || sp.y < vp.top + 6 || sp.y > vp.bottom - 6) continue;
        if (rs.partAt(sp.x, sp.y) === id && document.elementFromPoint(sp.x, sp.y) === canvas) { out.push({ id, sp }); if (out.length > 2) break; }
      }
      return out;
    }, tubes.map((w) => w.id));
    let wireClicked = null;
    for (const view of ['home', 'top', 'right', 'left', 'front']) {
      if (wireClicked) break;
      await setConfig(page, { explode: 0, xray: false, view });
      const cands = view === 'home' ? wirePick : await page.evaluate((ids) => {
        const rs = window.__deskRover, out = [];
        const vp = document.querySelector('[data-slot="viewport"]').getBoundingClientRect();
        const canvas = document.querySelector('canvas.dr-canvas');
        for (const id of ids) { const sp = rs.screenPoint(id); if (sp && sp.x > vp.left + 6 && sp.x < vp.right - 6 && sp.y > vp.top + 6 && sp.y < vp.bottom - 6 && rs.partAt(sp.x, sp.y) === id && document.elementFromPoint(sp.x, sp.y) === canvas) { out.push({ id, sp }); break; } }
        return out;
      }, tubes.map((w) => w.id));
      for (const c of cands) {
        await page.mouse.click(c.sp.x, c.sp.y);
        await settle();
        if ((await state()).selection === c.id) { wireClicked = c.id; break; }
      }
    }
    if (wireClicked) {
      const wc = await cardInfo(page);
      const w = tubes.find((x) => x.id === wireClicked);
      const fromPart = design.parts.find((p) => p.partId === w.from.split('.')[0]);
      check('click wire ' + wireClicked + ': wire card with both ends, net and stage', wc.kind === 'wire' && wc.from.startsWith(fromPart.name.split(' (')[0]) && (!w.net || wc.net === w.net) && wc.text.includes('Stage ' + w.stage), wc);
    } else check('a wire is front-most somewhere and selectable by a click', false);
    await setConfig(page, { explode: 0, xray: false, view: 'home' });
    await api((id) => window.__deskRover.select(id), 'bb');
    await page.evaluate(() => { const d = document.querySelector('.dr-card details'); if (d) d.open = true; });
    const wb = await page.$('.dr-card [data-wire]');
    if (wb) {
      const wid = await page.evaluate((e) => e.getAttribute('data-wire'), wb);
      await wb.click();
      const st = await state();
      check('a wire opened from the breadboard card becomes the selection', st.selection === wid && st.selectionKind === 'wire', st.selection);
    } else check('the breadboard card lists its wires', false);
    await api(() => window.__deskRover.select(null));

    // ---- cost gauge ----
    const g1 = await gaugeInfo(page);
    const bt1 = (await state()).basketTotals;
    check('gauge (cheapest mix): core, camera add-on and tools equal parts.json / tools.json', g1.core === money(T.listMode === 'camera-addon' ? T.coreGBP : T.totalGBP) && g1.camera === money(T.cameraAddOnGBP) && g1.tools === money(tools.totals.totalGBP), g1);
    check('gauge numbers equal app.basketTotals (cheapest)', g1.core === money(T.listMode === 'camera-addon' ? bt1.coreGBP : bt1.totalGBP) && bt1.capGBP === cap, { core: bt1.coreGBP, cap: bt1.capGBP });
    const margin = Math.round((cap - (T.listMode === 'camera-addon' ? T.coreGBP : T.totalGBP)) * 100) / 100;
    check('gauge verdict: ' + money(Math.abs(margin)) + (margin >= 0 ? ' under' : ' over') + ' the cap of ' + cap, g1.verdict.includes(money(Math.abs(margin))) && g1.verdict.includes(margin >= 0 ? 'under' : 'over') && g1.verdict.includes('£' + cap), g1.verdict);
    check('gauge: the cap is drawn on the rule from the data', g1.capLine && g1.ruleText.includes('£' + cap), g1.ruleText);
    check('gauge: the camera add-on is a separate list when listMode is camera-addon', T.listMode !== 'camera-addon' || /separate list/i.test(g1.cameraNote), g1.cameraNote);
    await page.click('[data-basket="uk"]');
    const g2 = await gaugeInfo(page);
    const st2 = await state();
    const U = T.ukOnly || T.scenarios.find((s) => s.id === 'uk-only');
    check('UK-only toggle (real click): basket uk, totals equal parts.json totals.ukOnly', st2.basket === 'uk' && g2.core === money(U.coreGBP) && g2.camera === money(U.cameraAddOnGBP), { basket: st2.basket, core: g2.core });
    const missingNames = (U.missingLines || []).map((id) => parts.lines.find((l) => l.lineId === id).name.split(' (')[0]);
    check('UK-only: the lines with no UK shop are named on screen', missingNames.every((n) => g2.text.includes(n)), missingNames);
    await shot(page, 'uk');
    await page.focus('[data-basket="uk"]');
    await page.keyboard.press('ArrowLeft');
    const st3 = await state();
    check('basket toggle works from the keyboard (arrow keys)', st3.basket === 'cheapest', st3.basket);

    // ---- draft list: the Wait box at the top of the cost panel, and a note by every shop link ----
    const dn = await page.evaluate(() => {
      const n = document.querySelector('.dr-cost [data-role="draft-notice"]');
      const r = n ? n.getBoundingClientRect() : null, right = document.querySelector('[data-slot="right"]').getBoundingClientRect();
      const first = document.querySelector('.dr-cost__body').firstElementChild;
      return { shown: !!n && n.offsetParent !== null, text: n ? n.textContent : '', first: first === n, inView: !!r && r.top >= right.top && r.bottom <= Math.min(right.bottom, innerHeight) };
    });
    if (partsDraft || toolsDraft) {
      check('draft list: a Wait box opens the cost panel, in view, with START-HERE\'s words', dn.shown && dn.first && dn.inView && /Draft list\./.test(dn.text) && /Wait for the frozen list before you pay/.test(dn.text), dn);
      check('draft list: the Wait box names the lines on hold (' + heldNames.join(', ') + ')', heldNames.every((n) => dn.text.toLowerCase().includes(n.toLowerCase())), dn.text);
    } else check('frozen list: no Wait box', !dn.shown, dn);
    // every bought part: price, Verified/Unverified label, date checked, shop link (and the draft note) above the fold
    const fold = await page.evaluate(async (ids) => {
      const rs = window.__deskRover, out = [];
      const right = document.querySelector('[data-slot="right"]');
      for (const id of ids) {
        rs.select(id);
        await new Promise((r) => requestAnimationFrame(r));
        const R = right.getBoundingClientRect(), bottom = Math.min(R.bottom, innerHeight);
        const vis = (sel) => { const e = document.querySelector('.dr-card [data-role="price"] ' + sel); if (!e) return false; const b = e.getBoundingClientRect(); return b.height > 0 && b.top >= R.top - 0.5 && b.bottom <= bottom + 0.5; };
        if (!document.querySelector('.dr-card [data-role="price"] [data-role="line-price"]')) continue; // owned or a splice: no price to show
        out.push({ id, price: vis('[data-role="line-price"]'), label: vis('[data-role="evidence"]'), date: vis('[data-role="checked"]'), link: vis('[data-role="shop-link"]'), note: vis('[data-role="draft-note"]'), compact: document.querySelector('.dr-cost').classList.contains('dr-cost--compact') });
      }
      rs.select(null);
      return out;
    }, drawn.map((p) => p.partId));
    const foldBad = fold.filter((f) => !(f.price && f.label && f.date && f.link && (!partsDraft || f.note))).map((f) => f.id);
    check('cards at 1366 x 768: price, label, date checked and shop link' + (partsDraft ? ' (and the draft note)' : '') + ' above the fold for every bought part (' + fold.length + ')', fold.length > 0 && foldBad.length === 0, foldBad);
    check('the cost panel keeps only its totals while a card is open, and opens fully again after', fold.every((f) => f.compact) && !(await page.evaluate(() => document.querySelector('.dr-cost').classList.contains('dr-cost--compact'))), fold.filter((f) => !f.compact).map((f) => f.id));
    const heldLine = parts.lines.find((l) => l.hold);
    const foldPart = (heldLine && drawn.find((p) => p.bomLineId === heldLine.lineId)) || drawn.find((p) => lineOf(p) && !lineOf(p).owned);
    await api((id) => window.__deskRover.select(id), foldPart.partId);
    await shot(page, 'card-fold');
    await page.click('[data-role="cost-more"]');
    const more = await page.evaluate(() => ({ compact: document.querySelector('.dr-cost').classList.contains('dr-cost--compact'), expanded: document.querySelector('[data-role="cost-more"]').getAttribute('aria-expanded'), evidence: document.querySelector('[data-role="evidence"]').offsetParent !== null }));
    check('"Show the cost details" brings the notes back while a card is open', !more.compact && more.expanded === 'true' && more.evidence, more);
    await api(() => window.__deskRover.select(null));

    // ---- build stages: slider by keyboard, marks, buttons, text, STOP boxes ----
    await page.focus('[data-role="stage-slider"]');
    await page.keyboard.press('Home');
    const sh = await state();
    await page.keyboard.press('ArrowRight');
    const sr = await state();
    check('stage slider: Home goes to stage ' + firstStep + ', Right to the next', sh.step === firstStep && sr.step === firstStep + 1, [sh.step, sr.step]);
    let textOk = true, drawerOk = true, countOk = true;
    const bad = [];
    await page.click('[data-role="stage-more"]');
    for (const st of stages) {
      await page.click('.dr-rail__mark[data-n="' + st.n + '"]');
      await settle();
      const info = await page.evaluate(() => {
        const q = (r) => (document.querySelector('[data-role="' + r + '"]') || {}).textContent || '';
        return { title: q('stage-title'), goal: q('stage-goal'), steps: document.querySelectorAll('[data-role="steps"] li').length, stops: document.querySelectorAll('[data-role="stops"] .dr-stop').length, all: document.querySelector('[data-slot="bottom"]').textContent, counts: window.__deskRover.getState().counts, step: window.__deskRover.getState().step };
      });
      if (info.step !== st.n || info.title !== R(st.title) || info.goal !== R(st.goal)) { textOk = false; bad.push('text ' + st.n); }
      if (info.steps !== st.steps.length || info.stops !== st.stop.length || /\[\?\]|\{\{/.test(info.all)) { drawerOk = false; bad.push('drawer ' + st.n); }
      if (info.counts.parts.visible !== partsUpTo(st.n) || info.counts.wires.visible !== wiresUpTo(st.n)) { countOk = false; bad.push('counts ' + st.n); }
      if (st.n === 3) await shot(page, 'stage3-checks');
    }
    check('every stage mark shows that stage: title and one-line goal from steps.json (tokens resolved)', textOk, bad);
    check('every stage drawer lists its steps and its red STOP boxes, no unresolved token', drawerOk, bad);
    check('every stage shows only the parts and wires fitted by then', countOk, bad);
    await page.click('[data-role="stage-more"]');
    await page.click('[data-role="prev"]');
    const sp1 = await state();
    await page.click('[data-role="next"]');
    const sp2 = await state();
    check('previous / next stage buttons', sp1.step === lastStep - 1 && sp2.step === lastStep, [sp1.step, sp2.step]);
    const midN = stages.find((s) => partsUpTo(s.n) > 0 && partsUpTo(s.n) < drawn.length).n;
    await api((n) => window.__deskRover.setStep(n), midN);
    await page.click('[data-role="stage-camera"]');
    await settle();
    const sc = await state();
    const sv = stages.find((s) => s.n === midN).view;
    check('Stage camera button: view "stage" at the steps.json camera of stage ' + midN, sc.view === 'stage' && Math.hypot(sc.camera.position.x - sv.position[0], sc.camera.position.y - sv.position[1], sc.camera.position.z - sv.position[2]) < 0.5, sc.camera.position);
    await shot(page, 'stage-' + midN);
    await api((n) => window.__deskRover.setStep(n), lastStep);

    // ---- keyboard shortcuts (focus on the 3D view) ----
    await page.focus('canvas.dr-canvas');
    await page.keyboard.press('3');
    const ks = await state();
    await page.keyboard.press(']');
    const ks2 = await state();
    await page.keyboard.press('t');
    await settle();
    const kt = await state();
    await page.keyboard.press('u');
    await settle();
    const ku = await state();
    check('keys: 3 goes to stage 3, ] to the next, T top view, U underside', ks.step === 3 && ks2.step === 4 && kt.view === 'top' && kt.camera.direction.y < -0.99 && ku.view === 'under' && ku.camera.direction.y > 0.99, [ks.step, ks2.step, kt.view, ku.view]);
    await shot(page, 'under');
    await page.keyboard.press('9');
    await api(() => window.__deskRover.setStep(window.__deskRover.getState().lastStep));

    // ---- views by mouse ----
    let viewsOk = true;
    const framing = [];
    for (const v of ['front', 'rear', 'left', 'right', 'top', 'under', 'home']) {
      await page.click('[data-view="' + v + '"]');
      await settle();
      const st = await state();
      const pressed = await page.evaluate(() => [...document.querySelectorAll('[data-view][aria-pressed="true"]')].map((b) => b.dataset.view));
      if (st.view !== v || pressed.length !== 1 || pressed[0] !== v) viewsOk = false;
      framing.push({ view: v, ...(await page.evaluate(frameFill, drawn.map((p) => p.partId))) });
    }
    check('view buttons: each sets its view and is the only one pressed', viewsOk);
    const frameBad = framing.filter((f) => !(f.fill >= 0.65 && f.fill <= 0.8 && f.off === 0));
    check('every preset frames Pip at 65-80 % of the 3D view in its tighter direction, nothing outside', frameBad.length === 0, framing.map((f) => f.view + ' ' + f.fill + ' (' + f.fracW + ' x ' + f.fracH + ', off ' + f.off + ')'));

    // ---- explode: button, slider, stagger ----
    await page.click('[data-role="explode"]');
    await settle();
    const e1 = await api((id) => ({ s: window.__deskRover.getState(), p: window.__deskRover.part(id) }), biggestMover.partId);
    const want = biggestMover.position.map((v, i) => v + biggestMover.explode.dir[i] * biggestMover.explode.distMm);
    check('Explode button: fully apart (' + biggestMover.partId + ' moved by distMm along dir)', e1.s.explode === 1 && Math.hypot(...e1.p.position.map((v, i) => v - want[i])) < 0.05, e1.p.position);
    const calls1 = await api(async () => { const rs = window.__deskRover; await rs.settle(); await rs.settle(); return rs.stats().calls; });
    check('draw calls exploded <= ' + MAX_CALLS, calls1 <= MAX_CALLS, calls1);
    await shot(page, 'exploded');
    await page.click('[data-role="explode"]');
    await settle();
    const e0 = await state();
    check('Explode button again: assembled', e0.explode === 0);
    await page.focus('[data-role="explode-range"]');
    await page.keyboard.press('End');
    const er = await state();
    await page.keyboard.press('Home');
    const er0 = await state();
    check('explode slider works from the keyboard', er.explode === 1 && er0.explode === 0, [er.explode, er0.explode]);
    const stag = await api((ids) => { const rs = window.__deskRover; rs.setExplode(0.25); const a = rs.part(ids[0]).offset, b = rs.part(ids[1]).offset; rs.setExplode(0); return { late: Math.hypot(...a), early: Math.hypot(...b) }; }, [lateP.partId, earlyP.partId]);
    const lateFrac = stag.late / lateP.explode.distMm, earlyFrac = stag.early / earlyP.explode.distMm;
    check('explode is staggered by explode.order: at 25 %, the last-fitted parts lead', lateFrac > earlyFrac, { late: lateP.partId + ' ' + lateFrac.toFixed(3), early: earlyP.partId + ' ' + earlyFrac.toFixed(3) });

    // ---- Isolate and X-ray ----
    await setConfig(page, { explode: 0, xray: false, view: 'home' });
    const isoTarget = Object.keys(await page.evaluate(findPoints, big.slice(0, 10)));
    const isoId = isoTarget[0], otherId = isoTarget[1];
    if (isoId && otherId) {
      const otherPt = (await page.evaluate(findPoints, [otherId]))[otherId];
      await api((id) => window.__deskRover.select(id), isoId);
      await page.click('[data-role="isolate"]');
      await settle(); await settle();
      const iso = await api((p) => ({ s: window.__deskRover.getState(), at: window.__deskRover.partAt(p.x, p.y), calls: window.__deskRover.stats().calls }), otherPt);
      check('Isolate button: only ' + isoId + ' is drawn (the other part is gone from its spot)', iso.s.ui.isolate === isoId && iso.at !== otherId, { isolate: iso.s.ui.isolate, at: iso.at });
      await shot(page, 'isolate');
      await page.focus('canvas.dr-canvas');
      await page.keyboard.press('i');
      await settle();
      const iso2 = await api((p) => ({ s: window.__deskRover.getState(), at: window.__deskRover.partAt(p.x, p.y) }), otherPt);
      check('I again: everything is back', !iso2.s.ui.isolate, iso2.s.ui);
    } else check('two parts front-most for the isolate check', false);
    const geoBefore = await api(async () => { const rs = window.__deskRover; rs.select(null); await rs.settle(); return rs.stats().geometries; });
    const chassis = drawn.filter((p) => p.subsystem === 'chassis').map((p) => p.partId);
    const chassisPts = await page.evaluate(findPoints, chassis);
    await page.click('[data-role="xray"]');
    await settle(); await settle();
    const xr = await api((pts) => ({ s: window.__deskRover.getState(), hits: Object.entries(pts).map(([id, p]) => [id, window.__deskRover.partAt(p.x, p.y)]), stats: window.__deskRover.stats() }), chassisPts);
    const stillHit = xr.hits.filter(([id, at]) => at === id).map(([id]) => id);
    check('X-ray button: the plywood plates no longer take clicks (dashed outlines only)', xr.s.ui.xray === true && Object.keys(chassisPts).length > 0 && stillHit.length === 0, { tested: Object.keys(chassisPts), stillHit });
    check('draw calls with X-ray <= ' + MAX_CALLS, xr.stats.calls <= MAX_CALLS, xr.stats.calls);
    await shot(page, 'xray');
    await page.click('[data-role="xray"]');
    const geoAfter = await api(async () => { const rs = window.__deskRover; await rs.settle(); return rs.stats().geometries; });
    check('X-ray off frees its outline geometry (GPU geometries back to ' + geoBefore + ')', geoAfter === geoBefore && (await state()).ui.xray === false, [geoBefore, geoAfter]);

    // ---- Help dialog ----
    await page.click('[data-role="help"]');
    const hp = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      return { shown: !!d && d.offsetParent !== null, focusIn: d.contains(document.activeElement), about: (document.querySelector('[data-role="about"]') || {}).textContent, ui: window.__deskRover.getState().ui.help };
    });
    const aboutWant = 'About: Pip 3D model ' + s0.version + ', data rev ' + design.meta.rev;
    check('Help opens a dialog with focus inside and the About line', hp.shown && hp.focusIn && hp.about === aboutWant && hp.ui === true, hp);
    await shot(page, 'help');
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    const trapped = await page.evaluate(() => document.querySelector('[role="dialog"]').contains(document.activeElement));
    const camH = (await state()).camera.azimuthDeg;
    await page.keyboard.press('ArrowLeft');
    const camH2 = (await state()).camera.azimuthDeg;
    await page.keyboard.press('Escape');
    const hc = await page.evaluate(() => ({ hidden: document.querySelector('.dr-help__backdrop').hidden, focus: document.activeElement && document.activeElement.getAttribute('data-role') }));
    check('Help keeps Tab inside, ignores the 3D keys, Esc closes it and focus returns to Help', trapped && camH === camH2 && hc.hidden && hc.focus === 'help', { trapped, hc });

    // ---- Esc clears the selection; no stored state ----
    await api((id) => window.__deskRover.select(id), drawn[0].partId);
    await page.focus('canvas.dr-canvas');
    await page.keyboard.press('Escape');
    check('Esc clears the selection', (await state()).selection === null);
    const store = await page.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie }));
    check('nothing is stored (localStorage, sessionStorage, cookies)', store.ls === 0 && store.ss === 0 && store.cookie === '', store);

    // ---- forced WebGL context loss: message, panels still work, restore ----
    const lost = await page.evaluate(async () => {
      const rs = window.__deskRover;
      const gl = document.querySelector('canvas.dr-canvas').getContext('webgl2');
      const ext = gl && gl.getExtension('WEBGL_lose_context');
      if (!ext) return { ext: false };
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      ext.loseContext();
      let shown = false;
      for (let i = 0; i < 40 && !shown; i++) { await wait(50); const m = document.querySelector('.dr-glmsg'); shown = !!m && !m.hidden && m.offsetHeight > 0; }
      const msg = (document.querySelector('.dr-glmsg') || {}).textContent || '';
      const row = document.querySelector('.dr-tree__item[data-kind="part"]');
      row.click();
      const cardWorks = document.querySelector('.dr-card').dataset.id === row.dataset.id;
      const during = rs.getState().contextLost;
      ext.restoreContext();
      let back = false;
      for (let i = 0; i < 60 && !back; i++) { await wait(50); back = rs.getState().contextLost === false; }
      await rs.settle();
      return { ext: true, shown, during, msg: msg.slice(0, 80), cardWorks, back, hidden: document.querySelector('.dr-glmsg').hidden, shot: (rs.screenshot() || '').length };
    });
    check('forced context loss shows the message; the panels keep working', lost.ext && lost.shown && lost.during && /paused/.test(lost.msg) && lost.cardWorks, lost);
    check('context restore hides the message and drawing resumes', lost.back && lost.hidden && lost.shot > 10000, { back: lost.back, shot: lost.shot });
    const errs = await page.evaluate(() => window.__deskRover.errors.slice());
    check('no uncaught errors recorded by the app', errs.length === 0, errs.slice(0, 5));
    await page.close();

    // ================= Page 2: WebGL off =================
    const page2 = await browser.newPage();
    watch(page2, 'no3d');
    await page2.evaluateOnNewDocument(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return /webgl/i.test(String(type)) ? null : orig.call(this, type, ...rest); };
    });
    await page2.goto(pageUrl, { waitUntil: 'load' });
    await page2.waitForFunction(() => window.__deskRover && window.__deskRover.ready === true, { timeout: 20000 });
    const someBought = drawn.find((p) => { const l = lineOf(p); return l && !l.owned; });
    await clickRow(page2, 'part:' + someBought.partId);
    const nc = await cardInfo(page2);
    const g3 = await gaugeInfo(page2);
    await page2.focus('[data-role="stage-slider"]');
    await page2.keyboard.press('Home');
    const n3 = await page2.evaluate(() => ({
      s: window.__deskRover.getState(), msg: (document.querySelector('.dr-no3d') || {}).textContent || '',
      disabled: [...document.querySelectorAll('[data-view], [data-role="explode"], [data-role="xray"], [data-role="explode-range"], [data-role="stage-camera"]')].every((b) => b.disabled),
      title: (document.querySelector('[data-role="stage-title"]') || {}).textContent, errors: window.__deskRover.errors.slice()
    }));
    check('no-3D page: the plain message, and the list, card, gauge and stages still work', n3.s.webgl === false && /needs 3D graphics/.test(n3.msg) && nc.id === someBought.partId && nc.price === money(lineOf(someBought).chosen.priceGBP) && g3.core === g1.core && n3.s.step === firstStep && n3.title === R(stages[0].title) && n3.errors.length === 0, { card: nc.id, core: g3.core, step: n3.s.step });
    check('no-3D page: the 3D-only controls are switched off', n3.disabled === true);
    await page2.mouse.click(Math.round(VIEWPORT.width / 2), Math.round(VIEWPORT.height / 2.6)); // the plain no-3D view: focus leaves the slider
    await page2.keyboard.press('3');
    const n3k = await page2.evaluate(() => window.__deskRover.getState().step);
    await page2.keyboard.press(']');
    const n4k = await page2.evaluate(() => window.__deskRover.getState().step);
    await page2.keyboard.press('?');
    const nkh = await page2.evaluate(() => ({ ui: window.__deskRover.getState().ui.help, shown: !document.querySelector('.dr-help__backdrop').hidden, focusIn: document.querySelector('[role="dialog"]').contains(document.activeElement) }));
    await page2.keyboard.press('Escape');
    const nkc = await page2.evaluate(() => ({ ui: window.__deskRover.getState().ui.help, hidden: document.querySelector('.dr-help__backdrop').hidden }));
    check('no-3D page: shortcuts work (3 goes to stage 3, ] to the next, ? opens Help, Esc closes it)', n3k === 3 && n4k === 4 && nkh.ui && nkh.shown && nkh.focusIn && !nkc.ui && nkc.hidden, { n3k, n4k, nkh, nkc });
    await shot(page2, 'no3d');
    await page2.close();

    check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5));
    check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 5));
    check('zero network requests beyond the file itself', network.length === 0, network.slice(0, 5));
    check('only the page itself was requested (once per page)', requests.filter((u) => !/ (data|blob):/.test(u)).length === 2, requests.length);
  } catch (e) {
    check('UI run completed', false, String((e && e.stack) || e).slice(0, 1500));
  } finally {
    clearTimeout(killer);
    if (browser) await browser.close().catch(() => browser.process()?.kill('SIGKILL'));
    browser = null;
  }
  const failed = results.filter((x) => !x.ok);
  await writeFile(path.join(QA, 'app-ui-result-' + name + '.json'), JSON.stringify({ at: new Date().toISOString(), file: FILE, browser: exe, viewport: VIEWPORT, passed: results.length - failed.length, failed: failed.length, results, consoleErrors, expectedLost, pageErrors, network }, null, 2));
  console.log('[' + name + '] ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed. Screenshots: qa/shots/app-ui-' + name + '-*.png');
  return { name, passed: results.length - failed.length, failed: failed.length };
}

// ---------------- helpers (run in node, drive the page) ----------------

/** In the page: for each id, a page point where that part is front-most and the canvas is the hit element. */
function findPoints(ids) {
  const rs = window.__deskRover;
  const vp = document.querySelector('[data-slot="viewport"]').getBoundingClientRect();
  const canvas = document.querySelector('canvas.dr-canvas');
  const L = [[0, 0, 0], [0.3, 0, 0], [-0.3, 0, 0], [0, 0.3, 0], [0, -0.3, 0], [0, 0, 0.3], [0, 0, -0.3], [0.35, 0.35, 0.35], [-0.35, 0.35, -0.35], [0.35, -0.35, -0.35], [-0.35, -0.35, 0.35], [0, 0.45, 0], [0, -0.45, 0]];
  const out = {};
  for (const id of ids) {
    for (const l of L) {
      const sp = rs.screenPoint(id, { x: l[0], y: l[1], z: l[2] });
      if (!sp || sp.x < vp.left + 8 || sp.x > vp.right - 8 || sp.y < vp.top + 8 || sp.y > vp.bottom - 8) continue;
      if (rs.partAt(sp.x, sp.y) !== id) continue;
      if (document.elementFromPoint(sp.x, sp.y) !== canvas) continue;
      out[id] = sp;
      break;
    }
  }
  return out;
}

/** In the page: how much of the 3D canvas the drawn parts fill now (every corner of every part box). */
function frameFill(ids) {
  const rs = window.__deskRover;
  const c = document.querySelector('canvas.dr-canvas').getBoundingClientRect();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, off = 0;
  for (const id of ids) for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) {
    const p = rs.screenPoint(id, { x, y, z });
    if (!p) continue;
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    if (p.x < c.left || p.x > c.right || p.y < c.top || p.y > c.bottom) off++;
  }
  const fracW = +((x1 - x0) / c.width).toFixed(3), fracH = +((y1 - y0) / c.height).toFixed(3);
  return { fracW, fracH, fill: Math.max(fracW, fracH), off };
}

async function setConfig(page, cfg) {
  await page.evaluate(async (c) => {
    const rs = window.__deskRover;
    rs.select(null);
    const x = rs.getState().ui.xray === true;
    if (x !== c.xray) document.querySelector('[data-role="xray"]').click();
    rs.setExplode(c.explode);
    rs.setView(c.view);
    await rs.settle();
  }, cfg);
}

async function rowRectSel(page, sel) {
  return page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; }, sel);
}
async function rowRect(page, key) {
  return page.evaluate((k) => {
    const li = document.querySelector('[role="tree"] [data-key="' + k + '"]');
    const g = li.closest('.dr-tree__group');
    if (g && g.getAttribute('aria-expanded') === 'false') g.querySelector('.dr-tree__ghead').click();
    li.scrollIntoView({ block: 'center' });
    const b = li.getBoundingClientRect();
    return { x: b.left, y: b.top, w: b.width, h: b.height };
  }, key);
}
async function clickRow(page, key) {
  const r = await rowRect(page, key);
  await page.mouse.click(r.x + 70, r.y + r.h / 2);
}

async function cardInfo(page) {
  return page.evaluate(() => {
    const c = document.querySelector('.dr-card');
    const q = (r) => c.querySelector('[data-role="' + r + '"]');
    const t = (r) => (q(r) ? q(r).textContent.trim() : null);
    const link = c.querySelector('[data-role="price"] a[data-role="shop-link"]');
    return {
      kind: c.dataset.kind, id: c.dataset.id, line: c.dataset.lineId, name: t('name'), price: t('line-price'), shop: t('shop'), checked: t('checked'),
      evidence: t('evidence'), priceEvidence: q('price') ? q('price').dataset.evidence : null,
      href: link ? link.getAttribute('href') : null, target: link ? link.getAttribute('target') : null, rel: link ? link.getAttribute('rel') : null,
      ukPrice: t('uk-price'), ukShop: t('uk-shop'), ukText: q('uk') ? q('uk').textContent : null,
      owned: !!q('owned'), cam: !!q('camera-addon'), size: t('size'), sizeSource: t('size-source'), qty: t('qty'),
      what: t('what'), spec: t('spec'), unit: t('unit'),
      kindLine: (c.querySelector('.dr-card__kind') || {}).textContent || '', from: t('from') || '', net: t('net'), text: c.textContent
    };
  });
}

/** What is wrong with a part card, compared with design.json + parts.json. */
function cardProblems(p, c) {
  const out = [];
  const want = (cond, msg) => { if (!cond) out.push(msg); };
  want(c.kind === 'part' && c.id === p.partId, 'card is for ' + c.id);
  want(c.name === p.name, 'name ' + c.name);
  want(c.kindLine.includes('stage ' + p.explode.order), 'stage line ' + c.kindLine);
  want(c.size === sizeText(p.sizeMm) && c.sizeSource === sourceLabel(p.sizeSource), 'size ' + c.size + ' ' + c.sizeSource);
  want(c.owned === !!p.owned, 'owned badge');
  want(c.cam === !!p.cameraAddOn, 'camera add-on badge');
  if (p.virtual) { want(/nothing to buy/.test(c.text), 'virtual part text'); return out; }
  const line = lineOf(p);
  want(!!line, 'no parts.json line ' + p.bomLineId);
  if (!line) return out;
  want(c.line === line.lineId, 'line ' + c.line);
  want(c.qty && c.qty.includes(String(line.qty)), 'qty ' + c.qty);
  want(!line.whatItDoes || c.what === line.whatItDoes, 'what it does');
  want(!line.keySpec || c.spec === line.keySpec, 'key spec');
  if (line.owned) { want(c.priceEvidence === 'owned' && /Not included/.test(c.text), 'owned price'); return out; }
  const ch = line.chosen;
  want(c.price === money(ch.priceGBP), 'price ' + c.price + ' vs ' + money(ch.priceGBP));
  want(typeof ch.unitPriceGBP !== 'number' || (c.unit || '').startsWith(money(ch.unitPriceGBP) + ' x ' + ch.packs + ' pack'), 'unit ' + c.unit);
  want(c.shop === ch.shop, 'shop ' + c.shop);
  want(c.checked === dateText(ch.checkedOn), 'checked ' + c.checked);
  want(c.evidence === evidenceLabel(ch.evidence) && c.priceEvidence === ch.evidence, 'label ' + c.evidence);
  want(c.href === ch.url && c.target === '_blank' && c.rel === 'noopener noreferrer', 'link ' + c.href + ' ' + c.target + ' ' + c.rel);
  const u = line.ukAlternative;
  if (u && typeof u.priceGBP === 'number') want(c.ukPrice === money(u.priceGBP) && c.ukShop === u.shop, 'uk ' + c.ukPrice + ' ' + c.ukShop);
  else want(/No UK shop/.test(c.ukText || ''), 'no-uk text');
  return out;
}

async function gaugeInfo(page) {
  return page.evaluate(() => {
    const b = document.querySelector('.dr-cost__body');
    const t = (r) => { const e = b.querySelector('[data-role="' + r + '"]'); return e ? e.textContent.trim() : ''; };
    const rule = b.querySelector('svg.dr-rule');
    return {
      basket: b.dataset.basket, core: t('core-value'), camera: t('camera-value'), tools: t('tools-value'), verdict: t('verdict'),
      cameraNote: (b.querySelector('[data-role="camera"] .dr-cost__note') || {}).textContent || '', capLine: !!b.querySelector('[data-role="cap-line"]'),
      ruleText: rule ? rule.textContent : '', text: b.textContent
    };
  });
}
