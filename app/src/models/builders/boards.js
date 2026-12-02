// Circuit boards and modules: the ESP32-S3-DevKitC-1 (brain), TCRT5000 edge sensors, VL53L0X, the OLED, the HW-627
// DRV8833 driver, the ESP32-CAM-MB and the ESP32-CAM. Node-safe.
// Pin positions always come from part.pins[].local (the wires end there). Where the data puts header pins outside a
// part's box (the OLED and ToF headers pass through the head), Model sends those primitives to the noPick mesh.

import { Model } from '../kit/model.js';
import { prim, prismGeometry, basisMatrix, circleRing, roundRectRing, shade } from '../kit/geo.js';
import { patchUV } from '../kit/atlas.js';
import { screwHead } from './fixings.js';

export const PITCH = 2.54;
const GOLD = '#D4AF37', BLACK = '#161616', SOLDER = '#C9CCD1', TAPE = '#E9E2CF';

/** Flat board (PCB) in the local xz plane: rounded outline, optional holes, thickness t, bottom at y0. */
function pcbXZ(m, w, d, t, y0, colour, { r = 0.6, holes = [], at = [0, 0] } = {}) {
  const g = prismGeometry(roundRectRing(at[0], at[1], w, d, r, 3), holes.map(([x, z, dia]) => circleRing(x, z, dia / 2, 12)), t);
  m.add(g, { matrix: basisMatrix([0, y0, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0]), colour, finish: 'pcb' });
}
/** Flat board in the local xy plane (faces +z): back face at z0. */
function pcbXY(m, w, h, t, z0, colour, { r = 0.6, holes = [], at = [0, 0] } = {}) {
  const g = prismGeometry(roundRectRing(at[0], at[1], w, h, r, 3), holes.map(([x, y, dia]) => circleRing(x, y, dia / 2, 12)), t);
  m.add(g, { matrix: basisMatrix([0, 0, z0], [1, 0, 0], [0, 1, 0], [0, 0, 1]), colour, finish: 'pcb' });
}
/** Square header pin from a to b (local points, axis-aligned). */
function pin(m, a, b, colour = GOLD, w = 0.64) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  const ax = Math.abs(d[0]) > Math.abs(d[1]) && Math.abs(d[0]) > Math.abs(d[2]) ? 0 : Math.abs(d[1]) > Math.abs(d[2]) ? 1 : 2;
  const s = [w, w, w]; s[ax] = len;
  m.add(prim.box(...s), { at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], colour, finish: 'gold' });
}
const solderCone = (m, at, dirY = 1, r = 0.75) => m.add(prim.cyl(r, 0.55, 'y', 10, { rTop: 0.34 }), { at: [at[0], at[1] + dirY * 0.27, at[2]], rot: dirY < 0 ? [180, 0, 0] : [0, 0, 0], colour: SOLDER, finish: 'solder' });
const chip = (m, w, h, d, at, colour = '#1A1A1A') => m.add(prim.box(w, h, d), { at, colour, finish: 'satin' });
const smd = (m, at, colour = '#7A6A55', w = 1.6, d = 0.8) => m.add(prim.box(w, 0.5, d), { at, colour, finish: 'satin' });

// ---------------------------------------------------------------- ESP32-S3-DevKitC-1 (the brain)
/**
 * Pins DOWN (jumpers push on from below), component side up, USB end and antenna end from the pin numbering
 * (pos 1 = the USB end). Both 22-pin header rows are drawn (positions fitted to the data pins).
 */
