// Pointer and keyboard routing for the 3D view.
// Pointer: every press goes to the orbit view (turn, pan). A press that moves less than CLICK_PX is a CLICK: it
// picks the front-most VISIBLE part or wire under the pointer and selects it (or clears the selection on empty
// space). Moving without a button held hovers (one raycast per frame at most). Double-click frames the part.
// Wheel zooms towards the point under the pointer. Hover also follows a RESTING pointer: after a drawn frame in
// which the camera or the scene changed (a view key, Show me, a stage, explode or filter change, a wheel zoom), the
// part under the last pointer position is picked again, so the hover outline and tag never point at empty desk.
// Keys (window, routeKeys): ignored while typing in a field; the view gets them first (arrows, + -, Home),
// everything else is emitted on the bus as 'keydown' for the UI's shortcuts (listeners must skip events with
// defaultPrevented and call preventDefault() when they act). Without WebGL core calls routeKeys(app) alone, so the
// stage, help and Esc shortcuts still work.

import * as THREE from 'three';

const TYPING = /^(INPUT|TEXTAREA|SELECT)$/;
export const CLICK_PX = 4; // a drag starts after 4 px, so a click never nudges the camera
export function isTyping(target) {
  return !!(target && (TYPING.test(target.tagName) || target.isContentEditable));
}

/** True if the object and every parent are visible and none is marked userData.noPick. */
export function pickable(obj) {
  for (let o = obj; o; o = o.parent) {
    if (!o.visible) return false;
    if (o.userData && o.userData.noPick) return false;
  }
  return true;
}

/**
 * Raycasting for page points (no listeners, so node tests can use it with a stub canvas).
 * pick(clientX, clientY) -> { id, kind, point (three.js world), distance } | null: the front-most VISIBLE part or
 * wire (hidden objects, and anything under a userData.noPick object, are skipped).
 */
export function createPicker(app) {
  const raycaster = new THREE.Raycaster();
  raycaster.params.Line.threshold = 1; // mm
  const ndcV = new THREE.Vector2();
  const deskPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  function rayAt(clientX, clientY) {
    const r = app.host.canvas.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    ndcV.set((x / Math.max(1, r.width)) * 2 - 1, -(y / Math.max(1, r.height)) * 2 + 1);
    raycaster.setFromCamera(ndcV, app.host.camera);
    return { x, y };
  }

  function pick(clientX, clientY) {
    if (!app.assembly) return null;
    rayAt(clientX, clientY);
    const hits = raycaster.intersectObjects(app.assembly.pickRoots(), true);
    for (const h of hits) {
      if (!pickable(h.object)) continue;
      const tag = app.assembly.idOf(h.object);
      if (tag) return { id: tag.id, kind: tag.kind, point: { x: h.point.x, y: h.point.y, z: h.point.z }, distance: h.distance };
    }
    return null;
  }

  /** Three.js world point where the page point's ray meets the desk plane (y = 0), or null. */
  function deskPoint(clientX, clientY) {
    rayAt(clientX, clientY);
    const v = new THREE.Vector3();
    return raycaster.ray.intersectPlane(deskPlane, v) ? { x: v.x, y: v.y, z: v.z } : null;
  }

  return { rayAt, pick, deskPoint };
}

/**
 * Window keys -> the view first (view.onKeyDown returns true when it used the key), then the bus 'keydown' /
 * 'keyup' events for the UI's shortcuts. Keys typed into a field are left alone. `view` may be null (no WebGL).
 * @returns {{ dispose(): void }}
 */
export function routeKeys(app, view = null) {
  const { bus } = app;
  function keydown(e) {
    if (isTyping(e.target)) return;
    if (view && typeof view.onKeyDown === 'function') {
      let used = false;
      try { used = !!view.onKeyDown(e); } catch (err) { console.error('[input] view.onKeyDown failed:', err); }
      if (used) { e.preventDefault(); return; }
    }
    bus.emit('keydown', e);
  }
  function keyup(e) { if (!isTyping(e.target)) bus.emit('keyup', e); }
  window.addEventListener('keydown', keydown);
  window.addEventListener('keyup', keyup);
  return { dispose() { window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); } };
}

