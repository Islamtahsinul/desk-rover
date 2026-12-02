// Smoke test: opens the BUILT hand-over file (<project>/Rover-3D.html) via file:// in ONE headless browser
// (puppeteer-core), waits for window.__deskRover.ready and exercises the test API, a real click / hover / drag /
// wheel, the step and explode rules, the camera presets (including the left/right mirror check), a WebGL context
// loss and restore, the draw budget, GPU leaks, console errors and EVERY request (network must be 0). Then, in a
// second page of the SAME browser, it switches WebGL off for that page and checks the plain no-3D message.
// Expected numbers come from data/*.json, read here (never typed in).
//
// Run (from app/):  npm run build && npm run smoke
//   CHROME_PATH=edge npm run smoke      (or chrome, or a full path to chrome.exe / msedge.exe)
// Memory rule: refuses to launch unless >= 2 GB is free; one browser only; always closed in finally.
// Writes <project>/qa/app-smoke-result.json and <project>/qa/shots/app-smoke-*.png (with CHROME_PATH set:
// app-smoke-result-<browser>.json and app-smoke-<browser>-*.png).

import puppeteer from 'puppeteer-core';
import { mkdir, writeFile, access, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJECT = path.resolve(APP, '..');
const FILE = process.env.ROVER_HTML ? path.resolve(process.env.ROVER_HTML) : path.join(PROJECT, 'Rover-3D.html');
const QA = path.join(PROJECT, 'qa');
const SHOTS = path.join(QA, 'shots');
const BROWSERS = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
};
const pick = (v) => (!v ? BROWSERS.chrome : BROWSERS[v.toLowerCase()] || v);
const BROWSER = pick(process.env.CHROME_PATH);
// A run with CHROME_PATH set writes its own files (app-smoke-result-edge.json,
// app-smoke-edge-*.png), so a Chrome run and an Edge run never overwrite each other. Without CHROME_PATH the
// names are unchanged.
const TAG = process.env.CHROME_PATH ? '-' + (BROWSERS[process.env.CHROME_PATH.toLowerCase()] ? process.env.CHROME_PATH.toLowerCase() : path.basename(BROWSER).replace(/\.exe$/i, '').toLowerCase()) : '';
const RESULT = path.join(QA, 'app-smoke-result' + TAG + '.json');
const shotPath = (n) => path.join(SHOTS, 'app-smoke' + TAG + '-' + n + '.png');
/** Draw budget for a normal frame (app/CONTRACTS.md section 6). */
const BUDGET = { calls: 300, triangles: 250000 };
const MIN_FREE_GB = 2;

const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

await access(FILE).catch(() => { console.error('No build found at ' + FILE + '. Run npm run build first.'); process.exit(2); });
await mkdir(SHOTS, { recursive: true });

// ---- expected values from the data (generate, don't copy) ----
const readJson = async (n) => JSON.parse(await readFile(path.join(PROJECT, 'data', n), 'utf8'));
const design = await readJson('design.json'), wiring = await readJson('wiring.json'), steps = await readJson('steps.json');
const drawn = design.parts.filter((p) => p.onRover === true && Array.isArray(p.position) && Array.isArray(p.sizeMm) && p.explode);
const tubes = wiring.connections.filter((c) => c.kind !== 'leg' && c.kind !== 'trace');
const stageNs = steps.stages.map((s) => s.n);
const firstStep = Math.min(...stageNs), lastStep = Math.max(...stageNs);
const partsUpTo = (n) => drawn.filter((p) => p.explode.order <= n).length;
const wiresUpTo = (n) => tubes.filter((c) => c.stage <= n).length;
const midStep = stageNs.find((n) => partsUpTo(n) > 0 && partsUpTo(n) < drawn.length) ?? lastStep;
const biggestMover = [...drawn].sort((a, b) => b.explode.distMm - a.explode.distMm)[0];
const xMax = [...drawn].sort((a, b) => b.position[0] - a.position[0])[0], xMin = [...drawn].sort((a, b) => a.position[0] - b.position[0])[0];
const zMax = [...drawn].sort((a, b) => b.position[2] - a.position[2])[0], zMin = [...drawn].sort((a, b) => a.position[2] - b.position[2])[0];
const anyWire = tubes[0];

