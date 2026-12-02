// core/coords.js: Euler XYZ, local -> world, pins and boxes, checked against three.js itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { rotationXYZ, rotate, localToWorld, pinWorld, partWorldBox, unionBoxes, splitRef, D2R } from '../../src/core/coords.js';
import { prepareData } from '../../src/core/data.js';
import { loadRaw } from '../helpers/data.js';

const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const data = prepareData(loadRaw());

test('rotationXYZ matches three.js Matrix4.makeRotationFromEuler (order XYZ)', () => {
  const angles = [[0, 0, 0], [-8, 0, 0], [0, 180, 0], [0, 0, 180], [0, -33.69, 0], [12, -47, 133], [-90, 45, 30]];
  for (const a of angles) {
    const m = rotationXYZ(a);
    const t = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(a[0] * D2R, a[1] * D2R, a[2] * D2R, 'XYZ'));
    const e = t.elements; // column-major
    const rowMajor = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
    rowMajor.forEach((v, i) => assert.ok(near(m[i], v, 1e-12), 'angles ' + a + ' element ' + i));
  }
});

test('localToWorld = three.js Object3D.localToWorld for every drawn part (pins and corners)', () => {
  for (const p of data.drawnParts) {
    const o = new THREE.Object3D();
    o.position.set(...p.position);
    const r = p.rotationDeg || [0, 0, 0];
    o.rotation.set(r[0] * D2R, r[1] * D2R, r[2] * D2R, 'XYZ');
    o.updateMatrixWorld(true);
    const pts = [[0, 0, 0], p.sizeMm.map((s) => s / 2), ...(p.pins || []).map((q) => q.local)];
    for (const l of pts) {
      const ours = localToWorld(p, l);
      const theirs = o.localToWorld(new THREE.Vector3(...l));
      assert.ok(near(ours[0], theirs.x, 1e-9) && near(ours[1], theirs.y, 1e-9) && near(ours[2], theirs.z, 1e-9), p.partId + ' ' + l);
    }
  }
});

test('partWorldBox equals three.js Box3 of the rotated box', () => {
  for (const p of data.drawnParts) {
    const g = new THREE.Mesh(new THREE.BoxGeometry(...p.sizeMm));
    g.position.set(...p.position);
    const r = p.rotationDeg || [0, 0, 0];
    g.rotation.set(r[0] * D2R, r[1] * D2R, r[2] * D2R, 'XYZ');
    g.updateMatrixWorld(true);
    const b3 = new THREE.Box3().setFromObject(g, true);
    const ours = partWorldBox(p);
    for (const [k, v] of [['x0', b3.min.x], ['x1', b3.max.x], ['y0', b3.min.y], ['y1', b3.max.y], ['z0', b3.min.z], ['z1', b3.max.z]]) {
      assert.ok(near(ours[k], v, 1e-6), p.partId + ' ' + k + ' ' + ours[k] + ' vs ' + v);
    }
    g.geometry.dispose();
  }
  const moved = partWorldBox(data.drawnParts[0], [1, 2, 3]), base = partWorldBox(data.drawnParts[0]);
  assert.ok(near(moved.x0, base.x0 + 1) && near(moved.y1, base.y1 + 2) && near(moved.z0, base.z0 + 3));
});

test('pin references: exactly one dot, known part and pin, drawn part', () => {
  assert.deepEqual(splitRef('brain.GPIO4'), { partId: 'brain', pin: 'GPIO4' });
  assert.equal(splitRef('a.b.c'), null);
  assert.equal(splitRef('.x'), null);
  assert.equal(splitRef('x.'), null);
  assert.equal(splitRef(7), null);
  assert.equal(pinWorld(data.partById, 'no-part.X'), null);
  const p = data.drawnParts.find((q) => (q.pins || []).length);
  assert.equal(pinWorld(data.partById, p.partId + '.NO_SUCH_PIN'), null);
  const off = [...data.partById.values()].find((q) => !q.onRover && (q.pins || []).length);
  if (off) assert.equal(pinWorld(data.partById, off.partId + '.' + off.pins[0].name), null, 'off-rover parts have no world position');
});

test('unionBoxes and rotate', () => {
  assert.equal(unionBoxes([]), null);
  const u = unionBoxes([{ x0: 0, x1: 1, y0: 0, y1: 1, z0: 0, z1: 1 }, null, { x0: -2, x1: 0, y0: 0.5, y1: 3, z0: 0, z1: 0.5 }]);
  assert.deepEqual(u, { x0: -2, x1: 1, y0: 0, y1: 3, z0: 0, z1: 1 });
  const v = rotate(rotationXYZ([0, 90, 0]), [0, 0, 1]); // +Z turned 90 degrees about +Y goes to +X
  assert.ok(near(v[0], 1, 1e-12) && near(v[1], 0, 1e-12) && near(v[2], 0, 1e-12));
});
