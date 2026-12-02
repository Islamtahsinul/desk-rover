// Test helper: read data/*.json from the project folder the same way build.mjs does (optional files may be missing).
// Not a test file itself (no .test.js suffix).
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PROJECT = path.resolve(APP, '..');
export const DATA_DIR = path.join(PROJECT, 'data');
const FILES = { design: 'design.json', wiring: 'wiring.json', steps: 'steps.json', bomSpec: 'bom-spec.json', parts: 'parts.json', tools: 'tools.json' };

/** Raw data object as core/data-bundle.js would give it (null for an optional file that is missing or unparsable). */
export function loadRaw() {
  const raw = {};
  for (const [k, name] of Object.entries(FILES)) {
    const f = path.join(DATA_DIR, name);
    if (!existsSync(f)) { raw[k] = null; continue; }
    try { raw[k] = JSON.parse(readFileSync(f, 'utf8')); } catch { raw[k] = null; }
  }
  return raw;
}

export const readApp = (p) => readFileSync(path.join(APP, p), 'utf8');
export const clone = (v) => JSON.parse(JSON.stringify(v));