// ---- memory rule ----
let freeGb = null;
try {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1MB,1)'], { encoding: 'utf8', timeout: 30000 });
  freeGb = parseFloat(String(out).trim().replace(',', '.'));
} catch (e) { freeGb = null; }
if (!(freeGb >= MIN_FREE_GB)) {
  console.error('SKIPPED: the browser was not launched: free memory is ' + freeGb + ' GB (needs >= ' + MIN_FREE_GB + ' GB).');
  await writeFile(RESULT, JSON.stringify({ at: new Date().toISOString(), skipped: true, freeGb }, null, 2));
  process.exit(4);
}

const pageUrl = pathToFileURL(FILE).href;
const consoleErrors = [], pageErrors = [], requests = [], network = [], expectedLost = [];
let browser;
const killer = setTimeout(() => { console.error('Smoke test timed out after 150 s'); if (browser) browser.process()?.kill('SIGKILL'); process.exit(3); }, 150000);

function watch(page, tag) {
  // Chrome's own lost-context notes are expected while the test loses the context on purpose; they are listed, not failed.
  page.on('console', (m) => { if (m.type() === 'error') (/CONTEXT_LOST_WEBGL/.test(m.text()) ? expectedLost : consoleErrors).push(tag + ': ' + m.text()); });
  page.on('pageerror', (e) => pageErrors.push(tag + ': ' + String((e && e.message) || e)));
  page.on('request', (r) => {
    const u = r.url();
    requests.push(u.slice(0, 120));
    const proto = u.split(':')[0];
    if (!(u.split('#')[0] === pageUrl || proto === 'data' || proto === 'blob')) network.push(tag + ': ' + u.slice(0, 200));
  });
  page.on('requestfailed', (r) => { if (r.url().split('#')[0] !== pageUrl) network.push(tag + ': FAILED ' + r.url().slice(0, 200)); });
}

