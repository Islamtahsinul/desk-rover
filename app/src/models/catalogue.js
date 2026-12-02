// Which model draws which part, and what each part's pins look like (direction, connector).
// The kind comes from the data (key, bom line, chassis plates, shape), never from a hand-written list of partIds,
// so a renamed or added part still gets a sensible model. Node-safe.

import * as THREE from 'three';
import { buildPlate, buildColumn, buildPillar, buildRearStops, buildGuide } from './builders/chassis.js';
import { buildWheel, buildMotor, buildBracket, buildCaster } from './builders/drive.js';
import { buildDevKitC, buildTcrt, buildTof, buildOled, buildDriver, buildCamMb, buildCamBoard } from './builders/boards.js';
import { buildResistor, buildCeramic, buildElectrolytic, buildButton, buildBuzzer, buildSwitch, buildSplice } from './builders/passives.js';
import { buildBank, buildUsbPlug } from './builders/power.js';
import { buildBreadboard } from './builders/breadboard.js';
import { buildBenchBreadboard, buildJumperStock, buildGeneric } from './builders/bench.js';

const BY_KEY = Object.freeze({
  'ply-3mm': 'plate', 'wheel-n20': 'wheel', 'n20-motor': 'motor', 'n20-bracket': 'bracket', 'ball-caster': 'caster',
  'ir-tcrt5000': 'tcrt', 'tof-vl53l0x': 'tof', 'oled-ssd1306-096': 'oled', 'motor-driver-drv8833': 'driver',
  'cap-electrolytic-470-1000': 'electrolytic', 'cap-ceramic-100nf': 'ceramic', 'usb-power-breakout': 'usb-plug',
  'usb-cable-short': 'usb-plug', 'slide-switch': 'switch', 'breadboard-400': 'breadboard', 'buzzer-passive': 'buzzer'
});
const BY_BOM = Object.freeze({
  bank: 'bank', devkitc: 'devkitc', 'bench-kit': 'bench-breadboard', 'jumpers-owned': 'jumper-stock',
  'resistors-1k': 'resistor', 'resistors-10k': 'resistor', buttons: 'button'
});
/** Every model kind this kit can draw. */
export const MODEL_KINDS = Object.freeze(['plate', 'column', 'pillar', 'rear-stops', 'guide', 'wheel', 'motor', 'bracket', 'caster', 'tcrt', 'tof', 'oled',
  'driver', 'devkitc', 'cam-mb', 'cam-board', 'electrolytic', 'ceramic', 'resistor', 'button', 'buzzer', 'switch', 'splice', 'bank', 'usb-plug',
  'breadboard', 'bench-breadboard', 'jumper-stock', 'generic']);

/** Model kind of a design.json part. */
export function kindOf(part, design = null) {
  if (!part) return 'generic';
  const plates = (design && design.chassis && design.chassis.plates) || [];
  if (plates.some((p) => p.partId === part.partId)) return 'plate';
  if (part.key === 'standoff-kit-m3') {
    const [x, y, z] = part.sizeMm || [1, 1, 1];
    if (y >= Math.max(x, z) * 1.5) return 'column';
    if (x > z * 4) return 'rear-stops';
    if (z > x * 2.5) return 'pillar';
    return 'guide';
  }
  if (part.key === 'esp32-cam-mb-bundle') return /\bMB\b|-MB/i.test(part.name || '') || (part.pins || []).some((p) => /USB/i.test(p.name)) ? 'cam-mb' : 'cam-board';
  if (part.key && BY_KEY[part.key]) return BY_KEY[part.key];
  if (part.bomLineId && BY_BOM[part.bomLineId]) return BY_BOM[part.bomLineId];
  if (part.virtual) return 'splice';
  if (/resistor|\b\d+k\b/i.test(part.name || '')) return 'resistor';
  return 'generic';
}

