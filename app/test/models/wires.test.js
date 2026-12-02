// Geometry: every wire in data/wiring.json is built as a smooth tube in its colour, routed physically:
// pin to pin, no longer than the bought / cut length, through the plates only where the data cuts a slot or notch,
// never through the breadboard body or the desk. Expected numbers come from data/*.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { data, built, meshes, polyLength } from './_setup.js';
import { pinWorld } from '../../src/core/coords.js';
import { planWires, anchors, WIRE_RADIUS } from '../../src/models/route.js';
import { plateFrame, plateRings } from '../../src/models/builders/chassis.js';
import { pointInRing } from '../../src/models/kit/geo.js';
import { kindOf } from '../../src/models/parts.js';

const { wires, palette } = built();
const A = anchors(data);
const plans = planWires(data, A);
const planById = new Map(plans.map((p) => [p.conn.id, p]));
const objects = new Map(wires.children.map((o) => [o.userData.wireId, o]));

test('every drawn connection builds one tagged object with its stage; legs and traces are not tubes', () => {
  assert.deepEqual(wires.userData.warnings, []);
  assert.deepEqual([...objects.keys()].sort(), data.tubeWires.map((c) => c.id).sort());
  for (const c of data.tubeWires) {
    const o = objects.get(c.id);
    assert.equal(o.userData.stage, c.stage, c.id);
    o.traverse((x) => { if (x !== o) assert.ok(!x.userData.wireId && !x.userData.partId, c.id + ': child carries an id'); });
    assert.equal(planById.get(c.id).error, undefined, c.id + ' routed without error');
  }
  assert.equal(data.wiring.connections.filter((c) => c.kind === 'leg' || c.kind === 'trace').filter((c) => objects.has(c.id)).length, 0);
});

test('each wire is ONE mesh (one draw call): the insulation in its wiring.json colour, merged with its fittings', () => {
  for (const c of data.tubeWires) {
    const o = objects.get(c.id);
    assert.ok(o.isMesh && meshes(o).length === 1, c.id + ' is a single mesh');
    assert.equal(o.material, palette.uber);
    assert.equal(o.material.userData.shared, true, c.id + ' shared material');
    const col = o.geometry.attributes.color;
    const want = new THREE.Color(data.wiring.colours[c.colour] || '#B0B0B0');
    let match = 0;
    for (let i = 0; i < col.count; i++) if (Math.abs(col.getX(i) - want.r) < 1e-5 && Math.abs(col.getY(i) - want.g) < 1e-5 && Math.abs(col.getZ(i) - want.b) < 1e-5) match++;
    assert.ok(match / col.count > 0.5, c.id + ': most of the wire is ' + c.colour + ' (' + match + '/' + col.count + ')');
    assert.ok(o.geometry.attributes.position.array.every(Number.isFinite), c.id + ' finite');
    // the plain colour material is still there for swatches
    assert.equal('#' + palette.wire(c.colour).color.getHexString().toUpperCase(), (data.wiring.colours[c.colour] || '#B0B0B0').toUpperCase());
  }
});

test('routes start and end exactly at the two pins (the assembled world positions in the data)', () => {
  for (const p of plans) {
    const a = new THREE.Vector3(...pinWorld(data.partById, p.conn.from)), b = new THREE.Vector3(...pinWorld(data.partById, p.conn.to));
    assert.ok(p.points[0].distanceTo(a) < 0.01, p.conn.id + ' starts at ' + p.conn.from);
    assert.ok(p.points[p.points.length - 1].distanceTo(b) < 0.01, p.conn.id + ' ends at ' + p.conn.to);
    assert.equal(p.radius, WIRE_RADIUS[p.conn.kind], p.conn.id + ' radius by kind');
  }
});

test('drawn length fits the real wire: no route is longer than the bought or cut length in wiring.json', () => {
  for (const p of plans) {
    if (typeof p.conn.lengthMm !== 'number' || !(p.conn.lengthMm > 0)) continue;
    const L = polyLength(p.points);
    assert.ok(L <= p.conn.lengthMm, `${p.conn.id}: drawn ${L.toFixed(0)} mm, wire ${p.conn.lengthMm} mm`);
  }
});