try {
  browser = await puppeteer.launch({
    executablePath: BROWSER,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1400,900',
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio'],
    defaultViewport: { width: 1400, height: 900 }
  });
  check('browser launched', true, { browser: path.basename(BROWSER), freeGb });

  // ================= Page 1: WebGL =================
  const page = await browser.newPage();
  watch(page, 'webgl');
  const t0 = Date.now();
  await page.goto(pageUrl, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__deskRover && window.__deskRover.ready === true, { timeout: 30000 });
  check('ready flag set', true, { ms: Date.now() - t0 });

  const s0 = await page.evaluate(async () => { await window.__deskRover.settle(); return window.__deskRover.getState(); });
  check('WebGL renderer running', s0.webgl === true && s0.contextLost === false);
  check('data revision is design.json rev', s0.rev === design.meta.rev, s0.rev);
  check('every drawn part is in the scene', s0.counts.parts.total === drawn.length, [s0.counts.parts.total, drawn.length]);
  check('one tube per drawn connection', s0.counts.wires.total === tubes.length, [s0.counts.wires.total, tubes.length]);
  check('starts at the finished rover: last stage, all shown, assembled', s0.step === lastStep && s0.counts.parts.visible === drawn.length && s0.counts.wires.visible === tubes.length && s0.explode === 0, { step: s0.step, visible: s0.counts.parts.visible });
  check('starts in the home view, cheapest basket, nothing selected', s0.view === 'home' && s0.basket === 'cheapest' && s0.selection === null, [s0.view, s0.basket, s0.selection]);
  check('no data or assembly warnings', s0.warnings.filter((w) => !/not found yet/.test(w)).length === 0, s0.warnings);
  check('camera clip planes suit a small object', s0.camera.near <= 5 && s0.camera.far >= 5000, [s0.camera.near, s0.camera.far]);
  check('draw calls within budget', s0.stats.calls > 0 && s0.stats.calls <= BUDGET.calls, s0.stats.calls);
  check('triangles within budget', s0.stats.triangles <= BUDGET.triangles, s0.stats.triangles);
  check('gauge totals present', s0.basketTotals && Number.isFinite(s0.basketTotals.totalGBP), s0.basketTotals && { total: s0.basketTotals.totalGBP, source: s0.basketTotals.source });
  await page.screenshot({ path: shotPath('home') });

  // ---- step, explode, basket, refusals ----
  const t = await page.evaluate(async (a) => {
    const rs = window.__deskRover;
    const out = {};
    out.step0 = rs.setStep(a.firstStep); await rs.settle(); out.s0 = rs.getState().counts;
    out.stepMid = rs.setStep(a.midStep); await rs.settle(); out.sMid = rs.getState().counts;
    out.isNew = rs.part(a.newAtMid) && rs.part(a.newAtMid).isNew;
    out.badStep = rs.setStep(a.lastStep + 1); out.stepAfterBad = rs.getState().step;
    rs.setStep(a.lastStep); await rs.settle();
    out.before = rs.part(a.mover).position;
    out.explode = rs.setExplode(1); await rs.settle();
    out.after = rs.part(a.mover).position;
    out.exploded = rs.getState();
    out.badExplode = rs.setExplode('lots');
    rs.setExplode(0); await rs.settle();
    out.back = rs.part(a.mover).position;
    out.wiresBack = rs.getState().counts.wires.visible;
    out.uk = rs.setBasket('uk'); out.ukState = rs.getState();
    out.badBasket = rs.setBasket('amazon');
    rs.setBasket('cheapest');
    return out;
  }, { firstStep, midStep, lastStep, mover: biggestMover.partId, newAtMid: (drawn.find((p) => p.explode.order === midStep) || drawn[0]).partId });
  check('stage ' + firstStep + ' shows only what is fitted by then', t.step0 && t.s0.parts.visible === partsUpTo(firstStep) && t.s0.wires.visible === wiresUpTo(firstStep), t.s0);
  check('stage ' + midStep + ' shows parts and wires up to it', t.stepMid && t.sMid.parts.visible === partsUpTo(midStep) && t.sMid.wires.visible === wiresUpTo(midStep), [t.sMid, partsUpTo(midStep), wiresUpTo(midStep)]);
  check('parts added at the current stage are flagged new', t.isNew === true);
  check('an out-of-range step is refused', t.badStep === false && t.stepAfterBad === midStep, t.stepAfterBad);
  const want = biggestMover.position.map((v, i) => v + biggestMover.explode.dir[i] * biggestMover.explode.distMm);
  const err = t.after ? Math.hypot(t.after[0] - want[0], t.after[1] - want[1], t.after[2] - want[2]) : Infinity;
  check('explode 1 moves ' + biggestMover.partId + ' along explode.dir by distMm', t.explode && err < 0.05, { after: t.after, want });
  check('wires hide while exploded and return when assembled', t.exploded.counts.wires.visible === 0 && t.wiresBack === tubes.length, [t.exploded.counts.wires.visible, t.wiresBack]);
  check('explode 0 puts it back', t.back && Math.hypot(t.back[0] - biggestMover.position[0], t.back[1] - biggestMover.position[1], t.back[2] - biggestMover.position[2]) < 0.05, t.back);
  check('a non-number explode is refused', t.badExplode === false);
  check('basket switches to uk with its own totals', t.uk && t.ukState.basket === 'uk' && t.ukState.basketTotals.basket === 'uk' && Number.isFinite(t.ukState.basketTotals.totalGBP), t.ukState.basketTotals && { total: t.ukState.basketTotals.totalGBP, approximate: t.ukState.basketTotals.approximate });
  check('an unknown basket is refused', t.badBasket === false);

  // ---- views and the mirror check ----
  const v = await page.evaluate(async (a) => {
    const rs = window.__deskRover;
    const out = {};
    const at = async (name) => { rs.setView(name); await rs.settle(); return { cam: rs.camera(), r: rs.screenPoint(a.xMax), l: rs.screenPoint(a.xMin), f: rs.screenPoint(a.zMax), b: rs.screenPoint(a.zMin) }; };
    out.top = await at('top'); out.front = await at('front'); out.rear = await at('rear'); out.right = await at('right'); out.under = await at('under');
    rs.setStep(a.stageForView); out.stage = await at('stage'); out.stageState = rs.getState().stage;
    out.bad = rs.setView('sideways');
    rs.setStep(a.lastStep); rs.setView('home'); await rs.settle();
    out.home = rs.camera();
    return out;
  }, { xMax: xMax.partId, xMin: xMin.partId, zMax: zMax.partId, zMin: zMin.partId, stageForView: midStep, lastStep });
  check('top view looks straight down', v.top.cam.direction.y < -0.99, v.top.cam.direction);
  check('front view looks back at Pip (camera in front)', v.front.cam.direction.z < -0.9 && v.front.cam.position.z > 0, v.front.cam.direction);
  check('under view looks up from below the desk', v.under.cam.direction.y > 0.99 && v.under.cam.position.y < 0, v.under.cam.position);
  check('right view: camera on Pip\'s right (+X)', v.right.cam.position.x > 100, v.right.cam.position);
  check('MIRROR: from behind, Pip\'s right side (+X) is on the right of the screen', v.rear.r && v.rear.l && v.rear.r.x > v.rear.l.x, { right: v.rear.r, left: v.rear.l, parts: [xMax.partId, xMin.partId] });
  check('MIRROR: from the front, Pip\'s right side is on the left of the screen', v.front.r && v.front.l && v.front.r.x < v.front.l.x, { right: v.front.r, left: v.front.l });
  check('top view: front at the top of the screen, right on the right', v.top.f && v.top.b && v.top.r && v.top.l && v.top.f.y < v.top.b.y && v.top.r.x > v.top.l.x, { front: v.top.f, back: v.top.b });
  const sv = steps.stages.find((s) => s.n === midStep).view;
  const sd = Math.hypot(v.stage.cam.position.x - sv.position[0], v.stage.cam.position.y - sv.position[1], v.stage.cam.position.z - sv.position[2]);
  check('stage view uses the steps.json camera of stage ' + midStep, sd < 0.5, { cam: v.stage.cam.position, want: sv.position });
  check('an unknown view is refused', v.bad === false);
  check('home view is back', v.home.preset === 'home', v.home.preset);

  // ---- selection and hover through the API ----
  const sel = await page.evaluate((a) => {
    const rs = window.__deskRover;
    const out = {};
    out.part = rs.select(a.part); out.s1 = rs.getState();
    out.wire = rs.select(a.wire); out.s2 = rs.getState();
    out.bad = rs.select('no-such-part'); out.s3 = rs.getState().selection;
    out.clear = rs.select(null); out.s4 = rs.getState().selection;
    out.hover = rs.hover(a.part); out.h = rs.getState().hover; rs.hover(null);
    return out;
  }, { part: xMax.partId, wire: anyWire.id });
  check('select a part by id', sel.part && sel.s1.selection === xMax.partId && sel.s1.selectionKind === 'part');
  check('select a wire by id', sel.wire && sel.s2.selection === anyWire.id && sel.s2.selectionKind === 'wire');
  check('an unknown id is refused and keeps the selection', sel.bad === false && sel.s3 === anyWire.id);
  check('select(null) clears', sel.clear && sel.s4 === null);
  check('hover by id', sel.hover && sel.h === xMax.partId);

  // ---- real mouse: click, empty click, hover, drag, wheel ----
  const target = await page.evaluate(async (ids) => {
    const rs = window.__deskRover;
    rs.setView('home'); await rs.settle();
    const vp = document.querySelector('[data-slot="viewport"]').getBoundingClientRect();
    let best = null;
    for (const id of ids) {
      const sp = rs.screenPoint(id);
      if (!sp || sp.x < vp.left + 5 || sp.x > vp.right - 5 || sp.y < vp.top + 5 || sp.y > vp.bottom - 5) continue;
      if (rs.partAt(sp.x, sp.y) === id) { best = { id, sp }; break; }
    }
    const empty = { x: vp.left + 12, y: vp.top + 12 };
    return { best, empty, emptyHit: rs.partAt(empty.x, empty.y), vp: { left: vp.left, top: vp.top, width: vp.width, height: vp.height } };
  }, [...drawn].sort((a, b) => b.sizeMm[0] * b.sizeMm[1] * b.sizeMm[2] - a.sizeMm[0] * a.sizeMm[1] * a.sizeMm[2]).map((p) => p.partId));
  check('a part is front-most at its own centre in the home view', !!target.best, target.best);
  if (target.best) {
    const { id, sp } = target.best;
    await page.mouse.move(sp.x, sp.y);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const hov = await page.evaluate(() => window.__deskRover.getState().hover);
    check('moving the mouse over ' + id + ' hovers it', hov === id, hov);
    await page.mouse.click(sp.x, sp.y);
    await page.evaluate(() => window.__deskRover.settle());
    const s = await page.evaluate(() => window.__deskRover.getState());
    check('clicking ' + id + ' selects it', s.selection === id, s.selection);
    check('a click does not move the camera', s.view === 'home', s.view);
    await page.screenshot({ path: shotPath('selected') });
    check('the empty corner hits nothing', target.emptyHit === null, target.emptyHit);
    await page.mouse.click(target.empty.x, target.empty.y);
    await page.evaluate(() => window.__deskRover.settle());
    check('clicking empty space clears the selection', (await page.evaluate(() => window.__deskRover.getState().selection)) === null);
    // Drag to turn: the view becomes free (null), the selection is not touched.
    await page.evaluate((x) => window.__deskRover.select(x), id);
    const before = await page.evaluate(() => window.__deskRover.camera());
    await page.mouse.move(sp.x, sp.y); await page.mouse.down();
    await page.mouse.move(sp.x + 80, sp.y + 10, { steps: 8 }); await page.mouse.up();
    await page.evaluate(() => window.__deskRover.settle());
    const after = await page.evaluate(() => ({ cam: window.__deskRover.camera(), s: window.__deskRover.getState() }));
    check('dragging turns the camera and frees the view', after.s.view === null && Math.abs(after.cam.azimuthDeg - before.azimuthDeg) > 5, { before: before.azimuthDeg, after: after.cam.azimuthDeg });
    check('a drag is not a click (selection kept)', after.s.selection === id, after.s.selection);
    const vpc = { x: target.vp.left + target.vp.width / 2, y: target.vp.top + target.vp.height / 2 };
    await page.mouse.move(vpc.x, vpc.y);
    await page.mouse.wheel({ deltaY: -400 });
    await page.evaluate(() => window.__deskRover.settle());
    const zoomed = await page.evaluate(() => window.__deskRover.camera());
    check('the wheel zooms in (radius smaller, inside the limits)', zoomed.radius < after.cam.radius && zoomed.radius >= 150, [after.cam.radius, zoomed.radius]);
    await page.mouse.move(vpc.x, Math.max(2, target.vp.top - 10)); // leave the canvas (over the toolbar)
    await page.evaluate(() => window.__deskRover.select(null));
  }

  // ---- exploded picture, screenshot API ----
  await page.evaluate(async () => { const rs = window.__deskRover; rs.setView('home'); rs.setExplode(1); await rs.settle(); });
  await page.screenshot({ path: shotPath('exploded') });
  const shotApi = await page.evaluate(() => window.__deskRover.screenshot());
  check('test API screenshot is a PNG', typeof shotApi === 'string' && shotApi.startsWith('data:image/png;base64,') && shotApi.length > 10000, shotApi && shotApi.length);
  await page.evaluate(async () => { const rs = window.__deskRover; rs.setExplode(0); await rs.settle(); });

  // ---- GPU resources stay flat across 20 step/explode cycles ----
  const mem = await page.evaluate(async (a) => {
    const rs = window.__deskRover;
    await rs.settle();
    const before = rs.stats();
    for (let i = 0; i < 20; i++) { rs.setStep(i % 2 ? a.lastStep : a.firstStep); rs.setExplode(i % 3 / 2); await rs.settle(); }
    rs.setStep(a.lastStep); rs.setExplode(0); await rs.settle();
    const after = rs.stats();
    return { before: { g: before.geometries, t: before.textures }, after: { g: after.geometries, t: after.textures } };
  }, { firstStep, lastStep });
  check('GPU geometries and textures return to start after 20 step/explode cycles', mem.after.g === mem.before.g && mem.after.t === mem.before.t, mem);

  // ---- WebGL context loss and restore ----
  const lost = await page.evaluate(async () => {
    const rs = window.__deskRover;
    const canvas = document.querySelector('canvas.dr-canvas');
    const gl = canvas.getContext('webgl2');
    const ext = gl && gl.getExtension('WEBGL_lose_context');
    if (!ext) return { ext: false };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    ext.loseContext();
    let msgShown = false;
    for (let i = 0; i < 40 && !msgShown; i++) { await wait(50); const m = document.querySelector('.dr-glmsg'); msgShown = !!m && !m.hidden && m.offsetHeight > 0; }
    const during = rs.getState().contextLost;
    const msgText = (document.querySelector('.dr-glmsg') || {}).textContent || '';
    const frameBefore = rs.stats().frame;
    ext.restoreContext();
    let back = false;
    for (let i = 0; i < 60 && !back; i++) { await wait(50); back = rs.getState().contextLost === false; }
    await rs.settle();
    const m2 = document.querySelector('.dr-glmsg');
    return { ext: true, msgShown, during, msgText: msgText.slice(0, 60), back, msgHidden: !!m2 && m2.hidden, frames: rs.stats().frame - frameBefore, shot: (rs.screenshot() || '').length };
  });
  check('context loss shows a visible message', lost.ext && lost.msgShown && lost.during === true, lost);
  check('context restore hides it and drawing resumes', lost.back && lost.msgHidden && lost.frames > 0 && lost.shot > 10000, { frames: lost.frames, shot: lost.shot });
  await page.screenshot({ path: shotPath('restored') });

  const errs = await page.evaluate(() => window.__deskRover.errors.slice());
  check('no uncaught errors recorded by the app', errs.length === 0, errs.slice(0, 5));
  await page.close();

  // ================= Page 2: same browser, WebGL switched off for this page only =================
  const page2 = await browser.newPage();
  watch(page2, 'no3d');
  await page2.evaluateOnNewDocument(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return /webgl/i.test(String(type)) ? null : orig.call(this, type, ...rest); };
  });
  await page2.goto(pageUrl, { waitUntil: 'load' });
  await page2.waitForFunction(() => window.__deskRover && window.__deskRover.ready === true, { timeout: 20000 });
  const r = await page2.evaluate(() => {
    const rs = window.__deskRover;
    const s = rs.getState();
    return { msg: (document.querySelector('.dr-no3d') || {}).textContent || '', webgl: s.webgl, panels: document.querySelectorAll('.dr-panel').length, step: rs.setStep(s.firstStep), errors: rs.errors.slice(), canvas: !!document.querySelector('canvas') };
  });
  check('no-3D browser: plain message, panels still there, API still works', r.webgl === false && /needs 3D graphics/.test(r.msg) && r.panels > 0 && r.step === true && !r.canvas && r.errors.length === 0, { msg: r.msg.slice(0, 60), panels: r.panels });
  await page2.screenshot({ path: shotPath('no3d') });
  await page2.close();

  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5));
  check('no uncaught page errors', pageErrors.length === 0, pageErrors.slice(0, 5));
  check('no network requests', network.length === 0, network.slice(0, 5));
  check('only the page itself was requested (once per page)', requests.filter((u) => !u.startsWith('data:') && !u.startsWith('blob:')).length === 2, requests.length);
} catch (e) {
  check('smoke run completed', false, String((e && e.stack) || e));
} finally {
  clearTimeout(killer);
  if (browser) await browser.close().catch(() => browser.process()?.kill('SIGKILL'));
  browser = null;
}

const failed = results.filter((x) => !x.ok);
await writeFile(RESULT, JSON.stringify({ at: new Date().toISOString(), file: FILE, browser: BROWSER, passed: results.length - failed.length, failed: failed.length, results, consoleErrors, expectedLost, pageErrors, network }, null, 2));
console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed. Results: ' + path.relative(PROJECT, RESULT) + ', screenshots: qa/shots/app-smoke' + TAG + '-*.png');
process.exit(failed.length ? 1 : 0);
