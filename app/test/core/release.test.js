// Release and offline guards. Reads files as text; no DOM, no three.js.
// - one version everywhere: package.json, lockfile, APP_VERSION, changelog;
// - the dev dependencies are exactly the pinned three (and nothing else);
// - src/index.html carries the strict CSP + no-referrer metas and each build marker once;
// - build.mjs writes ../Rover-3D.html and dist/build-report.json and keeps its offline checks;
// - nothing in src/ can reach the network or load code at run time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { APP, readApp } from '../helpers/data.js';

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; connect-src 'none'; worker-src 'none'; child-src 'none'; frame-src 'none'; object-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'";

/** Code without comments (block, line and HTML comments), so the scans below only look at what runs. */
function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

test('one version everywhere: package.json, lockfile, APP_VERSION, changelog', () => {
  const pkg = JSON.parse(readApp('package.json'));
  const lock = JSON.parse(readApp('package-lock.json'));
  const m = /export const APP_VERSION = '([^']+)';/.exec(readApp('src/core/index.js'));
  assert.ok(m, 'APP_VERSION is declared in src/core/index.js');
  assert.equal(m[1], pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  const firstEntry = /^## (\S+)/m.exec(readApp('CHANGELOG.md'));
  assert.equal(firstEntry && firstEntry[1], pkg.version, 'the newest CHANGELOG entry is this version');
});

test('package: name, scripts and the pinned three dev dependencies', () => {
  const pkg = JSON.parse(readApp('package.json'));
  assert.equal(pkg.name, 'desk-rover-model');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.private, true);
  assert.deepEqual(pkg.devDependencies, { esbuild: '0.28.2', 'puppeteer-core': '25.19.0', three: '0.187.0' });
  assert.equal(pkg.dependencies, undefined);
  for (const s of ['build', 'test', 'smoke']) assert.ok(pkg.scripts && pkg.scripts[s], 'script ' + s);
  const lock = JSON.parse(readApp('package-lock.json'));
  assert.equal(lock.packages['node_modules/three'].version, '0.187.0');
  assert.equal(lock.packages['node_modules/esbuild'].version, '0.28.2');
  assert.equal(lock.packages['node_modules/puppeteer-core'].version, '25.19.0');
});

test('index.html: strict CSP, no-referrer, build markers exactly once, every slot', () => {
  const html = readApp('src/index.html');
  assert.ok(html.includes('<meta http-equiv="Content-Security-Policy" content="' + CSP + '">'), 'exact CSP meta');
  assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
  for (const marker of ['/*__APP_CSS__*/', '/*__APP_JS__*/']) assert.equal(html.split(marker).length, 2, marker);
  for (const slot of ['toolbar', 'left', 'viewport', 'right', 'bottom', 'overlay']) assert.ok(html.includes('data-slot="' + slot + '"'), slot);
  assert.doesNotMatch(html, /<link\b|<script\b[^>]*\bsrc=|https?:\/\//i);
});

test('build.mjs: output paths, escapes, split/join insertion and offline checks are kept', () => {
  const b = readApp('build.mjs');
  assert.match(b, /path\.join\(PROJECT, 'Rover-3D\.html'\)/);
  assert.match(b, /path\.join\(DIST, 'build-report\.json'\)/);
  assert.match(b, /replace\(\/<\\\/script\/gi, '<\\\\\/script'\)/, '</script escape');
  assert.match(b, /replace\(\/<!--\/g, '<\\\\!--'\)/, '<!-- escape');
  assert.match(b, /replace\(\/<\\\/style\/gi, '<\\\\\/style'\)/, '</style escape');
  assert.match(b, /s\.split\(marker\)/, 'split/join insertion');
  for (const check of ['exactly one inline <script>', 'found a <link> element', 'source map', 'Content-Security-Policy meta is missing', 'no-referrer meta is missing', 'unexpected inputs bundled', '@import']) {
    assert.ok(b.includes(check), 'offline check kept: ' + check);
  }
  assert.match(b, /sourcemap: false/);
});

test('src/ makes no network calls and loads no code at run time', () => {
  const files = walk(path.join(APP, 'src')).filter((f) => /\.(js|html|css)$/.test(f));
  const bad = [];
  const rules = [
    [/\bfetch\s*\(/, 'fetch('], [/XMLHttpRequest/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'], [/\bEventSource\b/, 'EventSource'],
    [/sendBeacon/, 'sendBeacon'], [/\bimport\s*\(/, 'dynamic import('], [/\beval\s*\(/, 'eval('], [/new\s+Function\s*\(/, 'new Function('],
    [/\.innerHTML\s*=/, 'innerHTML ='], [/insertAdjacentHTML/, 'insertAdjacentHTML'], [/document\.write/, 'document.write'],
    [/\bnew\s+Worker\b/, 'Worker'], [/localStorage|sessionStorage|indexedDB/, 'storage API']
  ];
  for (const f of files) {
    const text = stripComments(readFileSync(f, 'utf8'));
    for (const [re, label] of rules) if (re.test(text)) bad.push(path.relative(APP, f) + ': ' + label);
    // Any http(s) URL other than the SVG namespace is suspicious in app code.
    for (const m of text.matchAll(/https?:\/\/[^\s'")]+/g)) if (m[0] !== 'http://www.w3.org/2000/svg') bad.push(path.relative(APP, f) + ': URL ' + m[0]);
  }
  assert.deepEqual(bad, []);
});

test('data is only imported in core/data-bundle.js, and never from firmware/ or research/', () => {
  const files = walk(path.join(APP, 'src')).filter((f) => f.endsWith('.js'));
  const offenders = [];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    const rel = path.relative(APP, f).replace(/\\/g, '/');
    if (/from\s+['"][^'"]*\/data\/[^'"]+\.json['"]/.test(text) && rel !== 'src/core/data-bundle.js') offenders.push(rel + ': imports data/*.json');
    if (/firmware\/|research\//.test(text.replace(/^\s*\/\/.*$/gm, ''))) offenders.push(rel + ': refers to firmware/ or research/');
  }
  assert.deepEqual(offenders, []);
});
