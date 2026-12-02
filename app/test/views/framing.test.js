// Preset framing (App QA APP-006): each preset frames Pip from its own side, so Pip fills PRESET_FILL of the view
// in its tighter direction, centred, and nothing leaves the view. Checked with a real three.js camera built the way
// views/orbit.js builds it (position from the orbit state, the same 'up', lookAt the target). Node, no DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { presetOrbit, positionFromSpherical, cameraUpFor, cameraBasis, fitDistanceToPoints, framePoints, boxCorners, toDisplay, boxToDisplay, PRESETS, PRESET_FILL, ORBIT_LIMITS, D2R } from '../../src/views/camera-math.js';
import { prepareData } from '../../src/core/data.js';
import { partWorldBox, unionBoxes } from '../../src/core/coords.js';
import { loadRaw } from '../helpers/data.js';

const FOV = 35;
const data = prepareData(loadRaw());
const boxes = data.drawnParts.map((p) => partWorldBox(p));
const roverBox = unionBoxes(boxes);

/** NDC extent of every part-box corner for a preset orbit state, through a real three.js camera. */
function seen(s, aspect) {
  const cam = new THREE.PerspectiveCamera(FOV, aspect, 1, 20000);
  const p = positionFromSpherical(s.target, s.radius, s.polar, s.azimuth);
  const u = cameraUpFor(s.polar);
  cam.position.set(p.x, p.y, p.z); cam.up.set(u.x, u.y, u.z); cam.lookAt(s.target.x, s.target.y, s.target.z);
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const r = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const b of boxes) for (const c of boxCorners(boxToDisplay(b))) {
    const v = new THREE.Vector3(c.x, c.y, c.z).project(cam);
    r.x0 = Math.min(r.x0, v.x); r.x1 = Math.max(r.x1, v.x); r.y0 = Math.min(r.y0, v.y); r.y1 = Math.max(r.y1, v.y);
  }
  return r;
}

test('every preset: Pip fills PRESET_FILL of the view in its tighter direction, centred, nothing outside', () => {
  assert.ok(PRESET_FILL >= 0.65 && PRESET_FILL <= 0.78, 'fill ' + PRESET_FILL);
  for (const aspect of [764 / 614, 16 / 9, 1, 0.75]) {
    for (const name of Object.keys(PRESETS)) {
      const s = presetOrbit(name, roverBox, FOV, aspect, PRESET_FILL, boxes);
      const r = seen(s, aspect);
      const fill = Math.max((r.x1 - r.x0) / 2, (r.y1 - r.y0) / 2);
      const tag = name + ' @ ' + aspect.toFixed(2);
      assert.ok(Math.abs(fill - PRESET_FILL) < 0.01, tag + ': fill ' + fill.toFixed(3));
      assert.ok(Math.abs((r.x0 + r.x1) / 2) < 0.01 && Math.abs((r.y0 + r.y1) / 2) < 0.01, tag + ': centred ' + JSON.stringify(r));
      assert.ok(r.x0 > -1 && r.x1 < 1 && r.y0 > -1 && r.y1 < 1, tag + ': inside the view');
      assert.ok(s.radius >= ORBIT_LIMITS.radiusMin && s.radius <= ORBIT_LIMITS.radiusMax, tag + ': radius ' + s.radius);
    }
  }
});

test('presets are framed from their own side: a different distance per view, all closer than one sphere fit', () => {
  const aspect = 764 / 614;
  const r = Object.fromEntries(Object.keys(PRESETS).map((n) => [n, presetOrbit(n, roverBox, FOV, aspect, PRESET_FILL, boxes).radius]));
  assert.ok(new Set(Object.values(r).map((x) => Math.round(x))).size >= 3, JSON.stringify(r));
  // the old single bounding-sphere distance (margin 1.35) for this box, as Rev C 0.1.0 used for every preset
  const sphere = (Math.hypot(roverBox.x1 - roverBox.x0, roverBox.y1 - roverBox.y0, roverBox.z1 - roverBox.z0) / 2) * 1.35 / Math.sin(Math.min(FOV * D2R / 2, Math.atan(Math.tan(FOV * D2R / 2) * aspect)));
  for (const [n, x] of Object.entries(r)) assert.ok(x < sphere, n + ' ' + x.toFixed(0) + ' vs sphere ' + sphere.toFixed(0));
});

test('fit maths: a cube seen straight on fills exactly the asked fraction; the basis matches three.js lookAt', () => {
  const cube = { x0: -50, x1: 50, y0: -50, y1: 50, z0: -50, z1: 50 };
  const pts = boxCorners(cube);
  const d = fitDistanceToPoints(pts, { x: 0, y: 0, z: 0 }, 90 * D2R, 0, FOV, 1, 0.5);
  // the near face (z = +50) binds: 50 / ((d - 50) * tan(17.5 deg)) = 0.5
  assert.ok(Math.abs(50 / ((d - 50) * Math.tan(17.5 * D2R)) - 0.5) < 1e-9, 'd ' + d);
  const f = framePoints(pts, 90 * D2R, 0, FOV, 1, 0.5);
  assert.ok(Math.abs(f.target.x) < 1e-6 && Math.abs(f.target.y) < 1e-6, 'a centred cube stays centred');
  for (const [polar, az] of [[58, -38], [80, 0], [80, 90], [5, -180], [175, -180]]) {
    const b = cameraBasis(polar * D2R, az * D2R);
    const cam = new THREE.PerspectiveCamera();
    const p = positionFromSpherical({ x: 0, y: 0, z: 0 }, 100, polar * D2R, az * D2R);
    const u = cameraUpFor(polar * D2R);
    cam.position.set(p.x, p.y, p.z); cam.up.set(u.x, u.y, u.z); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    assert.ok(right.distanceTo(new THREE.Vector3(b.right.x, b.right.y, b.right.z)) < 1e-9 && up.distanceTo(new THREE.Vector3(b.up.x, b.up.y, b.up.z)) < 1e-9, polar + '/' + az);
  }
  // without part boxes the content box itself is framed (the old call signature still works)
  const s = presetOrbit('home', roverBox, FOV, 1.5);
  assert.ok(s && s.radius > ORBIT_LIMITS.radiusMin, 'box-only preset');
  assert.deepEqual(toDisplay({ x: 1, y: 2, z: 3 }), { x: -1, y: 2, z: 3 });
});
