#!/usr/bin/env node
// Pip (DR-1) guide figures: renders the 3D figures for the Build Guide from the BUILT Rover-3D.html.
//
//   node scripts/render-figures.mjs [--browser chrome|edge] [--only hero,stage-3] [--width 1400]
//   preview (never writes guide/figures): --views <file.json> --out-dir <dir>
//     views file = { "<stage n>": { "position": [x,y,z], "target": [x,y,z] } }: a scratch copy of Rover-3D.html with
//     those steps.json views swapped in is rendered to <dir>, to compare candidate cameras before the data changes.
//
// Reads guide/slots.json (written by guide/build-guide.mjs): every slot that is not drawn from data ("drawn") gets a
// render at the slot's aspect ratio, about --width device pixels wide (default 1400), saved as the slot's file
// (guide/figures/<id>.png). Extra figures not in the slots (an underside view) are saved next to them.
// Stage figures use the stage camera (steps.json view). The hero uses the "home" preset, then HERO_ZOOM presses of
// the 3D view's "=" key (zoom in 1.15x each, target unchanged). Since app 0.2.0 (APP-006) the home preset itself frames
// Pip at about 74 % of the view, so HERO_ZOOM is 0 (3 presses cut Pip off, 2026-11-30).
// How: one headless browser (memory rule: >= 2 GB free, one at a time, closed in finally). The page's panels are
// hidden with an inline style so the 3D canvas fills the window; then window.__deskRover.setStep(n), setView(...),
// settle(), screenshot() (the canvas only: no panels, no DOM overlays). Nothing in Rover-3D.html is changed.
// Writes qa/figures-render.json (camera, counts and draw stats per figure) and exits 0 only if every figure rendered,
// is a PNG of the expected size, and the page logged no errors and made no network request.

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'app');
const require = createRequire(path.join(APP, 'package.json'));
const puppeteer = require('puppeteer-core');

