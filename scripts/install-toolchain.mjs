#!/usr/bin/env node
// install-toolchain.mjs - Pip (DR-1) desk rover. Installs the pinned compile-check toolchain into tools/
// (optional; only the pack's own checks need it): arduino-cli (SHA-256 checked), esp32:esp32 core and the four libraries, all from
// firmware/toolchain.json. Everything lives in tools/arduino-cli/ (nothing in AppData).
// Gate: stops (exit 2) when the project drive has less than toolchain.minFreeGB free.
// Usage: node scripts/install-toolchain.mjs        (then: node scripts/check-firmware.mjs)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, readJson } from './fw-lib.mjs';

const T = readJson('firmware/toolchain.json');
const CLI_DIR = path.join(ROOT, T.arduinoCli.installDir);
const DL_DIR = path.join(ROOT, T.arduinoCli.downloadDir);
const CFG = path.join(ROOT, T.arduinoCli.configFile);
const EXE = path.join(CLI_DIR, process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli');

function die(code, msg) { console.error(`install-toolchain: ${msg}`); process.exit(code); }

// 1. disk gate
const st = fs.statfsSync(ROOT);
const freeGB = (st.bavail * st.bsize) / 1e9;
console.log(`free space on the project drive: ${freeGB.toFixed(2)} GB (need >= ${T.minFreeGB} GB)`);
if (freeGB < T.minFreeGB) die(2, `STOP: only ${freeGB.toFixed(2)} GB free; free some space and run again.`);

// 2. download into a new folder
async function download(url, file) {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) die(3, `download failed ${r.status} ${url}`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}
const zip = path.join(DL_DIR, T.arduinoCli.asset);
const sums = path.join(DL_DIR, path.basename(T.arduinoCli.checksumsUrl));
if (!fs.existsSync(EXE)) {
  if (fs.existsSync(DL_DIR) && fs.readdirSync(DL_DIR).some((f) => f !== T.arduinoCli.asset && f !== path.basename(sums))) die(3, `${DL_DIR} is not empty: use a new empty folder`);
  fs.mkdirSync(DL_DIR, { recursive: true });
  if (!fs.existsSync(zip)) await download(T.arduinoCli.url, zip);
  if (!fs.existsSync(sums)) await download(T.arduinoCli.checksumsUrl, sums);
  // 3. verify SHA-256 against the release checksums file and the pinned digest
  const h = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  const line = fs.readFileSync(sums, 'utf8').split(/\r?\n/).find((l) => l.trim().endsWith(T.arduinoCli.asset));
  const listed = line ? line.trim().split(/\s+/)[0].toLowerCase() : null;
  console.log(`sha256 ${h}\nchecksums file ${listed}\npinned ${T.arduinoCli.sha256}`);
  if (h !== listed || h !== T.arduinoCli.sha256) {
    fs.rmSync(zip, { force: true });
    die(4, 'SHA-256 mismatch: download deleted, nothing extracted');
  }
  // 4. extract (Windows bsdtar reads zip files)
  fs.mkdirSync(CLI_DIR, { recursive: true });
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const x = spawnSync(tar, ['-xf', zip, '-C', CLI_DIR], { encoding: 'utf8' });
  if (x.status !== 0 || !fs.existsSync(EXE)) die(5, `extract failed: ${x.stderr || x.stdout}`);
}
if (!fs.existsSync(CFG)) die(6, `${T.arduinoCli.configFile} missing`);

// 5. core + libraries, always with --config-file and the working directory inside tools/arduino-cli
function cli(args) {
  console.log(`> arduino-cli ${args.join(' ')}`);
  const r = spawnSync(EXE, ['--config-file', CFG, ...args], { cwd: CLI_DIR, stdio: 'inherit' });
  if (r.status !== 0) die(7, `arduino-cli ${args[0]} failed`);
}
cli(['version']);
cli(['core', 'update-index']);
cli(['core', 'install', `${T.core.package}@${T.core.version}`]);
cli(['lib', 'update-index']);
T.libraries.forEach((l, i) => cli(['lib', 'install', `${l.name}@${l.version}`, ...(i ? ['--no-deps'] : [])]));
cli(['core', 'list']);
cli(['lib', 'list']);
console.log('install-toolchain: done. Next: node scripts/check-firmware.mjs');