export function buildDevKitC(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const tipY = pins.length ? pins[0].local[1] : -sy / 2;
  const plasticH = 2.5, pinLen = 6;
  const pcb0 = tipY + pinLen + plasticH, pcbT = 1.6, pcb1 = pcb0 + pcbT;
  const pcbColour = part.colour || '#123B6B';
  // header rows: x per header, z = a + b * pos (fit), count = the highest position
  const rows = {};
  for (const p of pins) if (p.header && Number.isInteger(p.pos)) (rows[p.header] = rows[p.header] || []).push(p);
  const rowList = Object.entries(rows).map(([h, list]) => {
    const n = list.length;
    const mx = list.reduce((a, p) => a + p.pos, 0) / n, mz = list.reduce((a, p) => a + p.local[2], 0) / n;
    const b = n > 1 ? list.reduce((a, p) => a + (p.pos - mx) * (p.local[2] - mz), 0) / list.reduce((a, p) => a + (p.pos - mx) ** 2, 0) : PITCH;
    return { header: h, x: list[0].local[0], a: mz - b * mx, b, count: Math.max(...list.map((p) => p.pos)) };
  });
  const usbSign = rowList.length ? -Math.sign(rowList[0].b) || -1 : -1; // pos 1 = USB end
  pcbXZ(m, sx, sz, pcbT, pcb0, pcbColour, { r: 1 });
  for (const r of rowList) {
    const z0 = r.a + r.b * 1, z1 = r.a + r.b * r.count;
    const zc = (z0 + z1) / 2, len = Math.abs(z1 - z0) + PITCH;
    m.add(prim.box(PITCH, plasticH, len), { at: [r.x, pcb0 - plasticH / 2, zc], colour: BLACK, finish: 'matte' });
    for (let k = 1; k <= r.count; k++) {
      const z = r.a + r.b * k;
      pin(m, [r.x, tipY, z], [r.x, pcb0 - plasticH, z]);
      pin(m, [r.x, pcb1, z], [r.x, pcb1 + 1.0, z]);
      solderCone(m, [r.x, pcb1, z]);
    }
  }
  const usbEnd = usbSign * sz / 2, antEnd = -usbEnd;
  // module: ESP32-S3-WROOM-1 at the antenna end (18 x 25.5 mm), shield can and the PCB antenna
  const modW = Math.min(18, sx - 6), modL = Math.min(25.5, sz * 0.42);
  const modZ = antEnd - Math.sign(antEnd) * modL / 2;
  m.add(prim.box(modW, 0.8, modL), { at: [0, pcb1 + 0.4, modZ], colour: '#202326', finish: 'pcb' });
  const canL = modL * 0.7, canZ = antEnd - Math.sign(antEnd) * (modL - canL / 2 - 0.6);
  m.add(prim.rbox(modW - 2, 2.3, canL, 0.25, 1), { at: [0, pcb1 + 0.8 + 1.15, canZ], colour: '#C9CDD2', finish: 'metal' });
  m.add(prim.quad(modW - 4, canL * 0.62), { rot: [-90, 0, 0], at: [0, pcb1 + 3.12, canZ], colour: '#FFFFFF', finish: 'metal', uv: { region: 'modS3', fn: patchUV(part, [0, pcb1 + 3.12, canZ], [0, 1, 0], modW - 4, canL * 0.62) } });
  // antenna meander (gold) on the module end
  const antZ = antEnd - Math.sign(antEnd) * 2.4;
  for (let i = 0; i < 6; i++) m.add(prim.box(0.45, 0.05, 2.6), { at: [-modW / 2 + 3 + i * (modW - 6) / 5, pcb1 + 0.83, antZ], colour: '#B8963E', finish: 'gold' });
  m.add(prim.box(modW - 6, 0.05, 0.45), { at: [0, pcb1 + 0.83, antZ + Math.sign(antEnd) * 1.1], colour: '#B8963E', finish: 'gold' });
  // two USB-C sockets at the USB end
  for (const x of [-sx * 0.22, sx * 0.22]) {
    m.add(prim.rbox(8.9, 3.5, 7.3, 1.4, 2), { at: [x, pcb1 + 1.75, usbEnd - Math.sign(usbEnd) * 3.65], colour: '#C9CDD2', finish: 'metal' });
    m.add(prim.rbox(7.4, 2.0, 0.6, 0.8, 2), { at: [x, pcb1 + 1.75, usbEnd - Math.sign(usbEnd) * 0.25], colour: '#0C0C0C', finish: 'matte' });
  }
  // BOOT and RESET buttons, the power LED (lit), the RGB LED, regulator and USB bridge chip
  for (const x of [-6.2, 6.2]) {
    m.add(prim.box(3.6, 1.4, 2.8), { at: [x, pcb1 + 0.7, usbEnd - Math.sign(usbEnd) * 10.5], colour: '#D9D9D9', finish: 'metal' });
    m.add(prim.cyl(0.8, 0.6, 'y', 12), { at: [x, pcb1 + 1.7, usbEnd - Math.sign(usbEnd) * 10.5], colour: '#202020', finish: 'matte' });
  }
  m.add(prim.box(1.6, 0.6, 0.8), { at: [3.2, pcb1 + 0.3, usbEnd - Math.sign(usbEnd) * 14.5], colour: '#FF3A2A', finish: 'led', glow: 'red' });
  m.add(prim.box(2.2, 0.9, 2.2), { at: [-3, pcb1 + 0.45, usbEnd - Math.sign(usbEnd) * 15.5], colour: '#F4F4F4', finish: 'satin' });
  chip(m, 6.5, 1.6, 3.5, [0, pcb1 + 0.8, usbEnd - Math.sign(usbEnd) * 19], '#1C1C1C');
  chip(m, 4, 0.9, 4, [-5, pcb1 + 0.45, usbEnd - Math.sign(usbEnd) * 20.5], '#1C1C1C');
  for (let i = 0; i < 6; i++) smd(m, [5 - (i % 3) * 1.6, pcb1 + 0.25, usbEnd - Math.sign(usbEnd) * (16.5 + Math.floor(i / 3) * 1.6)], i % 2 ? '#3B3B3B' : '#8C7A5E', 1.0, 0.5);
  return m.build();
}