/** Shared numbers the builders and the wire router both need, all from the data. */
export function context(design) {
  const plates = new Map(((design && design.chassis && design.chassis.plates) || []).map((p) => [p.partId, p]));
  const head = plates.get('head');
  const headFrontZ = head && head.frame && head.frame.originMm ? head.frame.originMm[2] + ((design.chassis && design.chassis.thicknessMm) || 3) : null;
  const ply = ((design && design.parts) || []).filter((p) => p.key === 'ply-3mm');
  const counts = new Map();
  for (const p of ply) counts.set(String(p.colour).toUpperCase(), (counts.get(String(p.colour).toUpperCase()) || 0) + 1);
  const natural = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    plates, headFrontZ,
    thickness: (design && design.chassis && design.chassis.thicknessMm) || 3,
    naturalPly: natural ? natural[0] : null,
    casterSpacerMm: design && design.build ? design.build.casterSpacerMm : null,
    plateBottomMm: design && design.geometry ? design.geometry.plateBottomMm : null,
    padMm: design && design.build ? design.build.padMm : null,
    bank: ((design && design.parts) || []).find((p) => p.bomLineId === 'bank' && Array.isArray(p.position)) || null
  };
}

const ctxCache = new WeakMap();
function ctxFor(palette) {
  const design = palette && palette.data && palette.data.design;
  if (!design) return context(null);
  if (!ctxCache.has(design)) ctxCache.set(design, context(design));
  return ctxCache.get(design);
}
const num = (re, s, fallback) => { const m = re.exec(String(s || '')); return m ? parseFloat(m[1]) : fallback; };
/** The lid's foam pad clamps the bank (design.build.padMm): the pad covers the bank's box under the lid. */
function plateExtra(p, c) {
  if (!c.padMm || !c.bank || !/clamp/i.test(p.mount || '')) return {};
  const b = c.bank;
  return { padMm: c.padMm, under: { x0: b.position[0] - b.sizeMm[0] / 2, x1: b.position[0] + b.sizeMm[0] / 2, z0: b.position[2] - b.sizeMm[2] / 2, z1: b.position[2] + b.sizeMm[2] / 2 } };
}

const BUILDERS = {
  plate: (p, pal, c) => (c.plates.get(p.partId) ? buildPlate(p, pal, c.plates.get(p.partId), c.thickness, c.naturalPly, plateExtra(p, c)) : buildGeneric(p, pal)),
  column: (p, pal, c) => buildColumn(p, pal, p.position ? c.thickness : 0),
  pillar: (p, pal, c) => buildPillar(p, pal, c.plates.get('pillar-foot')),
  'rear-stops': (p, pal, c) => buildRearStops(p, pal, c.plates.get('base'), p.position ? c.thickness : 0),
  guide: (p, pal, c) => buildGuide(p, pal, p.position ? c.thickness : 0),
  wheel: (p, pal) => buildWheel(p, pal),
  motor: (p, pal) => buildMotor(p, pal),
  bracket: (p, pal) => buildBracket(p, pal),
  caster: (p, pal, c) => buildCaster(p, pal, c.plates.get('base'), c.casterSpacerMm),
  tcrt: (p, pal, c) => buildTcrt(p, pal, c.plateBottomMm != null && p.position ? c.plateBottomMm - (p.position[1] + p.sizeMm[1] / 2) : 0, c.thickness),
  tof: (p, pal, c) => buildTof(p, pal, c.headFrontZ),
  oled: (p, pal, c) => buildOled(p, pal, c.headFrontZ),
  driver: (p, pal) => buildDriver(p, pal),
  devkitc: (p, pal) => buildDevKitC(p, pal),
  'cam-mb': (p, pal) => buildCamMb(p, pal),
  'cam-board': (p, pal) => buildCamBoard(p, pal, num(/lens about ([\d.]+) ?mm below the top/i, p.notes, p.sizeMm[1] * 0.3)),
  electrolytic: (p, pal) => buildElectrolytic(p, pal),
  ceramic: (p, pal) => buildCeramic(p, pal),
  resistor: (p, pal) => buildResistor(p, pal),
  button: (p, pal) => buildButton(p, pal),
  buzzer: (p, pal) => buildBuzzer(p, pal),
  switch: (p, pal) => buildSwitch(p, pal),
  splice: (p, pal) => buildSplice(p, pal),
  bank: (p, pal) => buildBank(p, pal),
  'usb-plug': (p, pal) => buildUsbPlug(p, pal),
  breadboard: (p, pal) => buildBreadboard(p, pal),
  'bench-breadboard': (p, pal) => buildBenchBreadboard(p, pal),
  'jumper-stock': (p, pal) => buildJumperStock(p, pal),
  generic: (p, pal) => buildGeneric(p, pal)
};

