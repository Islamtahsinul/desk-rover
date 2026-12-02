// buildWires(wiring, design, palette) -> THREE.Group (app/CONTRACTS.md 2.2). Node-safe.
// One object per drawn connection (every kind except 'leg' and 'trace'): a single Mesh tagged userData.wireId and
// userData.stage, drawn in ONE draw call with the palette's shared uber material. It merges:
//   - the insulation: a smooth tube along the route from route.js, its vertex colour = wiring.colours[colour];
//   - its fittings: Dupont housings (female on a module pin, male in a breadboard hole) with their crimp sleeves,
//     the micro-USB plug of the camera lead, solder joints, the stripped core of solid-core links, round end caps.
// palette.wire(colourName) still returns the plain colour material of each wiring colour (swatches, fallbacks).
// Wires hide while exploded (core's default: we do not set userData.setExplode), so nothing is rebuilt on explode.

import * as THREE from 'three';
import { pinWorld } from '../core/coords.js';
import { isTubeWire } from '../core/data.js';
import { wireStage } from './assembly.js';
import { planWires, anchors, HOUSING } from './route.js';
import { Model } from './kit/model.js';
import { prim } from './kit/geo.js';

const HOUSING_BLACK = '#151515', CRIMP = '#C9CDD2', SOLDER = '#C9CCD1';
const Z = new THREE.Vector3(0, 0, 1);
export const WIRE_RADIUS_MM = 0.65;

/** Matrix placing a primitive built along +Z (centred) between points a and b. */
function along(a, b, roll = null) {
  const d = b.clone().sub(a);
  const len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(Z, d.clone().normalize());
  if (roll) { // keep a chosen side axis (for flat plugs)
    const x = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const want = roll.clone().sub(d.clone().normalize().multiplyScalar(roll.dot(d) / len)).normalize();
    const ang = Math.atan2(new THREE.Vector3().crossVectors(x, want).dot(d.clone().normalize()), x.dot(want));
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(d.clone().normalize(), ang));
  }
  return { matrix: new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)), len };
}

/** Add the housings, plugs, solder joints and stripped ends of a planned wire to model m. */
function addFittings(m, plan) {
  for (const e of [plan.a, plan.b]) {
    const h = e.housing;
    if (h && (h.kind === 'female' || h.kind === 'male')) {
      const { matrix, len } = along(h.a, h.b);
      m.add(prim.box(HOUSING.side, HOUSING.side, len), { matrix, colour: HOUSING_BLACK, finish: 'matte' });
      // the crimp sleeve where the wire leaves, and the square socket opening on a female end
      const cr = along(h.b.clone(), h.b.clone().addScaledVector(e.dir, HOUSING.crimp));
      m.add(prim.cyl(0.62, cr.len, 'z', 8), { matrix: cr.matrix, colour: CRIMP, finish: 'metal' });
      if (h.kind === 'female') {
        const fo = along(h.a.clone().addScaledVector(e.dir, -0.02), h.a.clone().addScaledVector(e.dir, 0.12));
        m.add(prim.box(1.1, 1.1, fo.len), { matrix: fo.matrix, colour: '#050505', finish: 'matte' });
      }
    } else if (h && h.kind === 'micro-usb') {
      // overmould (wide along the board's x), the metal plug in the socket, a short neck, then the cable
      const side = new THREE.Vector3(1, 0, 0);
      const body0 = h.a.clone().addScaledVector(e.dir, 0.4), body1 = h.a.clone().addScaledVector(e.dir, 10.5);
      const bo = along(body0, body1, side);
      m.add(prim.rbox(10.4, 6.2, bo.len, 1.4, 2), { matrix: bo.matrix, colour: '#141414', finish: 'satin' });
      const mo = along(h.a.clone().addScaledVector(e.dir, -0.2), h.a.clone().addScaledVector(e.dir, 0.6), side);
      m.add(prim.box(7.0, 2.0, mo.len), { matrix: mo.matrix, colour: CRIMP, finish: 'metal' });
      const nk = along(body1, h.b);
      m.add(prim.cyl(2.0, nk.len, 'z', 14, { rTop: 1.6 }), { matrix: nk.matrix, colour: '#141414', finish: 'satin' });
    } else if (e.connector === 'solder') {
      m.add(prim.sphere(Math.max(0.75, plan.radius + 0.3), 10, 8), { at: e.P.toArray(), colour: SOLDER, finish: 'solder' });
    } else if (e.connector === 'bare') {
      const st = along(e.P.clone().addScaledVector(e.dir, -0.8), e.exit.clone());
      m.add(prim.cyl(0.33, st.len, 'z', 8), { matrix: st.matrix, colour: '#D6D9DD', finish: 'metal' });
    }
  }
}

