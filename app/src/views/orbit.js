// Orbit camera for Pip, tuned for a ~150 mm object.
// - Left-drag turns the view, right-drag (or Shift+left, or middle) pans in the screen plane, the wheel zooms
//   towards the point under the pointer. Arrow keys turn, + and - zoom, Home goes back to the home view.
// - Damped: input moves a goal state and frame() eases the camera towards it. Camera moves are INSTANT under
//   automation (navigator.webdriver) and with reduced motion (motion.js), so tests see the final camera at once.
// - Presets: state.setView(name) -> 'view' event -> showPreset(name). Presets frame Pip as seen from their own side
//   (camera-math presetOrbit on every drawn part's box at the current explode): Pip fills about PRESET_FILL of the
//   view in its tighter direction, centred. 'stage' uses the current stage's camera from steps.json.
// - The person moving the camera sets state.view to null (free camera).
// - Space: the camera lives in three.js (display) space; Pip's data is drawn mirrored in X (camera-math.js
//   "Handedness"). Boxes come in as DATA boxes and are converted here; getState() reports DATA coordinates.

import * as THREE from 'three';
import { D2R, clamp, ORBIT_LIMITS as L, positionFromSpherical, blendOrbit, orbitClose, dampFactor, ease, fitRadius, zoomTowards, presetOrbit, orbitFromStageView, clampTarget, boxCentre, boxToDisplay, toData, PRESET_FILL } from './camera-math.js';
import { instantMotion } from './motion.js';
import { NEAR_MM, FAR_MM } from '../core/renderer.js';
import { stageAt } from '../core/data.js';

export const FOV_DEG = 35;
const TRANSITION_S = 0.6;
const PAN_PAD_MM = 120;

