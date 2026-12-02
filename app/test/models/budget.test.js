// Geometry: draw budget (app/CONTRACTS.md 6), disposal (7), the optional highlight (2.5) and determinism.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { data, provider, meshes } from './_setup.js';
import { disposeObject3D } from '../../src/core/dispose.js';

/** One full build like core does it at start. */
function buildAll() {
  const palette = provider.createMaterials(data);
  const desk = provider.buildDesk(palette);
  const parts = data.drawnParts.map((p) => provider.buildPart(p, palette));
  const wires = provider.buildWires(data.wiring, data.design, palette);
  return { palette, desk, parts, wires };
}

test('finished rover: draw calls and triangles inside the budgets (core 300 calls / 250,000 triangles; the UI target 150 calls)', () => {
  const { desk, parts, wires } = buildAll();
  const all = [desk, ...parts, wires].flatMap((o) => meshes(o));
  const tris = all.reduce((a, m) => a + m.geometry.index.count / 3, 0);
  // one mesh = one draw call in a normal frame (the shadow map is only redrawn on build, step and explode);
  // keep a margin under 150 for core's selection and hover outlines
  assert.ok(all.length <= 145, 'meshes ' + all.length);
  assert.equal(meshes(wires).length, data.tubeWires.length, 'one mesh per wire');
  assert.ok(tris <= 150000, 'triangles ' + tris);
  const perPart = parts.map((g) => meshes(g).length);
  assert.ok(Math.max(...perPart) <= 2, 'each part is at most a body mesh + one noPick mesh');
});

test('disposal: core\'s disposeObject3D frees every geometry, palette.dispose() frees the shared materials and textures', () => {
  const { palette, desk, parts, wires } = buildAll();
  const geos = new Set(), mats = new Set();
  for (const o of [desk, ...parts, wires]) o.traverse((x) => { if (x.geometry) geos.add(x.geometry); if (x.material) mats.add(x.material); });
  const freed = new Set();
  for (const g of geos) g.addEventListener('dispose', () => freed.add(g));
  const matFreed = new Set();
  for (const m of mats) m.addEventListener('dispose', () => matFreed.add(m));
  const texFreed = new Set();
  for (const t of palette.textures()) t.addEventListener('dispose', () => texFreed.add(t));
  for (const o of [desk, ...parts, wires]) disposeObject3D(o);
  assert.equal(freed.size, geos.size, 'every geometry freed by disposeObject3D');
  assert.equal(matFreed.size, 0, 'shared materials survive part disposal');
  palette.dispose();
  assert.equal(matFreed.size, mats.size, 'palette.dispose frees the materials');
  assert.equal(texFreed.size, palette.textures().length, 'and the textures');
});

test('highlight swaps in shared highlight copies and restores the originals; palette materials are never changed', () => {
  const { palette, parts, wires } = buildAll();
  const g = parts[0];
  const before = meshes(g).map((m) => m.material);
  const colours = before.map((m) => m.color.getHex());
  provider.highlight(g, 'selected');
  meshes(g).forEach((m, i) => { assert.notEqual(m.material, before[i]); assert.equal(m.material.userData.shared, true); assert.equal(m.material.type, before[i].type, 'same shader, no new program'); });
  provider.highlight(g, 'hover');
  provider.highlight(g, 'none');
  meshes(g).forEach((m, i) => assert.equal(m.material, before[i]));
  before.forEach((m, i) => assert.equal(m.color.getHex(), colours[i], 'original untouched'));
  const w = wires.children[0];
  const wm = meshes(w).map((m) => m.material);
  provider.highlight(w, 'selected'); provider.highlight(w, 'none');
  meshes(w).forEach((m, i) => assert.equal(m.material, wm[i]));
  const n = palette.count();
  provider.highlight(g, 'selected'); provider.highlight(g, 'none');
  assert.equal(palette.count(), n, 'highlight copies are cached, not made again');
  palette.dispose();
});

test('building is deterministic: the same data gives the same geometry', () => {
  const a = buildAll(), b = buildAll();
  const sig = (o) => meshes(o).map((m) => m.geometry.attributes.position.count + ':' + new THREE.Box3().setFromBufferAttribute(m.geometry.attributes.position).min.toArray().map((v) => v.toFixed(3)).join(',')).join('|');
  a.parts.forEach((g, i) => assert.equal(sig(g), sig(b.parts[i]), data.drawnParts[i].partId));
  assert.equal(sig(a.wires), sig(b.wires));
  a.palette.dispose(); b.palette.dispose();
});

test('the desk is one-sided, faces up, never pickable, and covers the area round Pip', () => {
  const { desk, palette } = buildAll();
  assert.equal(desk.userData.noPick, true);
  assert.equal(desk.material.side, THREE.FrontSide);
  const n = desk.geometry.attributes.normal;
  for (let i = 0; i < n.count; i++) assert.ok(n.getY(i) > 0.999);
  const b = new THREE.Box3().setFromObject(desk);
  const env = data.design.envelope;
  assert.ok(b.max.y < 1e-6 && b.min.y > -1e-6, 'on y = 0');
  assert.ok(b.max.x - b.min.x > env.footprintMm.x * 5 && b.max.z - b.min.z > env.footprintMm.z * 4, 'much bigger than Pip');
  palette.dispose();
});
