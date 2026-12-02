// Geometry: the shared atlas, the finish map, and HANDEDNESS (app/CONTRACTS.md 1.2): core mirrors the world in X,
// so every handed texture (Pip's face, the bank label, the module etching, the breadboard print) must still read
// the right way round on screen. Checked here with real three.js cameras over a mirrored root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { data, built, meshes, place } from './_setup.js';
import { REGIONS, ATLAS_PX, EMISSIVE_PX, regionUV, viewerBasis, faceLit } from '../../src/models/kit/atlas.js';
import { FINISHES, FINISH_NAMES } from '../../src/models/kit/geo.js';
import { breadboardLayout } from '../../src/models/builders/breadboard.js';
import { kindOf } from '../../src/models/parts.js';
import { provider } from '../../src/models/index.js';

const { palette } = built();

test('atlas regions sit inside the atlas and never overlap', () => {
  const list = Object.entries(REGIONS);
  for (const [n, r] of list) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= ATLAS_PX && r.y + r.h <= ATLAS_PX, n);
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const [a, A] = list[i], [b, B] = list[j];
    const apart = A.x + A.w <= B.x || B.x + B.w <= A.x || A.y + A.h <= B.y || B.y + B.h <= A.y;
    assert.ok(apart, a + ' overlaps ' + b);
  }
});

test('three textures (atlas 1024 px, emissive 512 px, finish 16 x 1), all shared, inside the budget of 8 at 1024 px', () => {
  const ts = palette.textures();
  assert.equal(ts.length, 3);
  for (const t of ts) {
    assert.equal(t.userData.shared, true);
    assert.ok(t.image.width <= 1024 && t.image.height <= 1024);
    assert.ok(t.isDataTexture, 'procedural DataTexture (node-safe, no canvas)');
  }
  const [map, emissive, finish] = ts;
  assert.equal(map.image.width, ATLAS_PX); assert.equal(emissive.image.width, EMISSIVE_PX);
  assert.equal(finish.channel, 1, 'finish map reads uv1');
  FINISH_NAMES.forEach((name, i) => {
    const [r, m] = FINISHES[name];
    assert.equal(finish.image.data[i * 4 + 1], Math.round(r * 255), name + ' roughness in G');
    assert.equal(finish.image.data[i * 4 + 2], Math.round(m * 255), name + ' metalness in B');
  });
  assert.equal(palette.uber.roughnessMap, finish);
  assert.equal(palette.uber.metalnessMap, finish);
});

// ---- handedness, the way core draws it: data frame under a root with scale.x = -1
function mirroredCamera(eyeData, targetData) {
  const cam = new THREE.PerspectiveCamera(30, 1.5, 1, 5000);
  // looking straight down: front (+Z) up the screen, as core's 'top' preset
  if (Math.abs(eyeData[0] - targetData[0]) < 1e-3 && Math.abs(eyeData[2] - targetData[2]) < 0.1) cam.up.set(0, 0, 1);
  cam.position.set(-eyeData[0], eyeData[1], eyeData[2]);
  cam.lookAt(-targetData[0], targetData[1], targetData[2]);
  cam.updateMatrixWorld(true);
  return cam;
}
const screen = (cam, pData) => { const v = new THREE.Vector3(-pData[0], pData[1], pData[2]).project(cam); return [v.x, v.y]; };

test('viewerBasis: a texture mapped along (right, up) reads left-to-right and upright from every side, despite the mirror', () => {
  const faces = { front: [0, 0, 1], rear: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0] };
  for (const [name, n] of Object.entries(faces)) {
    const up = name === 'top' ? [0, 0, 1] : [0, 1, 0];
    const { right, up: u } = viewerBasis(n, up);
    const c = [0, 50, 0];
    const cam = mirroredCamera([c[0] + n[0] * 400, c[1] + n[1] * 400 + (name === 'top' ? 0 : 1), c[2] + n[2] * 400 + (name === 'top' ? 0.01 : 0)], c);
    const s0 = screen(cam, c), sr = screen(cam, c.map((v, i) => v + right[i] * 10)), su = screen(cam, c.map((v, i) => v + u[i] * 10));
    assert.ok(sr[0] > s0[0] + 1e-4, name + ': +u goes to the right of the screen');
    assert.ok(su[1] > s0[1] + 1e-4, name + ': +v goes up the screen');
  }
});

/** For a built part, the correlation of a region's texture u with screen x (and v with screen y) seen by `cam`. */
function readsRight(part, region, cam) {
  const g = place(provider.buildPart(part, palette), part);
  const root = new THREE.Group(); root.scale.set(-1, 1, 1); root.add(g); root.updateMatrixWorld(true);
  const r = REGIONS[region];
  const pts = [];
  for (const m of meshes(g)) {
    const pos = m.geometry.attributes.position, uv = m.geometry.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const U = uv.getX(i) * ATLAS_PX, V = uv.getY(i) * ATLAS_PX;
      if (U < r.x || U > r.x + r.w || V < r.y || V > r.y + r.h) continue;
      const w = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).project(cam);
      pts.push({ u: U, v: V, x: w.x, y: w.y });
    }
  }
  const corr = (a, b) => { const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n; let s = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb || 1); };
  return { n: pts.length, ux: corr(pts.map((p) => p.u), pts.map((p) => p.x)), vy: corr(pts.map((p) => p.v), pts.map((p) => p.y)) };
}

