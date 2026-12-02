// Shared helpers for the Pip (DR-1) firmware generators and checks.
// node ESM, no dependencies. Used by gen-pins.mjs, gen-safety.mjs, test-safety.mjs, check-firmware.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FW = path.join(ROOT, 'firmware');
export const COMMON = path.join(FW, 'common');

export function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

export function loadData() {
  return {
    design: readJson('data/design.json'),
    wiring: readJson('data/wiring.json'),
    safety: fs.existsSync(path.join(ROOT, 'data/safety.json')) ? readJson('data/safety.json') : null,
  };
}

// Resolve "design.safety.x", "design.a.b[0]", "design.a[field=value].b" (CONTRACTS-DATA.md 0.1 grammar).
export function resolve(roots, ref) {
  const parts = ref.split('.');
  const rootName = parts.shift();
  let cur = roots[rootName];
  if (cur === undefined) throw new Error(`unknown root "${rootName}" in ${ref}`);
  // re-join segments that contain dots inside brackets (not used today, kept simple)
  for (const seg of parts) {
    const m = seg.match(/^([^[\]]+)((?:\[[^\]]+\])*)$/);
    if (!m) throw new Error(`bad segment "${seg}" in ${ref}`);
    cur = cur?.[m[1]];
    const sels = [...m[2].matchAll(/\[([^\]]+)\]/g)].map((x) => x[1]);
    for (const s of sels) {
      if (/^\d+$/.test(s)) cur = cur?.[Number(s)];
      else {
        const [f, v] = s.split('=');
        cur = Array.isArray(cur) ? cur.find((it) => String(it?.[f]) === v) : undefined;
      }
    }
    if (cur === undefined) throw new Error(`ref ${ref} does not resolve (at "${seg}")`);
  }
  return cur;
}

