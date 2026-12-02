#!/usr/bin/env node
// Pip (DR-1) desk rover print step: Build-Guide.pdf and templates/chassis-template.pdf, with their checks.
//
//   node scripts/print-pdfs.mjs [--browser chrome|edge] [--no-shots]
//
// One headless browser (memory rule: >= 2 GB free; closed in finally; every request outside the file itself and
// data:/blob: URLs is blocked and counted).
// Build-Guide.pdf: prints Build-Guide.html with the settings in guide/slots.json "pdf" (A4, preferCSSPageSize,
//   printBackground, margin 0, scale 1). Checks: the slots.json fitCheck returns [] (screen media); in print media
//   every section.page is at most 297 mm tall and no element sticks out of its page (cut off); the PDF has exactly
//   one page per section.page (so every stage is exactly one page) and the expected count (slots.json pdf.pages);
//   every PDF page is A4; on the template pages (slots.json pdf.templatePages) the 100 mm scale bar measures 100 mm.
//   Screenshots of every page (print media) go to qa/shots/guide-NN.png.
// templates/chassis-template.pdf: the two template SVGs (templates/chassis-template.svg, -2.svg) inlined in an A4
//   wrapper (@page A4, margin 0, each SVG 210 x 297 mm) and printed at scale 1. Checks: 2 pages, A4, and the scale
//   bar (#scale-bar, data-length-mm) measures its stated length both in the print layout and inside the PDF (the
//   filled bar segments, read from the PDF content streams by scripts/pdf-lib.mjs). Shots: qa/shots/template-N.png.
// Writes qa/pdf-check.json; exit 0 only if every check passed.

import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { readPages, filledBoxes, PT_PER_MM } from './pdf-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'app', 'package.json'));
const puppeteer = require('puppeteer-core');
const ARGV = process.argv.slice(2);
const arg = (name, dflt) => { const i = ARGV.indexOf(name); return i >= 0 && ARGV[i + 1] ? ARGV[i + 1] : dflt; };
const BROWSERS = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' };
const BROWSER_NAME = String(arg('--browser', 'chrome')).toLowerCase();
const BROWSER = BROWSERS[BROWSER_NAME] || BROWSER_NAME;
const SHOTS = !ARGV.includes('--no-shots');
const GUIDE_HTML = path.join(ROOT, 'Build-Guide.html');
const GUIDE_PDF = path.join(ROOT, 'Build-Guide.pdf');
const TPL_SVGS = [path.join(ROOT, 'templates', 'chassis-template.svg'), path.join(ROOT, 'templates', 'chassis-template-2.svg')];
const TPL_PDF = path.join(ROOT, 'templates', 'chassis-template.pdf');
const START_HTML = path.join(ROOT, 'START-HERE.html');
const SHOT_DIR = path.join(ROOT, 'qa', 'shots');
const REPORT = path.join(ROOT, 'qa', 'pdf-check.json');
const A4_PT = [210 * PT_PER_MM, 297 * PT_PER_MM];
const MM_PX = 96 / 25.4;

