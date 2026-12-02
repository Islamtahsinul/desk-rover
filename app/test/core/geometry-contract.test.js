// Contract test for the geometry provider (app/CONTRACTS.md section 2).
// It runs models/index.js `provider` in node (no WebGL needed) against the real data and checks the rules core
// relies on. The geometry code replaces the placeholder implementation; this test must keep passing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { provider } from '../../src/models/index.js';
import { missingProvider, REQUIRED_PROVIDER } from '../../src/core/scene.js';
import { prepareData } from '../../src/core/data.js';
import { disposeObject3D } from '../../src/core/dispose.js';
import { loadRaw } from '../helpers/data.js';

const data = prepareData(loadRaw());
const TOL_MM = 0.5; // a part's drawing may not stick out of its design.json box by more than this

test('the provider has every required function', () => {
  assert.deepEqual(missingProvider(provider), []);
  assert.deepEqual([...REQUIRED_PROVIDER], ['createMaterials', 'buildPart', 'buildWires', 'explodeOffset', 'partStage', 'wireStage']);
  for (const k of ['buildDesk', 'highlight']) if (k in provider) assert.equal(typeof provider[k], 'function', k + ' is a function when present');
});

test('buildPart: one THREE.Group per drawn part, tagged, unplaced, inside its box, shared materials', () => {
  const mats = provider.createMaterials(data);
  for (const part of data.drawnParts) {
    const g = provider.buildPart(part, mats);
    assert.ok(g && g.isGroup, part.partId + ' returns a THREE.Group');
    assert.equal(g.userData.partId, part.partId);
    assert.ok(g.position.length() === 0 && g.rotation.x === 0 && g.rotation.y === 0 && g.rotation.z === 0 && g.scale.x === 1, part.partId + ': core places the group, not buildPart');
    g.updateMatrixWorld(true);
    const box = new THREE.Box3();
    g.traverse((o) => { if (o.isMesh && !o.userData.noPick) box.expandByObject(o, true); });
    assert.ok(!box.isEmpty(), part.partId + ' draws something');
    const h = part.sizeMm.map((s) => s / 2 + TOL_MM);
    assert.ok(box.min.x >= -h[0] && box.max.x <= h[0] && box.min.y >= -h[1] && box.max.y <= h[1] && box.min.z >= -h[2] && box.max.z <= h[2],
      part.partId + ' stays inside its sizeMm box: ' + JSON.stringify({ min: box.min, max: box.max, size: part.sizeMm }));
    let inner = 0;
    g.traverse((o) => { if (o !== g && o.userData && o.userData.partId && o.userData.partId !== part.partId) inner++; });
    assert.equal(inner, 0, part.partId + ': children do not claim another partId');
    g.traverse((o) => {
      if (!o.material) return;
      for (const m of [].concat(o.material)) assert.equal(m.userData.shared, true, part.partId + ': palette materials are shared');
    });
    disposeObject3D(g);
  }
  mats.dispose();
});

test('buildWires: exactly one tagged object per drawn connection, with its stage', () => {
  const mats = provider.createMaterials(data);
  const root = provider.buildWires(data.wiring, data.design, mats);
  assert.ok(root && root.isObject3D);
  const tagged = [];
  root.traverse((o) => { if (o.userData && o.userData.wireId) tagged.push(o); });
  const ids = tagged.map((o) => o.userData.wireId);
  assert.equal(new Set(ids).size, ids.length, 'no wireId is used twice');
  assert.deepEqual([...ids].sort(), data.tubeWires.map((c) => c.id).sort(), 'one object per drawn connection (legs and traces are not tubes)');
  for (const o of tagged) {
    const c = data.wireById.get(o.userData.wireId);
    assert.equal(o.userData.stage, c.stage, o.userData.wireId + ' stage');
    assert.equal(provider.wireStage(c), c.stage);
  }
  assert.deepEqual(root.userData.warnings || [], [], 'every wire end was placed');
  disposeObject3D(root);
  mats.dispose();
});

test('explode and step data: offset 0 when assembled, along explode.dir by distMm when fully exploded', () => {
  for (const part of data.drawnParts) {
    assert.deepEqual(provider.explodeOffset(part, 0).map((v) => v + 0), [0, 0, 0], part.partId);
    const o = provider.explodeOffset(part, 1);
    assert.ok(Array.isArray(o) && o.length === 3 && o.every(Number.isFinite), part.partId);
    const len = Math.hypot(...o), want = part.explode.distMm * Math.hypot(...part.explode.dir);
    assert.ok(Math.abs(len - want) < 0.01, part.partId + ' moves ' + len + ' mm, design says ' + want);
    const dot = o[0] * part.explode.dir[0] + o[1] * part.explode.dir[1] + o[2] * part.explode.dir[2];
    assert.ok(part.explode.distMm === 0 || dot > 0, part.partId + ' moves along explode.dir');
    assert.equal(provider.partStage(part), part.explode.order, part.partId + ': stage = explode.order (the step slider relies on it)');
  }
});
