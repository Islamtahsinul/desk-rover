// Scene assembly host.
// Takes the geometry provider (app.useGeometry, app/CONTRACTS.md section 2) and:
//  - builds one group per drawn part (provider.buildPart) and places it: position + rotation (Euler XYZ) from
//    design.json, plus the explode offset (provider.explodeOffset) for state.explode;
//  - builds the wires (provider.buildWires) and keeps a map wireId -> object;
//  - shows a part when provider.partStage(part) <= state.step, a wire when provider.wireStage(conn) <= state.step;
//    wires are hidden while exploded unless the wires root says it follows the explode (userData.setExplode);
//  - draws the selection and hover outlines (overlay boxes; the provider may add its own look via highlight());
//  - adds the desk (provider.buildDesk or a plain one-sided plane) and the lights.
// Nothing in here knows what a part looks like: that is models/**.

import * as THREE from 'three';
import { disposeObject3D } from './dispose.js';
import { partWorldBox, unionBoxes, D2R } from './coords.js';

export const REQUIRED_PROVIDER = Object.freeze(['createMaterials', 'buildPart', 'buildWires', 'explodeOffset', 'partStage', 'wireStage']);
export const OUTLINE_COLOURS = Object.freeze({ selected: '#FF6B35', hover: '#1D4ED8' });
const OUTLINE_PAD_MM = 1.5;
/** Fallback content box (mm) if nothing can be measured: about Pip's size. */
export const DEFAULT_BOX = Object.freeze({ x0: -70, x1: 70, y0: 0, y1: 110, z0: -130, z1: 60 });

/** Names of required provider functions that are missing. */
export function missingProvider(p) {
  if (!p || typeof p !== 'object') return [...REQUIRED_PROVIDER];
  return REQUIRED_PROVIDER.filter((k) => typeof p[k] !== 'function');
}

