// Build: bundle src/main.js (JS + CSS + data/*.json) with esbuild and inline it into ONE self-contained HTML file.
//   app/dist/Rover-3D.html  ->  copied to <project>/Rover-3D.html (the file you double-click to open the model).
//   app/dist/build-report.json: size, hash, bundle bytes by area, the data files bundled (rev + sha256), checks.
// Build details: split/join insertion, the </script and <!-- escapes, the CSP and offline checks.
// Offline guarantees checked here (the build fails if any is broken): exactly one inline <script>, no src/href to any
// file or URL, no <link>, no source maps, the strict Content-Security-Policy and no-referrer metas are present, the CSS
// has no internet url() or @import, and ONLY expected inputs are bundled: src/**, three, data/*.json (never
// firmware/, where secrets.h lives, or anything else).
// Data: read once here, checked (core/data.js checkRaw), hashed, and served to esbuild from memory, so the bytes in
// the report are the bytes in the file. parts.json / tools.json are optional until scripts/basket.mjs writes them.
// Run from app/: npm run build   (or node build.mjs)

import * as esbuild from 'esbuild';
import { readFile, writeFile, mkdir, copyFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checkRaw, optionalUsable, REQUIRED_FILES, OPTIONAL_FILES } from './src/core/data.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url)); // app/
const PROJECT = path.resolve(ROOT, '..');                   // the project folder
const DATA = path.join(PROJECT, 'data');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'Rover-3D.html');
const FINAL = path.join(PROJECT, 'Rover-3D.html');
const FILES = { design: 'design.json', wiring: 'wiring.json', steps: 'steps.json', bomSpec: 'bom-spec.json', parts: 'parts.json', tools: 'tools.json' };
const sha = (s, n = 16) => createHash('sha256').update(s).digest('hex').slice(0, n);
const fail = (msg) => { console.error('BUILD FAILED: ' + msg); process.exit(1); };

// ---- data: read, parse, check ----
const raw = {}, texts = new Map(), dataReport = {}, buildWarnings = [];
for (const [key, name] of Object.entries(FILES)) {
  const file = path.join(DATA, name);
  const required = REQUIRED_FILES.includes(key);
  if (!existsSync(file)) {
    if (required) fail('data/' + name + ' is missing');
    raw[key] = null;
    dataReport[key] = { file: 'data/' + name, present: false };
    continue;
  }
  const text = await readFile(file, 'utf8');
  let json;
  try { json = JSON.parse(text); } catch (e) {
    if (required) fail('data/' + name + ' is not valid JSON: ' + e.message);
    buildWarnings.push('data/' + name + ' is not valid JSON yet (' + e.message + '): bundled as null');
    raw[key] = null;
    dataReport[key] = { file: 'data/' + name, present: true, valid: false };
    continue;
  }
  raw[key] = json;
  texts.set(path.resolve(file).toLowerCase(), text);
  dataReport[key] = { file: 'data/' + name, present: true, valid: true, schema: json.schema ?? null, rev: (json.meta && json.meta.rev) ?? null, bytes: Buffer.byteLength(text), sha256_16: sha(text) };
}
const checked = checkRaw(raw);
if (checked.problems.length) fail('data checks:\n - ' + checked.problems.join('\n - '));
buildWarnings.push(...checked.warnings);
// An optional file that is present but unusable (wrong schema, no lines) is bundled as null, like a missing one.
const usableOptional = (key) => optionalUsable(raw[key], key);
for (const key of OPTIONAL_FILES) if (dataReport[key].present) dataReport[key].bundled = usableOptional(key);

// ---- esbuild plugin: serve the checked data from memory; optional files may be null ----
const dataPlugin = {
  name: 'pip-data',
  setup(b) {
    b.onResolve({ filter: /^pip-optional-data:/ }, (args) => {
      const name = args.path.slice('pip-optional-data:'.length);
      const key = Object.keys(FILES).find((k) => FILES[k] === name);
      if (!key || !OPTIONAL_FILES.includes(key)) return { errors: [{ text: 'unknown optional data file: ' + name }] };
      if (usableOptional(key)) return { path: path.join(DATA, name) };
      return { path: name, namespace: 'pip-missing-data' };
    });
    b.onLoad({ filter: /.*/, namespace: 'pip-missing-data' }, () => ({ contents: 'export default null;', loader: 'js' }));
    b.onLoad({ filter: /\.json$/ }, (args) => {
      const t = texts.get(path.resolve(args.path).toLowerCase());
      if (t === undefined) return { errors: [{ text: 'unexpected JSON input (only data/*.json may be bundled): ' + args.path }] };
      return { contents: t, loader: 'json' };
    });
  }
};

const result = await esbuild.build({
  absWorkingDir: ROOT,
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome115', 'edge115', 'firefox115', 'safari16'],
  minify: true,
  sourcemap: false,
  legalComments: 'eof', // keeps the three.js MIT licence notice inside the file
  charset: 'utf8',
  write: false,
  outdir: 'dist/.bundle',
  metafile: true,
  logLevel: 'warning',
  plugins: [dataPlugin],
  loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' }
});