// ---------------------------------------------------------------- TCRT5000 edge sensor module
/** Sensor head at the end away from the header, on the underside, in its black heat-shrink shroud. */
export function buildTcrt(part, palette, mountGapMm = 0, plateT = 0) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const hdr = pins.length ? Math.sign(pins[0].local[0]) || 1 : 1; // header end (+1 = local +x)
  const pinY = pins.length ? pins[0].local[1] : 0;
  const pinTip = pins.length ? pins[0].local[0] : hdr * sx / 2;
  const plastic = 2.5;
  const pcbTop = pinY - 1.25, pcbT = 1.6, pcb0 = pcbTop - pcbT;
  const pcbEnd = pinTip - hdr * 4.0;
  const pcbLen = Math.abs(pcbEnd - (-hdr * sx / 2));
  const pcbCx = (pcbEnd + (-hdr * sx / 2)) / 2;
  const colour = part.colour || '#1F4FA8';
  pcbXZ(m, pcbLen, sz, pcbT, pcb0, colour, { r: 0.8, at: [pcbCx, 0], holes: [[0, 0, 3.2]] });
  // right-angle header: plastic on the board end, pins pointing along hdr
  const zs = pins.map((p) => p.local[2]);
  const zc = zs.length ? (Math.min(...zs) + Math.max(...zs)) / 2 : 0;
  const hl = zs.length ? Math.max(...zs) - Math.min(...zs) + PITCH : 4 * PITCH;
  m.add(prim.box(plastic, plastic, hl), { at: [pcbEnd - hdr * plastic / 2, pinY, zc], colour: BLACK, finish: 'matte' });
  for (const p of pins) {
    pin(m, [pcbEnd - hdr * plastic, pinY, p.local[2]], [pinTip, pinY, p.local[2]]);
    m.add(prim.box(0.64, pinY - pcbTop + 1.2, 0.64), { at: [pcbEnd - hdr * plastic * 0.5, (pinY + pcb0) / 2, p.local[2]], colour: GOLD, finish: 'gold' });
  }
  // top side: LM393, trim pot, two lit LEDs, small passives
  const xAt = (f) => -hdr * sx / 2 + hdr * f * sx;
  chip(m, 4.0, 1.5, 4.9, [xAt(0.68), pcbTop + 0.75, 1.5]);
  const potX = xAt(0.28), potTop = Math.min(sy / 2, pcbTop + 3.1);
  m.add(prim.box(6.2, potTop - pcbTop, 6.2), { at: [potX, (potTop + pcbTop) / 2, -1.6], colour: '#2F6FD6', finish: 'satin' });
  m.add(prim.cyl(1.7, 0.4, 'y', 16), { at: [potX, potTop - 0.15, -1.6], colour: '#F2F2F2', finish: 'satin' });
  m.add(prim.box(2.4, 0.2, 0.5), { at: [potX, potTop + 0.08, -1.6], colour: '#9A9A9A', finish: 'metal' });
  m.add(prim.box(1.6, 0.6, 0.8), { at: [xAt(0.7), pcbTop + 0.3, 4.4], colour: '#FF4A3A', finish: 'led', glow: 'red' });
  m.add(prim.box(1.6, 0.6, 0.8), { at: [xAt(0.7), pcbTop + 0.3, -4.6], colour: '#4AFF6A', finish: 'led', glow: 'green' });
  for (let i = 0; i < 4; i++) smd(m, [xAt(0.45 + i * 0.05), pcbTop + 0.25, 5.2], i % 2 ? '#2B2B2B' : '#8C7A5E', 0.8, 1.6);
  // underside: the TCRT5000 (10.2 x 5.8 mm) across the board, its two lenses, and the shroud round it
  const headX = -hdr * (sx / 2 - 4);
  const bodyH = pcb0 - (-sy / 2);
  m.add(prim.box(5.8, bodyH, 10.2), { at: [headX, pcb0 - bodyH / 2, 0], colour: '#1A1A1A', finish: 'satin' });
  m.add(prim.cyl(1.55, 0.5, 'y', 16), { at: [headX, -sy / 2 + 0.15, 2.55], colour: '#3D6BFF', finish: 'gloss' });
  m.add(prim.cyl(1.55, 0.5, 'y', 16), { at: [headX, -sy / 2 + 0.15, -2.55], colour: '#0B0B0B', finish: 'gloss' });
  const shroudW = 6.9, shroudD = Math.min(sz - 1.4, 11.6);
  const outer = roundRectRing(0, 0, shroudW, shroudD, 1.6, 4), inner = roundRectRing(0, 0, shroudW - 0.9, shroudD - 0.9, 1.2, 4).reverse();
  const shroud = prismGeometry(outer, [inner], bodyH);
  m.add(shroud, { matrix: basisMatrix([headX, -sy / 2, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0]), colour: '#141414', finish: 'matte' });
  // mounting: nut under the board at the screw hole; the nylon standoff up to the base plate (outside the box: noPick)
  m.add(prim.hex(5.5, 2.4, 'y', 'x'), { at: [0, pcb0 - 1.2, 0], colour: '#EDEDED', finish: 'nylon' });
  m.add(prim.cyl(1.35, 0.8, 'y', 12), { at: [0, pcb0 - 2.6, 0], colour: '#EDEDED', finish: 'nylon' });
  if (mountGapMm > 0.5) {
    const y0 = pcbTop, y1 = sy / 2 + mountGapMm;
    m.add(prim.hex(5.5, y1 - y0, 'y', 'x'), { at: [0, (y0 + y1) / 2, 0], colour: '#EDEDED', finish: 'nylon', noPick: true });
    if (plateT > 0) screwHead(m, [0, y1 + plateT, 0], 'y', 1);
  }
  return m.build();
}