const slots = JSON.parse(readFileSync(path.join(ROOT, 'guide', 'slots.json'), 'utf8'));
const results = [];
const check = (id, ok, detail) => { results.push({ id, ok: !!ok, detail }); console.log((ok ? 'PASS  ' : 'FAIL  ') + id.padEnd(30) + ' ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))); };

for (const f of [GUIDE_HTML, ...TPL_SVGS]) if (!existsSync(f)) { console.error('missing ' + path.relative(ROOT, f)); process.exit(2); }

// ---- memory rule ----
let freeGb = null;
try {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1MB,1)'], { encoding: 'utf8', timeout: 30000 });
  freeGb = parseFloat(String(out).trim().replace(',', '.'));
} catch { freeGb = null; }
if (!(freeGb >= 2)) { console.error('SKIPPED: the browser was not launched: free memory is ' + freeGb + ' GB (needs >= 2 GB).'); process.exit(4); }
mkdirSync(SHOT_DIR, { recursive: true });

/** The scale bar in a PDF page: filled segments about barW x segH mm at about xMm from the left, joined. */
function barInPdf(pdf, page, bar) {
  const boxes = filledBoxes(pdf, page);
  const tol = 0.35 * PT_PER_MM;
  const segs = boxes.filter((b) => Math.abs(b.w - bar.segW * PT_PER_MM) < tol && Math.abs(b.h - bar.segH * PT_PER_MM) < tol && Math.abs(b.x0 - bar.x * PT_PER_MM) < 1.5 * PT_PER_MM);
  // Keep one box per segment position (a fill can be emitted twice, for example fill then stroke paths).
  const uniq = [];
  for (const s of segs.sort((a, b) => a.y0 - b.y0)) if (!uniq.length || Math.abs(uniq[uniq.length - 1].y0 - s.y0) > 1) uniq.push(s);
  if (!uniq.length) return { found: 0 };
  const y0 = Math.min(...uniq.map((s) => s.y0)), y1 = Math.max(...uniq.map((s) => s.y1));
  return { found: uniq.length, lengthMm: +((y1 - y0) / PT_PER_MM).toFixed(3), xMm: +(uniq[0].x0 / PT_PER_MM).toFixed(2), topFromPageTopMm: +((page.mediaBox[3] - y1) / PT_PER_MM).toFixed(2) };
}

/** Scale bar facts from a template SVG (#scale-bar rects): x, segment size, count, stated length. */
function barFromSvg(svgText) {
  const i = svgText.indexOf('id="scale-bar"');
  if (i < 0) return null;
  const g = svgText.slice(i, svgText.indexOf('</g>', i));
  const len = Number((g.match(/data-length-mm="([\d.]+)"/) || [])[1]);
  const rects = [...g.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map((m) => m.slice(1).map(Number));
  if (!rects.length) return null;
  return { lengthMm: len, x: rects[0][0], segW: rects[0][2], segH: rects[0][3], count: rects.length, yTop: Math.min(...rects.map((r) => r[1])), yBottom: Math.max(...rects.map((r) => r[1] + r[3])) };
}

const report = { at: new Date().toISOString(), browser: BROWSER_NAME, freeGb, guide: {}, template: {}, requests: [], consoleErrors: [], pageErrors: [], results };
let browser;
const killer = setTimeout(() => { console.error('print-pdfs timed out after 420 s'); if (browser) browser.process()?.kill('SIGKILL'); process.exit(3); }, 420000);
try {
  browser = await puppeteer.launch({ executablePath: BROWSER, headless: true, args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio'] });
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  const allowed = new Set([pathToFileURL(GUIDE_HTML).href]);
  page.on('request', (req) => { const u = req.url(); if (u.startsWith('data:') || u.startsWith('blob:') || u === 'about:blank' || allowed.has(u)) return req.continue(); report.requests.push(u); return req.abort(); });
  page.on('console', (m) => { if (m.type() === 'error') report.consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => report.pageErrors.push(String(e.message || e)));

  // ================= Build Guide =================
  await page.setViewport({ width: 1000, height: 1200, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(GUIDE_HTML).href, { waitUntil: 'load', timeout: 120000 });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  const fitText = String(slots.fitCheck);
  const fitExpr = fitText.slice(fitText.indexOf('(() =>'));
  const overflowScreen = await page.evaluate(fitExpr);
  check('guide: fitCheck (screen)', Array.isArray(overflowScreen) && overflowScreen.length === 0, Array.isArray(overflowScreen) && overflowScreen.length ? overflowScreen : '[] - every page fits A4');
  const imgs = await page.evaluate(() => [...document.images].map((im) => ({ ok: im.complete && im.naturalWidth > 0, slot: im.closest('[data-slot]') && im.closest('[data-slot]').dataset.slot })));
  const figSlots = await page.evaluate(() => [...document.querySelectorAll('[data-slot]')].map((d) => ({ slot: d.dataset.slot, img: !!d.querySelector('img'), missing: d.dataset.missing === '1', fallback: d.dataset.fallback || null })));
  check('guide: figures embedded', imgs.every((i) => i.ok) && figSlots.filter((s) => s.missing).length === 0, `${figSlots.filter((s) => s.img).length} rendered figures, ${figSlots.filter((s) => s.fallback).length} drawn from data, ${figSlots.filter((s) => s.missing).length} placeholders; images decoded: ${imgs.filter((i) => i.ok).length}/${imgs.length}`);

  // Print layout: section sizes and anything sticking out of its page.
  await page.emulateMediaType('print');
  await page.setViewport({ width: Math.round(210 * MM_PX), height: Math.round(297 * MM_PX), deviceScaleFactor: 1 });
  const layout = await page.evaluate((MM) => {
    const pages = [...document.querySelectorAll('section.page')];
    return pages.map((s, i) => {
      const r = s.getBoundingClientRect();
      const out = [];
      if (getComputedStyle(s).overflow !== 'hidden') {
        for (const el of s.querySelectorAll('*')) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'fixed') continue;
          if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue; // SVG children: the <svg> box counts
          const e = el.getBoundingClientRect();
          if (!e.width && !e.height) continue;
          const over = Math.max(e.right - r.right, r.left - e.left, e.bottom - r.bottom, r.top - e.top);
          if (over > 0.75) out.push({ tag: el.tagName.toLowerCase(), cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 40), text: (el.textContent || '').trim().slice(0, 50), overPx: Math.round(over * 10) / 10 });
          if (out.length > 5) break;
        }
      }
      return { i: i + 1, id: s.id, heightMm: Math.round((r.height / MM) * 100) / 100, widthMm: Math.round((r.width / MM) * 100) / 100, sticksOut: out, stage: /^stage-\d+$/.test(s.id) };
    });
  }, MM_PX);
  report.guide.sections = layout;
  const tall = layout.filter((p) => p.heightMm > 297.05);
  check('guide: pages <= 297 mm (print)', tall.length === 0, tall.length ? tall.map((p) => `${p.id} ${p.heightMm} mm`) : `${layout.length} pages, tallest ${Math.max(...layout.map((p) => p.heightMm))} mm`);
  const cut = layout.filter((p) => p.sticksOut.length);
  check('guide: nothing cut off (print)', cut.length === 0, cut.length ? cut.map((p) => ({ page: p.i, id: p.id, items: p.sticksOut })) : 'no element sticks out of its page');
  // Text that spills sideways out of its own box (a fixed-width table column too narrow for a word) is cut off too.
  const spills = await page.evaluate(() => {
    const res = [];
    [...document.querySelectorAll('section.page')].forEach((s, i) => {
      for (const el of s.querySelectorAll('th, td, li, p, .cap, h1, h2, h3')) {
        if (getComputedStyle(el).display === 'none') continue;
        if (el.scrollWidth > el.clientWidth + 1) res.push({ page: i + 1, id: s.id, tag: el.tagName.toLowerCase(), text: el.textContent.trim().slice(0, 50), overPx: el.scrollWidth - el.clientWidth });
      }
    });
    return res;
  });
  report.guide.spills = spills;
  check('guide: no text spills out of its box', spills.length === 0, spills.length ? spills.slice(0, 8) : 'every table cell, list item and caption holds its text');
  const stageIds = layout.filter((p) => p.stage).map((p) => p.id);
  const wantStages = JSON.parse(readFileSync(path.join(ROOT, 'data', 'steps.json'), 'utf8')).stages.map((s) => 'stage-' + s.n);
  check('guide: one page per stage', JSON.stringify(stageIds) === JSON.stringify(wantStages) && layout.filter((p) => p.stage).every((p) => p.heightMm <= 297.05), `${stageIds.length} stage pages (${wantStages.length} stages in steps.json), each one section of at most 297 mm`);

  if (SHOTS) {
    await page.setViewport({ width: Math.round(210 * MM_PX), height: Math.round(297 * MM_PX), deviceScaleFactor: 1.5 });
    const rects = await page.evaluate(() => [...document.querySelectorAll('section.page')].map((s) => { const r = s.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }; }));
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      await page.screenshot({ path: path.join(SHOT_DIR, `guide-${String(i + 1).padStart(2, '0')}.png`), clip: { x: r.x, y: r.y, width: r.w, height: Math.min(r.h, 297 * MM_PX) }, captureBeyondViewport: true });
    }
    report.guide.shots = rects.length;
    // Contact sheets for the review by eye: four pages per image, numbered (qa/shots/guide-sheet-N.png).
    const sheetPage = await browser.newPage();
    await sheetPage.setRequestInterception(true);
    sheetPage.on('request', (req) => { const u = req.url(); if (u.startsWith('data:') || u === 'about:blank') return req.continue(); report.requests.push(u); return req.abort(); });
    await sheetPage.setViewport({ width: 1400, height: 1000, deviceScaleFactor: 1 });
    for (let s = 0; s * 4 < rects.length; s++) {
      const cells = [];
      for (let k = s * 4; k < Math.min(rects.length, s * 4 + 4); k++) {
        const b64 = readFileSync(path.join(SHOT_DIR, `guide-${String(k + 1).padStart(2, '0')}.png`)).toString('base64');
        cells.push(`<figure><img src="data:image/png;base64,${b64}"><figcaption>p${k + 1} ${layout[k] ? layout[k].id : ''}</figcaption></figure>`);
      }
      await sheetPage.setContent('<!doctype html><html><head><style>body{margin:0;background:#666;font:600 16px Segoe UI,sans-serif}main{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px}figure{margin:0;background:#fff}img{display:block;width:100%;outline:1px solid #000}figcaption{background:#222;color:#fff;padding:2px 6px}</style></head><body><main>' + cells.join('') + '</main></body></html>', { waitUntil: 'load' });
      const h = await sheetPage.evaluate(() => document.querySelector('main').getBoundingClientRect().height);
      await sheetPage.screenshot({ path: path.join(SHOT_DIR, `guide-sheet-${s + 1}.png`), clip: { x: 0, y: 0, width: 1400, height: Math.ceil(h) }, captureBeyondViewport: true });
    }
    await sheetPage.close();
  }

  const pdfOpt = slots.pdf || {};
  await page.pdf({ path: GUIDE_PDF, format: pdfOpt.format || 'A4', preferCSSPageSize: pdfOpt.preferCSSPageSize !== false, printBackground: pdfOpt.printBackground !== false, margin: { top: 0, right: 0, bottom: 0, left: 0 }, scale: pdfOpt.scale || 1, timeout: 300000 });
  const gbuf = readFileSync(GUIDE_PDF);
  const gpdf = readPages(gbuf);
  report.guide.pdf = { file: 'Build-Guide.pdf', bytes: gbuf.length, pages: gpdf.pages.length };
  check('guide: PDF pages = sections', gpdf.pages.length === layout.length, `${gpdf.pages.length} PDF pages, ${layout.length} sections`);
  check('guide: PDF page count', gpdf.pages.length === pdfOpt.pages, `${gpdf.pages.length} pages (guide/slots.json expects ${pdfOpt.pages})`);
  const notA4 = gpdf.pages.filter((p) => !p.mediaBox || Math.abs(p.mediaBox[2] - p.mediaBox[0] - A4_PT[0]) > 0.6 || Math.abs(p.mediaBox[3] - p.mediaBox[1] - A4_PT[1]) > 0.6);
  const sizesSeen = [...new Set(gpdf.pages.map((p) => p.mediaBox && `${(p.mediaBox[2] - p.mediaBox[0]).toFixed(2)} x ${(p.mediaBox[3] - p.mediaBox[1]).toFixed(2)}`))];
  check('guide: PDF pages are A4', notA4.length === 0, notA4.length ? notA4.map((p) => p.mediaBox) : `every page ${sizesSeen.join(', ')} pt (A4 = ${A4_PT[0].toFixed(2)} x ${A4_PT[1].toFixed(2)} pt; Chrome rounds to whole pixels, within 0.6 pt)`);
  const tplBar = barFromSvg(readFileSync(TPL_SVGS[0], 'utf8'));
  const tplPages = pdfOpt.templatePages || [];
  const gBars = tplPages.map((n) => ({ page: n, ...(gpdf.pages[n - 1] ? barInPdf(gpdf, gpdf.pages[n - 1], tplBar) : { found: 0 }) }));
  report.guide.templateBars = gBars;
  check('guide: template pages at 1:1', tplPages.length > 0 && gBars.every((b) => b.found === tplBar.count && Math.abs(b.lengthMm - tplBar.lengthMm) <= 0.2), gBars.map((b) => `page ${b.page}: ${b.found} bar segments, ${b.lengthMm} mm`).join('; '));

  // ================= Chassis template =================
  const svgs = TPL_SVGS.map((f) => readFileSync(f, 'utf8').replace(/<\?xml[^>]*\?>\s*/, ''));
  const wrapper = '<!doctype html><html lang="en-GB"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">'
    + '<title>Pip chassis template (1:1)</title><style>@page{size:A4;margin:0}html,body{margin:0;padding:0;background:#fff}'
    + '.p{width:210mm;height:297mm;overflow:hidden;break-after:page;page-break-after:always}.p:last-child{break-after:auto;page-break-after:auto}'
    + '.p>svg{display:block;width:210mm;height:297mm}</style></head><body>'
    + svgs.map((s) => '<div class="p">' + s + '</div>').join('') + '</body></html>';
  const tpage = await browser.newPage();
  await tpage.setRequestInterception(true);
  tpage.on('request', (req) => { const u = req.url(); if (u.startsWith('data:') || u === 'about:blank') return req.continue(); report.requests.push(u); return req.abort(); });
  tpage.on('pageerror', (e) => report.pageErrors.push(String(e.message || e)));
  await tpage.setContent(wrapper, { waitUntil: 'load' });
  await tpage.emulateMediaType('print');
  await tpage.setViewport({ width: Math.round(210 * MM_PX), height: Math.round(297 * MM_PX), deviceScaleFactor: 1 });
  const layoutBars = await tpage.evaluate((MM) => [...document.querySelectorAll('.p')].map((p, i) => {
    // The bar = its rect segments only (the #scale-bar group also holds the "100 mm" label text).
    const rs = [...p.querySelectorAll('#scale-bar rect')].map((el) => el.getBoundingClientRect());
    const pr = p.getBoundingClientRect();
    const top = rs.length ? Math.min(...rs.map((r) => r.top)) : null, bottom = rs.length ? Math.max(...rs.map((r) => r.bottom)) : null;
    return { page: i + 1, pageMm: [Math.round(pr.width / MM * 100) / 100, Math.round(pr.height / MM * 100) / 100], segments: rs.length, barHeightMm: rs.length ? Math.round((bottom - top) / MM * 1000) / 1000 : null, barWidthMm: rs.length ? Math.round(rs[0].width / MM * 1000) / 1000 : null };
  }), MM_PX);
  report.template.layoutBars = layoutBars;
  // getBoundingClientRect of an SVG rect may include its 0.2 mm outline: allow 0.3 mm.
  check('template: bar in print layout', layoutBars.every((b) => b.barHeightMm != null && Math.abs(b.barHeightMm - tplBar.lengthMm) <= 0.3), layoutBars.map((b) => `page ${b.page}: page ${b.pageMm.join(' x ')} mm, ${b.segments} segments, bar ${b.barHeightMm} mm`).join('; '));
  if (SHOTS) {
    await tpage.setViewport({ width: Math.round(210 * MM_PX), height: Math.round(297 * MM_PX), deviceScaleFactor: 1.5 });
    const trects = await tpage.evaluate(() => [...document.querySelectorAll('.p')].map((s) => { const r = s.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }; }));
    for (let i = 0; i < trects.length; i++) await tpage.screenshot({ path: path.join(SHOT_DIR, `template-${i + 1}.png`), clip: { x: trects[i].x, y: trects[i].y, width: trects[i].w, height: trects[i].h }, captureBeyondViewport: true });
  }
  await tpage.pdf({ path: TPL_PDF, format: 'A4', preferCSSPageSize: true, printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 }, scale: 1 });
  await tpage.close();
  const tbuf = readFileSync(TPL_PDF);
  const tpdf = readPages(tbuf);
  report.template.pdf = { file: 'templates/chassis-template.pdf', bytes: tbuf.length, pages: tpdf.pages.length, mediaBoxes: tpdf.pages.map((p) => p.mediaBox) };
  check('template: PDF has 2 A4 pages', tpdf.pages.length === TPL_SVGS.length && tpdf.pages.every((p) => Math.abs(p.mediaBox[2] - p.mediaBox[0] - A4_PT[0]) <= 0.6 && Math.abs(p.mediaBox[3] - p.mediaBox[1] - A4_PT[1]) <= 0.6), `${tpdf.pages.length} pages: ${tpdf.pages.map((p) => p.mediaBox.map((v) => +v.toFixed(2)).join(' ')).join(' | ')} (A4 = ${A4_PT.map((v) => v.toFixed(2)).join(' x ')} pt)`);
  const tBars = tpdf.pages.map((p, i) => {
    const want = barFromSvg(svgs[i]);
    const got = want ? barInPdf(tpdf, p, want) : { found: 0 };
    return { page: i + 1, want, ...got, wantTopMm: want ? want.yTop : null };
  });
  report.template.pdfBars = tBars;
  check('template: 100 mm bar is 100 mm in the PDF', tBars.every((b) => b.want && b.found === b.want.count && Math.abs(b.lengthMm - b.want.lengthMm) <= 0.2 && Math.abs(b.topFromPageTopMm - b.want.yTop) <= 0.3 && Math.abs(b.xMm - b.want.x) <= 0.3),
    tBars.map((b) => `page ${b.page}: ${b.found} segments, ${b.lengthMm} mm long (stated ${b.want && b.want.lengthMm}), at x ${b.xMm} mm / top ${b.topFromPageTopMm} mm (SVG ${b.want && b.want.x} / ${b.want && b.want.yTop})`).join('; '));
  // ================= START-HERE.html (one A4 page, no script) =================
  if (existsSync(START_HTML)) {
    const spage = await browser.newPage();
    await spage.setRequestInterception(true);
    const sUrl = pathToFileURL(START_HTML).href;
    spage.on('request', (req) => { const u = req.url(); if (u.startsWith('data:') || u === sUrl) return req.continue(); report.requests.push(u); return req.abort(); });
    spage.on('pageerror', (e) => report.pageErrors.push(String(e.message || e)));
    await spage.goto(sUrl, { waitUntil: 'load' });
    await spage.emulateMediaType('print');
    await spage.setViewport({ width: Math.round(210 * MM_PX), height: Math.round(297 * MM_PX), deviceScaleFactor: 1.5 });
    const sfit = await spage.evaluate((MM) => {
      const s = document.querySelector('main.sheet'); const r = s.getBoundingClientRect();
      const padB = parseFloat(getComputedStyle(s).paddingBottom) || 0;
      const over = [];
      for (const el of s.querySelectorAll('*')) {
        if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
        const e = el.getBoundingClientRect(); if (!e.width && !e.height) continue;
        if (e.bottom > r.bottom - padB + 0.75 || e.right > r.right + 0.75 || e.left < r.left - 0.75) over.push({ tag: el.tagName.toLowerCase(), text: (el.textContent || '').trim().slice(0, 40) });
        if (el.matches('td, th, p, .d, .file p') && el.scrollWidth > el.clientWidth + 1) over.push({ tag: el.tagName.toLowerCase(), spill: (el.textContent || '').trim().slice(0, 40) });
      }
      const foot = s.querySelector('footer').getBoundingClientRect();
      return { heightMm: Math.round(r.height / MM * 100) / 100, widthMm: Math.round(r.width / MM * 100) / 100, footGapMm: Math.round((r.bottom - padB - foot.bottom) / MM * 100) / 100, over: over.slice(0, 6), scripts: document.scripts.length };
    }, MM_PX);
    report.startHere = sfit;
    check('start-here: one A4 page, fits', Math.abs(sfit.heightMm - 297) < 0.2 && Math.abs(sfit.widthMm - 210) < 0.2 && sfit.over.length === 0 && sfit.scripts === 0, `${sfit.widthMm} x ${sfit.heightMm} mm, nothing cut off: ${sfit.over.length === 0 ? 'yes' : JSON.stringify(sfit.over)}, scripts: ${sfit.scripts}`);
    if (SHOTS) await spage.screenshot({ path: path.join(SHOT_DIR, 'start-here.png'), fullPage: true });
    await spage.close();
  }
} catch (e) {
  check('print run', false, String(e && e.stack || e).slice(0, 600));
} finally {
  clearTimeout(killer);
  if (browser) await browser.close().catch(() => browser.process()?.kill('SIGKILL'));
}
check('no network requests', report.requests.length === 0, report.requests.length ? report.requests.slice(0, 5) : 'none');
check('no page errors', report.pageErrors.length === 0 && report.consoleErrors.length === 0, report.pageErrors.length || report.consoleErrors.length ? [...report.pageErrors, ...report.consoleErrors].slice(0, 5) : 'none');
if (existsSync(GUIDE_PDF)) report.guide.pdfBytes = statSync(GUIDE_PDF).size;
// Hashes of what was printed and what came out, so scripts/check-consistency.mjs can tell a stale PDF.
const sha = (f) => (existsSync(f) ? createHash('sha256').update(readFileSync(f)).digest('hex') : null);
report.hashes = {
  'Build-Guide.html': sha(GUIDE_HTML), 'Build-Guide.pdf': sha(GUIDE_PDF),
  'templates/chassis-template.svg': sha(TPL_SVGS[0]), 'templates/chassis-template-2.svg': sha(TPL_SVGS[1]),
  'templates/chassis-template.pdf': sha(TPL_PDF), 'START-HERE.html': sha(START_HTML)
};
const failed = results.filter((r) => !r.ok).length;
report.ok = failed === 0;
writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
console.log(`print-pdfs: ${results.length - failed}/${results.length} checks passed -> exit ${failed ? 1 : 0}`);
process.exit(failed ? 1 : 0);
