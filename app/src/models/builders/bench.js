// Off-rover parts (never drawn by core, modelled for completeness: the parts tray, the build guide, the tests):
// the MB-102 bench breadboard, a stock of jumper wires, plus the generic fallback model.

import * as THREE from 'three';
import { Model } from '../kit/model.js';
import { prim, shade } from '../kit/geo.js';

/** MB-102 (830 points): white body, two hole fields and four rails drawn as printed strips. */
export function buildBenchBreadboard(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const c = part.colour || '#F7F7F7';
  m.add(prim.rbox(sx, sy, sz, 1.2, 2), { colour: c, finish: 'satin' });
  const top = sy / 2 + 0.03;
  // hole fields: rows of dark sockets suggested by grey bands (one per row of five)
  const field = sz * 0.36;
  for (const s of [-1, 1]) {
    for (let i = 0; i < 63; i += 1) {
      const x = -sx / 2 + 4 + i * ((sx - 8) / 62);
      m.add(prim.box(0.9, 0.06, field), { at: [x, top, s * (field / 2 + 1.6)], colour: '#555555', finish: 'matte' });
    }
    for (const k of [0, 1]) {
      const z = s * (sz / 2 - 2.6 - k * 2.54);
      m.add(prim.box(sx - 10, 0.06, 0.9), { at: [0, top, z], colour: '#555555', finish: 'matte' });
      m.add(prim.box(sx - 10, 0.07, 0.35), { at: [0, top + 0.01, z + s * 1.6 * (k ? -1 : 1)], colour: k ? '#1D4ED8' : '#D62828', finish: 'satin' });
    }
  }
  m.add(prim.box(sx - 6, 0.05, 2.2), { at: [0, top, 0], colour: shade(c, -0.12), finish: 'satin' });
  return m.build();
}

/** Your jumpers: a loose coil of coloured jumpers with their Dupont housings. */
export function buildJumperStock(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const colours = Object.values((palette.data && palette.data.wiring && palette.data.wiring.colours) || {}).filter((h) => h !== '#B0B0B0').slice(0, 10);
  const list = colours.length ? colours : ['#D62828', '#111111', '#1D4ED8', '#2A9D8F'];
  list.forEach((hex, i) => {
    const y = -sy / 2 + 1.2 + (i / Math.max(1, list.length - 1)) * (sy - 2.4);
    const pts = [];
    const rx = sx / 2 - 0.75 - (i % 3) * 0.3, rz = sz / 2 - 0.75 - (i % 2) * 0.3;
    for (let k = 0; k <= 18; k++) {
      const t = (k / 18) * Math.PI * 1.6 + i * 0.35;
      pts.push(new THREE.Vector3(Math.cos(t) * rx, y + Math.sin(k * 0.7) * 0.3, Math.sin(t) * rz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    m.add(new THREE.TubeGeometry(curve, 48, 0.7, 6, false), { colour: hex, finish: 'satin' });
    for (const u of [0.04, 0.96]) {
      // housings lie on the coil just inside its ends
      const at = curve.getPointAt(u).multiplyScalar(0.9);
      const tan = curve.getTangentAt(u).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), tan);
      const e = new THREE.Euler().setFromQuaternion(q);
      m.add(prim.box(2.54, 2.54, 12), { at: at.toArray(), rot: [e.x * 180 / Math.PI, e.y * 180 / Math.PI, e.z * 180 / Math.PI], colour: '#141414', finish: 'matte' });
    }
  });
  return m.build();
}

/** Fallback for a part this kit does not know: a softly rounded box in the part's own colour. */
export function buildGeneric(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  m.add(prim.rbox(sx, sy, sz, Math.min(1.2, Math.min(sx, sy, sz) / 4), 2), { colour: part.colour, finish: /metal|steel/i.test(part.material || '') ? 'metal' : 'satin' });
  const g = m.build();
  g.userData.generic = true;
  return g;
}
