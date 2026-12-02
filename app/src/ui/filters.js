// Display filters for the 3D view: Isolate (show one part, or one wire and the two parts it joins) and X-ray (the
// plywood chassis drawn as dashed hidden-line edges, like an engineering drawing).
//
// How (app/CONTRACTS.md change log, UI 2026-11-30): a filtered-out mesh is moved to three.js layer 31, which the
// camera does not draw, the shadow pass skips and the picking raycaster ignores. Nothing else changes: core's
// visible flags (the step rule), positions (explode), materials (Geometry's highlight) and the test API counts are
// untouched, and switching a filter off restores each object's own layer mask. X-ray adds one dashed LineSegments
// child per chassis mesh (userData.drGhost + noPick, never picked) and frees it again when X-ray goes off.
// State lives in core state as UI keys: ui.isolate = a part or wire id (or null), ui.xray = true/false.

import * as THREE from 'three';
import { splitRef } from '../core/coords.js';
import { markShared } from '../core/dispose.js';

export const HIDDEN_LAYER = 31;
/** Hidden-line ink for the X-ray edges: a warm drafting brown that reads on the light desk. */
const GHOST_COLOUR = '#7A4A1C';
const renderable = (o) => !!(o && (o.isMesh || o.isLine || o.isPoints || o.isSprite));

export function createFilters(app) {
  const { data } = app;
  const saved = new Map();   // Object3D -> its own layers.mask before we hid it
  const ghosts = [];         // { partId, lines }
  let ghostMat = null;

  const chassisIds = new Set(data.drawnParts.filter((p) => p.subsystem === 'chassis').map((p) => p.partId));

  /** Ids kept by Isolate (null = Isolate off). A wire keeps itself and the parts at both ends. */
  function keepSet(ui) {
    const id = ui.isolate;
    if (!id) return null;
    if (data.partById.has(id)) return new Set([id]);
    const w = data.wireById.get(id);
    if (!w) return null;
    const a = splitRef(w.from), b = splitRef(w.to);
    return new Set([id, a && a.partId, b && b.partId].filter(Boolean));
  }

  function setHidden(root, hide) {
    if (!root) return;
    root.traverse((o) => {
      if (!renderable(o) || (o.userData && o.userData.drGhost)) return;
      if (hide) {
        if (!saved.has(o)) saved.set(o, o.layers.mask);
        o.layers.set(HIDDEN_LAYER);
      } else if (saved.has(o)) {
        o.layers.mask = saved.get(o);
        saved.delete(o);
      }
    });
  }

  function addGhosts() {
    if (ghosts.length) return;
    if (!ghostMat) {
      ghostMat = markShared(new THREE.LineDashedMaterial({ color: GHOST_COLOUR, dashSize: 2.2, gapSize: 1.6, transparent: true, opacity: 0.92, depthWrite: false }));
      ghostMat.name = 'ui:xray-hidden-line';
    }
    for (const id of chassisIds) {
      const g = app.assembly.partObject(id);
      if (!g) continue;
      const meshes = [];
      g.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.geometry && !(o.userData && o.userData.drGhost)) meshes.push(o); });
      for (const m of meshes) {
        const lines = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 28), ghostMat);
        lines.computeLineDistances();
        lines.name = 'ui:xray:' + id;
        lines.userData.drGhost = true;
        lines.userData.noPick = true;
        lines.raycast = () => {};
        lines.renderOrder = 4;
        m.add(lines);
        ghosts.push({ partId: id, lines });
      }
    }
  }

  function removeGhosts() {
    for (const g of ghosts) { g.lines.removeFromParent(); g.lines.geometry.dispose(); }
    ghosts.length = 0;
  }

  /** Re-apply both filters from the state (cheap: layer masks only). */
  function apply() {
    if (!app.assembly || !app.host) return;
    const ui = app.state.get().ui;
    const keep = keepSet(ui);
    const xray = !!ui.xray;
    for (const p of data.drawnParts) {
      const g = app.assembly.partObject(p.partId);
      if (!g) continue;
      setHidden(g, (keep && !keep.has(p.partId)) || (xray && chassisIds.has(p.partId)));
    }
    for (const w of data.tubeWires) setHidden(app.assembly.wireObject(w.id), !!(keep && !keep.has(w.id)));
    if (xray) addGhosts(); else removeGhosts();
    for (const g of ghosts) g.lines.visible = !keep || keep.has(g.partId);
    if (typeof app.host.refreshShadows === 'function') app.host.refreshShadows(); else app.host.requestRender();
  }

  return {
    apply,
    keepSet: () => keepSet(app.state.get().ui),
    /** Is this part or wire drawn by the filters (true when no filter hides it)? */
    passes(id) {
      const ui = app.state.get().ui;
      const keep = keepSet(ui);
      if (keep && !keep.has(id)) return false;
      if (ui.xray && chassisIds.has(id)) return false;
      return true;
    },
    ghostCount: () => ghosts.length,
    dispose() {
      removeGhosts();
      for (const [o, mask] of saved) o.layers.mask = mask;
      saved.clear();
      if (ghostMat) { ghostMat.dispose(); ghostMat = null; }
    }
  };
}