export function createOrbitView(app) {
  const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, NEAR_MM, FAR_MM);
  const copyState = (s) => ({ target: { ...s.target }, radius: s.radius, polar: s.polar, azimuth: s.azimuth, fov: s.fov });
  const aspect = () => { const s = app.host.size(); return s.width / Math.max(1, s.height); };
  /** Pip's content box in DATA coordinates (assembly.contentBox), and the same box in display space. */
  const box = () => (app.assembly ? app.assembly.contentBox() : { x0: -70, x1: 70, y0: 0, y1: 110, z0: -130, z1: 60 });
  const displayBox = () => boxToDisplay(box());
  /** Every drawn part's box at the current explode (DATA): presets fit Pip's real outline from each side. */
  const partBoxes = () => (app.assembly ? app.data.drawnParts.map((p) => app.assembly.partBox(p.partId)).filter(Boolean) : null);

  let cur = presetOrbit('home', box(), FOV_DEG, 1.5, PRESET_FILL, partBoxes());
  let goal = copyState(cur);
  let tween = null; // { from, to, t } for preset changes
  let drag = null;

  function applyCamera() {
    const p = positionFromSpherical(cur.target, cur.radius, cur.polar, cur.azimuth);
    camera.position.set(p.x, p.y, p.z);
    // Straight down / straight up would make lookAt unstable: keep 'up' sensible near the poles.
    if (cur.polar < 2 * D2R || cur.polar > 178 * D2R) camera.up.set(0, 0, -1); else camera.up.set(0, 1, 0);
    camera.lookAt(cur.target.x, cur.target.y, cur.target.z);
    if (camera.fov !== cur.fov) { camera.fov = cur.fov; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld();
    app.host.requestRender();
  }

  /** Jump or glide to a state. */
  function go(to, { animate = true } = {}) {
    goal = copyState(to);
    if (!animate || instantMotion()) { tween = null; cur = copyState(goal); applyCamera(); return; }
    tween = { from: copyState(cur), to: copyState(goal), t: 0 };
    app.host.requestRender();
  }

  function presetState(name) {
    if (name === 'stage') {
      const st = stageAt(app.data, app.state.get().step);
      return st ? orbitFromStageView(st.view, FOV_DEG) : null;
    }
    return presetOrbit(name, box(), FOV_DEG, aspect(), PRESET_FILL, partBoxes());
  }

  /** Go to a named preset (VIEW_NAMES). Returns false for an unknown name or a stage without a view. */
  function showPreset(name, animate = true) {
    const s = presetState(name);
    if (!s) return false;
    go(s, { animate });
    return true;
  }

  function limitGoal() {
    goal.polar = clamp(goal.polar, L.polarMin, L.polarMax);
    goal.radius = clamp(goal.radius, L.radiusMin, L.radiusMax);
    goal.target = clampTarget(goal.target, displayBox(), PAN_PAD_MM);
  }

  /** The person moved the camera: leave the preset (state.view = null) and follow the goal. */
  function userMove() {
    if (tween) { cur = blendOrbit(tween.from, tween.to, ease(tween.t)); tween = null; }
    goal.fov = FOV_DEG;
    limitGoal();
    if (app.state.get().view !== null) app.state.setView(null, 'user');
    if (instantMotion()) { cur = copyState(goal); applyCamera(); } else app.host.requestRender();
  }

  /** Frame a DATA box (double-click on a part: assembly.partBox(id)). */
  function frameBox(dataBox, animate = true) {
    if (!dataBox) return false;
    const b = boxToDisplay(dataBox);
    const r = fitRadius(b, FOV_DEG, aspect(), 2.4);
    goal = { target: boxCentre(b), radius: r, polar: cur.polar, azimuth: cur.azimuth, fov: FOV_DEG };
    limitGoal();
    if (app.state.get().view !== null) app.state.setView(null, 'user');
    go(goal, { animate });
    return true;
  }

  function frame(info) {
    let moving = false;
    if (tween) {
      tween.t = Math.min(1, tween.t + info.dt / TRANSITION_S);
      cur = blendOrbit(tween.from, tween.to, ease(tween.t));
      if (tween.t >= 1) { cur = copyState(tween.to); tween = null; }
      moving = true;
    } else if (!orbitClose(cur, goal)) {
      cur = blendOrbit(cur, goal, dampFactor(info.dt, 14));
      if (orbitClose(cur, goal)) cur = copyState(goal);
      moving = true;
    }
    if (moving) applyCamera();
    return moving || !!tween;
  }

  // ---- state events (wired by core/index.js) ----
  function onView({ name }) { if (name) showPreset(name); }
  function onStep() { if (app.state.get().view === 'stage') showPreset('stage'); }
  function onExplode() { const v = app.state.get().view; if (v && v !== 'stage') showPreset(v, false); }
  function onResize() { const v = app.state.get().view; if (v && v !== 'stage') showPreset(v, false); }

  return {
    camera,
    getCamera: () => camera,
    activate() { const v = app.state.get().view || 'home'; if (!showPreset(v, false)) showPreset('home', false); },
    frame, showPreset, frameBox, onView, onStep, onExplode, onResize,
    isAnimating: () => !!tween || !orbitClose(cur, goal),
    onPointerDown(e) {
      drag = { x: e.x, y: e.y, pan: e.button === 2 || e.button === 1 || e.shiftKey };
      return true;
    },
    onPointerMove(e) {
      if (!drag) return false;
      const dx = e.x - drag.x, dy = e.y - drag.y;
      if (!dx && !dy) return true;
      drag.x = e.x; drag.y = e.y;
      const h = app.host.size().height || 1;
      if (drag.pan) {
        const k = (2 * goal.radius * Math.tan((camera.fov * D2R) / 2)) / h;
        const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
        goal.target.x += (-dx * right.x + dy * up.x) * k;
        goal.target.y += (-dx * right.y + dy * up.y) * k;
        goal.target.z += (-dx * right.z + dy * up.z) * k;
      } else {
        goal.azimuth -= (Math.PI * dx) / h;
        goal.polar -= ((Math.PI * dy) / h) * 0.75;
      }
      userMove();
      return true;
    },
    onPointerUp() { drag = null; return true; },
    onWheel(e) {
      const old = goal.radius;
      const next = clamp(old * Math.pow(1.0015, e.deltaY || 0), L.radiusMin, L.radiusMax);
      const p = e.pickPoint ? e.pickPoint() : null;
      if (p && next < old) goal.target = zoomTowards(goal.target, p, old, next);
      goal.radius = next;
      userMove();
      return true;
    },
    onKeyDown(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const step = 5 * D2R;
      const k = e.key;
      if (k === 'ArrowLeft') goal.azimuth += step;
      else if (k === 'ArrowRight') goal.azimuth -= step;
      else if (k === 'ArrowUp') goal.polar -= step;
      else if (k === 'ArrowDown') goal.polar += step;
      else if (k === '+' || k === '=') goal.radius /= 1.15;
      else if (k === '-' || k === '_') goal.radius *= 1.15;
      else if (k === 'Home') { app.state.setView('home', 'key'); return true; }
      else return false;
      userMove();
      return true;
    },
    /** Orbit state in DATA terms: target in data mm; azimuth 0 = in front of Pip, +90 = on Pip's right. */
    getState: () => {
      const t = toData(cur.target);
      const az = -cur.azimuth / D2R;
      const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180; // -180 .. 180
      return {
        target: { x: +t.x.toFixed(2), y: +t.y.toFixed(2), z: +t.z.toFixed(2) },
        radius: +cur.radius.toFixed(2), polarDeg: +(cur.polar / D2R).toFixed(2), azimuthDeg: +wrap(az).toFixed(2),
        fov: +cur.fov.toFixed(2), preset: app.state.get().view, animating: !!tween || !orbitClose(cur, goal)
      };
    }
  };
}
