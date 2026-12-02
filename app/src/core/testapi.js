// window.__deskRover: the automation API for puppeteer tests and QA.
// It calls the same state setters the UI uses (app.state); nothing here is a test-only shortcut around the rules.
// Everything returned is a JSON-safe copy. Coordinates are DATA coordinates (docs/CONTRACTS-DATA.md 0.2:
// mm, +X = rover right, +Y = up, +Z = forward), page points are CSS pixels. Members: app/CONTRACTS.md section 5.

import * as THREE from 'three';
import { toData } from '../views/camera-math.js';
import { idKind, stageAt } from './data.js';

const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const r2 = (v) => Math.round(v * 100) / 100;
const v3 = (v) => ({ x: r2(v.x), y: r2(v.y), z: r2(v.z) });
const arr3 = (a) => (a ? [r2(a[0]), r2(a[1]), r2(a[2])] : null);

export function installTestApi(app) {
  const { host, data, state } = app;

  function camera() {
    if (!host) return null;
    const c = host.camera;
    const dir = new THREE.Vector3(); c.getWorldDirection(dir);
    const pos = toData(c.position), d = toData(dir);
    const extra = app.view && app.view.getState ? app.view.getState() : {};
    return { type: c.type, position: v3(pos), direction: { x: +d.x.toFixed(4), y: +d.y.toFixed(4), z: +d.z.toFixed(4) }, fov: c.fov ?? null, near: c.near, far: c.far, ...extra };
  }

  /** Page (CSS px) point of a three.js world point, or null if it is behind the camera or off the clip range. */
  function project(worldV) {
    const p = worldV.clone().project(host.camera);
    if (!(p.z >= -1 && p.z <= 1)) return null;
    const r = host.canvas.getBoundingClientRect();
    return { x: r2(r.left + ((p.x + 1) / 2) * r.width), y: r2(r.top + ((1 - p.y) / 2) * r.height) };
  }

  /**
   * Page (CSS px) position of a part as drawn now (explode included), or null if it is not drawn, hidden at this
   * step, or behind the camera. local = fractions of the part's own box, -0.5..0.5 on each axis (default centre).
   * Wires: the centre of the tube's bounding box.
   */
  function screenPoint(id, local = {}) {
    if (!host || !app.assembly || !app.assembly.isShown(id)) return null;
    const kind = idKind(data, id);
    if (kind === 'part') {
      const part = data.partById.get(id), g = app.assembly.partObject(id);
      const s = part.sizeMm;
      const v = new THREE.Vector3((local.x || 0) * s[0], (local.y || 0) * s[1], (local.z || 0) * s[2]);
      g.updateWorldMatrix(true, false);
      return project(g.localToWorld(v));
    }
    const o = app.assembly.wireObject(id);
    if (!o) return null;
    const b = new THREE.Box3().setFromObject(o);
    return b.isEmpty() ? null : project(b.getCenter(new THREE.Vector3()));
  }

  function partInfo(id) {
    const part = data.partById.get(id);
    if (!part) return null;
    const drawn = !!(app.assembly && app.assembly.partObject(id));
    return copy({
      id, kind: 'part', name: part.name, subsystem: part.subsystem, onRover: part.onRover, owned: part.owned, cameraAddOn: part.cameraAddOn,
      drawn, visible: drawn ? app.assembly.isShown(id) : false,
      stage: drawn ? app.assembly.partStage(id) : null,
      isNew: drawn ? !!app.assembly.partObject(id).userData.isNew : false,
      position: drawn ? arr3(app.assembly.partPosition(id)) : null,
      basePosition: arr3(part.position), rotationDeg: part.rotationDeg, sizeMm: part.sizeMm,
      offset: drawn ? arr3(app.assembly.partOffset(id)) : null
    });
  }

  function wireInfo(id) {
    const w = data.wireById.get(id);
    if (!w) return null;
    const drawn = !!(app.assembly && app.assembly.wireObject(id));
    return copy({ id, kind: 'wire', from: w.from, to: w.to, colour: w.colour, net: w.net, wireKind: w.kind, drawn, visible: drawn ? app.assembly.isShown(id) : false, stage: drawn ? app.assembly.wireStage(id) : w.stage });
  }

  const api = {
    ready: false,
    version: app.version,
    /** Uncaught errors seen since start (also printed to the console). */
    errors: app.errors,
    getState() {
      const s = state.get();
      const st = stageAt(data, s.step);
      return copy({
        version: app.version, ready: api.ready, webgl: !!host, contextLost: host ? host.isContextLost() : false,
        rev: data.rev, revs: data.revs,
        selection: s.selection, selectionKind: s.selectionKind, hover: s.hover, hoverKind: s.hoverKind,
        explode: s.explode, step: s.step, firstStep: data.firstStep, lastStep: data.lastStep, stageCount: data.stageCount,
        stage: st ? { n: st.n, id: st.id, title: st.title } : null,
        basket: s.basket, basketTotals: app.basketTotals(s.basket),
        view: s.view, ui: s.ui,
        counts: app.assembly ? app.assembly.counts() : { parts: { total: 0, visible: 0 }, wires: { total: 0, visible: 0 } },
        camera: camera(),
        stats: host ? host.stats() : null,
        warnings: [...data.warnings, ...(app.assembly ? app.assembly.warnings : [])]
      });
    },
    /** Select a part or wire by id (null clears). Returns false for an unknown id. */
    select: (id) => state.select(id === undefined ? null : id),
    /** Hover a part or wire by id (null clears). */
    hover: (id) => state.hover(id === undefined ? null : id),
    /** 0 = assembled .. 1 = fully exploded (clamped). */
    setExplode: (t) => state.setExplode(t),
    /** Build stage n (steps.json n). */
    setStep: (n) => state.setStep(n),
    /** 'home' | 'front' | 'rear' | 'left' | 'right' | 'top' | 'under' | 'stage'. */
    setView: (name) => state.setView(name),
    /** 'cheapest' | 'uk'. */
    setBasket: (name) => state.setBasket(name),
    screenPoint,
    /** The part or wire id drawn front-most at a page point (same raycast as a click), or null. */
    partAt(x, y) { const hit = app.input ? app.input.pick(x, y) : null; return hit ? hit.id : null; },
    part: partInfo,
    wire: wireInfo,
    camera,
    /** Renderer stats of the last frame plus drawn part/wire counts. */
    stats: () => (host ? { ...host.stats(), ...(app.assembly ? app.assembly.counts() : {}) } : null),
    /** PNG data URL of the 3D view (no panels): renders and reads back in the same tick. */
    screenshot: () => (host ? host.screenshot() : null),
    /** Resolves after the next rendered frame once the camera has stopped moving (max ~3 s). */
    settle() {
      return new Promise((resolve) => {
        if (!host) return resolve(true);
        const until = performance.now() + 3000;
        const wait = () => {
          host.requestRender();
          const off = app.bus.on('rendered', () => {
            off();
            const moving = app.view && app.view.isAnimating && app.view.isAnimating();
            if (moving && performance.now() < until) requestAnimationFrame(wait);
            else requestAnimationFrame(() => resolve(true));
          });
        };
        if (host.isContextLost()) return requestAnimationFrame(() => resolve(true));
        wait();
      });
    }
  };
  window.__deskRover = api;
  return api;
}
