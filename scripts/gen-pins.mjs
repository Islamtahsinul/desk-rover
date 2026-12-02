#!/usr/bin/env node
// gen-pins.mjs - Pip (DR-1) desk rover firmware headers. Generates, from data/design.json + data/wiring.json (+ the OLED size
// from data/bom-spec.json):
//   firmware/common/pins.h          the brain (the ESP32-S3-DevKitC-1): rover signals, I2C addresses, forbidden GPIOs
//   firmware/common/pip_cam_pins.h  the camera add-on (AI-Thinker ESP32-CAM): its fixed camera pins
//   firmware/common/pip_config.h    shared settings for both boards (Wi-Fi, ports, video, LEDC, protocol, limits)
// then copies every shared header into the sketch folders that need it (Arduino only compiles inside a
// sketch folder). Never hand-edit these files: change the data and run `node scripts/gen-pins.mjs`.
// --check: build in memory and compare with the files on disk (exit 1 if stale); writes nothing.
// Design Rev C: the brain runs no camera (design.cameraPinsS3Cam is empty); the camera add-on is a
// separate board whose pins come from design.firmware.camera.pins.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, COMMON, loadData, readJson, writeIfChanged, syncCommon, cNum, cStr, ipOctets } from './fw-lib.mjs';

const RUN_DATE = '2026-11-30';
export const FW_VERSION = '1.1.0';

// Camera add-on pin roles, in the order of camera_pins.h. Key = design.firmware.camera.pins field,
// value = the upstream macro stem (<STEM>_GPIO_NUM) and our macro (PIN_CAM_<NAME>).
export const CAM_ROLES = [
  ['pwdn', 'PWDN', 'PWDN'], ['reset', 'RESET', 'RESET'], ['xclk', 'XCLK', 'XCLK'], ['siod', 'SIOD', 'SIOD'], ['sioc', 'SIOC', 'SIOC'],
  ['y9', 'Y9', 'Y9'], ['y8', 'Y8', 'Y8'], ['y7', 'Y7', 'Y7'], ['y6', 'Y6', 'Y6'], ['y5', 'Y5', 'Y5'], ['y4', 'Y4', 'Y4'], ['y3', 'Y3', 'Y3'], ['y2', 'Y2', 'Y2'],
  ['vsync', 'VSYNC', 'VSYNC'], ['href', 'HREF', 'HREF'], ['pclk', 'PCLK', 'PCLK'], ['flashLed', 'LED', 'FLASH_LED'],
];
// The upstream map the design cites (design.firmware.camera.pinsSource). The saved copy is always
// checked; the copy inside the installed core is checked too once the toolchain is installed.
export const UPSTREAM_CAMERA_PINS = [
  'research/raw/raw.githubusercontent.com/arduino-esp32-3.3.13/camera_pins.h',
  'tools/arduino-cli/data/packages/esp32/hardware/esp32/3.3.13/libraries/ESP32/examples/Camera/CameraWebServer/camera_pins.h',
];
const UPSTREAM_MODEL = 'CAMERA_MODEL_AI_THINKER';

// Soft-AP DHCP pool of arduino-esp32 3.3.13 when softAPConfig() gets no lease start: AP + 1 .. AP + 11
// (libraries/Network/src/NetworkInterface.cpp: dhcp start = ap_ipaddr + 1, lease.end_ip = start + 10).
const DHCP_POOL_FIRST = 1, DHCP_POOL_LAST = 11;

// arduino-esp32 wifi_power_t names (WiFiGeneric.h) for the dBm values the design may ask for.
const TX_POWER = { 21: 'WIFI_POWER_21dBm', 20.5: 'WIFI_POWER_20_5dBm', 20: 'WIFI_POWER_20dBm', 19.5: 'WIFI_POWER_19_5dBm', 19: 'WIFI_POWER_19dBm', 18.5: 'WIFI_POWER_18_5dBm', 17: 'WIFI_POWER_17dBm', 15: 'WIFI_POWER_15dBm', 13: 'WIFI_POWER_13dBm', 11: 'WIFI_POWER_11dBm', 8.5: 'WIFI_POWER_8_5dBm', 7: 'WIFI_POWER_7dBm', 5: 'WIFI_POWER_5dBm', 2: 'WIFI_POWER_2dBm' };
const FRAME_SIZES = { QQVGA: [160, 120], QVGA: [320, 240], CIF: [400, 296], HVGA: [480, 320], VGA: [640, 480], SVGA: [800, 600] };
const S3_LEDC_CHANNELS = 8;  // ESP32-S3: 8 LEDC channels (one speed mode)