export function buildWires(wiring, design, materials) {
  const group = new THREE.Group();
  group.name = 'wires';
  const warnings = [];
  const data = materials && materials.data && materials.data.wiring === wiring ? materials.data : synthData(wiring, design);
  const conns = wiring.connections.filter(isTubeWire);
  // ends we cannot place are reported, never thrown
  const placeable = [];
  for (const c of conns) {
    const a = pinWorld(data.partById, c.from), b = pinWorld(data.partById, c.to);
    if (!a || !b) { warnings.push('wire ' + c.id + ': cannot place ' + (!a ? c.from : c.to)); continue; }
    placeable.push(c);
  }
  let plans = [];
  try {
    plans = planWires({ ...data, tubeWires: placeable }, anchors({ ...data, tubeWires: placeable }));
  } catch (e) {
    warnings.push('wire routing failed: ' + String((e && e.message) || e));
  }
  const byId = new Map(plans.map((p) => [p.conn.id, p]));
  for (const c of placeable) {
    const plan = byId.get(c.id);
    let pts = plan && plan.points && plan.points.length >= 2 ? plan.points : null;
    if (!pts) {
      const A = new THREE.Vector3(...pinWorld(data.partById, c.from)), B = new THREE.Vector3(...pinWorld(data.partById, c.to));
      pts = [A, A.clone().add(new THREE.Vector3(0, 6, 0)), B.clone().add(new THREE.Vector3(0, 6, 0)), B];
    }
    // a stripped solid-core end: the insulation stops where the bare core leaves it, just above the hole
    if (plan) {
      const trim = (list, e) => { const d = e.exit.distanceTo(e.P) - 0.05; let i = 0; while (i < list.length - 2 && list[i].distanceTo(e.P) < d) i++; return list.slice(i); };
      if (plan.a.connector === 'bare') pts = trim(pts, plan.a);
      if (plan.b.connector === 'bare') pts = trim([...pts].reverse(), plan.b).reverse();
    }
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const len = curve.getLength();
    const r = plan ? plan.radius : WIRE_RADIUS_MM;
    const colour = materials.wireColour ? materials.wireColour(c.colour) : (data.wiring.colours || {})[c.colour];
    const m = new Model({ partId: 'wire', sizeMm: [1e6, 1e6, 1e6], colour }, materials);
    m.add(new THREE.TubeGeometry(curve, Math.max(12, Math.min(180, Math.round(len / 1.8))), r, r > 1 ? 10 : 6, false), { colour, finish: 'satin' });
    // round off both ends of the insulation (a tube is open-ended)
    for (const at of [pts[0], pts[pts.length - 1]]) m.add(prim.sphere(r * 0.98, 8, 6), { at: at.toArray(), colour, finish: 'satin' });
    if (plan) addFittings(m, plan);
    const mesh = new THREE.Mesh(m.mergedGeometry(), materials.uber);
    mesh.name = 'wire:' + c.id;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.wireId = c.id;
    mesh.userData.stage = wireStage(c);
    mesh.userData.net = c.net;
    mesh.userData.kind = c.kind;
    mesh.userData.colour = colour;
    mesh.userData.lengthDrawnMm = Math.round(len);
    if (plan && plan.error) mesh.userData.routeError = plan.error;
    group.add(mesh);
  }
  group.userData.warnings = warnings;
  return group;
}

/** app.data-like index when buildWires is called without the palette's data (tests that pass raw files). */
function synthData(wiring, design) {
  const partById = new Map(design.parts.map((p) => [p.partId, p]));
  const wireById = new Map(wiring.connections.map((c) => [c.id, c]));
  return { design, wiring, partById, wireById, tubeWires: wiring.connections.filter(isTubeWire) };
}