// Which shared files each sketch folder gets. Arduino IDE 2 only compiles files inside the
// sketch folder, so shared headers are copied in (byte-identical; check-firmware verifies).
// board: 's3' = the brain (the ESP32-S3-DevKitC-1, design.firmware.board.fqbn);
//        'cam' = the camera add-on (AI-Thinker ESP32-CAM, design.firmware.camera.fqbn).
export const SKETCHES = [
  { id: 'pip-body', dir: 'firmware/pip-body', role: 'body', wifi: 'ap', board: 's3', stage: 4,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_secrets_gate.h', 'secrets.example.h', 'pip_log.h', 'pip_i2c.h', 'pip_buzzer.h'] },
  { id: 'pip-bench', dir: 'firmware/pip-bench', role: 'bench', wifi: 'ap', board: 's3', stage: 0,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_secrets_gate.h', 'secrets.example.h', 'pip_log.h', 'pip_i2c.h', 'pip_buzzer.h'] },
  { id: 'pip-cam-planc', dir: 'firmware/pip-cam-planc', role: 'cam', wifi: 'sta', board: 'cam', stage: 8,
    needs: ['pip_config.h', 'pip_cam_pins.h', 'pip_secrets_gate.h', 'secrets.example.h', 'pip_log.h', 'pip_cam.h'] },
  { id: 'motors', dir: 'firmware/bringup/motors', role: 'bringup', wifi: null, board: 's3', stage: 3,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_log.h'] },
  { id: 'railmon', dir: 'firmware/bringup/railmon', role: 'bringup', wifi: null, board: 's3', stage: 4,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_log.h'] },
  { id: 'ap-page', dir: 'firmware/bringup/ap-page', role: 'bringup', wifi: 'ap', board: 's3', stage: 4,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_secrets_gate.h', 'secrets.example.h', 'pip_log.h'] },
  { id: 'edges', dir: 'firmware/bringup/edges', role: 'bringup', wifi: null, board: 's3', stage: 5,
    needs: ['pins.h', 'pip_config.h', 'pip_log.h'] },
  { id: 'oled', dir: 'firmware/bringup/oled', role: 'bringup', wifi: null, board: 's3', stage: 6,
    needs: ['pins.h', 'pip_config.h', 'pip_log.h', 'pip_i2c.h'] },
  { id: 'tof', dir: 'firmware/bringup/tof', role: 'bringup', wifi: null, board: 's3', stage: 6,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_log.h', 'pip_i2c.h'] },
  { id: 'buzzer', dir: 'firmware/bringup/buzzer', role: 'bringup', wifi: null, board: 's3', stage: 6,
    needs: ['pins.h', 'pip_config.h', 'pip_safety_table.h', 'pip_log.h', 'pip_buzzer.h'] },
];

export const GENERATED = ['pins.h', 'pip_cam_pins.h', 'pip_config.h', 'pip_safety_table.h'];
// Every shared file name any sketch can get (used to clear copies a sketch no longer needs).
export const SHARED_NAMES = [...new Set(SKETCHES.flatMap((s) => s.needs))];

export function sourceOf(name) {
  // secrets.example.h lives at firmware/ (the primary copy readers edit); everything else in firmware/common/
  return name === 'secrets.example.h' ? path.join(FW, 'secrets.example.h') : path.join(COMMON, name);
}

export function sketchName(s) { return path.basename(s.dir); }

// Shared-file copies left in a sketch folder that the sketch no longer needs (e.g. after a design
// revision). Only names that are shared files somewhere are considered; nothing else is touched.
export function strayCopies() {
  const out = [];
  const known = new Set([...SHARED_NAMES, 'pip_cam.h', 'pip_cam_pins.h', 'pins.h']);
  for (const s of SKETCHES) {
    const dir = path.join(ROOT, s.dir);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (known.has(f) && !s.needs.includes(f)) out.push(path.join(dir, f));
  }
  return out;
}

// Copy every shared file a sketch needs into its folder (and remove stray shared copies).
// Returns a list of [from, to] written.
export function syncCommon({ only = null, quiet = false } = {}) {
  const done = [];
  const warned = new Set();
  if (!only) for (const f of strayCopies()) { fs.rmSync(f); if (!quiet) console.log(`  removed stray copy ${path.relative(ROOT, f)}`); }
  for (const s of SKETCHES) {
    const dir = path.join(ROOT, s.dir);
    fs.mkdirSync(dir, { recursive: true });
    for (const n of s.needs) {
      if (only && !only.includes(n)) continue;
      const src = sourceOf(n);
      if (!fs.existsSync(src)) { if (!quiet && !warned.has(n)) { console.warn(`  (skip ${n}: ${path.relative(ROOT, src)} not there yet)`); warned.add(n); } continue; }
      const dst = path.join(dir, n);
      const buf = fs.readFileSync(src);
      if (!fs.existsSync(dst) || !buf.equals(fs.readFileSync(dst))) { fs.writeFileSync(dst, buf); done.push([src, dst]); }
    }
  }
  return done;
}

export function writeIfChanged(abs, text) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  if (fs.existsSync(abs) && fs.readFileSync(abs, 'utf8') === text) return false;
  fs.writeFileSync(abs, text);
  return true;
}

export function cNum(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`not a finite number: ${v}`);
  return Number.isInteger(v) ? String(v) : `${v}f`;
}

export function cStr(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export function ipOctets(ip) {
  const m = String(ip).match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`bad IPv4 ${ip}`);
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) throw new Error(`bad IPv4 ${ip}`);
  return o;
}

// Parse a design beep code ("2 short", "1 long 3 short", "fast triple") into S/L/F tokens.
export function parseBeepCode(code) {
  const t = String(code).trim().toLowerCase();
  if (t === 'fast triple') return ['F', 'F', 'F'];
  const out = [];
  const re = /(\d+)\s+(short|long)/g; let m; let used = '';
  while ((m = re.exec(t))) { for (let i = 0; i < Number(m[1]); i++) out.push(m[2] === 'short' ? 'S' : 'L'); used += m[0]; }
  if (!out.length || t.replace(/(\d+)\s+(short|long)/g, '').trim() !== '') throw new Error(`cannot parse beep code "${code}"`);
  return out;
}
