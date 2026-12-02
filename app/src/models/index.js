// Geometry area entry (app/CONTRACTS.md section 2; app/src/models/**).
// install(app) registers ONE provider with core. Core calls, once at start:
//   createMaterials(data) -> palette          buildDesk(palette) -> the desk (one-sided)
//   buildPart(partSpec, palette) -> THREE.Group per drawn part (userData.partId)
//   buildWires(wiring, design, palette) -> THREE.Group (one object per wire: userData.wireId, userData.stage)
// and on every explode / selection change: explodeOffset(partSpec, t), highlight(object, mode).
// Stage numbers: partStage = design.json explode.order, wireStage = wiring.json connection.stage.
//
// Extra (not called by core; for the UI, the build guide and the tests):
//   modelKindOf(part)  which builder draws a part;   LINE_MODELS / modelForLine(line)  how each parts.json line is
//   shown (its parts, or the wires / shrouds / tape that represent a consumable);   stageSummary (assembly.js).

import { createMaterials, paletteOf } from './materials.js';
import { buildPart, kindOf } from './parts.js';
import { buildWires } from './wires.js';
import { buildDesk } from './desk.js';
import { explodeOffset, partStage, wireStage, stageSummary } from './assembly.js';

/** Swap a part's or wire's meshes to the palette's highlight copies ('selected' | 'hover'), or back ('none'). */
export function highlight(object, mode) {
  if (!object) return;
  object.traverse((o) => {
    // only our own meshes: skip the UI's X-ray outlines (userData.drGhost) and anything flagged noHighlight
    if (!o.isMesh || o.userData.noHighlight || o.userData.drGhost) return;
    if (mode === 'none') {
      if (o.userData.baseMaterial) { o.material = o.userData.baseMaterial; delete o.userData.baseMaterial; }
      return;
    }
    const base = o.userData.baseMaterial || o.material;
    const pal = paletteOf(base);
    if (!pal) return;
    o.userData.baseMaterial = base;
    o.material = pal.highlighted(base, mode);
  });
}

/** The provider object (exported for test/core/geometry-contract.test.js, which runs it in node). */
export const provider = Object.freeze({ createMaterials, buildPart, buildWires, explodeOffset, partStage, wireStage, buildDesk, highlight });

export function install(app) {
  app.useGeometry(provider);
}

/** Which builder draws a part (e.g. 'devkitc', 'plate', 'tcrt'; 'generic' when none fits). */
export function modelKindOf(part, design = null) { return kindOf(part, design); }

/**
 * How each purchasable line is shown in the 3D model. Lines with partIds are drawn as those parts. Consumables
 * (no partIds) are shown by what they become: the M-F jumpers are the jumper-mf wires (with their housings), the
 * heat-shrink is the black shroud on each edge sensor and the star splice sleeves, the foam tape is the tape layer
 * under the modules. Returns { lineId, shownAs: 'parts' | 'wires' | 'detail', partIds[], wireKinds[], detail }.
 */
export const LINE_MODELS = Object.freeze({
  jumpers: { shownAs: 'wires', wireKinds: ['jumper-mf'], detail: 'every M-F jumper is drawn as a wire with its Dupont housings' },
  heatshrink: { shownAs: 'detail', modelKinds: ['tcrt', 'splice'], detail: 'black shroud round each edge-sensor head; red and black sleeves on the star splices' },
  'foam-tape': { shownAs: 'detail', modelKinds: ['tof', 'oled', 'driver', 'cam-mb', 'switch'], detail: 'cream foam-tape layers under the face modules, the driver, the camera board and the switch' }
});
export function modelForLine(line, design = null) {
  if (!line) return null;
  const ids = Array.isArray(line.partIds) ? line.partIds : [];
  if (ids.length) return { lineId: line.lineId, shownAs: 'parts', partIds: ids.slice(), wireKinds: [], kinds: design ? ids.map((id) => kindOf(design.parts.find((p) => p.partId === id), design)) : [] };
  const m = LINE_MODELS[line.lineId];
  return m ? { lineId: line.lineId, partIds: [], wireKinds: m.wireKinds || [], ...m } : { lineId: line.lineId, shownAs: 'none', partIds: [], wireKinds: [] };
}

export { stageSummary };
