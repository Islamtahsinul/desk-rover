// Geometry: explode and step data (app/CONTRACTS.md 2.4) from design.json explode{dir, distMm, order} and steps.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { data, provider } from './_setup.js';
import { stageSummary } from '../../src/models/index.js';

test('explode data is present and sane for every drawn part: unit direction, a distance, an order that is a stage', () => {
  const stageNs = new Set(data.stages.map((s) => s.n));
  assert.ok(data.drawnParts.length > 0);
  for (const p of data.drawnParts) {
    const e = p.explode;
    assert.ok(e && Array.isArray(e.dir) && e.dir.length === 3, p.partId + ' has explode.dir');
    assert.ok(Math.abs(Math.hypot(...e.dir) - 1) < 0.01, p.partId + ' dir is a unit vector');
    assert.ok(e.distMm > 0, p.partId + ' moves when exploded');
    assert.ok(Number.isInteger(e.order) && stageNs.has(e.order), p.partId + ' order ' + e.order + ' is a stage');
  }
});

test('explodeOffset: zero assembled, straight along dir, linear in t (the core test reads t = 0.5), clamped', () => {
  for (const p of data.drawnParts) {
    const { dir, distMm } = p.explode;
    for (const t of [0, 0.25, 0.5, 1]) {
      const o = provider.explodeOffset(p, t);
      o.forEach((v, i) => assert.ok(Math.abs(v - dir[i] * distMm * t) < 1e-9, `${p.partId} t=${t} axis ${i}`));
    }
    assert.deepEqual(provider.explodeOffset(p, 2).map((v) => +v.toFixed(9)), provider.explodeOffset(p, 1).map((v) => +v.toFixed(9)));
    assert.deepEqual(provider.explodeOffset(p, -1).map((v) => v + 0), [0, 0, 0]);
    assert.deepEqual(provider.explodeOffset(p, 'x').map((v) => v + 0), [0, 0, 0]);
  }
});

test('stages: partStage = explode.order, wireStage = connection.stage, and both match steps.json partsAdded / wiresAdded', () => {
  for (const p of data.drawnParts) assert.equal(provider.partStage(p), p.explode.order, p.partId);
  for (const c of data.wiring.connections) assert.equal(provider.wireStage(c), c.stage, c.id);
  const { stages, problems } = stageSummary(data.design, data.wiring, data.steps);
  assert.deepEqual(problems, []);
  for (const s of stages) {
    const parts = data.drawnParts.filter((p) => p.explode.order === s.n).map((p) => p.partId).sort();
    assert.deepEqual(parts, s.partsAdded.filter((id) => data.partById.get(id) && data.partById.get(id).onRover).sort(), 'stage ' + s.n + ' parts');
  }
});

test('the camera add-on parts arrive together in their own stage, and only they are flagged cameraAddOn', () => {
  const cam = data.drawnParts.filter((p) => p.cameraAddOn);
  assert.ok(cam.length >= 1);
  const ns = new Set(cam.map((p) => provider.partStage(p)));
  assert.equal(ns.size, 1, 'one stage for the camera add-on');
  const n = [...ns][0];
  for (const p of data.drawnParts.filter((q) => provider.partStage(q) === n)) assert.equal(p.cameraAddOn, true, p.partId + ' in the camera stage is an add-on part');
});