function fail(msg) { throw new Error(`gen-pins: ${msg}`); }

export function checkPinData({ design, wiring }) {
  const problems = [];
  const forb = new Set(design.forbiddenGpio);
  const aliases = wiring.netAliases || {};
  const canon = (n) => { let x = n; for (let i = 0; i < 5 && aliases[x]; i++) x = aliases[x]; return x; };
  const seenGpio = new Map();
  const brainConns = wiring.connections.filter((c) => /^brain\.GPIO\d+$/.test(c.from) || /^brain\.GPIO\d+$/.test(c.to));
  if ((design.cameraPinsS3Cam || []).length) problems.push('design.cameraPinsS3Cam is not empty: Rev C firmware has no camera on the brain (update gen-pins.mjs first)');
  for (const m of design.pinMap) {
    if (m.firmwareName !== `PIN_${m.signal}`) problems.push(`${m.signal}: firmwareName ${m.firmwareName} is not PIN_${m.signal}`);
    if (m.brainPin !== `brain.GPIO${m.gpio}`) problems.push(`${m.signal}: brainPin ${m.brainPin} does not name GPIO${m.gpio}`);
    if (forb.has(m.gpio)) problems.push(`${m.signal}: GPIO${m.gpio} is forbidden`);
    if (seenGpio.has(m.gpio)) problems.push(`GPIO${m.gpio} used by ${seenGpio.get(m.gpio)} and ${m.signal}`);
    seenGpio.set(m.gpio, m.signal);
    const conns = brainConns.filter((c) => c.from === m.brainPin || c.to === m.brainPin);
    if (conns.length !== 1) problems.push(`${m.signal}: wiring has ${conns.length} connections on ${m.brainPin} (want 1)`);
    for (const c of conns) {
      if (canon(c.net) !== canon(m.bbNode)) problems.push(`${m.signal}: wiring net ${c.net} != pinMap bbNode ${m.bbNode}`);
      if (String(c.tag) !== String(m.gpio)) problems.push(`${m.signal}: wiring tag "${c.tag}" != GPIO number ${m.gpio}`);
    }
    const b = m.boardPos?.brain, k = m.boardPos?.devkitc;
    if (!b || !k || b.header !== k.header || b.posFromUsb !== k.posFromUsb) problems.push(`${m.signal}: brain and devkitc header positions differ`);
    if (m.adc && !/^ADC1_CH\d+$/.test(m.adc)) problems.push(`${m.signal}: ADC ${m.adc} is not on ADC1 (ADC2 does not work with Wi-Fi)`);
  }
  for (const c of brainConns) {
    const pin = /^brain\.GPIO\d+$/.test(c.from) ? c.from : c.to;
    if (!design.pinMap.some((m) => m.brainPin === pin)) problems.push(`wiring ${c.id} uses ${pin} which has no pinMap entry`);
  }
  const sda = design.pinMap.find((m) => m.signal === 'I2C_SDA'), scl = design.pinMap.find((m) => m.signal === 'I2C_SCL');
  if (!sda || !scl || sda.gpio !== design.i2c.sdaGpio || scl.gpio !== design.i2c.sclGpio) problems.push('pinMap I2C pins differ from design.i2c');
  const devs = (design.i2c.devices || []).map((d) => d.partId).sort().join(',');
  if (devs !== 'oled,tof') problems.push(`design.i2c.devices are {${devs}}, the Rev C brain firmware expects exactly the OLED and the ToF`);
  return problems;
}

