// views/camera-math.js: pure camera maths, retuned for Pip (~150 mm): radius 150-1500 mm, 0.05 mm tolerance,
// and the data-frame mirror (the data's +X = Pip's right must show on the right).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sphericalFromLook, positionFromSpherical, angleDelta, blendOrbit, orbitClose, fitDistance, fitRadius, zoomTowards, orthoExtents,
  presetOrbit, orbitFromStageView, clampTarget, toDisplay, toData, boxToDisplay, boxFromCentreSize, ORBIT_LIMITS, CLOSE_MM, D2R, PRESETS
} from '../../src/views/camera-math.js';
import { prepareData } from '../../src/core/data.js';
import { partWorldBox, unionBoxes } from '../../src/core/coords.js';
import { loadRaw } from '../helpers/data.js';

const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const data = prepareData(loadRaw());
const roverBox = unionBoxes(data.drawnParts.map((p) => partWorldBox(p)));
const FOV = 35;

test('limits are for a ~150 mm object: 150-1500 mm, polar 5-175 degrees, tolerance 0.05 mm', () => {
  assert.equal(ORBIT_LIMITS.radiusMin, 150);
  assert.equal(ORBIT_LIMITS.radiusMax, 1500);
  assert.ok(near(ORBIT_LIMITS.polarMin, 5 * D2R) && near(ORBIT_LIMITS.polarMax, 175 * D2R));
  assert.equal(CLOSE_MM, 0.05);
});

test('spherical round trip at Pip scale', () => {
  const look = { x: 0, y: 50, z: -35 }, pos = { x: 240, y: 300, z: 140 };
  const s = sphericalFromLook(pos, look);
  const p = positionFromSpherical(look, s.radius, s.polar, s.azimuth);
  assert.ok(near(p.x, pos.x, 1e-9) && near(p.y, pos.y, 1e-9) && near(p.z, pos.z, 1e-9));
});

test('azimuth blends the short way round', () => {
  assert.ok(near(angleDelta(170 * D2R, -170 * D2R), 20 * D2R, 1e-9));
  const a = { target: { x: 0, y: 0, z: 0 }, radius: 400, polar: 1, azimuth: 170 * D2R, fov: FOV };
  const m = blendOrbit(a, { ...a, azimuth: -170 * D2R }, 0.5);
  assert.ok(near(Math.cos(m.azimuth), Math.cos(Math.PI), 1e-9));
});

test('orbitClose: 0.04 mm is the same view, 0.06 mm is not', () => {
  const a = { target: { x: 0, y: 40, z: 0 }, radius: 400, polar: 1, azimuth: 0.5, fov: FOV };
  assert.equal(orbitClose(a, { ...a, target: { x: 0.04, y: 40, z: 0 } }), true);
  assert.equal(orbitClose(a, { ...a, target: { x: 0.06, y: 40, z: 0 } }), false);
  assert.equal(orbitClose(a, { ...a, radius: 400.06 }), false);
});

test('fitDistance grows with the box and with a narrower view; fitRadius stays inside the limits', () => {
  const box = { x0: -70, x1: 70, y0: 0, y1: 110, z0: -125, z1: 60 };
  const d1 = fitDistance(box, FOV, 1.5), d2 = fitDistance({ ...box, x1: 300 }, FOV, 1.5), d3 = fitDistance(box, FOV, 0.5);
  assert.ok(d2 > d1 && d3 > d1);
  assert.equal(fitRadius({ x0: 0, x1: 2, y0: 0, y1: 2, z0: 0, z1: 2 }, FOV, 1.5), ORBIT_LIMITS.radiusMin, 'a 2 mm part never zooms inside the near limit');
  assert.equal(fitRadius({ x0: -5000, x1: 5000, y0: 0, y1: 10, z0: 0, z1: 10 }, FOV, 1.5), ORBIT_LIMITS.radiusMax);
});

test('the whole rover (from design.json) fits inside the radius limits in the home view', () => {
  assert.ok(roverBox, 'there is something to frame');
  const s = presetOrbit('home', roverBox, FOV, 16 / 9);
  assert.ok(s.radius > ORBIT_LIMITS.radiusMin && s.radius < ORBIT_LIMITS.radiusMax, 'radius ' + s.radius);
});

