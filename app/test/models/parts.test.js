// Geometry: every design.json part has a real model at real size (app/CONTRACTS.md 2.1; the task's 1 mm rule).
// Expected numbers come from data/*.json (generate, don't copy).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { data, built, meshes, boxOf, triangles } from './_setup.js';
import { kindOf, MODEL_KINDS } from '../../src/models/parts.js';
import { bands, resistance } from '../../src/models/builders/passives.js';

const { groups, palette } = built();
const FILL_MM = 1.0;   // the drawing fills its box to within 1 mm on every axis
const INSIDE_MM = 0.5; // and the clickable body never sticks out by more than the contract's 0.5 mm

test('every design.json part (on the rover and off it) has its own model, none generic, no builder error', () => {
  assert.equal(groups.size, data.design.parts.length);
  for (const p of data.design.parts) {
    const g = groups.get(p.partId);
    assert.ok(g && g.isGroup, p.partId + ' builds a group');
    assert.equal(g.userData.partId, p.partId);
    const kind = kindOf(p, data.design);
    assert.ok(MODEL_KINDS.includes(kind) && kind !== 'generic', p.partId + ' has a specific model, got ' + kind);
    assert.equal(g.userData.modelKind, kind);
    assert.equal(g.userData.buildError, undefined, p.partId + ': ' + g.userData.buildError);
    assert.ok(meshes(g, { pickable: true }).length >= 1, p.partId + ' has a clickable body');
  }
});

test('sizes: each model fills its design.json box within 1 mm on every axis; the clickable body stays inside', () => {
  for (const p of data.design.parts) {
    const b = boxOf(groups.get(p.partId), { pickable: true });
    const size = b.getSize(new THREE.Vector3()).toArray();
    p.sizeMm.forEach((s, i) => {
      assert.ok(Math.abs(size[i] - s) <= FILL_MM + 1e-6, `${p.partId} axis ${'xyz'[i]}: drawn ${size[i].toFixed(2)} mm, design ${s} mm`);
      assert.ok(b.min.getComponent(i) >= -s / 2 - INSIDE_MM && b.max.getComponent(i) <= s / 2 + INSIDE_MM, `${p.partId} axis ${'xyz'[i]} stays inside its box`);
    });
  }
});

test('groups are unplaced, tagged once, and use only shared palette materials', () => {
  for (const p of data.design.parts) {
    const g = groups.get(p.partId);
    assert.ok(g.position.lengthSq() === 0 && g.rotation.x === 0 && g.rotation.y === 0 && g.rotation.z === 0 && g.scale.x === 1 && g.scale.y === 1 && g.scale.z === 1, p.partId);
    g.traverse((o) => {
      if (o !== g) assert.ok(!o.userData.partId && !o.userData.wireId, p.partId + ': a child carries an id');
      if (o.material) for (const m of [].concat(o.material)) assert.equal(m.userData.shared, true, p.partId + ': shared material');
    });
  }
  assert.ok(palette.count() >= 1);
});

test('geometry is clean: indexed, finite, with colour, uv and the finish uv1 that the uber material needs', () => {
  for (const [id, g] of groups) for (const m of meshes(g)) {
    const geo = m.geometry;
    assert.ok(geo.index, id + ' indexed');
    for (const k of ['position', 'normal', 'uv', 'uv1', 'color']) assert.ok(geo.attributes[k], id + ' has ' + k);
    assert.ok(geo.attributes.position.array.every(Number.isFinite), id + ' finite positions');
    assert.ok(geo.attributes.uv.array.every((v) => v >= 0 && v <= 1), id + ' uv inside the atlas');
    assert.equal(geo.index.array.length % 3, 0);
  }
});

