#!/usr/bin/env node
// check-firmware.mjs - Pip (DR-1) desk rover. Proves the Pip firmware against the design data (Design Rev C:
// the DevKitC-1 is the brain; the AI-Thinker ESP32-CAM is the video-only camera add-on).
//   (a) static checks (pins vs wiring, camera add-on pins vs design, network policy, WPA2 from the first beacon, secrets gate,
//       brownout, board guards, timeouts, no credentials, generated files current, copies identical,
//       no hand-typed pins, page scripts parse)
//   (b) compile every sketch with arduino-cli for its own board (brain FQBN or camera FQBN) in a temp
//       folder OUTSIDE firmware/ with a throwaway secrets.h; record flash/RAM use and any compiler
//       warning in our own files; check the linked ELF for two I2C driver generations (FW-1); delete
//       the temp folder.  --static skips (b).
//   (c) run scripts/test-safety.mjs
// Writes firmware/BUILD-REPORT.md. Exit 0 = everything that ran passed (and (b) ran unless --static).
// Usage: node scripts/check-firmware.mjs [--static] [--pool=N (sketches compiled at once, default 3)]
//        [--only=id,id (partial compile for debugging: always exits 1)]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, FW, COMMON, SKETCHES, GENERATED, loadData, sourceOf, sketchName, strayCopies } from './fw-lib.mjs';
import { outputs as pinOutputs, CAM_ROLES } from './gen-pins.mjs';
import { buildHeader } from './gen-safety.mjs';

const STATIC_ONLY = process.argv.includes('--static');
const data = loadData();
const { design, wiring } = data;
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const results = [];
const check = (group, id, ok, detail = '') => results.push({ group, id, ok: !!ok, detail });

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"\\])\/\/.*$/gm, '$1');
const sketchFiles = (s) => walk(path.join(ROOT, s.dir)).filter((f) => /\.(ino|h|cpp|c)$/.test(f));
const ownFiles = (s) => sketchFiles(s).filter((f) => !s.needs.includes(path.basename(f)));  // not the shared copies
const fwFiles = walk(FW).filter((f) => /\.(ino|h|cpp|c|md|txt|gitignore)$/.test(f) || path.basename(f) === '.gitignore');
const inoOf = (s) => path.join(ROOT, s.dir, `${sketchName(s)}.ino`);
const fqbnOf = (s) => (s.board === 'cam' ? design.firmware.camera.fqbn : design.firmware.board.fqbn);
const brain = SKETCHES.filter((s) => s.board === 's3');
const camSketches = SKETCHES.filter((s) => s.board === 'cam');

