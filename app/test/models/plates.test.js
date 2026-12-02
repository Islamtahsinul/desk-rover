// Geometry: the chassis plates are cut from design.chassis.plates (the same outlines as the 1:1 template), so the
// 3D model and the template cannot drift apart. Holes, slots, pockets, windows and edge notches are really cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { data, built, meshes, boxOf } from './_setup.js';
import { plateRings, plateFrame } from '../../src/models/builders/chassis.js';
import { ringArea, pointInRing } from '../../src/models/kit/geo.js';
import { ATLAS_PX, REGIONS } from '../../src/models/kit/atlas.js';

const { groups } = built();
const plates = data.design.chassis.plates;
const t = data.design.chassis.thicknessMm;

/** Area of the top cap of a plate model (triangles facing along the plate normal), in the plate's (u, v) frame. */
function capArea(group, plate) {
  const { N } = plateFrame(plate);
  const n = new THREE.Vector3(...N);
  let area = 0;
  for (const m of meshes(group, { pickable: true })) {
    const p = m.geometry.attributes.position, ix = m.geometry.index.array;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), f = new THREE.Vector3(), e = new THREE.Vector3();
    for (let i = 0; i < ix.length; i += 3) {
      a.fromBufferAttribute(p, ix[i]); b.fromBufferAttribute(p, ix[i + 1]); c.fromBufferAttribute(p, ix[i + 2]);
      f.subVectors(b, a).cross(e.subVectors(c, a));
      const d = f.dot(n);
      if (d > 0 && Math.abs(d) > 0.999 * f.length()) area += f.length() / 2;
    }
  }
  return area;
}

test('every chassis plate is modelled from its outline: the model box is the part box', () => {
  for (const plate of plates) {
    const part = data.partById.get(plate.partId);
    assert.ok(part, plate.plateId + ' has a part');
    const b = boxOf(groups.get(plate.partId), { pickable: true });
    const size = b.getSize(new THREE.Vector3()).toArray();
    part.sizeMm.forEach((s, i) => assert.ok(Math.abs(size[i] - s) < 0.05, `${plate.plateId} axis ${i}: ${size[i]} vs ${s}`));
  }
});

test('holes, slots, pockets and notches are cut: the top face area is the outline area less every opening', () => {
  for (const plate of plates) {
    const holes = (plate.holes || []).reduce((a, h) => a + Math.PI * (h.diaMm / 2) ** 2, 0);
    const cuts = (plate.cutouts || []).reduce((a, c) => a + c.sizeMm[0] * c.sizeMm[1], 0);
    const want = (plate.areaMm2 ?? Math.abs(ringArea(plate.outline))) - holes - cuts;
    const got = capArea(groups.get(plate.partId), plate);
    assert.ok(Math.abs(got - want) / want < 0.006, `${plate.plateId}: model ${got.toFixed(0)} mm2, outline less openings ${want.toFixed(0)} mm2`);
  }
});

test('edge notches break through the outline (the camera lead notch in the head, the rear sensor notch in the base)', () => {
  let notches = 0;
  for (const plate of plates) {
    const { outer, holes } = plateRings(plate);
    for (const c of plate.cutouts || []) {
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => [c.centre[0] + (sx * c.sizeMm[0]) / 2, c.centre[1] + (sy * c.sizeMm[1]) / 2]);
      const insideOutline = corners.every((p) => pointInRing(p, plate.outline));
      if (insideOutline) {
        assert.ok(holes.some((h) => pointInRing(c.centre, h)), plate.plateId + ' ' + c.id + ' is a hole');
      } else {
        notches++;
        assert.ok(!pointInRing(c.centre, outer), plate.plateId + ' ' + c.id + ' is cut out of the outline');
        assert.ok(/notch|open/i.test(c.purpose + ' ' + c.id), plate.plateId + ' ' + c.id + ' says it is a notch');
      }
    }
    assert.equal(holes.length >= (plate.holes || []).length, true);
  }
  assert.ok(notches >= 1, 'the data has edge notches');
});

test('plywood look: faces use the grain region, cut edges the 3-ply laminations; painted plates keep the grain', () => {
  for (const plate of plates) {
    const g = groups.get(plate.partId);
    const regions = new Set();
    for (const m of meshes(g, { pickable: true })) {
      const uv = m.geometry.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        const U = uv.getX(i) * ATLAS_PX, V = uv.getY(i) * ATLAS_PX;
        for (const [name, r] of Object.entries(REGIONS)) if (U >= r.x && U <= r.x + r.w && V >= r.y && V <= r.y + r.h) regions.add(name);
      }
    }
    assert.ok(regions.has('grain') && regions.has('plyEdge'), plate.plateId + ': ' + [...regions]);
  }
  void t;
});