// ---------------------------------------------------------------- VL53L0X (GY-VL53L0XV2) and the OLED: face-mounted modules
/** Foam tape between a face-mounted module's back (local z = zBack) and the head front plane (world z = headZ). */
function tapeToHead(m, part, zBack, w, h, headZ) {
  if (headZ == null || !part.position) return;
  const r = part.rotationDeg || [0, 0, 0];
  // local z of the head plane at local height y (rotation about x only matters here)
  const a = Math.cos(r[0] * Math.PI / 180), b = Math.sin(r[0] * Math.PI / 180);
  const zAt = (y) => (headZ - part.position[2] - b * y) / a;
  const yb = -h / 2, yt = h / 2;
  const ring = [[yb, zBack], [yb, zAt(yb)], [yt, zAt(yt)], [yt, zBack]];
  const g = prismGeometry(ring, [], w);
  m.add(g, { matrix: basisMatrix([-w / 2, 0, 0], [0, 1, 0], [0, 0, 1], [1, 0, 0]), colour: TAPE, finish: 'foam', noPick: true });
}

/** VL53L0X board: purple PCB, the sensor package with its two windows, header out of the back through the head. */
export function buildTof(part, palette, headFrontZ = null) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const colour = part.colour || '#5B2C83';
  const t = 1.6, z0 = -sz / 2 + 1.0, z1 = z0 + t;
  const h = Math.min(sy, 10.7);
  pcbXY(m, sx, h, t, z0, colour, { r: 0.8, holes: [[-sx / 2 + 2.6, -h / 2 + 2.6, 2.2], [sx / 2 - 2.6, -h / 2 + 2.6, 2.2]] });
  // sensor package (4.4 x 2.4 x 1.0) with emitter and receiver windows
  m.add(prim.box(4.4, 2.4, 1.0), { at: [0, -1.6, z1 + 0.5], colour: '#111111', finish: 'satin' });
  m.add(prim.box(0.9, 0.9, 0.06), { at: [-1.05, -1.6, z1 + 1.03], colour: '#2A2F45', finish: 'glass' });
  m.add(prim.box(0.9, 0.9, 0.06), { at: [1.05, -1.6, z1 + 1.03], colour: '#2A2F45', finish: 'glass' });
  chip(m, 2.9, 1.6, 1.1, [-7, -1.4, z1 + 0.55]);
  chip(m, 2.9, 1.3, 1.0, [6.2, -1.6, z1 + 0.5]);
  chip(m, 2.9, 1.3, 1.0, [9.6, -1.6, z1 + 0.5]);
  for (let i = 0; i < 4; i++) smd(m, [-3.4 + i * 2.2, 1.6, z1 + 0.25], i % 2 ? '#2B2B2B' : '#8C7A5E', 1.0, 0.5);
  // header on the back: plastic strip, pins to the data positions (behind the head)
  if (pins.length) {
    const xs = pins.map((p) => p.local[0]);
    const y = pins[0].local[1], tip = pins[0].local[2];
    const xc = (Math.min(...xs) + Math.max(...xs)) / 2, hl = Math.max(...xs) - Math.min(...xs) + PITCH;
    m.add(prim.box(hl, PITCH, 2.5), { at: [xc, y, z0 - 1.25], colour: BLACK, finish: 'matte', noPick: true });
    for (const p of pins) {
      pin(m, [p.local[0], y, z1 + 0.9], [p.local[0], y, tip]);
      solderCone(m, [p.local[0], y, z1], 1, 0.7);
    }
  }
  m.add(prim.box(sx * 0.8, h * 0.8, z0 + sz / 2), { at: [0, 0, (-sz / 2 + z0) / 2], colour: TAPE, finish: 'foam' });
  tapeToHead(m, part, -sz / 2, sx * 0.8, h * 0.8, headFrontZ);
  return m.build();
}