const js = result.outputFiles.find((f) => f.path.endsWith('.js'));
const css = result.outputFiles.find((f) => f.path.endsWith('.css'));
if (!js) fail('esbuild produced no JS');

// Make the code safe to sit inside <script> / <style> elements.
const jsText = js.text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const cssText = (css ? css.text : '').replace(/<\/style/gi, '<\\/style');

const template = await readFile(path.join(ROOT, 'src/index.html'), 'utf8');
// split/join, not String.replace: the bundle contains "$&"-like sequences that replace() would expand.
const fill = (s, marker, value) => {
  const parts = s.split(marker);
  if (parts.length !== 2) fail('marker ' + marker + ' must appear exactly once in src/index.html');
  return parts[0] + value + parts[1];
};
let html = fill(template, '/*__APP_CSS__*/', cssText);
html = fill(html, '/*__APP_JS__*/', jsText);

// ---- inputs: only what we expect ----
const jsOut = Object.keys(result.metafile.outputs).find((k) => k.endsWith('.js'));
const inputs = Object.entries(result.metafile.outputs[jsOut].inputs).map(([file, v]) => ({ file: file.replace(/\\/g, '/'), bytes: v.bytesInOutput }));
const cssInputs = Object.keys((result.metafile.outputs[Object.keys(result.metafile.outputs).find((k) => k.endsWith('.css'))] || { inputs: {} }).inputs).map((f) => f.replace(/\\/g, '/'));
const dataInputs = new Set(Object.values(FILES).map((n) => '../data/' + n));
const allowed = (f) => f.startsWith('src/') || f.startsWith('node_modules/three/') || dataInputs.has(f) || /^pip-missing-data:(parts|tools)\.json$/.test(f);

// ---- offline / single-file guarantees ----
const problems = [];
const unexpected = [...inputs.map((i) => i.file), ...cssInputs].filter((f) => !allowed(f));
if (unexpected.length) problems.push('unexpected inputs bundled: ' + unexpected.join(', '));
const scripts = html.match(/<script\b[^>]*>/gi) || [];
if (scripts.length !== 1 || /\bsrc\s*=/.test(scripts[0])) problems.push('expected exactly one inline <script> without src, found: ' + scripts.join(' '));
if (/<link\b/i.test(html)) problems.push('found a <link> element');
if (/<base\b/i.test(html)) problems.push('found a <base> element');
if (/http-equiv\s*=\s*["']?refresh/i.test(html)) problems.push('found a meta refresh');
if (/<(img|iframe|audio|video|source|embed|object)\b[^>]*\b(src|data)\s*=\s*["']?(https?:|\/\/|file:)/i.test(html)) problems.push('found an element loading an external file');
if (/sourceMappingURL=/.test(html)) problems.push('found a source map reference');
if (!/http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none';/.test(html)) problems.push('the strict Content-Security-Policy meta is missing');
if (!/<meta name="referrer" content="no-referrer">/.test(html)) problems.push('the no-referrer meta is missing');
if (/url\(\s*["']?(https?:|\/\/)/i.test(cssText)) problems.push('CSS refers to a URL on the internet');
if (/@import/i.test(cssText)) problems.push('CSS uses @import');
if (problems.length) fail('offline checks:\n - ' + problems.join('\n - '));

await mkdir(DIST, { recursive: true });
await writeFile(OUT, html, 'utf8');
await copyFile(OUT, FINAL);

const bytes = (await stat(OUT)).size;
const byArea = {};
for (const { file, bytes: b } of inputs) {
  const area = file.startsWith('node_modules/three') ? 'three'
    : file.startsWith('src/') ? (file.split('/').length > 2 ? 'src/' + file.split('/')[1] : file)
    : dataInputs.has(file) || file.startsWith('pip-missing-data:') ? 'data' : 'other';
  byArea[area] = (byArea[area] || 0) + b;
}
const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
const report = {
  file: 'Rover-3D.html', dist: 'app/dist/Rover-3D.html', version: pkg.version, bytes, sha256_16: sha(html),
  jsBytes: jsText.length, cssBytes: cssText.length, byArea,
  data: dataReport, dataRev: raw.design.meta.rev, warnings: buildWarnings,
  inputs: inputs.length + cssInputs.length,
  checks: ['data schemas and revisions', 'only expected inputs', 'one inline script', 'no link/base/refresh', 'no external element sources', 'no source map', 'strict CSP', 'no-referrer', 'CSS offline'],
  builtAt: new Date().toISOString()
};
await writeFile(path.join(DIST, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Built app/dist/Rover-3D.html (' + (bytes / 1024).toFixed(0) + ' KB, sha256 ' + report.sha256_16 + ', data rev ' + report.dataRev + ') and copied it to Rover-3D.html');
console.log('By area (bytes in bundle): ' + JSON.stringify(byArea));
for (const w of buildWarnings) console.log('Note: ' + w);