/**
 * buildPart(partSpec, palette) -> THREE.Group (app/CONTRACTS.md 2.1): local frame, centred on the box, unplaced,
 * tagged userData.partId. A builder that throws falls back to the generic model (the error is kept in userData).
 */
export function buildPart(part, palette) {
  const design = palette && palette.data && palette.data.design;
  const kind = kindOf(part, design);
  let spec = part;
  if ((!part.pins || !part.pins.length) && part.key && design) {
    // a spare (off-rover) has no pins of its own: draw it like the fitted part with the same key
    const twin = design.parts.find((q) => q !== part && q.key === part.key && q.pins && q.pins.length && String(q.sizeMm) === String(part.sizeMm));
    if (twin) spec = { ...part, pins: twin.pins };
  }
  let g;
  try {
    g = BUILDERS[kind](spec, palette, ctxFor(palette));
  } catch (e) {
    g = buildGeneric(part, palette);
    g.userData.buildError = String((e && e.message) || e);
  }
  g.userData.partId = part.partId;
  g.userData.modelKind = kind;
  g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); g.scale.set(1, 1, 1);
  return g;
}

// ---------------------------------------------------------------- pins: direction and connector (wire ends)
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
function rotOf(part) {
  const r = part.rotationDeg || [0, 0, 0];
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0] * Math.PI / 180, r[1] * Math.PI / 180, r[2] * Math.PI / 180, 'XYZ'));
}

/**
 * How a wire meets a pin. Returns { dir (unit, data frame: the way the wire leaves the pin), exposed (mm of pin a
 * female housing can slide over, 0 if none) } for any part kind.
 */
export function pinInfo(part, pinName, design = null) {
  const kind = kindOf(part, design);
  const pin = (part.pins || []).find((p) => p.name === pinName);
  const local = pin ? pin.local : [0, 0, 0];
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  let d = null, exposed = 0;
  const [sx, sy, sz] = part.sizeMm || [1, 1, 1];
  switch (kind) {
    case 'devkitc': d = [0, -1, 0]; exposed = 6; break;
    case 'tcrt': { const h = Math.sign(local[0]) || 1; d = [h, 0, 0]; exposed = 4; break; }
    case 'tof': case 'oled': {
      d = [0, 0, -1];
      const c = context(design);
      if (c.headFrontZ != null && part.position) {
        const w = v3(local).applyQuaternion(rotOf(part)).add(v3(part.position));
        exposed = Math.max(0, (c.headFrontZ - c.thickness) - w.z);
      } else exposed = 5;
      break;
    }
    case 'driver': { d = [0, 1, 0]; const top = Math.max(...pins.map((p) => p.local[1])); exposed = local[1] >= top - 0.01 ? Math.max(0, local[1] - (-sy / 2 + 1 + 1.6 + 2.5)) : 0; break; }
    case 'motor': d = [Math.sign(local[0]) || 1, 0, 0]; break;
    case 'switch': d = [Math.sign(local[0]) || -1, 0, 0]; break;
    case 'splice': { const ax = (part.sizeMm || [0, 0, 1]).indexOf(Math.max(...part.sizeMm)); d = [0, 0, 0]; d[ax] = Math.sign(local[ax]) || -1; break; }
    case 'usb-plug': d = [0, 0, Math.sign(local[2]) || -1]; break;
    case 'cam-mb': d = [0, -1, 0]; break;
    case 'button': d = Math.abs(local[1]) >= sy / 2 - 0.01 ? [0, Math.sign(local[1]), 0] : [Math.sign(local[0]) || 1, 0, 0]; break;
    case 'breadboard': d = [0, 1, 0]; break;
    default: {
      const n = Math.hypot(...local);
      d = n > 1e-6 ? local.map((x) => x / n) : [0, 1, 0];
    }
  }
  const dir = v3(d).applyQuaternion(rotOf(part)).normalize();
  return { dir, exposed, kind };
}
