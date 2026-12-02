// buildPart(partSpec, palette) -> THREE.Group (app/CONTRACTS.md 2.1).
// The procedural models live in builders/*.js; catalogue.js picks one per part from the data (key, bom line,
// chassis plate, shape) and falls back to a generic rounded box for anything unknown. Rules kept:
// - built in the part's LOCAL frame, centred on its box; the clickable body stays inside +-sizeMm/2 (+0.45 mm);
//   anything the data puts outside the box (header pins through the head, legs reaching another part) is drawn in a
//   second mesh marked userData.noPick;
// - the group is NOT placed (core sets position, rotation, explode, visibility);
// - the group carries userData.partId; no child carries another id;
// - materials come from the palette (shared); the merged geometries belong to the group (disposeObject3D frees them).

export { buildPart, kindOf, pinInfo, MODEL_KINDS } from './catalogue.js';