export function createInput(app, view) {
  const { host, bus, state } = app;
  const canvas = host.canvas;
  const { rayAt, pick, deskPoint } = createPicker(app);

  function info(e) {
    const p = rayAt(e.clientX, e.clientY);
    return {
      type: e.type, x: p.x, y: p.y, button: e.button ?? 0, buttons: e.buttons ?? 0,
      shiftKey: !!e.shiftKey, ctrlKey: !!e.ctrlKey, altKey: !!e.altKey, metaKey: !!e.metaKey,
      deltaY: e.deltaY, event: e,
      /** Display-space point under the pointer: a visible part or wire, else the desk plane, else null. */
      pickPoint() {
        const hit = pick(e.clientX, e.clientY);
        return hit ? hit.point : deskPoint(e.clientX, e.clientY);
      }
    };
  }

  const call = (fn, arg) => {
    if (!view || typeof view[fn] !== 'function') return false;
    try { return !!view[fn](arg); } catch (err) { console.error('[input] view.' + fn + ' failed:', err); return false; }
  };

  let downAt = null; // { x, y, moved, button }
  let hoverRaf = 0, hoverAt = null;
  // What the last hover pick saw: the camera matrix and the scene generation (bumped by step, explode, filter,
  // resize and context changes). A drawn frame that differs from it re-picks at the resting pointer.
  const pickedCam = new Float64Array(16);
  let sceneGen = 0, pickedGen = -1;
  function hoverNow() {
    if (hoverRaf) { cancelAnimationFrame(hoverRaf); hoverRaf = 0; }
    if (!hoverAt || downAt) return;
    const m = host.camera.matrixWorld.elements;
    for (let i = 0; i < 16; i++) pickedCam[i] = m[i];
    pickedGen = sceneGen;
    const hit = pick(hoverAt.x, hoverAt.y);
    state.hover(hit ? hit.id : null);
    canvas.style.cursor = hit ? 'pointer' : '';
  }
  function sawChange() {
    if (pickedGen !== sceneGen) return true;
    const m = host.camera.matrixWorld.elements;
    for (let i = 0; i < 16; i++) if (pickedCam[i] !== m[i]) return true;
    return false;
  }
  const bumpScene = () => { sceneGen++; };
  const offBus = ['step', 'explode', 'ui', 'resize', 'context:restored'].map((n) => bus.on(n, bumpScene));
  // After the frame is drawn the camera and every part matrix are current, so the pick sees what is on screen.
  offBus.push(bus.on('rendered', () => { if (hoverAt && !downAt && sawChange()) hoverNow(); }));

  function down(e) {
    canvas.focus({ preventScroll: true });
    const p = info(e);
    downAt = { x: p.x, y: p.y, moved: false, button: p.button };
    call('onPointerDown', p);
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events have no pointer id */ }
  }
  function move(e) {
    hoverAt = { x: e.clientX, y: e.clientY }; // kept current during a drag too, so the pick after it is in the right place
    if (downAt) {
      const p = info(e);
      if (Math.hypot(p.x - downAt.x, p.y - downAt.y) >= CLICK_PX) downAt.moved = true;
      if (downAt.moved) call('onPointerMove', p);
      return;
    }
    if (!hoverRaf) hoverRaf = requestAnimationFrame(hoverNow);
  }
  function up(e) {
    const p = info(e);
    call('onPointerUp', p);
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    const wasClick = downAt && !downAt.moved && e.type === 'pointerup' && downAt.button === 0;
    downAt = null;
    if (wasClick) {
      const hit = pick(e.clientX, e.clientY);
      state.select(hit ? hit.id : null);
    }
    // the pointer now rests where it was let go: hover from there (or nothing, if that is off the canvas)
    const r = canvas.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      hoverAt = { x: e.clientX, y: e.clientY };
      if (!hoverRaf) hoverRaf = requestAnimationFrame(hoverNow);
    } else { hoverAt = null; state.hover(null); canvas.style.cursor = ''; }
  }
  function cancel(e) { call('onPointerUp', info(e)); downAt = null; }
  function leave() { if (!downAt) { hoverAt = null; state.hover(null); canvas.style.cursor = ''; } }
  function wheel(e) { e.preventDefault(); call('onWheel', info(e)); }
  function dbl(e) {
    const hit = pick(e.clientX, e.clientY);
    if (!hit) return;
    state.select(hit.id);
    if (hit.kind === 'part' && view && view.frameBox) view.frameBox(app.assembly.partBox(hit.id));
  }
  const ctx = (e) => e.preventDefault();

  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('dblclick', dbl);
  canvas.addEventListener('contextmenu', ctx);
  const keys = routeKeys(app, view);
  canvas.style.touchAction = 'none';

  return {
    pick,
    dispose() {
      cancelAnimationFrame(hoverRaf);
      canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('dblclick', dbl);
      canvas.removeEventListener('contextmenu', ctx);
      keys.dispose();
      offBus.forEach((off) => off());
    }
  };
}
