// Visual review helper (not a test): opens the BUILT Rover-3D.html in ONE headless browser at a given size and
// saves screenshots of the main states to qa/shots/ui-look-*.png to check the look by eye.
// Run from app/:  node test/browser/look.mjs [width] [height]      (CHROME_PATH=edge for Edge)
// Memory rule: refuses to launch with less than 2 GB free; one browser; always closed in finally.

import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJECT = path.resolve(APP, '..');
const FILE = path.join(PROJECT, 'Rover-3D.html');
const SHOTS = path.join(PROJECT, 'qa', 'shots');
const BROWSERS = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' };
const BROWSER = !process.env.CHROME_PATH ? BROWSERS.chrome : BROWSERS[process.env.CHROME_PATH.toLowerCase()] || process.env.CHROME_PATH;
const W = Number(process.argv[2]) || 1366, H = Number(process.argv[3]) || 768;
const only = process.argv[4] || '';

const free = parseFloat(String(execFileSync('powershell', ['-NoProfile', '-Command', '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory/1MB,1)'], { encoding: 'utf8' })).trim().replace(',', '.'));
if (!(free >= 2)) { console.error('SKIPPED: only ' + free + ' GB free'); process.exit(4); }
await mkdir(SHOTS, { recursive: true });

let browser;
const killer = setTimeout(() => { console.error('look timed out'); if (browser) browser.process()?.kill('SIGKILL'); process.exit(3); }, 120000);
try {
  browser = await puppeteer.launch({
    executablePath: BROWSER, headless: true, defaultViewport: { width: W, height: H },
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--window-size=' + W + ',' + H]
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e.message || e)));
  await page.goto(pathToFileURL(FILE).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__deskRover && window.__deskRover.ready === true, { timeout: 30000 });
  const shot = async (name, fn) => {
    if (only && !name.includes(only)) return;
    await page.evaluate(fn);
    await page.evaluate(() => window.__deskRover.settle());
    await page.screenshot({ path: path.join(SHOTS, 'ui-look-' + W + '-' + name + '.png') });
    console.log('shot ' + name);
  };
  await shot('home', () => {});
  await shot('selected', () => { const rs = window.__deskRover; rs.select('motor-l'); });
  await shot('wire', () => { const rs = window.__deskRover; rs.select('w-pig-5v'); });
  await shot('exploded', () => { const rs = window.__deskRover; rs.select('oled'); rs.setExplode(1); });
  await shot('half', () => { const rs = window.__deskRover; rs.setExplode(0.35); });
  await shot('xray', () => { const rs = window.__deskRover; rs.setExplode(0); document.querySelector('[data-role="xray"]').click(); rs.select('bank'); });
  await shot('isolate', () => { document.querySelector('[data-role="xray"]').click(); window.__deskRover.select('driver'); document.querySelector('[data-role="isolate"]').click(); });
  await shot('stage3', () => { document.querySelector('[data-role="isolate"]').click(); const rs = window.__deskRover; rs.select(null); rs.setStep(3); document.querySelector('[data-role="stage-more"]').click(); });
  await shot('stage0', () => { document.querySelector('[data-role="stage-more"]').click(); window.__deskRover.setStep(0); });
  await shot('uk', () => { const rs = window.__deskRover; rs.setStep(9); document.querySelector('[data-basket="uk"]').click(); rs.select('cliff-fl'); });
  await shot('under', () => { const rs = window.__deskRover; rs.setBasket('cheapest'); rs.setView('under'); });
  await shot('help', () => { const rs = window.__deskRover; rs.setView('home'); document.querySelector('[data-role="help"]').click(); });
  console.log('errors: ' + JSON.stringify(errs));
} finally {
  clearTimeout(killer);
  if (browser) await browser.close().catch(() => browser.process()?.kill('SIGKILL'));
}
