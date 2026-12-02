// Shared setup for the geometry tests (not a test file itself: no .test.js suffix).
// Builds every design.json part, the wires and the desk ONCE per test file with the real data, in node.
import * as THREE from 'three';
import { prepareData } from '../../src/core/data.js';
import { loadRaw } from '../helpers/data.js';
import { provider } from '../../src/models/index.js';

export const data = prepareData(loadRaw());
export { provider };

let cache = null;
/** { palette, groups: Map(partId -> Group) for EVERY design.json part, wires, desk } */
export function built() {
  if (cache) return cache;
  const palette = provider.createMaterials(data);
  const groups = new Map(data.design.parts.map((p) => [p.partId, provider.buildPart(p, palette)]));
  const wires = provider.buildWires(data.wiring, data.design, palette);
  const desk = provider.buildDesk(palette);
  cache = { palette, groups, wires, desk };
  return cache;
}

/** Meshes under an object; `pickable` = only those not marked noPick. */
export function meshes(obj, { pickable = false } = {}) {
  const out = [];
  obj.traverse((o) => { if (o.isMesh && (!pickable || !o.userData.noPick)) out.push(o); });
  return out;
}

/** Local-frame bounding box of a part group's meshes. */
export function boxOf(group, opts) {
  group.updateMatrixWorld(true);
  const b = new THREE.Box3();
  for (const m of meshes(group, opts)) b.expandByObject(m, true);
  return b;
}

/** Triangles of a mesh in its own frame: [Triangle]. */
export function triangles(mesh) {
  const p = mesh.geometry.attributes.position, ix = mesh.geometry.index;
  const out = [];
  const n = ix ? ix.count : p.count;
  for (let i = 0; i < n; i += 3) {
    const a = ix ? ix.getX(i) : i, b = ix ? ix.getX(i + 1) : i + 1, c = ix ? ix.getX(i + 2) : i + 2;
    out.push(new THREE.Triangle(new THREE.Vector3().fromBufferAttribute(p, a), new THREE.Vector3().fromBufferAttribute(p, b), new THREE.Vector3().fromBufferAttribute(p, c)));
  }
  return out;
}

/** World (data frame) placement of a part group, as core does it. */
export function place(group, part) {
  group.position.set(...part.position);
  const r = part.rotationDeg || [0, 0, 0];
  group.rotation.set(r[0] * Math.PI / 180, r[1] * Math.PI / 180, r[2] * Math.PI / 180, 'XYZ');
  group.updateMatrixWorld(true);
  return group;
}

export const polyLength = (pts) => pts.reduce((a, v, i) => a + (i ? v.distanceTo(pts[i - 1]) : 0), 0);