/** 0.96 in SSD1306 OLED: PCB, glass with Pip's face (atlas 'oled', emissive), header out of the back through the head. */
export function buildOled(part, palette, headFrontZ = null) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const colour = part.colour || '#101418';
  const pcbColour = shade(colour, 0.12);
  const t = 1.2, z0 = -sz / 2 + 1.0, z1 = z0 + t;
  const hdrSide = pins.length ? Math.sign(pins[0].local[1]) || 1 : 1; // local +y = header edge
  const holeOff = Math.min(sx, sy) / 2 - 2;
  pcbXY(m, sx, sy, t, z0, pcbColour, { r: 1.2, holes: [[-holeOff, -holeOff, 2.4], [holeOff, -holeOff, 2.4], [-holeOff, holeOff, 2.4], [holeOff, holeOff, 2.4]] });
  // glass panel (26.7 x 19.3) offset away from the header, the active area (21.74 x 10.86) with the face
  const gw = Math.min(sx - 0.3, 26.7), gh = Math.min(sy - 6, 19.3), gT = 1.4;
  const gy = -hdrSide * (sy / 2 - gh / 2 - 1.3);
  m.add(prim.box(gw, gh, gT), { at: [0, gy, z1 + gT / 2], colour, finish: 'glass' });
  const aw = Math.min(gw - 3, 21.74), ah = aw / 2;
  const ay = gy + hdrSide * 1.4;
  const c = [0, ay, z1 + gT + 0.02];
  m.add(prim.quad(aw, ah), { at: c, colour: '#FFFFFF', finish: 'glass', uv: { region: 'oled', fn: patchUV(part, c, [0, 0, 1], aw, ah) } });
  // flex cable folded over the glass edge on the far side
  m.add(prim.box(12, 0.6, 1.8), { at: [0, gy - hdrSide * (gh / 2 + 0.1), z1 + 0.6], colour: '#C9852E', finish: 'satin' });
  // header: 4 pins at the data positions, plastic on the back
  if (pins.length) {
    const xs = pins.map((p) => p.local[0]);
    const y = pins[0].local[1], tip = pins[0].local[2];
    const xc = (Math.min(...xs) + Math.max(...xs)) / 2, hl = Math.max(...xs) - Math.min(...xs) + PITCH;
    m.add(prim.box(hl, PITCH, 2.5), { at: [xc, y, z0 - 1.25], colour: BLACK, finish: 'matte', noPick: true });
    for (const p of pins) {
      pin(m, [p.local[0], y, z1 + 0.9], [p.local[0], y, tip]);
      solderCone(m, [p.local[0], y, z1], 1, 0.7);
    }
  }
  // small passives and the charge pump caps on the PCB beside the glass
  for (let i = 0; i < 5; i++) smd(m, [-8 + i * 4, hdrSide * (sy / 2 - 3.6), z1 + 0.25], i % 2 ? '#2B2B2B' : '#8C7A5E', 1.0, 0.5);
  m.add(prim.box(sx * 0.8, sy * 0.7, z0 + sz / 2), { at: [0, 0, (-sz / 2 + z0) / 2], colour: TAPE, finish: 'foam' });
  tapeToHead(m, part, -sz / 2, sx * 0.8, sy * 0.7, headFrontZ);
  return m.build();
}