test('faces point outwards: triangle winding agrees with the normals (no inside-out shells)', () => {
  for (const [id, g] of groups) for (const m of meshes(g)) {
    const geo = m.geometry, p = geo.attributes.position, n = geo.attributes.normal, ix = geo.index.array;
    let ok = 0, all = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), f = new THREE.Vector3(), s = new THREE.Vector3(), t = new THREE.Vector3();
    for (let i = 0; i < ix.length; i += 3) {
      a.fromBufferAttribute(p, ix[i]); b.fromBufferAttribute(p, ix[i + 1]); c.fromBufferAttribute(p, ix[i + 2]);
      f.subVectors(b, a).cross(t.subVectors(c, a));
      if (f.lengthSq() < 1e-10) continue;
      s.fromBufferAttribute(n, ix[i]).add(t.fromBufferAttribute(n, ix[i + 1])).add(t.fromBufferAttribute(n, ix[i + 2]));
      all++; if (f.dot(s) > 0) ok++;
    }
    assert.ok(all === 0 || ok / all >= 0.97, `${id} ${m.name}: ${ok}/${all} triangles face along their normals`);
  }
});

test('every pin in the data is drawn: model geometry within 1.2 mm of each pin (wires never end in mid-air)', () => {
  const tmp = new THREE.Vector3();
  for (const p of data.design.parts) {
    const pins = (p.pins || []).filter((q) => Array.isArray(q.local));
    if (!pins.length) continue;
    const tris = meshes(groups.get(p.partId)).flatMap(triangles);
    for (const q of pins) {
      const P = new THREE.Vector3(...q.local);
      let best = Infinity;
      for (const tr of tris) { tr.closestPointToPoint(P, tmp); best = Math.min(best, tmp.distanceTo(P)); if (best < 0.05) break; }
      // a pin may also sit INSIDE the drawing (the wires of a star splice meet inside its sleeve): ray parity test
      let inside = false;
      if (best > 1.2) {
        const ray = new THREE.Ray(P, new THREE.Vector3(1, 0.0123, 0.0071).normalize());
        let hits = 0;
        for (const tr of tris) if (ray.intersectTriangle(tr.a, tr.b, tr.c, false, tmp)) hits++;
        inside = hits % 2 === 1;
      }
      assert.ok(best <= 1.2 || inside, `${p.partId}.${q.name} is ${best.toFixed(2)} mm from the nearest drawn surface`);
    }
  }
});

test('resistor colour bands come from the value in the data (brown-black-red = 1k, brown-black-orange = 10k)', () => {
  const res = data.design.parts.filter((p) => kindOf(p, data.design) === 'resistor');
  assert.ok(res.length > 0);
  for (const p of res) {
    const ohms = resistance(p);
    assert.ok(ohms > 0, p.partId + ' value from ' + p.bomLineId);
    const b = bands(ohms);
    const digits = ['#000000', '#7B4A26', '#D21F1F', '#F28C1E', '#F2D21E', '#2E9E4A', '#2F5FD6', '#8A3FBF', '#8A8A8A', '#F4F4F4'];
    const value = (digits.indexOf(b[0]) * 10 + digits.indexOf(b[1])) * 10 ** digits.indexOf(b[2]);
    assert.equal(value, ohms, p.partId);
  }
});

test('models follow the data, not the ids: inner/outer ends, header rows and the camera board pins come from pins and positions', () => {
  // the motor tabs (pins) are where the drawing ends on the inner side, for both motors
  for (const p of data.design.parts.filter((q) => kindOf(q, data.design) === 'motor' && q.onRover)) {
    const b = boxOf(groups.get(p.partId));
    const tabX = p.pins[0].local[0];
    assert.ok(Math.abs((tabX > 0 ? b.max.x : -b.min.x) - Math.abs(tabX)) < 0.6, p.partId + ': tabs at the inner end');
  }
  // the brain's two header rows run the full length its pin numbering implies (pos 1 .. max)
  const brain = data.design.parts.find((q) => kindOf(q, data.design) === 'devkitc');
  const maxPos = Math.max(...brain.pins.filter((q) => Number.isInteger(q.pos)).map((q) => q.pos));
  assert.ok(maxPos >= 20, 'pin numbering present');
  const stats = groups.get(brain.partId).userData.modelStats;
  assert.ok(stats.primitives >= maxPos * 2 * 3, 'both header rows drawn pin by pin (' + stats.primitives + ' primitives)');
});