export function createAssembly(app) {
  const { host, data } = app;
  let provider = null, materials = null, built = false;
  /** partId -> { part, group, stage, base: Vector3 } */
  const parts = new Map();
  /** wireId -> { conn, object, stage } */
  const wires = new Map();
  let wiresRoot = null, desk = null;
  const warnings = [];

  // ---- outlines (overlay, never picked, drawn on top so small parts stay visible) ----
  const unitEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  function makeOutline(colour) {
    const mat = new THREE.LineBasicMaterial({ color: colour, depthTest: false, transparent: true, opacity: 0.95 });
    const o = new THREE.LineSegments(unitEdges, mat);
    o.matrixAutoUpdate = false;
    o.renderOrder = 10;
    o.visible = false;
    o.userData.noPick = true;
    o.raycast = () => {};
    host.roots.overlays.add(o);
    return o;
  }
  const outlines = { selected: makeOutline(OUTLINE_COLOURS.selected), hover: makeOutline(OUTLINE_COLOURS.hover) };

  // ---- lights ----
  function addLights() {
    const hemi = new THREE.HemisphereLight('#FFFFFF', '#B8A98F', 1.6);
    const key = new THREE.DirectionalLight('#FFFFFF', 2.4);
    key.position.set(220, 480, 300);
    key.target.position.set(0, 40, -35);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const sc = key.shadow.camera;
    sc.left = -240; sc.right = 240; sc.top = 240; sc.bottom = -240; sc.near = 100; sc.far = 1200;
    sc.updateProjectionMatrix();
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.4;
    const fill = new THREE.DirectionalLight('#FFF4E0', 0.6);
    fill.position.set(-300, 160, -260);
    host.roots.lights.add(hemi, key, key.target, fill);
  }

  function defaultDesk() {
    const g = new THREE.PlaneGeometry(1600, 1000);
    g.rotateX(-Math.PI / 2);
    // One-sided (FrontSide, facing up): seen from below it is not drawn, so the 'under' view sees the cliff sensors.
    const m = new THREE.MeshStandardMaterial({ color: '#E8D9BC', roughness: 0.9, metalness: 0, side: THREE.FrontSide });
    const mesh = new THREE.Mesh(g, m);
    mesh.name = 'desk';
    mesh.receiveShadow = true;
    mesh.userData.noPick = true;
    return mesh;
  }

  const stepNow = () => app.state.get().step;
  const explodeNow = () => app.state.get().explode;

  function offsetOf(entry, t) {
    if (!(t > 0)) return [0, 0, 0];
    let o = null;
    try { o = provider.explodeOffset(entry.part, t); } catch (e) { console.error('[scene] explodeOffset failed for ' + entry.part.partId, e); }
    return Array.isArray(o) && o.length === 3 && o.every(Number.isFinite) ? o : [0, 0, 0];
  }

  function stageSafe(fn, item) {
    try { const n = fn(item); return Number.isInteger(n) ? n : null; } catch (e) { console.error('[scene] stage lookup failed', e); return null; }
  }

  function build() {
    if (built) return;
    built = true;
    addLights();
    if (!provider) {
      const msg = 'No geometry provider: models/index.js did not call app.useGeometry(provider).';
      warnings.push(msg);
      app.errors.push(msg);
      desk = defaultDesk();
      host.roots.desk.add(desk);
      return;
    }
    materials = provider.createMaterials(data);
    try { desk = typeof provider.buildDesk === 'function' ? provider.buildDesk(materials) : defaultDesk(); } catch (e) { console.error('[scene] buildDesk failed:', e); desk = defaultDesk(); }
    if (desk) { desk.userData.noPick = true; host.roots.desk.add(desk); }

    for (const part of data.drawnParts) {
      let group = null;
      try { group = provider.buildPart(part, materials); } catch (e) { console.error('[scene] buildPart failed for ' + part.partId, e); }
      if (!group || !group.isObject3D || group.userData.partId !== part.partId) {
        const msg = 'buildPart(' + part.partId + ') did not return a THREE.Group tagged userData.partId';
        warnings.push(msg); app.errors.push(msg);
        continue;
      }
      group.name = group.name || 'part:' + part.partId;
      const base = new THREE.Vector3(part.position[0], part.position[1], part.position[2]);
      const r = part.rotationDeg || [0, 0, 0];
      group.rotation.set(r[0] * D2R, r[1] * D2R, r[2] * D2R, 'XYZ');
      group.position.copy(base);
      const stage = stageSafe(provider.partStage, part);
      group.userData.stage = stage;
      parts.set(part.partId, { part, group, stage, base });
      host.roots.parts.add(group);
    }

    try { wiresRoot = provider.buildWires(data.wiring, data.design, materials); } catch (e) { console.error('[scene] buildWires failed:', e); wiresRoot = null; }
    if (wiresRoot && wiresRoot.isObject3D) {
      wiresRoot.name = wiresRoot.name || 'wires';
      host.roots.wires.add(wiresRoot);
      wiresRoot.traverse((o) => {
        const id = o.userData && o.userData.wireId;
        if (!id || wires.has(id)) return;
        const conn = data.wireById.get(id);
        if (!conn) { warnings.push('wire object ' + id + ' is not in wiring.json'); return; }
        const stage = Number.isInteger(o.userData.stage) ? o.userData.stage : stageSafe(provider.wireStage, conn);
        wires.set(id, { conn, object: o, stage });
      });
      for (const w of (wiresRoot.userData.warnings || [])) warnings.push(String(w));
    } else {
      warnings.push('buildWires did not return a THREE.Object3D');
    }
    apply();
  }

  /** Re-apply step visibility and explode offsets (cheap: only transforms and visible flags). */
  function apply() {
    const step = stepNow(), t = explodeNow();
    for (const e of parts.values()) {
      const vis = e.stage != null && e.stage <= step;
      e.group.visible = vis;
      e.group.userData.isNew = vis && e.stage === step;
      const o = offsetOf(e, t);
      e.group.position.set(e.base.x + o[0], e.base.y + o[1], e.base.z + o[2]);
    }
    const follows = !!(wiresRoot && typeof wiresRoot.userData.setExplode === 'function');
    if (follows) {
      const offsets = new Map();
      for (const [id, e] of parts) offsets.set(id, offsetOf(e, t));
      try { wiresRoot.userData.setExplode(t, offsets); } catch (err) { console.error('[scene] wires setExplode failed:', err); }
    }
    const wiresOn = follows || !(t > 0);
    for (const w of wires.values()) w.object.visible = wiresOn && w.stage != null && w.stage <= step;
    host.roots.parts.updateMatrixWorld(true);
    host.roots.wires.updateMatrixWorld(true);
    updateHighlights();
    host.refreshShadows();
  }

  function entryFor(id) {
    if (parts.has(id)) return { kind: 'part', object: parts.get(id).group, part: parts.get(id).part };
    if (wires.has(id)) return { kind: 'wire', object: wires.get(id).object };
    return null;
  }

  function shown(obj) {
    for (let o = obj; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  const lastModes = new Map();
  const tmpWorld = new THREE.Matrix4(), tmpInv = new THREE.Matrix4();
  /** Give `obj` (a child of the overlays root) this WORLD matrix, whatever its parent's transform (the mirror). */
  function setWorldMatrix(obj, worldMatrix) {
    obj.parent.updateWorldMatrix(true, false);
    tmpInv.copy(obj.parent.matrixWorld).invert();
    obj.matrix.multiplyMatrices(tmpInv, worldMatrix);
    obj.matrixWorldNeedsUpdate = true;
    obj.updateMatrixWorld(true);
  }
  function setOutline(outline, id) {
    const e = id ? entryFor(id) : null;
    if (!e || !shown(e.object)) { outline.visible = false; return; }
    if (e.kind === 'part') {
      const s = e.part.sizeMm;
      const m = new THREE.Matrix4().makeScale(s[0] + OUTLINE_PAD_MM * 2, s[1] + OUTLINE_PAD_MM * 2, s[2] + OUTLINE_PAD_MM * 2);
      e.object.updateWorldMatrix(true, false);
      tmpWorld.copy(e.object.matrixWorld).multiply(m);
    } else {
      const b = new THREE.Box3().setFromObject(e.object);
      if (b.isEmpty()) { outline.visible = false; return; }
      const c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3()).addScalar(OUTLINE_PAD_MM * 2);
      tmpWorld.makeScale(sz.x, sz.y, sz.z).setPosition(c);
    }
    setWorldMatrix(outline, tmpWorld);
    outline.visible = true;
  }

  function updateHighlights() {
    const st = app.state.get();
    const hoverId = st.hover && st.hover !== st.selection ? st.hover : null;
    setOutline(outlines.selected, st.selection);
    setOutline(outlines.hover, hoverId);
    if (provider && typeof provider.highlight === 'function') {
      const want = new Map();
      if (hoverId) want.set(hoverId, 'hover');
      if (st.selection) want.set(st.selection, 'selected');
      for (const [id, mode] of [...lastModes]) if (!want.has(id)) { callHighlight(id, 'none'); lastModes.delete(id); }
      for (const [id, mode] of want) if (lastModes.get(id) !== mode) { callHighlight(id, mode); lastModes.set(id, mode); }
    }
    host.requestRender();
  }
  function callHighlight(id, mode) {
    const e = entryFor(id);
    if (!e) return;
    try { provider.highlight(e.object, mode); } catch (err) { console.error('[scene] highlight failed:', err); }
  }

  /** {id, kind} for a picked three.js object (walks up to the tagged part group or wire object). */
  function idOf(obj) {
    for (let o = obj; o; o = o.parent) {
      if (o.userData && o.userData.noPick) return null;
      if (o.userData && typeof o.userData.partId === 'string' && parts.has(o.userData.partId)) return { id: o.userData.partId, kind: 'part' };
      if (o.userData && typeof o.userData.wireId === 'string' && wires.has(o.userData.wireId)) return { id: o.userData.wireId, kind: 'wire' };
    }
    return null;
  }

  function currentOffset(id) {
    const e = parts.get(id);
    return e ? offsetOf(e, explodeNow()) : null;
  }

  function partBox(id) {
    const e = parts.get(id);
    return e ? partWorldBox(e.part, offsetOf(e, explodeNow())) : null;
  }

  return {
    /** Called by models/index.js install() through app.useGeometry. Throws if a required function is missing. */
    setProvider(p) {
      const miss = missingProvider(p);
      if (miss.length) throw new Error('geometry provider is missing: ' + miss.join(', '));
      if (built) throw new Error('geometry provider must be set before app.start()');
      provider = p;
    },
    hasProvider: () => !!provider,
    build, apply, updateHighlights, idOf,
    get warnings() { return warnings.slice(); },
    partObject: (id) => (parts.has(id) ? parts.get(id).group : null),
    wireObject: (id) => (wires.has(id) ? wires.get(id).object : null),
    partIds: () => [...parts.keys()],
    wireIds: () => [...wires.keys()],
    /** Is this part/wire drawn right now (its own flag and every parent)? null if unknown. */
    isShown(id) { const e = entryFor(id); return e ? shown(e.object) : null; },
    partStage: (id) => (parts.has(id) ? parts.get(id).stage : null),
    wireStage: (id) => (wires.has(id) ? wires.get(id).stage : null),
    /** Current explode offset [dx, dy, dz] of a part (mm). */
    partOffset: currentOffset,
    /** Current world centre of a part (assembled position + explode offset), mm. */
    partPosition(id) {
      const e = parts.get(id);
      if (!e) return null;
      const o = offsetOf(e, explodeNow());
      return [e.base.x + o[0], e.base.y + o[1], e.base.z + o[2]];
    },
    partBox,
    /** Union of every drawn part's box at the current explode (camera presets frame this). */
    contentBox() {
      const t = explodeNow();
      const b = unionBoxes([...parts.values()].map((e) => partWorldBox(e.part, offsetOf(e, t))));
      return b || { ...DEFAULT_BOX };
    },
    /** Objects the pointer can hit (input.js raycasts these, skipping hidden ones). */
    pickRoots: () => [host.roots.parts, host.roots.wires],
    counts() {
      let pv = 0, wv = 0;
      for (const e of parts.values()) if (shown(e.group)) pv++;
      for (const w of wires.values()) if (shown(w.object)) wv++;
      return { parts: { total: parts.size, visible: pv }, wires: { total: wires.size, visible: wv } };
    },
    dispose() {
      for (const e of parts.values()) disposeObject3D(e.group);
      if (wiresRoot) disposeObject3D(wiresRoot);
      if (desk) disposeObject3D(desk);
      for (const o of Object.values(outlines)) { o.material.dispose(); o.removeFromParent(); }
      unitEdges.dispose();
      if (materials && typeof materials.dispose === 'function') materials.dispose();
      parts.clear(); wires.clear();
    }
  };
}