// ---------------------------------------------------------------- HW-627 DRV8833 driver
/** Chip side up on foam tape; header pins only where the data puts a pin tip at the top (N1-N4, EEP). */
export function buildDriver(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const colour = part.colour || '#7A1F2B';
  const tape = 1.0, t = 1.6;
  const pcb0 = -sy / 2 + tape, pcb1 = pcb0 + t;
  m.add(prim.box(sx - 1.2, tape, sz - 1.2), { at: [0, -sy / 2 + tape / 2, 0], colour: TAPE, finish: 'foam' });
  pcbXZ(m, sx, sz, t, pcb0, colour, { r: 0.6, holes: pins.map((p) => [p.local[0], p.local[2], 1.0]) });
  const topY = Math.max(...pins.map((p) => p.local[1]), pcb1);
  for (const p of pins) {
    const [x, y, z] = p.local;
    m.add(prim.ring(0.95, 0.5, 0.06, 'y', 12), { at: [x, pcb1 + 0.03, z], colour: GOLD, finish: 'gold' });
    if (y >= topY - 0.01 && y > pcb1 + 1) {
      m.add(prim.box(PITCH * 0.98, 2.5, PITCH * 0.98), { at: [x, pcb1 + 1.25, z], colour: BLACK, finish: 'matte' });
      pin(m, [x, pcb0 - 0.6, z], [x, y, z]);
    } else if (!/ULT|NC/i.test(p.name)) {
      solderCone(m, [x, pcb1, z], 1, 0.8);
    }
  }
  // DRV8833 (HTSSOP-16) and a few passives
  chip(m, 5.0, 1.1, 4.4, [0, pcb1 + 0.55, 0]);
  for (let i = 0; i < 4; i++) smd(m, [-2.2 + (i % 2) * 4.4, pcb1 + 0.25, (i < 2 ? -1 : 1) * 3.6], i % 2 ? '#8C7A5E' : '#2B2B2B', 1.6, 0.8);
  m.add(prim.box(1.6, 0.6, 0.8), { at: [0, pcb1 + 0.3, sz / 2 - 1.4], colour: '#FF4A3A', finish: 'led', glow: 'red' });
  return m.build();
}