const ARGV = process.argv.slice(2);
const arg = (name, dflt) => { const i = ARGV.indexOf(name); return i >= 0 && ARGV[i + 1] ? ARGV[i + 1] : dflt; };
const BROWSERS = {
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
};
const BROWSER_NAME = String(arg('--browser', 'chrome')).toLowerCase();
const BROWSER = BROWSERS[BROWSER_NAME] || BROWSER_NAME;
const ONLY = (arg('--only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const WIDTH_PX = Number(arg('--width', 1400)) || 1400;
const DPR = 2;
const HERO_ZOOM = 0; // "=" presses after the home preset (1.15x each); 0 since app 0.2.0 frames Pip itself
const BUILT = path.join(ROOT, 'Rover-3D.html');
const SLOTS_FILE = path.join(ROOT, 'guide', 'slots.json');
const VIEWS_FILE = arg('--views', null);
const OUT_DIR = arg('--out-dir', null) ? path.resolve(arg('--out-dir')) : path.join(ROOT, 'guide', 'figures');
const PREVIEW = !!VIEWS_FILE || OUT_DIR !== path.join(ROOT, 'guide', 'figures');
const REPORT = PREVIEW ? path.join(OUT_DIR, 'figures-render.json') : path.join(ROOT, 'qa', 'figures-render.json');
const MIN_FREE_GB = 2;

if (!existsSync(BUILT)) { console.error('No Rover-3D.html: run (cd app && node build.mjs) first.'); process.exit(2); }
if (VIEWS_FILE && OUT_DIR === path.join(ROOT, 'guide', 'figures')) { console.error('--views needs --out-dir (previews never overwrite guide/figures).'); process.exit(2); }
let FILE = BUILT;
if (VIEWS_FILE) {
  // Scratch copy with candidate stage views (each steps.json view literal is unique in the bundle).
  const views = JSON.parse(readFileSync(path.resolve(VIEWS_FILE), 'utf8'));
  const stepsNow = JSON.parse(readFileSync(path.join(ROOT, 'data', 'steps.json'), 'utf8'));
  let html = readFileSync(BUILT, 'utf8');
  for (const [n, v] of Object.entries(views)) {
    const st = stepsNow.stages.find((s) => String(s.n) === String(n));
    if (!st) { console.error('no stage ' + n); process.exit(2); }
    const lit = (w) => `view:{position:[${w.position.join(',')}],target:[${w.target.join(',')}]}`;
    const parts = html.split(lit(st.view));
    if (parts.length !== 2) { console.error('stage ' + n + ' view literal found ' + (parts.length - 1) + ' times'); process.exit(2); }
    html = parts.join(lit(v));
  }
  mkdirSync(OUT_DIR, { recursive: true });
  FILE = path.join(OUT_DIR, 'preview-Rover-3D.html');
  writeFileSync(FILE, html, 'utf8');
}
const slotsJson = JSON.parse(readFileSync(SLOTS_FILE, 'utf8'));
const steps = JSON.parse(readFileSync(path.join(ROOT, 'data', 'steps.json'), 'utf8'));
const lastStep = Math.max(...steps.stages.map((s) => s.n));

// The figures: every slot that needs a 3D render (not the ones the guide draws from data), plus the extras.
const figures = [];
for (const s of slotsJson.slots) {
  if (s.status === 'drawn') continue; // drawn from data by the guide (final): no render
  const preset = s.view && s.view.preset ? s.view.preset : 'stage';
  figures.push({ id: s.id, file: s.file, step: s.step, view: preset, zoom: s.id === 'hero' ? HERO_ZOOM : 0, widthMm: s.widthMm, heightMm: s.heightMm, caption: s.caption });
}
// Extra: Pip from below (underside view of the finished rover) for review and the backup page.
figures.push({ id: 'underside', file: 'guide/figures/underside.png', step: lastStep, view: 'under', zoom: 0, widthMm: 104, heightMm: 82, caption: 'Pip from below', extra: true });
const outFile = (f) => (PREVIEW ? path.join(OUT_DIR, path.basename(f.file)) : path.join(ROOT, f.file));
const todo = ONLY.length ? figures.filter((f) => ONLY.includes(f.id)) : figures;
if (!todo.length) { console.error('Nothing to render (check --only).'); process.exit(2); }

// ---- memory rule ----
let freeGb = null;
try {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1MB,1)'], { encoding: 'utf8', timeout: 30000 });
  freeGb = parseFloat(String(out).trim().replace(',', '.'));
} catch { freeGb = null; }
if (!(freeGb >= MIN_FREE_GB)) {
  console.error('SKIPPED: the browser was not launched: free memory is ' + freeGb + ' GB (needs >= ' + MIN_FREE_GB + ' GB).');
  process.exit(4);
}

mkdirSync(OUT_DIR, { recursive: true });
// Provenance for scripts/check-consistency.mjs: the build and the stage views the figures were rendered from.
const roverSha256 = createHash('sha256').update(readFileSync(FILE)).digest('hex');
const stageViews = Object.fromEntries(steps.stages.map((s) => [s.n, s.view]));
const report = { at: new Date().toISOString(), browser: BROWSER_NAME, file: path.relative(ROOT, FILE).split(path.sep).join('/'), roverSha256, preview: PREVIEW, stageViews, dpr: DPR, widthPx: WIDTH_PX, freeGb, figures: [], consoleErrors: [], pageErrors: [], requests: [] };
let browser;
let failed = 0;
const killer = setTimeout(() => { console.error('render-figures timed out after 240 s'); if (browser) browser.process()?.kill('SIGKILL'); process.exit(3); }, 240000);

/** PNG width/height from the IHDR chunk. */
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

try {
  const cssW = Math.round(WIDTH_PX / DPR);
  browser = await puppeteer.launch({
    executablePath: BROWSER, headless: true, defaultViewport: { width: cssW, height: cssW, deviceScaleFactor: DPR },
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio']
  });
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = req.url();
    if (u.startsWith('data:') || u.startsWith('blob:')) return req.continue();
    if (u === pathToFileURL(FILE).href) return req.continue();
    report.requests.push(u);
    return req.abort();
  });
  page.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => report.pageErrors.push(String(e.message || e)));
  await page.goto(pathToFileURL(FILE).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__deskRover && window.__deskRover.ready === true, { timeout: 60000 });
  // Render mode: hide every panel so the 3D canvas fills the window (inline style: allowed by the page's CSP).
  await page.evaluate(() => {
    const st = document.createElement('style');
    st.textContent = [
      '.dr-app{display:block !important;height:100vh !important;width:100vw !important}',
      '.dr-toolbar,.dr-left,.dr-right,.dr-bottom,.dr-overlay{display:none !important}',
      '.dr-viewport{position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important}',
      '.dr-viewport::before,.dr-viewport::after{display:none !important}',
      'html,body{overflow:hidden !important;margin:0 !important}'
    ].join('\n');
    document.head.appendChild(st);
    const rs = window.__deskRover;
    rs.select(null); rs.hover(null); rs.setExplode(0); rs.setBasket('cheapest');
  });

  for (const f of todo) {
    const cssH = Math.round(cssW * f.heightMm / f.widthMm);
    await page.setViewport({ width: cssW, height: cssH, deviceScaleFactor: DPR });
    // Let the ResizeObserver resize the canvas, then set the stage and the camera.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const prep = await page.evaluate(async (step, view) => {
      const rs = window.__deskRover;
      rs.select(null); rs.hover(null); rs.setExplode(0);
      const okStep = rs.setStep(step);
      const okView = rs.setView(view);
      await rs.settle();
      return { okStep, okView, view: rs.getState().view };
    }, f.step, f.view);
    // Zoom (hero only): the 3D view's own "=" key, sent to the focused canvas (target unchanged, 1.15x per press).
    if (f.zoom) {
      await page.focus('canvas');
      for (let i = 0; i < f.zoom; i++) await page.keyboard.press('Equal');
    }
    const info = await page.evaluate(async () => {
      const rs = window.__deskRover;
      await rs.settle();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await rs.settle();
      const url = rs.screenshot();
      const s = rs.getState();
      return { url, step: s.step, view: s.view, counts: s.counts, camera: s.camera, stats: rs.stats() };
    });
    info.okStep = prep.okStep; info.okView = prep.okView;
    const viewAfterPreset = prep.view;
    const entry = { id: f.id, file: PREVIEW ? path.relative(ROOT, outFile(f)).split(path.sep).join('/') : f.file, step: f.step, view: f.view, zoomPresses: f.zoom || 0, extra: !!f.extra, cssSize: [cssW, cssH], okStep: info.okStep, okView: info.okView, counts: info.counts, camera: info.camera, stats: info.stats };
    if (!info.url || !info.url.startsWith('data:image/png;base64,')) {
      entry.error = 'no screenshot';
      failed++;
    } else {
      const buf = Buffer.from(info.url.slice('data:image/png;base64,'.length), 'base64');
      const size = pngSize(buf);
      writeFileSync(outFile(f), buf);
      entry.png = { ...size, bytes: buf.length, sha256_16: createHash('sha256').update(buf).digest('hex').slice(0, 16) };
      const wantW = cssW * DPR, wantH = cssH * DPR;
      if (!size || size.w !== wantW || size.h !== wantH) { entry.error = `PNG is ${size && size.w}x${size && size.h}, expected ${wantW}x${wantH}`; failed++; }
      if (!info.okStep || info.step !== f.step) { entry.error = 'setStep refused'; failed++; }
      if (viewAfterPreset !== f.view) { entry.error = 'setView did not stick: ' + viewAfterPreset; failed++; }
      // A zoom leaves the preset (free camera, view null); without a zoom the preset must still be current.
      if (f.zoom ? info.view !== null : info.view !== f.view) { entry.error = 'camera state after zoom: ' + info.view; failed++; }
    }
    report.figures.push(entry);
    console.log((entry.error ? 'FAIL ' : 'OK   ') + f.id.padEnd(10) + ' step ' + f.step + ' view ' + f.view.padEnd(6) + (entry.png ? ` ${entry.png.w}x${entry.png.h} ${(entry.png.bytes / 1024).toFixed(0)} KB` : '') + `  parts ${info.counts.parts.visible}/${info.counts.parts.total} wires ${info.counts.wires.visible}/${info.counts.wires.total}` + (entry.error ? '  ' + entry.error : ''));
  }
} catch (e) {
  console.error('render-figures failed: ' + (e && e.stack || e));
  failed++;
} finally {
  clearTimeout(killer);
  if (browser) await browser.close().catch(() => browser.process()?.kill('SIGKILL'));
}

if (report.consoleErrors.length) { console.error('console errors: ' + JSON.stringify(report.consoleErrors)); failed++; }
if (report.pageErrors.length) { console.error('page errors: ' + JSON.stringify(report.pageErrors)); failed++; }
if (report.requests.length) { console.error('network requests (blocked): ' + JSON.stringify(report.requests)); failed++; }
report.ok = failed === 0;
writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
console.log(`render-figures: ${report.figures.filter((f) => !f.error).length}/${todo.length} figures rendered in ${BROWSER_NAME} -> ${failed ? 'exit 1' : 'exit 0'}`);
process.exit(failed ? 1 : 0);