test('zoom towards a point moves the target in 3D by the zoom fraction', () => {
  const t = zoomTowards({ x: 0, y: 40, z: 0 }, { x: 100, y: 80, z: -50 }, 400, 200);
  assert.deepEqual(t, { x: 50, y: 60, z: -25 });
  assert.deepEqual(zoomTowards({ x: 1, y: 2, z: 3 }, null, 400, 200), { x: 1, y: 2, z: 3 });
});

test('ortho extents show the span on the short side', () => {
  const e = orthoExtents(200, 1600, 800);
  assert.equal(e.halfH, 100); assert.equal(e.halfW, 200);
});

test('handedness: data +X shows at display -X, and presets put the camera on the named side of Pip', () => {
  assert.deepEqual(toDisplay({ x: 5, y: 6, z: 7 }), { x: -5, y: 6, z: 7 });
  assert.deepEqual(toData(toDisplay({ x: 5, y: 6, z: 7 })), { x: 5, y: 6, z: 7 });
  assert.deepEqual(boxToDisplay({ x0: -1, x1: 3, y0: 0, y1: 1, z0: 0, z1: 1 }), { x0: -3, x1: 1, y0: 0, y1: 1, z0: 0, z1: 1 });
  const camData = (name) => {
    const s = presetOrbit(name, roverBox, FOV, 1.5);
    return { cam: toData(positionFromSpherical(s.target, s.radius, s.polar, s.azimuth)), target: toData(s.target), s };
  };
  const r = camData('right'), l = camData('left'), f = camData('front'), b = camData('rear'), top = camData('top'), under = camData('under'), home = camData('home');
  assert.ok(r.cam.x > r.target.x + 100, "'right' camera is on Pip's right (+X data)");
  assert.ok(l.cam.x < l.target.x - 100, "'left' camera is on Pip's left");
  assert.ok(f.cam.z > f.target.z + 100, "'front' camera is in front (+Z)");
  assert.ok(b.cam.z < b.target.z - 100, "'rear' camera is behind");
  assert.ok(top.cam.y > top.target.y + 100 && top.cam.z < top.target.z, "'top' camera is above, slightly behind (front points up the screen)");
  assert.ok(under.cam.y < 0, "'under' camera is below the desk");
  assert.ok(home.cam.x > home.target.x && home.cam.z > home.target.z && home.cam.y > home.target.y, "'home' is above, front-right");
  assert.equal(presetOrbit('sideways', roverBox, FOV), null);
  assert.deepEqual(Object.keys(PRESETS), ['home', 'front', 'rear', 'left', 'right', 'top', 'under']);
});

test('stage views from steps.json: same camera position (data frame) when inside the limits', () => {
  for (const st of data.stages) {
    const s = orbitFromStageView(st.view, FOV);
    assert.ok(s, 'stage ' + st.n + ' has a view');
    const p = toData(positionFromSpherical(s.target, s.radius, s.polar, s.azimuth));
    const dist = Math.hypot(st.view.position[0] - st.view.target[0], st.view.position[1] - st.view.target[1], st.view.position[2] - st.view.target[2]);
    if (dist >= ORBIT_LIMITS.radiusMin && dist <= ORBIT_LIMITS.radiusMax) {
      assert.ok(near(p.x, st.view.position[0], 1e-6) && near(p.y, st.view.position[1], 1e-6) && near(p.z, st.view.position[2], 1e-6), 'stage ' + st.n);
    }
  }
  assert.equal(orbitFromStageView(null, FOV), null);
});

test('clampTarget and boxFromCentreSize', () => {
  const box = boxFromCentreSize([0, 50, -30], [140, 100, 180]);
  assert.deepEqual(box, { x0: -70, x1: 70, y0: 0, y1: 100, z0: -120, z1: 60 });
  assert.deepEqual(clampTarget({ x: 999, y: -50, z: 0 }, box, 10), { x: 80, y: -10, z: 0 });
});