// ---------------------------------------------------------------- ESP32-CAM-MB and ESP32-CAM (camera add-on)
/** MB board: flat back on foam tape against the head, female headers for the camera, micro-USB at the data pin. */
export function buildCamMb(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const usb = (part.pins || []).find((p) => Array.isArray(p.local));
  const colour = part.colour || '#2B2B2B';
  const tape = 1.0, t = 1.6;
  const z0 = (usb ? usb.local[2] : -sz / 2 + 2) - t / 2; // the socket is mid-mount through the board
  m.add(prim.box(sx - 2, sy - 3, Math.max(0.3, z0 + sz / 2)), { at: [0, 0, (-sz / 2 + z0) / 2], colour: TAPE, finish: 'foam' });
  pcbXY(m, sx, sy, t, z0, colour, { r: 1.0 });
  const z1 = z0 + t;
  // 2 x 8 female headers along the long sides, upper part of the board (they hold the ESP32-CAM)
  const hz = sz / 2 - z1;
  const rowX = sx / 2 - 2.27;
  const rowLen = 8 * PITCH, rowY = sy / 2 - 6 - rowLen / 2;
  for (const s of [-1, 1]) {
    m.add(prim.box(PITCH, rowLen, hz), { at: [s * rowX, rowY, z1 + hz / 2], colour: BLACK, finish: 'matte' });
    for (let k = 0; k < 8; k++) m.add(prim.box(1.0, 1.0, 0.05), { at: [s * rowX, rowY - rowLen / 2 + PITCH * (k + 0.5), sz / 2 - 0.02], colour: '#050505', finish: 'matte' });
  }
  // micro-USB socket at the data pin (bottom edge), CH340C, regulator, two buttons and an LED
  const uy = usb ? usb.local[1] : -sy / 2;
  m.add(prim.rbox(7.6, 5.0, 3.0, 0.6, 1), { at: [0, uy + 2.5, usb ? usb.local[2] : z0], colour: '#C9CDD2', finish: 'metal' });
  m.add(prim.rbox(6.2, 0.3, 1.6, 0.4, 1), { at: [0, uy + 0.12, usb ? usb.local[2] : z0], colour: '#0B0B0B', finish: 'matte' });
  chip(m, 10, 4, 1.5, [0, -sy / 2 + 10.5, z1 + 0.75], '#1A1A1A');
  chip(m, 6.5, 3.5, 1.6, [0, -sy / 2 + 16, z1 + 0.8], '#1A1A1A');
  for (const x of [-8.5, 8.5]) {
    m.add(prim.box(4.2, 3.2, 2.0), { at: [x, -sy / 2 + 4.2, z1 + 1.0], colour: '#D8D8D8', finish: 'metal' });
    m.add(prim.cyl(0.9, 0.8, 'z', 12), { at: [x, -sy / 2 + 4.2, z1 + 2.3], colour: '#1E1E1E', finish: 'matte' });
  }
  m.add(prim.box(1.6, 0.8, 0.6), { at: [5.5, -sy / 2 + 7, z1 + 0.3], colour: '#FF4A3A', finish: 'led', glow: 'red' });
  return m.build();
}