// Camera add-on pins: complete role set, equal to design.cameraBoard.reservedGpio, flash LED as designed,
// and identical to the upstream CAMERA_MODEL_AI_THINKER block (saved copy + installed core copy).
export function checkCameraPins({ design }) {
  const problems = [];
  const cam = design.firmware.camera || {};
  const pins = cam.pins || {};
  for (const [k] of CAM_ROLES) if (!Number.isInteger(pins[k])) problems.push(`firmware.camera.pins.${k} missing`);
  const extra = Object.keys(pins).filter((k) => !CAM_ROLES.some(([r]) => r === k));
  if (extra.length) problems.push(`firmware.camera.pins has unknown roles ${extra.join(', ')}`);
  const used = CAM_ROLES.map(([k]) => pins[k]).filter((g) => g >= 0);
  if (new Set(used).size !== used.length) problems.push('a camera add-on GPIO is used twice');
  const want = [...(design.cameraBoard?.reservedGpio || [])].sort((a, b) => a - b).join(',');
  const got = [...new Set(used)].sort((a, b) => a - b).join(',');
  if (want !== got) problems.push(`camera pins {${got}} != design.cameraBoard.reservedGpio {${want}}`);
  if (pins.flashLed !== cam.flashLedGpio) problems.push(`firmware.camera.pins.flashLed ${pins.flashLed} != flashLedGpio ${cam.flashLedGpio}`);
  let checked = 0;
  for (const rel of UPSTREAM_CAMERA_PINS) {
    const up = path.join(ROOT, rel);
    if (!fs.existsSync(up)) continue;
    const txt = fs.readFileSync(up, 'utf8');
    const blk = txt.split(/#elif defined\(|#if defined\(/).find((b) => b.startsWith(UPSTREAM_MODEL));
    if (!blk) { problems.push(`${rel}: no ${UPSTREAM_MODEL} block`); continue; }
    checked++;
    for (const [k, stem] of CAM_ROLES) {
      const mm = blk.match(new RegExp(`#define\\s+${stem}_GPIO_NUM\\s+(-?\\d+)`));
      if (!mm || Number(mm[1]) !== pins[k]) problems.push(`camera ${k}: ${rel} says ${mm ? mm[1] : 'nothing'}, design says ${pins[k]}`);
    }
  }
  if (!checked) problems.push('no upstream camera_pins.h found to check the AI-Thinker map against (install the toolchain first: node scripts/install-toolchain.mjs)');
  return problems;
}

export function buildPins(data) {
  const { design, wiring } = data;
  const problems = checkPinData(data);
  if (problems.length) fail('pin data problems:\n  - ' + problems.join('\n  - '));
  const L = [];
  L.push('// pins.h - GENERATED by scripts/gen-pins.mjs. DO NOT EDIT: change data/design.json or data/wiring.json and re-run.');
  L.push(`// Pip (DR-1) design rev ${design.meta.rev}, ${RUN_DATE}.`);
  L.push('// Pip\'s brain: your ESP32-S3-DevKitC-1 N16R8. Source: design.pinMap (checked against every brain.GPIO* jumper');
  L.push('// in wiring.json), design.i2c, design.forbiddenGpio. The camera add-on has its own pins: pip_cam_pins.h.');
  L.push('#pragma once');
  L.push('');
  L.push('// ---- Rover signals ----');
  for (const m of design.pinMap) {
    const c = wiring.connections.find((x) => x.from === m.brainPin || x.to === m.brainPin);
    L.push(`#define ${m.firmwareName.padEnd(18)} ${String(m.gpio).padEnd(3)} // ${m.dir}${m.adc ? ' ' + m.adc : ''}; ${m.brainPin} -> ${m.to} (${c.id}, net ${c.net}); header ${m.boardPos.brain.header} pos ${m.boardPos.brain.posFromUsb} from USB; tag "${c.tag}"`);
  }
  L.push('');
  L.push(`#define PIP_ROVER_PIN_COUNT ${design.pinMap.length}`);
  L.push(`#define PIP_ROVER_PINS { ${design.pinMap.map((m) => m.firmwareName).join(', ')} }`);
  L.push('');
  L.push('// ---- I2C devices on GPIO ' + design.i2c.sdaGpio + '/' + design.i2c.sclGpio + ' (design.i2c.devices) ----');
  const addr = (pid) => { const d = design.i2c.devices.find((x) => x.partId === pid); if (!d) fail(`no i2c device ${pid}`); return d.addr; };
  L.push(`#define PIP_I2C_ADDR_OLED   ${addr('oled')} // SSD1306`);
  L.push(`#define PIP_I2C_ADDR_TOF    ${addr('tof')} // VL53L0X`);
  L.push('');
  L.push('// ---- Never used (design.forbiddenGpio: strapping, USB, octal PSRAM, UART0, onboard RGB LED) ----');
  L.push(`#define PIP_FORBIDDEN_GPIO_COUNT ${design.forbiddenGpio.length}`);
  L.push(`#define PIP_FORBIDDEN_GPIO { ${design.forbiddenGpio.join(', ')} }`);
  L.push('');
  L.push('// Compile-time guard: no rover pin is a forbidden pin, and no pin is used twice.');
  L.push('namespace pip_pins_check {');
  L.push('constexpr int forbidden[] = PIP_FORBIDDEN_GPIO;');
  L.push('constexpr int rover[] = PIP_ROVER_PINS;');
  L.push('constexpr bool inList(int g, const int* l, int n) { return n > 0 && (l[0] == g || inList(g, l + 1, n - 1)); }');
  L.push('constexpr bool roverOk(int i) { return i >= PIP_ROVER_PIN_COUNT || (!inList(rover[i], forbidden, PIP_FORBIDDEN_GPIO_COUNT) && !inList(rover[i], rover + i + 1, PIP_ROVER_PIN_COUNT - i - 1) && roverOk(i + 1)); }');
  L.push('static_assert(roverOk(0), "pins.h: a rover pin is forbidden or used twice");');
  L.push('}  // namespace pip_pins_check');
  L.push('');
  return L.join('\n');
}

export function buildCamPins(data) {
  const { design } = data;
  const problems = checkCameraPins(data);
  if (problems.length) fail('camera add-on pin problems:\n  - ' + problems.join('\n  - '));
  const cam = design.firmware.camera;
  const L = [];
  L.push('// pip_cam_pins.h - GENERATED by scripts/gen-pins.mjs from data/design.json firmware.camera.pins. DO NOT EDIT.');
  L.push(`// Pip (DR-1) design rev ${design.meta.rev}, ${RUN_DATE}.`);
  L.push(`// The camera add-on: ${cam.board}.`);
  L.push(`// These pins are fixed by the board. Source: ${cam.pinsSource}.`);
  L.push("// Pin map for the AI-Thinker ESP32-CAM, as published in Espressif's arduino-esp32 CameraWebServer example (camera_pins.h).");
  L.push('// Checked against design.cameraBoard.reservedGpio and the upstream ' + UPSTREAM_MODEL + ' block. Used only by pip-cam-planc.');
  L.push('#pragma once');
  L.push('');
  for (const [k, , name] of CAM_ROLES) {
    const note = k === 'flashLed' ? 'white flash LED: ' + cam.flashLed : (cam.pins[k] < 0 ? 'not wired on this board' : '');
    L.push(`#define PIN_CAM_${name.padEnd(9)} ${note ? String(cam.pins[k]).padEnd(3) + ' // ' + note : cam.pins[k]}`);
  }
  const used = CAM_ROLES.map(([k]) => cam.pins[k]).filter((g) => g >= 0);
  L.push('');
  L.push(`#define PIP_CAM_PIN_COUNT ${used.length}`);
  L.push(`#define PIP_CAM_PINS { ${used.join(', ')} }`);
  L.push('');
  return L.join('\n');
}

export function buildConfig(data) {
  const { design } = data;
  const fw = design.firmware;
  const cam = fw.camera;
  const bom = readJson('data/bom-spec.json');
  const oledLine = bom.lines.find((l) => l.lineId === 'oled');
  const oledSize = (oledLine?.mustMatch || []).map((s) => String(s).match(/^(\d+)\s*x\s*(\d+)$/)).find(Boolean);
  if (!oledSize) fail('no "W x H" OLED size in bom-spec oled.mustMatch');
  const tx = TX_POWER[fw.ap.txPowerDbm];
  if (!tx) fail(`no wifi_power_t for ${fw.ap.txPowerDbm} dBm`);
  if (!cam || !cam.cameraAddOn) fail('design.firmware.camera (the camera add-on) is missing');
  const camTx = TX_POWER[cam.txPowerDbm];
  if (!camTx) fail(`no wifi_power_t for camera ${cam.txPowerDbm} dBm`);
  const fs_ = FRAME_SIZES[fw.stream.frameSize];
  if (!fs_ || fs_[0] !== fw.stream.widthPx || fs_[1] !== fw.stream.heightPx) fail(`stream frame size ${fw.stream.frameSize} != ${fw.stream.widthPx}x${fw.stream.heightPx}`);
  // The camera add-on serves the stream: its own fields must agree with firmware.stream / ports.
  const same = [['frameSize', cam.frameSize, fw.stream.frameSize], ['jpegQuality', cam.jpegQuality, fw.stream.jpegQuality], ['maxFps', cam.maxFps, fw.stream.maxFps],
    ['fbCount', cam.fbCount, fw.stream.fbCount], ['fbLocation', cam.fbLocation, fw.stream.fbLocation], ['streamPort', cam.streamPort, fw.ports.stream], ['streamPath', cam.streamPath, fw.ports.streamPath],
    ['ip', cam.ip, fw.planC.cameraIp], ['cameraBoard.ip', design.cameraBoard?.ip, cam.ip]];
  for (const [k, a, b] of same) if (a !== b) fail(`firmware.camera.${k} (${a}) != ${b}`);
  if (!Number.isInteger(cam.xclkHz) || cam.xclkHz < 6e6 || cam.xclkHz > 24e6) fail(`camera XCLK ${cam.xclkHz} Hz outside the OV2640 6-24 MHz window`);
  if (!/^esp32:esp32:esp32cam(:|$)/.test(cam.fqbn)) fail(`camera FQBN ${cam.fqbn} is not the AI Thinker ESP32-CAM`);
  if (!/^esp32:esp32:esp32s3(:|$)/.test(fw.board.fqbn)) fail(`brain FQBN ${fw.board.fqbn} is not an ESP32-S3`);
  const mch = fw.ledc.motors.channels;
  if (mch.length !== 4) fail('need 4 motor LEDC channels');
  const chans = [...mch, fw.ledc.buzzer.channel];
  if (chans.some((c) => !Number.isInteger(c) || c < 0 || c >= S3_LEDC_CHANNELS)) fail('LEDC channel missing or out of range');
  if (new Set(chans).size !== chans.length) fail('LEDC channels overlap');
  if (fw.ledc.camera.channel !== null || fw.ledc.camera.timer !== null) fail('design.firmware.ledc.camera is set: Rev C brain firmware runs no camera');
  if (fw.i2c.sdaGpio !== design.i2c.sdaGpio || fw.i2c.sclGpio !== design.i2c.sclGpio) fail('firmware.i2c pins differ from design.i2c');
  const ip = ipOctets(fw.ap.ip), cip = ipOctets(cam.ip);
  if (ip.slice(0, 3).join('.') !== cip.slice(0, 3).join('.')) fail('camera IP is not on the AP subnet');
  if (cip[3] >= ip[3] + DHCP_POOL_FIRST && cip[3] <= ip[3] + DHCP_POOL_LAST) fail('camera IP is inside the soft-AP DHCP pool');
  if (cip[3] === ip[3] || cip[3] === 0 || cip[3] === 255) fail('camera IP clashes with the AP or is a network/broadcast address');
  if (fw.ap.maxStations < 2) fail('ap.maxStations must count the phone and the camera add-on');
  const sec = fw.secrets;
  if (sec.minLength < 8 || sec.maxLength > 63) fail('secrets length window must be inside WPA2 8..63');
  if (fw.protocol.driveHz * design.safety.commandTimeoutMs / 1000 < 3) fail('drive rate gives fewer than 3 commands per timeout window');
  const L = [];
  L.push('// pip_config.h - GENERATED by scripts/gen-pins.mjs from data/design.json (firmware, i2c) and data/bom-spec.json (OLED size). DO NOT EDIT.');
  L.push(`// Pip (DR-1) design rev ${design.meta.rev}, ${RUN_DATE}. Shared by both boards: the brain and the camera add-on.`);
  L.push('#pragma once');
  L.push('');
  L.push(`#define PIP_FW_VERSION ${cStr(FW_VERSION + '-rev' + design.meta.rev)}`);
  L.push(`#define PIP_DESIGN_REV ${cStr(design.meta.rev)}`);
  L.push(`#define PIP_BRAND ${cStr(design.meta.brand)}`);
  L.push(`#define PIP_NAME ${cStr(design.meta.name)}`);
  L.push(`#define PIP_FQBN ${cStr(fw.board.fqbn)} // brain compile target (docs/IDE-Settings.md)`);
  L.push(`#define PIP_CAM_FQBN ${cStr(cam.fqbn)} // camera add-on compile target`);
  L.push('');
  L.push('// ---- Pip\'s own access point (design.firmware.ap) - WPA2 is the only gate; the passphrase lives in secrets.h ----');
  L.push(`#define PIP_AP_SSID ${cStr(fw.ap.ssidDefault)}`);
  L.push(`#define PIP_AP_SECURITY ${cStr(fw.ap.security)}`);
  L.push(`#define PIP_AP_CHANNEL ${fw.ap.channel}`);
  L.push(`#define PIP_AP_MAX_STATIONS ${fw.ap.maxStations} // your phone + the camera add-on`);
  L.push(`#define PIP_AP_HIDDEN ${fw.ap.hidden ? 1 : 0}`);
  L.push(`#define PIP_AP_TX_POWER ${tx}`);
  L.push(`#define PIP_AP_TX_POWER_DBM ${cNum(fw.ap.txPowerDbm)}`);
  L.push(`#define PIP_AP_IP ${ip.join(', ')}`);
  L.push(`#define PIP_AP_IP_STR ${cStr(fw.ap.ip)}`);
  L.push('#define PIP_AP_NETMASK 255, 255, 255, 0 // soft-AP /24 (ESP32 default)');
  L.push('');
  L.push('// ---- Camera add-on (design.firmware.camera): a Wi-Fi station on Pip\'s AP only, at a fixed address ----');
  L.push(`#define PIP_CAM_IP ${cip.join(', ')}`);
  L.push(`#define PIP_CAM_IP_STR ${cStr(cam.ip)} // outside the soft-AP DHCP pool (.${ip[3] + DHCP_POOL_FIRST} to .${ip[3] + DHCP_POOL_LAST})`);
  L.push(`#define PIP_CAM_TX_POWER ${camTx}`);
  L.push(`#define PIP_CAM_TX_POWER_DBM ${cNum(cam.txPowerDbm)}`);
  L.push(`#define PIP_CAM_XCLK_HZ ${cam.xclkHz} // ${cam.xclkNote}`);
  L.push('');
  L.push('// ---- Ports (design.firmware.ports): the page on the brain, the video on the camera add-on ----');
  L.push(`#define PIP_HTTP_PORT ${fw.ports.http}`);
  L.push(`#define PIP_WS_PATH ${cStr(fw.ports.wsPath)}`);
  L.push(`#define PIP_STREAM_PORT ${fw.ports.stream}`);
  L.push(`#define PIP_STREAM_PATH ${cStr(fw.ports.streamPath)}`);
  L.push('');
  L.push('// ---- Video (design.firmware.stream = design.firmware.camera) ----');
  L.push(`#define PIP_STREAM_FRAMESIZE FRAMESIZE_${fw.stream.frameSize}`);
  L.push(`#define PIP_STREAM_W ${fw.stream.widthPx}`);
  L.push(`#define PIP_STREAM_H ${fw.stream.heightPx}`);
  L.push(`#define PIP_STREAM_JPEG_QUALITY ${fw.stream.jpegQuality}`);
  L.push(`#define PIP_STREAM_MAX_FPS ${fw.stream.maxFps}`);
  L.push(`#define PIP_STREAM_FB_COUNT ${fw.stream.fbCount}`);
  L.push(`#define PIP_STREAM_FB_IN_PSRAM ${/psram/i.test(fw.stream.fbLocation) ? 1 : 0}`);
  L.push(`#define PIP_STREAM_STOPS_WHEN_HIDDEN ${fw.stream.stopsWhenHidden ? 1 : 0}`);
  L.push('');
  L.push('// ---- I2C on the brain (design.firmware.i2c / design.i2c): one bus, one lock, OLED + ToF only ----');
  L.push(`#define PIP_I2C_PORT ${fw.i2c.port}`);
  L.push(`#define PIP_I2C_HZ ${fw.i2c.hz}`);
  L.push(`#define PIP_I2C_HZ_FAST ${fw.i2c.hzIfBenchPasses} // only after the pip-bench fast-bus test passes (service page switch)`);
  L.push('');
  L.push('// ---- LEDC channels on the brain (design.firmware.ledc). arduino-esp32 3.3.x picks the TIMER itself (it');
  L.push('// shares one timer between channels with the same frequency): pip-body checks at boot that the motors');
  L.push('// run at PIP_MOTOR_PWM_HZ and do not share the beeper\'s timer (fault pwm-clash). ----');
  ['AIN1', 'AIN2', 'BIN1', 'BIN2'].forEach((n, i) => L.push(`#define PIP_LEDC_CH_MOTOR_${n} ${mch[i]}`));
  L.push(`#define PIP_MOTOR_PWM_HZ ${fw.ledc.motors.freqHz}`);
  L.push(`#define PIP_MOTOR_PWM_BITS ${fw.ledc.motors.resolutionBits}`);
  L.push(`#define PIP_LEDC_CH_BUZZER ${fw.ledc.buzzer.channel}`);
  L.push('');
  L.push('// ---- Phone protocol (design.firmware.protocol) ----');
  L.push(`#define PIP_DRIVE_HZ ${fw.protocol.driveHz}`);
  L.push(`#define PIP_TELEMETRY_HZ ${fw.protocol.telemetryHz}`);
  L.push('');
  L.push('// ---- Secrets (design.firmware.secrets): WPA2 passphrase length window ----');
  L.push(`#define PIP_SECRET_MIN_LEN ${sec.minLength}`);
  L.push(`#define PIP_SECRET_MAX_LEN ${sec.maxLength}`);
  L.push('');
  L.push('// ---- Face (design.firmware.face) ----');
  L.push(`#define PIP_OLED_W ${oledSize[1]}`);
  L.push(`#define PIP_OLED_H ${oledSize[2]}`);
  L.push(`#define PIP_FACE_FPS ${fw.face.frameRateFps}`);
  L.push(`#define PIP_FACE_ROTATE180 ${fw.face.rotate180 ? 1 : 0}`);
  L.push('');
  L.push('// ---- Stage numbers used by pip-bench and the bring-up sketches (design.safety, design.build, design.checks) ----');
  L.push(`#define PIP_EDGE_HEIGHT_MM ${design.safety.edge.heightMm} // sensor face above the desk`);
  L.push(`#define PIP_EDGE_HEIGHT_MIN_MM ${design.checks['edge-height'].min}`);
  L.push(`#define PIP_EDGE_HEIGHT_MAX_MM ${design.checks['edge-height'].max}`);
  L.push(`#define PIP_LIFT_TEST_MM ${design.build.liftTestMm} // lift test height`);
  L.push(`#define PIP_RAIL_PAGE_ERROR_V ${cNum(design.checks['rail-page-error'].max)} // page vs meter before calibration`);
  L.push(`#define PIP_TOF_CHECK_MIN_MM ${design.checks['tof-150'].min} // s6-tof window at the slow-down distance`);
  L.push(`#define PIP_TOF_CHECK_MAX_MM ${design.checks['tof-150'].max}`);
  L.push(`#define PIP_BENCH_STAYS_ON_MIN ${design.checks['bank-stays-on'].min} // minutes the bank must stay on (s0-bank-on)`);
  L.push(`#define PIP_VIDEO_MIN_FPS ${design.checks['video-fps'].min} // s8-video`);
  L.push('');
  return L.join('\n');
}

export function outputs(data) {
  return [['pins.h', buildPins(data)], ['pip_cam_pins.h', buildCamPins(data)], ['pip_config.h', buildConfig(data)]];
}

function main() {
  const check = process.argv.includes('--check');
  const data = loadData();
  const outs = outputs(data).map(([n, t]) => [path.join(COMMON, n), t]);
  if (check) {
    let stale = 0;
    for (const [f, t] of outs) if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== t) { console.log(`STALE ${path.relative(ROOT, f)}`); stale++; }
    console.log(stale ? `gen-pins --check: ${stale} stale file(s)` : 'gen-pins --check: up to date');
    process.exit(stale ? 1 : 0);
  }
  for (const [f, t] of outs) console.log(`${writeIfChanged(f, t) ? 'wrote' : 'same '} ${path.relative(ROOT, f)}`);
  const copied = syncCommon();
  console.log(`synced ${copied.length} shared file copies into the sketch folders`);
}

if (process.argv[1]?.endsWith('gen-pins.mjs')) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