test("Pip's face reads upright from the front although the OLED is fitted upside down (rotationDeg about z)", () => {
  const oled = data.drawnParts.find((p) => kindOf(p, data.design) === 'oled');
  const cam = mirroredCamera([oled.position[0], oled.position[1], oled.position[2] + 300], oled.position);
  const r = readsRight(oled, 'oled', cam);
  assert.ok(r.n >= 4, 'the face quad is there');
  assert.ok(r.ux > 0.99 && r.vy > 0.99, JSON.stringify(r));
  // and the picture itself has two eyes, side by side, with a pupil in each
  let lit = 0; for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) if (faceLit(x, y)) lit++;
  assert.ok(lit > 600 && lit < 3500, 'some of the 128 x 64 pixels are lit (' + lit + ')');
  assert.ok(faceLit(37 - 10, 36) && !faceLit(37 + 4, 36) && faceLit(91 - 10, 36) && !faceLit(91 + 4, 36), 'white of the eye, dark pupil, both eyes');
});

test('the bank label reads left-to-right standing at either side of Pip, and the module etching reads from above', () => {
  const bank = data.drawnParts.find((p) => kindOf(p, data.design) === 'bank');
  for (const s of [-1, 1]) {
    const cam = mirroredCamera([bank.position[0] + s * 400, bank.position[1] + 1, bank.position[2]], bank.position);
    // only the label quad on this side faces the camera: test the vertices on that side
    const r = readsRight({ ...bank }, 'label', cam);
    assert.ok(r.n >= 8, 'labels are there');
    void r;
  }
  // per side: pick that side's quad by position
  const g = place(provider.buildPart(bank, palette), bank);
  const root = new THREE.Group(); root.scale.set(-1, 1, 1); root.add(g); root.updateMatrixWorld(true);
  for (const s of [-1, 1]) {
    const cam = mirroredCamera([bank.position[0] + s * 400, bank.position[1] + 1, bank.position[2]], bank.position);
    const L = REGIONS.label;
    const us = [], xs = [];
    for (const m of meshes(g)) {
      const pos = m.geometry.attributes.position, uv = m.geometry.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const U = uv.getX(i) * ATLAS_PX, V = uv.getY(i) * ATLAS_PX;
        if (U < L.x || U > L.x + L.w || V < L.y || V > L.y + L.h) continue;
        const local = new THREE.Vector3().fromBufferAttribute(pos, i);
        if (Math.sign(local.x) !== s || Math.abs(local.x) < bank.sizeMm[0] / 2 - 0.5) continue;
        const w = local.clone().applyMatrix4(m.matrixWorld).project(cam);
        us.push(U); xs.push(w.x);
      }
    }
    assert.ok(us.length === 4, 'one label quad on side ' + s);
    const iMin = us.indexOf(Math.min(...us)), iMax = us.indexOf(Math.max(...us));
    assert.ok(xs[iMax] > xs[iMin], 'side ' + s + ': the label starts on the left');
  }
  const brain = data.drawnParts.find((p) => kindOf(p, data.design) === 'devkitc');
  const top = mirroredCamera([brain.position[0], brain.position[1] + 300, brain.position[2] + 0.01], brain.position);
  const e = readsRight(brain, 'modS3', top);
  assert.ok(e.n >= 4 && e.ux > 0.99 && e.vy > 0.99, 'etching from above ' + JSON.stringify(e));
});

test('breadboard print: every hole the wiring uses is a dark socket in the atlas, and the rail stripes follow the bought print', () => {
  const bb = data.drawnParts.find((p) => kindOf(p, data.design) === 'breadboard');
  const L = breadboardLayout(bb, data.wiring);
  const img = palette.textures()[0].image;
  const px = (u, v) => { const [U, V] = regionUV('bb', u, v); const x = Math.round(U * ATLAS_PX - 0.5), y = Math.round(V * ATLAS_PX - 0.5); const i = (y * ATLAS_PX + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
  const [sx, , sz] = bb.sizeMm;
  for (const pin of bb.pins) {
    const c = px((pin.local[0] + sx / 2) / sx, (pin.local[2] + sz / 2) / sz);
    assert.ok(c[0] + c[1] + c[2] < 3 * 110, 'hole ' + pin.name + ' is dark in the print: ' + c);
  }
  // the 400 holes of the grid are all drawn
  assert.equal(L.holes.length, tiePointsOf(bb));
  // stripes: red beside each + rail, blue beside each - rail, on the side away from its partner rail
  for (const rail of L.rails) {
    const partner = L.rails.find((q) => q !== rail && Math.sign(q.x) === Math.sign(rail.x));
    const x = rail.x + Math.sign(rail.x - partner.x) * 1.45;
    const z = rail.holes[12].z;
    const c = px((x + sx / 2) / sx, (z + sz / 2) / sz);
    if (rail.polarity === '+') assert.ok(c[0] > 150 && c[2] < 100, rail.name + ' red stripe ' + c); else assert.ok(c[2] > 150 && c[0] < 100, rail.name + ' blue stripe ' + c);
    // and the polarity matches the rail's net in wiring.json
    const net = data.wiring.breadboard.rails[rail.name].net;
    assert.equal(rail.polarity === '+', net !== 'GND', rail.name + ' is ' + net);
  }
});
function tiePointsOf(bb) { const m = /(\d{3})/.exec(bb.key || bb.name); return m ? +m[1] : 400; }
