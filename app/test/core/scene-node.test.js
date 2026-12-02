// Node integration test of the 3D core WITHOUT WebGL: the real scene graph (renderer.js createSceneRoots), the scene
// assembly with the models/ provider, the orbit view, the picker and window.__deskRover, on a stub host (fixed
// viewport size, no drawing). It checks placement, step and explode rules, the camera presets, the left/right
// mirror, screen points and picking - the same logic the browser smoke test drives, in a few hundred ms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../../src/core/bus.js';
import { createState, VIEW_NAMES } from '../../src/core/state.js';
import { prepareData, idKind, basketTotals, stageAt, BASKETS } from '../../src/core/data.js';
import { createSceneRoots, NEAR_MM, FAR_MM } from '../../src/core/renderer.js';
import { createAssembly } from '../../src/core/scene.js';
import { createPicker } from '../../src/core/input.js';
import { installTestApi } from '../../src/core/testapi.js';
import { createOrbitView } from '../../src/views/orbit.js';
import { provider } from '../../src/models/index.js';
import { loadRaw } from '../helpers/data.js';

const VIEWPORT = { left: 0, top: 40, width: 1400, height: 820 };

function makeApp() {
  globalThis.window = globalThis.window || {};
  const data = prepareData(loadRaw());
  const bus = createBus();
  const state = createState({ bus, kindOf: (id) => idKind(data, id), firstStep: data.firstStep, lastStep: data.lastStep, baskets: BASKETS, views: VIEW_NAMES });
  const { scene, world, roots } = createSceneRoots();
  let camera = null, renders = 0, shadowRefreshes = 0;
  const host = {
    scene, world, roots,
    canvas: { getBoundingClientRect: () => ({ ...VIEWPORT, right: VIEWPORT.left + VIEWPORT.width, bottom: VIEWPORT.top + VIEWPORT.height }) },
    get camera() { return camera; },
    setCamera(c) { camera = c; camera.aspect = VIEWPORT.width / VIEWPORT.height; camera.updateProjectionMatrix(); },
    size: () => ({ width: VIEWPORT.width, height: VIEWPORT.height }),
    requestRender() { renders++; }, refreshShadows() { shadowRefreshes++; }, isContextLost: () => false,
    stats: () => ({ calls: 0, triangles: 0, geometries: 0, textures: 0 }), screenshot: () => null
  };
  const errors = [];
  const app = { version: 'test', bus, data, state, host, errors, basketTotals: (w) => basketTotals(data, w || state.get().basket), stage: (n) => stageAt(data, n ?? state.get().step) };
  app.assembly = createAssembly(app);
  app.assembly.setProvider(provider);
  app.assembly.build();
  app.view = createOrbitView(app);
  host.setCamera(app.view.getCamera());
  app.view.activate();
  app.input = createPicker(app);
  bus.on('explode', () => { app.assembly.apply(); app.view.onExplode(); });
  bus.on('step', () => { app.assembly.apply(); app.view.onStep(); });
  bus.on('select', () => app.assembly.updateHighlights());
  bus.on('hover', () => app.assembly.updateHighlights());
  bus.on('view', (p) => app.view.onView(p));
  const api = installTestApi(app);
  // Without a render loop, finish any glide at once (instantMotion is false in node).
  app.settle = () => { for (let i = 0; i < 400 && app.view.isAnimating(); i++) app.view.frame({ dt: 0.05 }); scene.updateMatrixWorld(true); };
  return { app, api, data, scene, counters: () => ({ renders, shadowRefreshes }) };
}

const { app, api, data, counters } = makeApp();
const view = (name) => { api.setView(name); app.settle(); };

test('every drawn part is built, placed at its design.json position and rotation, nothing else claims an id', () => {
  assert.deepEqual(app.errors, []);
  assert.deepEqual(app.assembly.warnings, []);
  assert.equal(app.assembly.partIds().length, data.drawnParts.length);
  for (const p of data.drawnParts) {
    const g = app.assembly.partObject(p.partId);
    assert.deepEqual(g.position.toArray().map((v) => +v.toFixed(9)), p.position, p.partId + ' position');
    const r = p.rotationDeg || [0, 0, 0];
    assert.ok(Math.abs(g.rotation.x - (r[0] * Math.PI) / 180) < 1e-12 && Math.abs(g.rotation.y - (r[1] * Math.PI) / 180) < 1e-12 && Math.abs(g.rotation.z - (r[2] * Math.PI) / 180) < 1e-12, p.partId + ' rotation');
    assert.equal(g.rotation.order, 'XYZ');
  }
  assert.equal(app.assembly.wireIds().length, data.tubeWires.length);
});

test('step rule: parts with explode.order <= step and wires with stage <= step are shown; new ones are flagged', () => {
  for (const st of data.stages) {
    assert.equal(api.setStep(st.n), true);
    const c = api.getState().counts;
    assert.equal(c.parts.visible, data.drawnParts.filter((p) => p.explode.order <= st.n).length, 'parts at stage ' + st.n);
    assert.equal(c.wires.visible, data.tubeWires.filter((w) => w.stage <= st.n).length, 'wires at stage ' + st.n);
    for (const id of st.partsAdded) if (app.assembly.partObject(id)) assert.equal(api.part(id).isNew, true, id + ' is new at stage ' + st.n);
  }
  api.setStep(data.lastStep);
  assert.ok(counters().shadowRefreshes > 0, 'step changes refresh the shadow map');
});