/** ESP32-CAM: board, ESP32-S module shield, the OV2640 on its ribbon with the lens looking forward, flash LED (off). */
export function buildCamBoard(part, palette, lensBelowTopMm = 12) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const colour = part.colour || '#1E1E1E';
  const hdrT = 2.5, t = 1.0;
  const z0 = -sz / 2 + hdrT, z1 = z0 + t;
  // male headers on the back (they sit in the MB board's sockets)
  const rowX = sx / 2 - 2.27, rowLen = 8 * PITCH, rowY = sy / 2 - 6 - rowLen / 2;
  for (const s of [-1, 1]) m.add(prim.box(PITCH, rowLen, hdrT), { at: [s * rowX, rowY, -sz / 2 + hdrT / 2], colour: BLACK, finish: 'matte' });
  pcbXY(m, sx, sy, t, z0, colour, { r: 0.8 });
  // ESP32-S module: PCB + shield can (with etching), antenna end toward the bottom
  const modW = 16, modH = Math.min(25, sy * 0.62), modY = -sy / 2 + modH / 2 + 1;
  m.add(prim.box(modW, modH, 0.8), { at: [0, modY, z1 + 0.4], colour: '#24272B', finish: 'pcb' });
  const canH = modH * 0.66, canY = modY + modH / 2 - canH / 2 - 0.6;
  m.add(prim.rbox(modW - 1.6, canH, 2.6, 0.25, 1), { at: [0, canY, z1 + 0.8 + 1.3], colour: '#C9CDD2', finish: 'metal' });
  const etchC = [0, canY - canH * 0.22, z1 + 0.8 + 2.62];
  m.add(prim.quad(modW - 4, canH * 0.4), { at: etchC, colour: '#FFFFFF', finish: 'metal', uv: { region: 'modCam', fn: patchUV(part, etchC, [0, 0, 1], modW - 4, canH * 0.4) } });
  for (let i = 0; i < 5; i++) m.add(prim.box(0.45, 2.4, 0.05), { at: [-modW / 2 + 3 + i * (modW - 6) / 4, modY - modH / 2 + 2.2, z1 + 0.83], colour: '#B8963E', finish: 'gold' });
  // OV2640 camera: small PCB on the shield, lens barrel and glass, short ribbon to the connector at the top edge
  const lensY = sy / 2 - lensBelowTopMm;
  const camZ0 = z1 + 0.8 + 2.6;
  m.add(prim.box(8.5, 8.5, 1.0), { at: [0, lensY, camZ0 + 0.5], colour: '#2A2A2A', finish: 'pcb' });
  const barrelL = sz / 2 - (camZ0 + 1.0);
  m.add(prim.cyl(3.9, barrelL - 0.6, 'z', 24), { at: [0, lensY, camZ0 + 1.0 + (barrelL - 0.6) / 2], colour: '#151515', finish: 'satin' });
  m.add(prim.cyl(3.4, 0.6, 'z', 24, { rTop: 2.9 }), { at: [0, lensY, sz / 2 - 0.3], colour: '#151515', finish: 'satin' });
  m.add(prim.cyl(2.3, 0.08, 'z', 24), { at: [0, lensY, sz / 2 - 0.02], colour: '#1D2B57', finish: 'glass' });
  m.add(prim.cyl(0.6, 0.06, 'z', 12), { at: [-0.9, lensY + 0.9, sz / 2 + 0.03], colour: '#9FB3FF', finish: 'glass' });
  m.add(prim.box(8.0, 0.25, camZ0 - z1), { at: [0, sy / 2 - 1.6, (camZ0 + z1) / 2 + 0.2], colour: '#C9852E', finish: 'satin' });
  m.add(prim.box(8.0, Math.max(0.5, sy / 2 - 1.6 - lensY - 4.25), 0.25), { at: [0, (sy / 2 - 1.6 + lensY + 4.25) / 2, camZ0 + 0.1], colour: '#C9852E', finish: 'satin' });
  m.add(prim.box(10, 2.2, 1.6), { at: [0, sy / 2 - 1.6, z1 + 0.8], colour: '#2D2D2D', finish: 'matte' });
  // white flash LED (off) and a red status LED
  m.add(prim.rbox(5, 5, 1.6, 0.6, 1), { at: [sx / 2 - 5.5, -sy / 2 + 9, z1 + 0.8], colour: '#F2EFE6', finish: 'satin' });
  m.add(prim.cyl(1.6, 0.2, 'z', 16), { at: [sx / 2 - 5.5, -sy / 2 + 9, z1 + 1.7], colour: '#FFF6D8', finish: 'gloss' });
  return m.build();
}