test('Dupont housings where the data says: a female socket on each M-F jumper\'s socket end, a male housing in each breadboard hole of a jumper or pigtail', () => {
  const count = (kind) => plans.reduce((n, p) => n + [p.a, p.b].filter((e) => e.housing && e.housing.kind === kind).length, 0);
  const mf = data.tubeWires.filter((c) => c.kind === 'jumper-mf');
  const maleEnds = data.tubeWires.filter((c) => c.kind === 'jumper-mf' || c.kind === 'pigtail-mm').reduce((n, c) => n + [c.from, c.to].filter((r) => r.startsWith('bb.')).length, 0);
  assert.equal(count('female'), mf.length);
  assert.equal(count('male'), maleEnds);
  for (const p of plans) for (const e of [p.a, p.b]) {
    if (e.connector === 'female') assert.equal((p.conn.endFemale || 'from'), e === p.a ? 'from' : 'to', p.conn.id + ' female end');
    if (e.ref.startsWith('bb.')) assert.ok(e.dir.y > 0.99, p.conn.id + ': breadboard ends point up');
  }
});

/** Is a data-frame point inside a plate's material (not in a hole or cut-out)? */
function inPlate(pt, plate, t) {
  const { o, U, V, N } = plateFrame(plate);
  const d = [pt.x - o[0], pt.y - o[1], pt.z - o[2]];
  const w = d[0] * N[0] + d[1] * N[1] + d[2] * N[2];
  if (!(w > 0.05 && w < t - 0.05)) return false;
  const u = d[0] * U[0] + d[1] * U[1] + d[2] * U[2], v = d[0] * V[0] + d[1] * V[1] + d[2] * V[2];
  const { outer, holes } = plateRings(plate);
  return pointInRing([u, v], outer) && !holes.some((h) => pointInRing([u, v], h));
}

test('no wire passes through a chassis plate except through the slot, notch or window the data cuts for it', () => {
  const t = data.design.chassis.thicknessMm;
  for (const p of plans) for (const pt of p.points) for (const plate of data.design.chassis.plates) {
    assert.ok(!inPlate(pt, plate, t), `${p.conn.id} passes through ${plate.plateId} at ${pt.toArray().map((v) => v.toFixed(1))}`);
  }
});

test('no wire passes through the breadboard body or below the desk; breadboard jumpers arrive from above', () => {
  const bb = A.bb;
  for (const p of plans) {
    for (const pt of p.points) {
      assert.ok(pt.y >= p.radius - 1e-6, p.conn.id + ' stays above the desk');
      const inBody = pt.x > bb.x0 + 0.2 && pt.x < bb.x1 - 0.2 && pt.z > bb.z0 + 0.2 && pt.z < bb.z1 - 0.2 && pt.y < bb.top - 0.3 && pt.y > bb.y0 + 0.2;
      assert.ok(!inBody, `${p.conn.id} passes through the breadboard at ${pt.toArray().map((v) => v.toFixed(1))}`);
    }
    for (const e of [p.a, p.b]) {
      if (!e.housing || e.housing.kind !== 'male') continue;
      // the stretch of wire just before the housing top is above it (it drops in, it does not come sideways)
      const inHousing = e.exit.distanceTo(e.P);
      const near = p.points.filter((q) => q.distanceTo(e.exit) < 4 && q.distanceTo(e.exit) > 1.5 && q.distanceTo(e.P) > inHousing);
      assert.ok(near.every((q) => q.y >= e.exit.y - 0.2), p.conn.id + ' drops into its housing from above');
    }
  }
});

test('wires do not run through the solid parts around them (every module, board, motor, wheel, fixing and the bank)', () => {
  // the only parts a wire may enter are its own two end parts (a socket, a splice, a hole)
  const kinds = ['devkitc', 'bank', 'tof', 'oled', 'cam-mb', 'cam-board', 'splice', 'buzzer', 'tcrt', 'motor', 'wheel', 'caster', 'electrolytic', 'switch', 'driver',
    'column', 'pillar', 'rear-stops', 'guide', 'bracket', 'usb-plug', 'button', 'resistor', 'ceramic'];
  const solid = data.drawnParts.filter((p) => kinds.includes(kindOf(p, data.design)));
  assert.ok(solid.length > 30);
  for (const p of plans) {
    const own = new Set([p.conn.from.split('.')[0], p.conn.to.split('.')[0]]);
    for (const part of solid) {
      if (own.has(part.partId)) continue;
      const r = part.rotationDeg || [0, 0, 0];
      const inv = new THREE.Quaternion().setFromEuler(new THREE.Euler(...r.map((d) => (d * Math.PI) / 180), 'XYZ')).invert();
      const h = part.sizeMm.map((s) => s / 2 - 0.4);
      for (const pt of p.points) {
        const l = pt.clone().sub(new THREE.Vector3(...part.position)).applyQuaternion(inv);
        assert.ok(!(Math.abs(l.x) < h[0] && Math.abs(l.y) < h[1] && Math.abs(l.z) < h[2]), `${p.conn.id} runs through ${part.partId}`);
      }
    }
  }
});