test('explode rule: offset = dir * distMm * t; wires hide while exploded; outline follows the part', () => {
  const p = [...data.drawnParts].sort((a, b) => b.explode.distMm - a.explode.distMm)[0];
  api.select(p.partId);
  api.setExplode(0.5);
  const half = api.part(p.partId).position;
  p.position.forEach((v, i) => assert.ok(Math.abs(half[i] - (v + p.explode.dir[i] * p.explode.distMm * 0.5)) < 0.01, 'axis ' + i));
  assert.equal(api.getState().counts.wires.visible, 0);
  api.setExplode(0);
  assert.equal(api.getState().counts.wires.visible, data.tubeWires.length);
  assert.deepEqual(api.part(p.partId).position, p.position.map((v) => Math.round(v * 100) / 100));
  api.select(null);
});

test('presets: top looks down, under looks up from below the desk, front/rear/left/right sit on the named side', () => {
  view('top'); assert.ok(api.camera().direction.y < -0.99, JSON.stringify(api.camera().direction));
  view('under'); assert.ok(api.camera().direction.y > 0.99 && api.camera().position.y < 0);
  view('front'); assert.ok(api.camera().position.z > 0 && api.camera().direction.z < -0.9);
  view('rear'); assert.ok(api.camera().position.z < -150 && api.camera().direction.z > 0.9);
  view('right'); assert.ok(api.camera().position.x > 100, 'right camera at +X (Pip\'s right)');
  view('left'); assert.ok(api.camera().position.x < -100);
  view('home');
  const c = api.camera();
  assert.ok(c.radius >= 150 && c.radius <= 1500 && c.near === NEAR_MM && c.far === FAR_MM);
  assert.equal(api.setView('sideways'), false);
});

test('MIRROR: Pip\'s right (+X) shows on the right from behind and from above, on the left from the front', () => {
  const byX = [...data.drawnParts].sort((a, b) => a.position[0] - b.position[0]);
  const left = byX[0].partId, right = byX[byX.length - 1].partId;
  const byZ = [...data.drawnParts].sort((a, b) => a.position[2] - b.position[2]);
  const rear = byZ[0].partId, front = byZ[byZ.length - 1].partId;
  view('rear');
  assert.ok(api.screenPoint(right).x > api.screenPoint(left).x, 'from behind: ' + right + ' right of ' + left);
  view('front');
  assert.ok(api.screenPoint(right).x < api.screenPoint(left).x, 'from the front: mirrored, as when facing someone');
  view('top');
  assert.ok(api.screenPoint(right).x > api.screenPoint(left).x, 'from above: right on the right');
  assert.ok(api.screenPoint(front).y < api.screenPoint(rear).y, 'from above: the front points up the screen');
  view('home');
});

test('stage view: the camera goes to the stage camera from steps.json and follows step changes', () => {
  for (const st of data.stages) {
    api.setStep(st.n);
    view('stage');
    const c = api.camera().position, w = st.view.position;
    const d = Math.hypot(st.view.position[0] - st.view.target[0], st.view.position[1] - st.view.target[1], st.view.position[2] - st.view.target[2]);
    if (d >= 150 && d <= 1500) assert.ok(Math.hypot(c.x - w[0], c.y - w[1], c.z - w[2]) < 0.05, 'stage ' + st.n + ' camera ' + JSON.stringify(c) + ' vs ' + w);
  }
  api.setStep(data.lastStep);
  view('home');
});

test('picking: the part drawn front-most at its own centre is the one picked; hidden parts are never picked', () => {
  view('home');
  let found = 0;
  for (const p of data.drawnParts) {
    const sp = api.screenPoint(p.partId);
    if (!sp) continue;
    const hit = api.partAt(sp.x, sp.y);
    if (hit === p.partId) found++;
    if (hit) assert.ok(app.assembly.isShown(hit), hit + ' is visible');
  }
  assert.ok(found >= 5, 'at least a few parts are directly clickable from the home view (' + found + ')');
  api.setStep(data.firstStep);
  for (const p of data.drawnParts.filter((q) => q.explode.order > data.firstStep)) assert.equal(api.screenPoint(p.partId), null, p.partId + ' hidden: no screen point');
  if (data.drawnParts.every((q) => q.explode.order > data.firstStep)) {
    assert.equal(api.partAt(VIEWPORT.left + VIEWPORT.width / 2, VIEWPORT.top + VIEWPORT.height / 2), null, 'nothing is drawn, so nothing is picked, at stage ' + data.firstStep);
  }
  api.setStep(data.lastStep);
  assert.equal(api.partAt(VIEWPORT.left + 5, VIEWPORT.top + 5), null, 'the corner shows no part');
});

test('test API: getState is JSON, members exist, selection of parts and wires', () => {
  for (const k of ['ready', 'getState', 'select', 'hover', 'setExplode', 'setStep', 'setView', 'setBasket', 'screenPoint', 'stats', 'screenshot', 'settle', 'errors', 'partAt', 'part', 'wire', 'camera']) assert.ok(k in api, k);
  const s = api.getState();
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  assert.equal(s.rev, data.rev);
  const w = data.tubeWires[0];
  assert.equal(api.select(w.id), true);
  assert.equal(api.getState().selectionKind, 'wire');
  assert.equal(api.wire(w.id).from, w.from);
  assert.equal(api.select(null), true);
  assert.equal(globalThis.window.__deskRover, api);
});