// ================= (a) static =================
// A1 generated files current, copies identical, no stray copies
{
  const want = Object.fromEntries([...pinOutputs(data), ['pip_safety_table.h', buildHeader(data)]]);
  const missing = GENERATED.filter((n) => !(n in want));
  const stale = Object.entries(want).filter(([n, t]) => !fs.existsSync(path.join(COMMON, n)) || read(path.join(COMMON, n)) !== t).map(([n]) => n);
  check('a', 'A1 generated headers current (gen-pins, gen-safety)', stale.length === 0 && missing.length === 0,
    stale.length || missing.length ? 'stale: ' + [...stale, ...missing].join(', ') : GENERATED.join(', '));
  const bad = [];
  let n = 0;
  for (const s of SKETCHES)
    for (const f of s.needs) {
      const src = sourceOf(f), dst = path.join(ROOT, s.dir, f);
      n++;
      if (!fs.existsSync(dst) || !fs.readFileSync(src).equals(fs.readFileSync(dst))) bad.push(rel(dst));
    }
  const stray = strayCopies().map(rel);
  check('a', 'A2 shared copies identical to firmware/common (and firmware/secrets.example.h); no stray copies', bad.length === 0 && stray.length === 0,
    [bad.length ? 'differ: ' + bad.join(', ') : '', stray.length ? 'stray: ' + stray.join(', ') : ''].filter(Boolean).join('; ') || `${n} copies`);
}
// A3 pins.h vs wiring.json and pip_cam_pins.h vs the camera add-on data (independent parse of the headers)
{
  const defsOf = (f) => Object.fromEntries([...read(path.join(COMMON, f)).matchAll(/^#define\s+(PIN_[A-Z0-9_]+)\s+(-?\d+)/gm)].map((m) => [m[1], Number(m[2])]));
  const defs = defsOf('pins.h'), cdefs = defsOf('pip_cam_pins.h');
  const problems = [];
  const aliases = wiring.netAliases || {};
  const canon = (x) => { for (let i = 0; i < 5 && aliases[x]; i++) x = aliases[x]; return x; };
  const roverDefs = Object.entries(defs);
  if (roverDefs.some(([k]) => k.startsWith('PIN_CAM_'))) problems.push('pins.h (brain) holds camera pins');
  for (const m of design.pinMap) {
    if (defs[m.firmwareName] !== m.gpio) problems.push(`${m.firmwareName}=${defs[m.firmwareName]} but pinMap says ${m.gpio}`);
    const c = wiring.connections.filter((w) => w.from === `brain.GPIO${m.gpio}` || w.to === `brain.GPIO${m.gpio}`);
    if (c.length !== 1) problems.push(`brain.GPIO${m.gpio}: ${c.length} wiring connections`);
    else if (canon(c[0].net) !== canon(m.bbNode)) problems.push(`GPIO${m.gpio}: wiring net ${c[0].net} vs pinMap ${m.bbNode}`);
  }
  for (const [k] of roverDefs) if (!design.pinMap.some((m) => m.firmwareName === k)) problems.push(`${k} is not in design.pinMap`);
  const brainGpio = new Set(wiring.connections.flatMap((w) => [w.from, w.to]).filter((p) => /^brain\.GPIO\d+$/.test(p)).map((p) => Number(p.slice(10))));
  for (const g of brainGpio) if (!roverDefs.some(([, v]) => v === g)) problems.push(`wiring uses brain.GPIO${g}, pins.h has no define`);
  for (const [k, g] of roverDefs) if (design.forbiddenGpio.includes(g)) problems.push(`${k} uses forbidden GPIO${g}`);
  if (new Set(roverDefs.map(([, g]) => g)).size !== roverDefs.length) problems.push('a brain GPIO is defined twice');
  const cp = design.firmware.camera.pins;
  for (const [k, , name] of CAM_ROLES) if (cdefs[`PIN_CAM_${name}`] !== cp[k]) problems.push(`PIN_CAM_${name}=${cdefs[`PIN_CAM_${name}`]} but firmware.camera.pins.${k} = ${cp[k]}`);
  const camSet = Object.values(cdefs).filter((v) => v >= 0).sort((a, b) => a - b).join(',');
  const want = [...design.cameraBoard.reservedGpio].sort((a, b) => a - b).join(',');
  if (camSet !== want) problems.push(`camera add-on pins {${camSet}} != design.cameraBoard.reservedGpio {${want}}`);
  if ((design.cameraPinsS3Cam || []).length) problems.push('design.cameraPinsS3Cam is not empty (Rev C has no camera on the brain)');
  check('a', 'A3 pins.h matches wiring.json + design.pinMap; pip_cam_pins.h matches firmware.camera.pins', problems.length === 0,
    problems.length ? problems.join('; ') : `${roverDefs.length} brain pins, ${Object.keys(cdefs).length} camera add-on pins`);
}
// A4 network policy per sketch role
{
  const problems = [];
  for (const s of SKETCHES) {
    const all = stripComments(sketchFiles(s).map(read).join('\n'));
    if (s.wifi === 'ap') {
      if (/WiFi\.begin\s*\(/.test(all)) problems.push(`${s.id}: WiFi.begin (station mode) in an access-point sketch`);
      if (/WIFI_STA\b|WIFI_AP_STA\b|WIFI_MODE_STA|WIFI_MODE_APSTA/.test(all)) problems.push(`${s.id}: station mode constant`);
      if (!/WiFi\.mode\(\s*WIFI_AP\s*\)/.test(all)) problems.push(`${s.id}: no WiFi.mode(WIFI_AP)`);
      if (!/WiFi\.softAP\(\s*PIP_AP_SSID\s*,\s*PIP_AP_PASSPHRASE\s*,[^;]*WIFI_AUTH_WPA2_PSK/.test(all)) problems.push(`${s.id}: softAP is not PIP_AP_SSID + PIP_AP_PASSPHRASE + WPA2`);
      if (/max_connection\s*=\s*\d|softAP\([^;]*,\s*\d+\s*,\s*(false|true)|pipApStart\(\s*\d/.test(all)) problems.push(`${s.id}: hard-coded station count`);
      if (!/WiFi\.setTxPower\(\s*PIP_AP_TX_POWER\s*\)/.test(all)) problems.push(`${s.id}: no WiFi.setTxPower(PIP_AP_TX_POWER)`);
    }
    if (s.wifi === 'sta') {
      const begins = [...all.matchAll(/WiFi\.begin\s*\(([^;]*)\)\s*;/g)];
      if (begins.length !== 1 || !/^\s*PIP_AP_SSID\s*,\s*PIP_AP_PASSPHRASE\b/.test(begins[0][1])) problems.push(`${s.id}: must join only WiFi.begin(PIP_AP_SSID, PIP_AP_PASSPHRASE, ...)`);
      if (!/WiFi\.mode\(\s*WIFI_STA\s*\)/.test(all) || /WIFI_AP\b|WIFI_AP_STA\b|WIFI_MODE_AP/.test(all)) problems.push(`${s.id}: must be station only (WiFi.mode(WIFI_STA))`);
      if (/softAP\s*\(/.test(all)) problems.push(`${s.id}: starts an access point`);
      if (!/setMinSecurity\(\s*WIFI_AUTH_WPA2_PSK\s*\)/.test(all)) problems.push(`${s.id}: no WPA2 minimum`);
      if (!/WiFi\.config\(\s*IPAddress\(\s*PIP_CAM_IP\s*\)\s*,\s*IPAddress\(\s*PIP_AP_IP\s*\)/.test(all)) problems.push(`${s.id}: no fixed IP from PIP_CAM_IP with Pip as gateway`);
      if (!/WiFi\.setTxPower\(\s*PIP_CAM_TX_POWER\s*\)/.test(all)) problems.push(`${s.id}: no WiFi.setTxPower(PIP_CAM_TX_POWER)`);
      if (/WiFi\.scanNetworks|WiFiMulti|beginSmartConfig|WiFiProv|esp_wifi_set_config/.test(all)) problems.push(`${s.id}: scans or joins other networks`);
      if (!/digitalWrite\(\s*PIN_CAM_FLASH_LED\s*,\s*LOW\s*\)/.test(all)) problems.push(`${s.id}: flash LED not held LOW`);
    }
    if (s.wifi) {
      if (!/WiFi\.persistent\(\s*false\s*\)/.test(all)) problems.push(`${s.id}: no WiFi.persistent(false)`);
      if (!/#include\s+"pip_secrets_gate\.h"/.test(read(inoOf(s)))) problems.push(`${s.id}: .ino does not include pip_secrets_gate.h`);
      if (!s.needs.includes('secrets.example.h')) problems.push(`${s.id}: no secrets.example.h in the folder`);
    } else if (/WiFi\.|esp_wifi_start|softAP/.test(all)) problems.push(`${s.id}: Wi-Fi used in a non-Wi-Fi sketch`);
  }
  check('a', 'A4 network policy: AP-only brain sketches; the camera add-on joins only Pip\'s AP at its fixed IP', problems.length === 0, problems.join('; ') || 'all sketches');
}
// A5 secrets gate
{
  const g = read(path.join(COMMON, 'pip_secrets_gate.h'));
  const ok = (g.match(/#error/g) || []).length >= 2 && /__has_include\("secrets\.h"\)/.test(g) && /static_assert\(sizeof\(PIP_AP_PASSPHRASE\) - 1 >= PIP_SECRET_MIN_LEN/.test(g) && /static_assert\(sizeof\(PIP_AP_PASSPHRASE\) - 1 <= PIP_SECRET_MAX_LEN/.test(g);
  const ex = read(path.join(FW, 'secrets.example.h'));
  const exOk = /#define\s+PIP_AP_PASSPHRASE\s+""\s*$/m.test(ex);
  const cfg = read(path.join(COMMON, 'pip_config.h'));
  const lenOk = /#define PIP_SECRET_MIN_LEN 8\b/.test(cfg) && /#define PIP_SECRET_MAX_LEN 63\b/.test(cfg);
  check('a', 'A5 #error until secrets.h is set; 8-63 chars by static_assert; example stays empty', ok && exOk && lenOk, `gate ${ok}, example empty ${exOk}, lengths ${lenOk}`);
}
// A6 brownout never disabled; every sketch guards CONFIG_ESP_BROWNOUT_DET
{
  const bad = [];
  for (const f of fwFiles) {
    const t = stripComments(read(f));
    if (/RTC_CNTL_BROWN_OUT_REG|esp_brownout_disable|brownout_hal_config|brownout_ll_|BROWN_OUT_ENA|RTC_CNTL_BROWN_OUT_ENA|CONFIG_ESP_BROWNOUT_DET\s+0|undef\s+CONFIG_ESP_BROWNOUT_DET/.test(t)) bad.push(rel(f));
  }
  const noGuard = SKETCHES.filter((s) => !/#if !CONFIG_ESP_BROWNOUT_DET\s*\n#error/.test(read(inoOf(s)))).map((s) => s.id);
  check('a', 'A6 no brownout-disable code; every sketch #errors if the detector is off', !bad.length && !noGuard.length, [bad.length ? 'disable code: ' + bad.join(', ') : '', noGuard.length ? 'no guard: ' + noGuard.join(', ') : ''].filter(Boolean).join('; ') || `${fwFiles.length} files scanned`);
}
// A7 command timeout and watchdog
{
  const t = read(path.join(COMMON, 'pip_safety_table.h'));
  const to = Number((t.match(/#define PIP_COMMAND_TIMEOUT_MS\s+(\d+)/) || [])[1]);
  const wd = Number((t.match(/#define PIP_WATCHDOG_MS\s+(\d+)/) || [])[1]);
  const body = stripComments(sketchFiles(SKETCHES.find((s) => s.id === 'pip-body')).map(read).join('\n'));
  const usesTo = /\(now - cmd\.rxMs\) > PIP_COMMAND_TIMEOUT_MS/.test(body);
  const usesWd = /esp_task_wdt_reconfigure/.test(body) && /cfg\.timeout_ms = PIP_WATCHDOG_MS/.test(body) && /esp_task_wdt_add\(nullptr\)/.test(body) && /esp_task_wdt_reset\(\)/.test(body);
  check('a', 'A7 command timeout <= 500 ms (= design) and 300 ms task watchdog with panic', to <= 500 && to === design.safety.commandTimeoutMs && usesTo && wd === design.safety.watchdogMs && usesWd,
    `timeout ${to} ms used=${usesTo}; watchdog ${wd} ms used=${usesWd}`);
}
// A8 no literal passphrase / credential in delivered files; no secrets.h in firmware/
{
  const bad = [];
  const scan = [...fwFiles, path.join(ROOT, 'docs', 'IDE-Settings.md')].filter((f) => fs.existsSync(f));
  for (const f of scan) {
    const t = read(f);
    if (/#define\s+PIP_AP_PASSPHRASE\s+"[^"]+"/.test(t)) bad.push(`${rel(f)}: PIP_AP_PASSPHRASE literal`);
    if (/softAP\(\s*"[^"]*"\s*,\s*"[^"]+"/.test(t) || /WiFi\.begin\(\s*"[^"]*"\s*,\s*"[^"]+"/.test(t)) bad.push(`${rel(f)}: literal Wi-Fi credentials`);
    if (/\b(password|passwd|passphrase|psk)\s*[:=]\s*"[^"]{4,}"/i.test(stripComments(t))) bad.push(`${rel(f)}: credential-like assignment`);
  }
  const secrets = walk(FW).filter((f) => path.basename(f) === 'secrets.h').map(rel);
  const gi = fs.existsSync(path.join(FW, '.gitignore')) && /^(\*\*\/)?secrets\.h$/m.test(read(path.join(FW, '.gitignore')));
  check('a', 'A8 no credential in delivered files; secrets.h gitignored and absent', !bad.length && !secrets.length && gi,
    [bad.join('; '), secrets.length ? 'secrets.h present: ' + secrets.join(', ') : '', gi ? '' : '.gitignore lacks secrets.h'].filter(Boolean).join('; ') || `${scan.length} files scanned`);
}
// A9 forbidden features: OTA, mDNS, internet clients, external page resources, hard-coded hosts
{
  const bad = [];
  for (const f of fwFiles.filter((x) => /\.(ino|h|cpp|c)$/.test(x))) {
    const t = stripComments(read(f));
    if (/ArduinoOTA|#include\s*<Update\.h>|esp_https_ota|esp_ota_begin|HTTPUpdate/.test(t)) bad.push(`${rel(f)}: OTA`);
    if (/ESPmDNS|MDNS\.begin|mdns_init|NetBIOS/.test(t)) bad.push(`${rel(f)}: mDNS`);
    if (/HTTPClient|WiFiClientSecure|esp_http_client|NetworkClientSecure|WiFiClient\b|NetworkClient\b/.test(t)) bad.push(`${rel(f)}: network client`);
    if (/<script[^>]+src=|<link[^>]+href=|@import|url\(\s*["']?https?:|fonts\.googleapis|cdn\./i.test(t)) bad.push(`${rel(f)}: external page resource`);
    const hosts = [...t.matchAll(/https?:\/\/([A-Za-z0-9][^"'\s)]*)/g)].map((m) => m[1]);
    if (hosts.length) bad.push(`${rel(f)}: hard-coded URL host ${hosts.join(' ')}`);
  }
  check('a', 'A9 no OTA, no mDNS, no network clients, no external files, no hard-coded hosts', bad.length === 0, bad.join('; ') || 'clean');
}
// A10 no hand-typed GPIO numbers in sketches (pins come from pins.h / pip_cam_pins.h)
{
  const bad = [];
  for (const s of SKETCHES)
    for (const f of ownFiles(s)) {
      const t = stripComments(read(f));
      const m = t.match(/\b(pinMode|digitalRead|digitalWrite|analogRead|analogReadMilliVolts|ledcAttach|ledcAttachChannel|ledcWrite|ledcWriteTone|attachInterrupt|attachInterruptArg|gpio_set_level|gpio_get_level)\s*\(\s*\d+/g);
      if (m) bad.push(`${rel(f)}: ${m.join(', ')}`);
    }
  const camLib = read(path.join(COMMON, 'pip_cam.h'));
  if (/\.pin_[a-z0-9_]+\s*=\s*-?\d+/.test(stripComments(camLib))) bad.push('pip_cam.h: a camera pin typed as a number');
  check('a', 'A10 no hand-typed GPIO numbers (only PIN_* macros)', bad.length === 0, bad.join('; ') || 'clean');
}
// A11 sketch layout + the body's structure (table-driven safety, LEDC order, station limit, one driver)
{
  const problems = [];
  for (const s of SKETCHES) {
    const dir = path.join(ROOT, s.dir);
    const inos = fs.readdirSync(dir).filter((f) => f.endsWith('.ino'));
    if (inos.length !== 1 || inos[0] !== `${sketchName(s)}.ino`) problems.push(`${s.id}: needs exactly ${sketchName(s)}.ino`);
  }
  const safety = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_safety.h')));
  const safetyTickSrc = safety.slice(safety.indexOf('static void safetyTick()'), safety.indexOf('static inline void edgeFastPath()'));
  if (!/for \(int i = 0; i < PIP_RULE_COUNT; i\+\+\)/.test(safetyTickSrc) || !/PIP_RULES\[i\]/.test(safetyTickSrc)) problems.push('safety tick does not scan PIP_RULES');
  if (/Wire\.|pipLog\(|Serial|PipI2cGuard|delay\(/.test(safetyTickSrc)) problems.push('safety tick touches I2C, logging or delay()');
  const ino = stripComments(read(path.join(ROOT, 'firmware/pip-body/pip-body.ino')));
  const iMot = ino.indexOf('motorsBegin()'), iBeep = ino.indexOf('pipBeepBegin('), iPlan = ino.indexOf('pwmPlanOk(');
  if (!(iMot >= 0 && iMot < iBeep && iBeep < iPlan)) problems.push('setup order must be motors -> beeper -> pwmPlanOk');
  const motors = read(path.join(ROOT, 'firmware/pip-body/body_motors.h'));
  if (!/ledcAttachChannel\(MOTOR_PINS\[i\], PIP_MOTOR_PWM_HZ, PIP_MOTOR_PWM_BITS, MOTOR_CH\[i\]\)/.test(motors)) problems.push('motors not attached with the generated LEDC plan');
  const net = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_net.h')));
  const staSets = [...net.matchAll(/\bg_maxStations\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  if (!staSets.length || staSets.some((v) => v !== 'PIP_AP_MAX_STATIONS')) problems.push(`station limit not taken from the config (${staSets.join(', ') || 'never set'})`);
  if (!/pipApStart\(\s*g_maxStations\s*\)/.test(net)) problems.push('the access point is not started with g_maxStations');  // softAP inside pipApStart: check A15
  if (!/if \(!slotFree\) return;/.test(net)) problems.push('no one-driver rule');
  if (!/if \(sq <= g_driverSeq\) return;/.test(net)) problems.push('sequence numbers not enforced');
  const page = read(path.join(ROOT, 'firmware/pip-body/body_page.h'));
  if (!/visibilitychange/.test(page) || !/stopNow\(true\)/.test(page)) problems.push('page does not stop when hidden');
  if (!/1000\/\(H\.driveHz/.test(page)) problems.push('page drive rate not from the firmware');
  if (!/no camera/.test(page)) problems.push('page has no "no camera" state');
  // Rev C split: the brain never runs camera code; the camera add-on never runs rover code.
  for (const s of brain) {
    const all = stripComments(sketchFiles(s).map(read).join('\n'));
    if (/esp_camera|pip_cam\.h|pip_cam_pins\.h|PIN_CAM_/.test(all)) problems.push(`${s.id}: camera code on the brain`);
  }
  for (const s of camSketches) {
    const all = stripComments(sketchFiles(s).map(read).join('\n'));
    if (/#include\s+"pins\.h"|PIN_MOTOR_|PIN_CLIFF_|<Wire\.h>|pip_safety_table\.h/.test(all)) problems.push(`${s.id}: rover code on the camera add-on`);
  }
  check('a', 'A11 sketch layout; table-driven safety tick; LEDC order; station limit; one driver; page stops when hidden; brain/camera split', problems.length === 0, problems.join('; ') || `${SKETCHES.length} sketches`);
}
// C string expressions (raw strings, plain strings, macros from pip_config.h, PIP_STR(x)) rebuilt in node.
const cfgTxt = read(path.join(COMMON, 'pip_config.h'));
const macro = Object.fromEntries([...cfgTxt.matchAll(/^#define\s+(\w+)\s+(.+?)\s*(\/\/.*)?$/gm)].map((m) => [m[1], m[2].trim()]));
const strOf = (name) => { const v = macro[name]; if (v === undefined) throw new Error(`macro ${name}?`); return /^".*"$/.test(v) ? JSON.parse(v) : v; };
function cExpr(src, start, stop = ';') {  // concatenated literal starting at src[start], until a stop character
  let i = start, out = '';
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (stop.includes(ch)) break;
    if (src.startsWith('R"', i)) {
      const open = src.indexOf('(', i); const delim = src.slice(i + 2, open);
      const close = src.indexOf(`)${delim}"`, open);
      out += src.slice(open + 1, close); i = close + delim.length + 2; continue;
    }
    if (ch === '"') { let j = i + 1; while (src[j] !== '"' || src[j - 1] === '\\') j++; out += JSON.parse(src.slice(i, j + 1)); i = j + 1; continue; }
    const m = src.slice(i).match(/^(\w+)\s*\(\s*(\w+)\s*\)|^(\w+)/);
    if (!m) throw new Error(`cannot parse near ${src.slice(i, i + 30)}`);
    out += m[1] ? String(strOf(m[2])) : String(strOf(m[3]));
    i += m[0].length;
  }
  return out;
}

// A12 every embedded phone page parses: rebuild the C string expression and compile each <script>
// with node's vm (syntax only, nothing runs).
{
  const pages = [['firmware/pip-body/body_page.h', 'PIP_PAGE_HTML'], ['firmware/pip-bench/pip-bench.ino', 'BENCH_PAGE'], ['firmware/bringup/ap-page/ap-page.ino', 'PAGE']];
  const problems = [];
  let scripts = 0;
  for (const [f, name] of pages) {
    try {
      const src = read(path.join(ROOT, f));
      const at = src.search(new RegExp(`static const char ${name}\\[\\]\\s*=`));
      if (at < 0) { problems.push(`${f}: ${name} not found`); continue; }
      const html = cExpr(src, src.indexOf('=', at) + 1);
      if (!/^<!doctype html>/i.test(html) || !/<\/html>\s*$/.test(html)) problems.push(`${f}: not a complete HTML page`);
      for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) { new vm.Script(m[1], { filename: `${f}:${name}` }); scripts++; }
    } catch (e) {
      problems.push(`${f}: ${e.message.split('\n')[0]}`);
    }
  }
  check('a', 'A12 embedded phone pages are complete HTML and their scripts parse', problems.length === 0 && scripts >= 3, problems.join('; ') || `${pages.length} pages, ${scripts} scripts`);
}
// A13 board guards (a plain-words #error for the wrong board) and the body page's content policy
{
  const problems = [];
  for (const s of SKETCHES) {
    const t = read(inoOf(s));
    const want = s.board === 'cam' ? /#if !CONFIG_IDF_TARGET_ESP32\s*\n#error/ : /#if !CONFIG_IDF_TARGET_ESP32S3\s*\n#error/;
    if (!want.test(t)) problems.push(`${s.id}: no board guard for ${s.board === 'cam' ? 'the AI Thinker ESP32-CAM' : 'the ESP32-S3'}`);
  }
  // The page's Content-Security-Policy, rebuilt as the browser receives it, against the design data.
  let csp = '';
  try {
    const net = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_net.h')));
    const at = net.indexOf('"Content-Security-Policy",');
    if (at < 0) throw new Error('no Content-Security-Policy header');
    csp = cExpr(net, at + '"Content-Security-Policy",'.length, ');');
  } catch (e) { problems.push(`CSP: ${e.message}`); }
  const fwc = design.firmware;
  const want = {
    'default-src': ["'none'"], 'style-src': ["'unsafe-inline'"], 'script-src': ["'unsafe-inline'"],
    'connect-src': ["'self'", `ws://${fwc.ap.ip}`, `http://${fwc.camera.ip}:${fwc.ports.stream}`],
    'img-src': ["'self'", 'blob:', `http://${fwc.camera.ip}:${fwc.ports.stream}`],
    'base-uri': ["'none'"], 'form-action': ["'none'"], 'frame-ancestors': ["'none'"],
  };
  const got = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).filter((p) => p[0]).map(([k, ...v]) => [k, v]));
  for (const [k, v] of Object.entries(want)) if (JSON.stringify(got[k] || []) !== JSON.stringify(v)) problems.push(`CSP ${k} is "${(got[k] || []).join(' ')}", want "${v.join(' ')}"`);
  for (const k of Object.keys(got)) if (!(k in want)) problems.push(`CSP has an extra directive ${k}`);
  check('a', 'A13 every sketch names its board in an #error; the page may only reach Pip and the camera add-on', problems.length === 0,
    problems.join('; ') || `${SKETCHES.length} guards; CSP = ${csp}`);
}

// A14 docs/IDE-Settings.md agrees with the data, the pinned toolchain and the core's boards.txt
{
  const problems = [];
  const doc = fs.existsSync(path.join(ROOT, 'docs', 'IDE-Settings.md')) ? read(path.join(ROOT, 'docs', 'IDE-Settings.md')) : '';
  if (!doc) problems.push('docs/IDE-Settings.md missing');
  const tc = JSON.parse(read(path.join(ROOT, 'firmware', 'toolchain.json')));
  const boardsTxt = [`tools/arduino-cli/data/packages/esp32/hardware/esp32/${tc.core.version}/boards.txt`, 'research/raw/raw.githubusercontent.com/arduino-esp32-3.3.13/boards.txt']
    .map((p) => path.join(ROOT, p)).find((p) => fs.existsSync(p));
  const bt = boardsTxt ? read(boardsTxt) : '';
  const prop = (k) => (bt.match(new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=(.*)$`, 'm')) || [])[1]?.trim();
  if (!bt) problems.push('no boards.txt to check against');
  const boards = [['brain', design.firmware.board.fqbn, design.firmware.board.ideSettings], ['camera add-on', design.firmware.camera.fqbn, design.firmware.camera.ideSettings]];
  for (const [who, fqbn, ide] of boards) {
    const [, , id, opts = ''] = fqbn.match(/^([^:]+:[^:]+):([^:]+)(?::(.*))?$/) || [];
    const name = prop(`${id}.name`);
    if (name !== ide.Board) problems.push(`${who}: boards.txt names ${id} "${name}", design says "${ide.Board}"`);
    if (!doc.includes(`**${ide.Board}**`)) problems.push(`${who}: doc lacks board **${ide.Board}**`);
    for (const kv of opts.split(',').filter(Boolean)) {
      const [k, v] = kv.split('=');
      const title = prop(`menu.${k}`), label = prop(`${id}.menu.${k}.${v}`);
      if (!title || !label) { problems.push(`${who}: FQBN option ${kv} not in boards.txt`); continue; }
      if (ide[title] !== undefined && ide[title] !== label) problems.push(`${who}: design ${title} "${ide[title]}" != boards.txt "${label}"`);
      if (!doc.includes(`| ${title} | **${label}** |`)) problems.push(`${who}: doc row "${title} | ${label}" missing`);
    }
  }
  // the camera's default partition is the first PartitionScheme entry of esp32cam (what the doc calls the default)
  const camPart = (bt.match(/^esp32cam\.menu\.PartitionScheme\.[^.=]+=(.*)$/m) || [])[1]?.trim();
  if (!camPart || !doc.includes(`| Partition Scheme | ${camPart} (the default) |`)) problems.push(`camera default partition "${camPart}" not in the doc`);
  if (!doc.includes(`version **${tc.core.version}**`)) problems.push(`core ${tc.core.version} not in the doc`);
  for (const l of tc.libraries) if (!new RegExp(`\\| ${l.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\| [^|]+ \\| ${l.version.replace(/\./g, '\\.')} \\|`).test(doc)) problems.push(`library ${l.name} ${l.version} not in the doc`);
  const sec = design.firmware.secrets;
  if (!doc.includes(`**${sec.minLength} to ${sec.maxLength} characters**`)) problems.push('password length window differs from design.firmware.secrets');
  if (!doc.includes(`"watchdog ${design.safety.watchdogMs} ms"`)) problems.push('banner watchdog number differs from design.safety.watchdogMs');
  for (const s of SKETCHES.filter((x) => x.wifi)) if (!doc.includes(`\`${sketchName(s)}\``)) problems.push(`Wi-Fi sketch ${sketchName(s)} not named in the password steps`);
  // the boot Wi-Fi check (QA finding ELEC-10) names Pip's network as the data does
  if (!doc.includes(`Pip shows only as **${design.firmware.ap.ssidDefault}**, with a padlock`)) problems.push(`the Wi-Fi check does not name the network **${design.firmware.ap.ssidDefault}** (design.firmware.ap.ssidDefault)`);
  for (const id of design.firmware.sketches.map((x) => x.id)) if (!doc.includes(`| \`${id}\` |`)) problems.push(`design sketch ${id} not in the flash table`);
  check('a', 'A14 docs/IDE-Settings.md matches design board settings, boards.txt, the pinned versions and the password rule', problems.length === 0,
    problems.join('; ') || `checked against ${boardsTxt ? rel(boardsTxt) : '-'}`);
}

// A15 every access-point sketch is WPA2 from its first beacon (QA finding ELEC-10). WiFi.mode(WIFI_AP) alone starts the
// radio with the chip's default (open) access point until softAP() applies WPA2, so pipApStart() must write the WPA2
// settings while the radio is off (wifiLowLevelInit + esp_wifi_set_mode + esp_wifi_set_config), then start it, read the
// running settings back, and switch the radio off on any failure. Nothing else in the sketch may start the radio, and
// the copies in pip-body (body_net.h), pip-bench and ap-page must be identical.
{
  const problems = [];
  const bodies = [];
  const FN = 'static bool pipApStart(uint8_t maxStations) {';
  for (const s of SKETCHES.filter((x) => x.wifi === 'ap')) {
    const all = stripComments(ownFiles(s).map(read).join('\n'));
    const at = all.indexOf(FN);
    if (at < 0 || all.indexOf(FN, at + 1) >= 0) { problems.push(`${s.id}: needs exactly one pipApStart(uint8_t maxStations)`); continue; }
    let depth = 0, end = -1;
    for (let i = at + FN.length - 1; i < all.length; i++) {
      if (all[i] === '{') depth++;
      else if (all[i] === '}' && --depth === 0) { end = i; break; }
    }
    if (end < 0) { problems.push(`${s.id}: pipApStart has no closing brace`); continue; }
    const fn = all.slice(at, end + 1), rest = all.slice(0, at) + all.slice(end + 1);
    bodies.push([s.id, fn.replace(/\s+/g, ' ')]);
    const order = ['WiFi.persistent(false)', 'wifiLowLevelInit(false)', 'esp_wifi_set_mode(WIFI_MODE_AP)', 'esp_wifi_set_config(WIFI_IF_AP, &want)', 'WiFi.mode(WIFI_AP)',
      'esp_wifi_get_config(WIFI_IF_AP, &running)', 'WiFi.softAP(', 'WiFi.softAPConfig(', 'WiFi.mode(WIFI_OFF)', 'WiFi.setTxPower(PIP_AP_TX_POWER)'];
    let last = -1;
    for (const t of order) {
      const i = fn.indexOf(t, last + 1);
      if (i < 0) { problems.push(`${s.id}: pipApStart lacks ${t} (in this order: ${order.join(' -> ')})`); break; }
      last = i;
    }
    for (const t of ['memcpy(want.ap.ssid, PIP_AP_SSID,', 'memcpy(want.ap.password, PIP_AP_PASSPHRASE,', 'want.ap.channel = PIP_AP_CHANNEL;', 'want.ap.authmode = WIFI_AUTH_WPA2_PSK;',
      'want.ap.pairwise_cipher = WIFI_CIPHER_TYPE_CCMP;', 'want.ap.ssid_hidden = PIP_AP_HIDDEN;', 'want.ap.max_connection = maxStations;', 'running.ap.authmode == WIFI_AUTH_WPA2_PSK'])
      if (!fn.includes(t)) problems.push(`${s.id}: pipApStart lacks "${t}"`);
    if (!/WiFi\.softAP\(\s*PIP_AP_SSID\s*,\s*PIP_AP_PASSPHRASE\s*,\s*PIP_AP_CHANNEL\s*,\s*PIP_AP_HIDDEN\s*,\s*maxStations\s*,\s*false\s*,\s*WIFI_AUTH_WPA2_PSK\s*,\s*WIFI_CIPHER_TYPE_CCMP\s*\)/.test(fn))
      problems.push(`${s.id}: softAP() in pipApStart differs from the WPA2 settings written before the radio starts`);
    if (/WiFi\.mode\(\s*WIFI_AP\s*\)|softAP\s*\(|esp_wifi_start|esp_wifi_set_config|esp_wifi_set_mode|wifiLowLevelInit\(|enableAP/.test(rest.replace(/bool wifiLowLevelInit\(bool persistent\);/, '')))
      problems.push(`${s.id}: the radio is started or reconfigured outside pipApStart`);
    const calls = [...rest.matchAll(/\bpipApStart\(\s*([^)]*)\)/g)].map((m) => m[1].trim());
    if (calls.length !== 1 || !['PIP_AP_MAX_STATIONS', 'g_maxStations'].includes(calls[0])) problems.push(`${s.id}: pipApStart called as (${calls.join('), (') || 'never'}); want once with PIP_AP_MAX_STATIONS or g_maxStations`);
  }
  if (bodies.length !== SKETCHES.filter((x) => x.wifi === 'ap').length || new Set(bodies.map(([, b]) => b)).size !== 1) problems.push(`pipApStart copies differ or are missing (${bodies.map(([id]) => id).join(', ')})`);
  check('a', 'A15 access point is WPA2 from its first beacon: settings written while the radio is off, read back, radio off on failure; one start path; copies identical', problems.length === 0,
    problems.join('; ') || `${bodies.length} access-point sketches: ${bodies.map(([id]) => id).join(', ')}`);
}

// A16 rule r03b (QA finding ELEC-02) in body_safety.h is the logic scripts/test-safety.mjs mirrors in its I25 sweep:
// the motion memory (also in the edge fast path, before the ramp is zeroed), the episode with its new-edge and
// same-edge tests, the condition, and the escape's edge mask. A change on one side only fails here.
{
  const problems = [];
  const src = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_safety.h')));
  const fnOf = (sig) => {
    const at = src.indexOf(sig);
    if (at < 0) return null;
    let depth = 0;
    for (let i = src.indexOf('{', at); i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1).replace(/\s+/g, ' ');
    }
    return null;
  };
  const want = {
    'static inline void noteMotion()': ['if (mean <= -PIP_MIN_DRIVE_MPS) S.backing = true;', 'else if (mean >= PIP_MIN_DRIVE_MPS || fabsf(S.rampL - S.rampR) >= PIP_MIN_DRIVE_MPS) S.backing = false;'],
    'static inline void edgeBackUpdate(bool fl, bool fr, bool all, uint32_t now)': [
      'const bool escaping = S.man.kind == MAN_EDGE && (S.man.phase == PH_STOP || S.man.phase == PH_REVERSE);',
      'const bool sameEdge = escaping && (S.man.edgeMask & (1u << i)) != 0;',
      'if (cur[i] && !S.frontPrev[i] && now - S.frontFloorMs[i] >= (uint32_t)PIP_EDGE_NEW_MS && !sameEdge) newFront = true;',
      'if (!cur[i] && S.frontPrev[i]) S.frontFloorMs[i] = now;',
      'const bool backingNow = S.backing || (S.man.kind != MAN_NONE && S.man.phase == PH_REVERSE);',
      'if (all) { S.edgeBackEp = false; S.backing = false; } else if (newFront && backingNow) { S.edgeBackEp = true; }',
      'now - S.frontClearMs >= (uint32_t)PIP_FLOOR_SETTLE_MS) { S.edgeBackEp = false; }'],
    'static void startEdgeEscape(bool fl, bool fr, uint32_t now)': ['S.man.edgeMask = (uint8_t)((fl ? 1u : 0u) | (fr ? 2u : 0u));'],
    'static inline void edgeFastPath()': ['noteMotion(); wheelsCoast();'],
    'static void safetyTick()': ['noteMotion(); edgeBackUpdate(fl, fr, all, now);', 'C[COND_EDGE_FRONT_BACKING] = !all && S.edgeBackEp;'],
  };
  for (const [sig, parts] of Object.entries(want)) {
    const body = fnOf(sig);
    if (!body) { problems.push(`no ${sig}`); continue; }
    for (const p of parts) if (!body.includes(p)) problems.push(`${sig.replace(/^static (inline )?void /, '')}: lacks "${p}"`);
  }
  const tick = fnOf('static void safetyTick()') || '';
  if (tick.indexOf('edgeBackUpdate(') > tick.indexOf('C[COND_EDGE_FRONT_BACKING]')) problems.push('safetyTick computes the condition before the episode update');
  const motion = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_motion.h')));
  if (!/uint8_t edgeMask;/.test(motion)) problems.push('Maneuver has no edgeMask');
  if (!/if \(!strcmp\(id, "r03b-edge-front-backing"\)\)/.test(src)) problems.push('ruleState has no words for r03b');
  check('a', 'A16 rule r03b (front edge while backing) in body_safety.h matches what test-safety I25 mirrors', problems.length === 0, problems.join('; ') || 'motion memory, episode, condition, escape mask, fast path');
}

// A17 motor states (QA finding ELEC-01) and the manual reverse budget (ELEC-03): the C holds exactly what
// scripts/test-safety.mjs mirrors in I26 (writeChannel, softStopOut) and I25/I27 (retraceUpdate, retraceNeedMm, rule
// r21b, the manoeuvre's reverseOk). No motor write anywhere drives an input fully HIGH as a "brake"; every stop coasts.
// Added with the firmware follow-up (2026-11-30).
{
  const problems = [];
  const fnOf = (src, sig) => {
    const at = src.indexOf(sig);
    if (at < 0) return null;
    let depth = 0;
    for (let i = src.indexOf('{', at); i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1).replace(/\s+/g, ' ');
    }
    return null;
  };
  const motors = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_motors.h')));
  const safety = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_safety.h')));
  const motion = stripComments(read(path.join(ROOT, 'firmware/pip-body/body_motion.h')));
  const bring = stripComments(read(path.join(ROOT, 'firmware/bringup/motors/motors.ino')));
  const want = [
    [motors, 'static void writeChannel(int w, const WheelOut& o)', [
      'if (o.kind == WHEEL_COAST) { motorPinWrite(a, 0); motorPinWrite(b, 0); return; }',
      'if (s > PIP_DUTY_CAP) s = PIP_DUTY_CAP; if (s < -PIP_DUTY_CAP) s = -PIP_DUTY_CAP;',
      'if (s >= 0.0f) { motorPinWrite(b, 0); motorPinWrite(a, pipDuty(s)); } else { motorPinWrite(a, 0); motorPinWrite(b, pipDuty(-s)); }']],
    [motors, 'static bool motorsBegin()', ['for (int i = 0; i < 4; i++) motorPinWrite(i, 0);']],
    [motors, 'static void wheelsWrite(WheelOut left, WheelOut right, bool invL, bool invR, bool swapLR)', [
      'if (left.kind != WHEEL_COAST && invL) left.x = -left.x;', 'if (right.kind != WHEEL_COAST && invR) right.x = -right.x;']],
    [safety, 'static void softStopOut(uint32_t now, WheelOut& L, WheelOut& R, const PipSettings& set)', [
      'S.softL = driveFraction(S.rampL, set); S.softR = driveFraction(S.rampR, set);',
      'if (age >= PIP_SOFT_BRAKE_MS || (S.softL == 0.0f && S.softR == 0.0f)) { L = R = WheelOut{WHEEL_COAST, 0.0f}; }',
      'const float k = 1.0f - (float)age / (float)PIP_SOFT_BRAKE_MS; L = WheelOut{WHEEL_SOFT, S.softL * k}; R = WheelOut{WHEEL_SOFT, S.softR * k};',
      'S.rampL = S.rampR = 0.0f;']],
    [safety, 'static inline void retraceUpdate(bool all, float dt)', [
      'if (all || fabsf(S.rampL - S.rampR) >= PIP_MIN_DRIVE_MPS) S.retraceMm = 0.0f;',
      'else if (mean >= PIP_MIN_DRIVE_MPS) S.retraceMm = fminf((float)PIP_RETRACE_MAX_MM, S.retraceMm + PIP_RETRACE_BUDGET_FACTOR * mean * dt * 1000.0f);',
      'else if (mean < 0.0f) S.retraceMm = fmaxf(0.0f, S.retraceMm + mean * dt * 1000.0f);']],
    [safety, 'static void safetyTick()', [
      'retraceUpdate(all, dt); noteMotion(); edgeBackUpdate(fl, fr, all, now);',
      'C[COND_RETRACE_EMPTY] = S.mode == PIP_MODE_MANUAL && S.retraceMm <= retraceNeedMm(fmaxf(0.0f, -rampMean));',
      'lc.noRetrace = (mods & (1u << ACT_NO_RETRACE)) != 0;',
      'manStep(S.man, now, dt, S.rampL, S.rampR, !rr, !lc.noRetrace)',
      'exploreReset(S.ex, now); S.needRearm = false; S.retraceMm = 0.0f;',
      'WheelOut L = {WHEEL_COAST, 0.0f}, R = {WHEEL_COAST, 0.0f};']],
    [motion, 'static void limitWheels(float& vL, float& vR, const LimitCtx& c)', ['if (c.noRetrace && 0.5f * (vL + vR) < 0.0f) { vL = 0.0f; vR = 0.0f; }']],
    [motion, 'static inline float retraceNeedMm(float revMps)', ['const float v = revMps + RAMP_STEP;', 'return v * (float)PIP_LOOP_PERIOD_MS + v * v / (2.0f * RAMP_MPS2) * 1000.0f;']],
    [motion, 'static ManOut manStep(Maneuver& m, uint32_t now, float dt, float vLnow, float vRnow, bool rearFloor, bool reverseOk)', [
      'case PH_STOP: o.kind = WHEEL_COAST;', 'if (!reverseOk) m.reverseLeftMm = 0.0f;', 'o.kind = WHEEL_COAST; manNextAfterStop(m, now, rearFloor);']],
    [bring, 'static void coastAll()', ['for (uint8_t p : IN_PINS) ledcWrite(p, 0);']],
    [bring, 'static void wheel(int w, float s)', ['if (s >= 0) { ledcWrite(b, 0); ledcWrite(a, pwm); } else { ledcWrite(a, 0); ledcWrite(b, pwm); }']],
  ];
  for (const [src, sig, parts] of want) {
    const body = fnOf(src, sig);
    if (!body) { problems.push(`no ${sig.replace(/\(.*$/, '()')}`); continue; }
    for (const p of parts) if (!body.includes(p)) problems.push(`${sig.replace(/^static (inline )?\w+& ?|^static (inline )?\w+ /, '').replace(/\(.*$/, '()')}: lacks "${p}"`);
  }
  // every motor write in body_motors.h is 0, pipDuty(s) or pipDuty(-s) (ledcWrite only inside motorPinWrite)
  const writes = [...motors.matchAll(/motorPinWrite\(\s*[^,()]+,\s*([^;]+?)\);/g)].map((m) => m[1].trim());
  const odd = writes.filter((w) => !['0', 'pipDuty(s)', 'pipDuty(-s)'].includes(w));
  if (odd.length || writes.length < 7) problems.push(`motor writes: ${writes.length} found, unexpected values ${odd.join(', ') || 'none'}`);
  if ((motors.match(/ledcWrite\(/g) || []).length !== 1) problems.push('ledcWrite outside motorPinWrite in body_motors.h');
  if (/ledcWrite\([^,]+,\s*FULL\s*\)/.test(bring)) problems.push('bringup/motors writes an input fully HIGH');
  const pipBody = SKETCHES.find((s) => s.id === 'pip-body');
  const all = stripComments((pipBody ? ownFiles(pipBody) : []).map(read).join('\n'));
  if (/WHEEL_BRAKE|wheelsBrake|PH_BRAKE/.test(all)) problems.push('a brake state name is still used in pip-body');
  if (!/enum WheelKind : uint8_t \{ WHEEL_COAST = 0, WHEEL_SOFT = 1, WHEEL_DRIVE = 2 \};/.test(motors)) problems.push('WheelKind is not COAST / SOFT / DRIVE');
  check('a', 'A17 every stop coasts and drive is fast decay (ELEC-01); manual reverse budget r21b (ELEC-03): the C matches what test-safety I26/I27 mirror', problems.length === 0,
    problems.join('; ') || `writeChannel, softStopOut, retraceUpdate, retraceNeedMm, limitWheels, manStep, bring-up motors; ${writes.length} motor writes, all 0 or the drive duty`);
}

// ================= (b) compile =================
// PIP_ARDUINO_CLI_DIR may point at an arduino-cli folder installed elsewhere (default: tools/arduino-cli).
const CLI_DIR = process.env.PIP_ARDUINO_CLI_DIR ? path.resolve(process.env.PIP_ARDUINO_CLI_DIR) : path.join(ROOT, 'tools', 'arduino-cli');
const CLI = path.join(CLI_DIR, process.platform === 'win32' ? 'arduino-cli.exe' : 'arduino-cli');
const CLI_CFG = path.join(CLI_DIR, 'arduino-cli.yaml');
const compileRows = [];
let compileStatus = 'SKIPPED';
let compileReason = '';
let compileInfo = '';
function freeGb() {
  try { const st = fs.statfsSync(ROOT); return (st.bavail * st.bsize) / 1e9; } catch { return null; }
}
const nmCache = {};
function findNm(board) {
  if (board in nmCache) return nmCache[board];
  const base = path.join(CLI_DIR, 'data', 'packages', 'esp32', 'tools');
  // only the compiler folders hold nm (the libs folders hold tens of thousands of headers)
  const bins = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /x32|xtensa/i.test(d)).flatMap((d) => walk(path.join(base, d)).filter((f) => /-nm(\.exe)?$/.test(f))) : [];
  const pref = board === 'cam' ? /xtensa-esp32-elf-nm(\.exe)?$/ : /xtensa-esp32s3-elf-nm(\.exe)?$/;
  nmCache[board] = bins.find((f) => pref.test(f)) || bins.find((f) => /xtensa-esp-elf-nm(\.exe)?$/.test(f)) || null;
  return nmCache[board];
}
if (STATIC_ONLY) {
  const g = freeGb();
  const present = fs.existsSync(CLI) && fs.existsSync(CLI_CFG);
  compileReason = present ? '--static: compile step not requested' : `--static; toolchain not installed (${g === null ? 'free space unknown' : g.toFixed(2) + ' GB free'} on the project drive, install needs >= 5 GB): run node scripts/install-toolchain.mjs, then node scripts/check-firmware.mjs`;
} else if (!fs.existsSync(CLI) || !fs.existsSync(CLI_CFG)) {
  const g = freeGb();
  compileReason = `toolchain not installed in tools/arduino-cli (free space on the project drive: ${g === null ? 'unknown' : g.toFixed(2) + ' GB'}; the install needs >= 5 GB)`;
  compileStatus = 'FAILED';
  check('b', 'B0 arduino-cli toolchain present', false, compileReason);
} else {
  compileStatus = 'PASS';
  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
  // Sketches compile in parallel (a small pool; each arduino-cli also runs a few compiler jobs). arduino-cli
  // 1.6.0 does not reuse a built core across --build-path folders, so every sketch builds its core.
  const POOL = Math.max(1, Number((process.argv.find((a) => a.startsWith('--pool=')) || '--pool=3').slice(7)) || 3);
  const JOBS = 4;
  const tStart = Date.now();
  const run = (args) => new Promise((resolve) => {
    const p = spawn(CLI, args, { cwd: CLI_DIR });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => resolve({ status: -1, out: out + String(e) }));
    p.on('close', (code) => resolve({ status: code, out }));
  });
  const rowsById = {};
  const compileOne = async (s) => {
    const tmpParent = path.join(CLI_DIR, 'tmp-compile');  // outside firmware/, inside the toolchain folder (not AppData)
    fs.mkdirSync(tmpParent, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(tmpParent, 'pip-fw-'));
    const name = sketchName(s);
    const dst = path.join(tmp, name);
    const fqbn = fqbnOf(s);
    const t0 = Date.now();
    try {
      fs.cpSync(path.join(ROOT, s.dir), dst, { recursive: true });
      const throwaway = crypto.randomBytes(18).toString('base64url');  // compile-only, deleted with the temp folder
      if (s.wifi) fs.writeFileSync(path.join(dst, 'secrets.h'), `#pragma once\n#define PIP_AP_PASSPHRASE "${throwaway}"\n`);
      const build = path.join(tmp, 'build');
      const r = await run(['compile', '--config-file', CLI_CFG, '--fqbn', fqbn, '--build-path', build, '--warnings', 'all', '--jobs', String(JOBS), dst]);
      const out = r.out;
      fs.mkdirSync(path.join(ROOT, 'qa', 'fw-compile'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'qa', 'fw-compile', `${s.id}.log`), out.split(tmp).join('<tmp>').split(throwaway).join('<redacted>'));
      const fl = out.match(/Sketch uses (\d+) bytes \((\d+)%\) of program storage space\. Maximum is (\d+) bytes/);
      const ram = out.match(/Global variables use (\d+) bytes \((\d+)%\) of dynamic memory/);
      // Warnings that point at our own files (the temp copy of the sketch folder).
      const ours = out.split(/\r?\n/).filter((l) => l.includes(dst) && /warning:/.test(l)).map((l) => l.split(dst).join(name).trim());
      let fw1 = 'n/a';
      if (r.status === 0) {
        const nm = findNm(s.board);
        const elf = walk(build).find((f) => f.endsWith('.ino.elf'));
        if (nm && elf) {
          const syms = spawnSync(nm, ['--defined-only', elf], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).stdout || '';
          const legacy = /\b(i2c_driver_install|check_i2c_driver_conflict)\b/.test(syms), ng = /\bi2c_new_master_bus\b/.test(syms);
          fw1 = legacy && ng ? 'CONFLICT: both I2C driver generations linked' : `ok (new driver ${ng ? 'linked' : 'absent'}, legacy ${legacy ? 'linked' : 'absent'})`;
        } else fw1 = nm ? 'no ELF found' : 'nm not found';
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      rowsById[s.id] = { id: s.id, board: s.board === 'cam' ? 'camera add-on' : 'brain', fqbn, ok: r.status === 0, flash: fl ? `${fl[1]} B (${fl[2]} % of ${fl[3]})` : '-', ram: ram ? `${ram[1]} B (${ram[2]} %)` : '-', fw1, warn: ours, secs,
        err: r.status === 0 ? '' : out.split(/\r?\n/).filter((l) => /error|Error/.test(l)).slice(0, 4).map((l) => l.split(dst).join(name)).join(' | ') };
      process.stdout.write(`  compiled ${s.id}: ${r.status === 0 ? 'ok' : 'FAILED'} (${secs} s)\n`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });  // this compile's own mkdtemp folder only
    }
  };
  const queue = SKETCHES.filter((s) => !only.length || only.includes(s.id));
  await Promise.all(Array.from({ length: Math.min(POOL, queue.length) }, async () => { while (queue.length) await compileOne(queue.shift()); }));
  for (const s of SKETCHES) {  // report in sketch order
    const row = rowsById[s.id];
    if (!row) continue;
    compileRows.push(row);
    if (!row.ok || row.warn.length || /CONFLICT/.test(row.fw1)) compileStatus = 'FAILED';
    check('b', `B ${s.id} compiles for the ${row.board} with no warnings in our files`, row.ok && row.warn.length === 0 && !/CONFLICT/.test(row.fw1),
      row.ok ? `flash ${row.flash}, RAM ${row.ram}; ELF I2C ${row.fw1}; ${row.warn.length} warning(s)${row.warn.length ? ': ' + row.warn.slice(0, 3).join(' / ') : ''}; ${row.secs} s` : row.err);
  }
  try { fs.rmdirSync(path.join(CLI_DIR, 'tmp-compile')); } catch { /* not empty (something else lives there): leave it */ }
  compileInfo = `${compileRows.length} sketch(es) in ${Math.round((Date.now() - tStart) / 60000)} min, ${POOL} at a time with ${JOBS} compiler jobs each; each build compiles its own core (arduino-cli 1.6.0 keeps no core cache for --build-path builds)`;
  if (only.length) compileReason = `--only=${only.join(',')}: partial compile`;
}

// ================= (c) safety tests =================
const ts = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test-safety.mjs'), '--quiet'], { encoding: 'utf8' });
const tsLine = ((ts.stdout || '') + (ts.stderr || '')).trim().split(/\r?\n/).pop();
check('c', 'C1 scripts/test-safety.mjs', ts.status === 0, tsLine);

// ================= report =================
const failed = results.filter((r) => !r.ok);
const partial = compileReason.startsWith('--only=');
const now = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const toolVer = (() => {
  try { return JSON.parse(read(path.join(ROOT, 'firmware', 'toolchain.json'))); } catch { return null; }
})();
const L = [];
L.push('# Pip firmware - build report');
L.push('');
L.push(`Generated by \`node scripts/check-firmware.mjs${process.argv.slice(2).length ? ' ' + process.argv.slice(2).join(' ') : ''}\` on ${now}. Do not edit by hand. Design rev ${design.meta.rev}.`);
L.push('');
L.push(`- Static checks (a): ${results.filter((r) => r.group === 'a' && r.ok).length}/${results.filter((r) => r.group === 'a').length} pass.`);
L.push(`- Compile (b): **${compileStatus}**${compileReason ? ' - ' + compileReason : ''}.`);
L.push(`- Safety tests (c): ${tsLine}.`);
if (toolVer) L.push(`- Toolchain (firmware/toolchain.json, installed in tools/arduino-cli): arduino-cli ${toolVer.arduinoCli?.version}, ${toolVer.core?.package} ${toolVer.core?.version}; ${toolVer.libraries.map((l) => `${l.name} ${l.version}`).join(', ')}.`);
L.push(`- Brain target (your DevKitC-1): \`${design.firmware.board.fqbn}\``);
L.push(`- Camera add-on target (AI-Thinker ESP32-CAM): \`${design.firmware.camera.fqbn}\` (board defaults: Huge APP partition, QIO, 80 MHz flash, 240 MHz CPU)`);
L.push('- Compiled with `--warnings all`; a warning in our own files counts as a failure. Logs: qa/fw-compile/<sketch>.log.');
if (compileInfo) L.push(`- Compile run: ${compileInfo}.`);
L.push('');
L.push('## Flash and RAM per sketch');
L.push('');
L.push('| Sketch | Board | Compiled | Flash used | Global RAM | ELF I2C drivers (FW-1) |');
L.push('|---|---|---|---|---|---|');
for (const s of SKETCHES) {
  const r = compileRows.find((x) => x.id === s.id);
  const bd = s.board === 'cam' ? 'camera add-on' : 'brain';
  L.push(r ? `| ${s.id} | ${bd} | ${r.ok ? (r.warn.length ? `yes, ${r.warn.length} warning(s)` : 'yes') : 'NO: ' + r.err.replace(/\|/g, '/')} | ${r.flash} | ${r.ram} | ${r.fw1} |`
    : `| ${s.id} | ${bd} | not compiled (${compileStatus === 'SKIPPED' ? 'skipped' : partial ? 'not in --only' : 'toolchain missing'}) | - | - | - |`);
}
L.push('');
L.push('## Checks');
L.push('');
for (const r of results) L.push(`- ${r.ok ? 'PASS' : 'FAIL'} ${r.id}${r.detail ? ': ' + String(r.detail).replace(/\|/g, '/') : ''}`);
L.push('');
fs.writeFileSync(path.join(FW, 'BUILD-REPORT.md'), L.join('\n'));

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id}${r.detail ? '  - ' + r.detail : ''}`);
console.log(`check-firmware: ${results.length - failed.length}/${results.length} checks pass; compile ${compileStatus}${compileReason ? ' (' + compileReason + ')' : ''}`);
process.exit(failed.length || partial ? 1 : 0);
