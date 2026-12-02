// Chassis plates (3 mm plywood, cut from the 1:1 template) and the nylon standoff fixings.
// Plates are built straight from design.chassis.plates[] (outline, holes, cut-outs, frame), so the 3D model and the
// printed template cannot drift apart. Node-safe.

import { Model } from '../kit/model.js';
import { prim, prismGeometry, basisMatrix, circleRing, rectRing, notchRing, ringArea, pointInRing, shade } from '../kit/geo.js';
import { GRAIN_MM } from '../kit/atlas.js';
import { screwHead, nut } from './fixings.js';

const AX = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
/** '+X', '-Z (back from the head)', '+Y (world height)' -> unit vector. */
export function axisOf(text, fallback) {
  const m = /^\s*([+-]?)\s*([XYZ])/i.exec(String(text || ''));
  if (!m) return fallback;
  const v = AX[m[2].toUpperCase()];
  return m[1] === '-' ? v.map((x) => -x) : v.slice();
}
/** Plane frame of a plate: origin + unit axes U, V, N (data frame). */
export function plateFrame(plate) {
  const f = plate.frame || {};
  const defaults = { xz: [AX.X, AX.Z, AX.Y], xy: [AX.X, AX.Y, AX.Z], zy: [[0, 0, -1], AX.Y, AX.X] }[f.plane] || [AX.X, AX.Z, AX.Y];
  return { o: f.originMm || [0, 0, 0], U: axisOf(f.u, defaults[0]), V: axisOf(f.v, defaults[1]), N: axisOf(f.normal, defaults[2]) };
}

/** Outer ring (with edge notches cut in) and hole rings of a plate, in its (u, v) frame. */
export function plateRings(plate) {
  let outer = plate.outline.map((p) => [p[0], p[1]]);
  if (ringArea(outer) < 0) outer.reverse();
  const holes = [];
  for (const h of plate.holes || []) holes.push(circleRing(h.centre[0], h.centre[1], h.diaMm / 2, h.diaMm > 4 ? 24 : 16));
  for (const c of plate.cutouts || []) {
    const rect = { cx: c.centre[0], cy: c.centre[1], w: c.sizeMm[0], h: c.sizeMm[1] };
    const r = rectRing(rect.cx, rect.cy, rect.w, rect.h);
    const allIn = r.every((p) => pointInRing(p, outer));
    if (allIn) { holes.push(r); continue; }
    const cut = notchRing(outer, rect);
    if (cut) outer = cut;
  }
  return { outer, holes };
}

/** buildPart for a chassis plate (design.chassis.plates[] entry with this partId). */
export function buildPlate(part, palette, plate, thicknessMm, naturalColour = null, extra = {}) {
  const m = new Model(part, palette);
  const t = thicknessMm || part.sizeMm[1] || 3;
  const { o, U, V, N } = plateFrame(plate);
  const { outer, holes } = plateRings(plate);
  // grain along the sheet's long side: rotate by the template's nest rotation
  const rot = ((plate.nestOnSheet && plate.nestOnSheet.rotateDeg) || 0) * Math.PI / 180;
  const cr = Math.cos(-rot), sr = Math.sin(-rot);
  const us = outer.map((p) => p[0] * cr - p[1] * sr), vs = outer.map((p) => p[0] * sr + p[1] * cr);
  const u0 = Math.min(...us), v0 = Math.min(...vs);
  const spanU = Math.max(...us) - u0, spanV = Math.max(...vs) - v0;
  const off = plate.nestOnSheet && plate.nestOnSheet.offsetMm ? plate.nestOnSheet.offsetMm : [0, 0];
  const ou = Math.max(0, GRAIN_MM - spanU) * (((off[0] * 7.3) % 100) / 100), ov = Math.max(0, GRAIN_MM - spanV) * (((off[1] * 3.1 + plate.plateId.length * 9) % 100) / 100);
  const capUV = (u, v) => {
    const gu = u * cr - v * sr, gv = u * sr + v * cr;
    return [(gu - u0 + ou) / GRAIN_MM, (gv - v0 + ov) / GRAIN_MM];
  };
  const g = prismGeometry(outer, holes, t, { capUV, sideUV: (along, w) => [0.5, w / t] });
  // (u, v, w) -> world -> part local (plates are not rotated)
  const pos = part.position || [0, 0, 0];
  const local = [o[0] - pos[0], o[1] - pos[1], o[2] - pos[2]];
  const M = basisMatrix(local, U, V, N);
  // prismGeometry writes the two caps first, then the sides: caps take the grain, sides the laminations
  const capCount = (outer.length + holes.reduce((a, h) => a + h.length, 0)) * 2;
  const colour = part.colour || '#D8B98A';
  const painted = /paint/i.test(part.material || '') || (naturalColour && colour.toUpperCase() !== String(naturalColour).toUpperCase());
  m.add(g, { matrix: M, colour, finish: painted ? 'paint' : 'wood', uv: { keep: true, regionOf: (i) => (i < capCount ? 'grain' : 'plyEdge') } });
  // the lock screws + nuts through the head's tabs (the joint's mount text); fixings hidden inside the assembled
  // rover (screw heads in the lid pockets, under the bank) are left out to save draw calls
  const at = (u, v, w) => [local[0] + u * U[0] + v * V[0] + w * N[0], local[1] + u * U[1] + v * V[1] + w * N[1], local[2] + u * U[2] + v * V[2] + w * N[2]];
  const nAxis = N[0] ? 'x' : N[1] ? 'y' : 'z', nSign = N[0] + N[1] + N[2];
  for (const h of plate.holes || []) {
    if (/^lock/i.test(h.id)) { screwHead(m, at(h.centre[0], h.centre[1], t), nAxis, nSign); nut(m, at(h.centre[0], h.centre[1], 0), nAxis, -nSign); }
  }
  // the foam pad under the lid that clamps the bank (build.padMm), over the part of the bank the lid covers
  if (extra.padMm > 0 && extra.under) {
    const b = extra.under;
    const x0 = Math.max(b.x0, o[0] + Math.min(...outer.map((p) => p[0]))) + 3, x1 = Math.min(b.x1, o[0] + Math.max(...outer.map((p) => p[0]))) - 3;
    const z0 = Math.max(b.z0, o[2] + Math.min(...outer.map((p) => p[1]))) + 3, z1 = Math.min(b.z1, o[2] + Math.max(...outer.map((p) => p[1]))) - 3;
    if (x1 > x0 && z1 > z0) m.add(prim.box(x1 - x0, extra.padMm, z1 - z0), { at: [(x0 + x1) / 2 - pos[0], o[1] - extra.padMm / 2 - pos[1], (z0 + z1) / 2 - pos[2]], colour: '#E9E2CF', finish: 'foam', noPick: true });
  }
  return m.build();
}

// ---------------------------------------------------------------- nylon standoffs
const NYLON = '#EDEDED';
/** A stack of hex standoffs along y from y0 to y1 at (x, z); joints between segments. */
function standoffStack(m, x, z, y0, y1, segments, af, colour, flatsAlong = 'x') {
  const total = y1 - y0;
  const segs = segments && segments.length ? segments : [total];
  const sum = segs.reduce((a, b) => a + b, 0);
  let y = y0;
  for (const s of segs) {
    const h = (s / sum) * total;
    const gap = segs.length > 1 ? 0.18 : 0;
    m.add(prim.hex(af, h - gap * 2, 'y', flatsAlong), { at: [x, y + h / 2, z], colour, finish: 'nylon' });
    if (gap) m.add(prim.hex(af * 0.86, gap * 2, 'y', flatsAlong), { at: [x, y + h - gap, z], colour: shade(colour, -0.25), finish: 'nylon' });
    y += h;
  }
  // the threaded hole shows at the top
  m.add(prim.cyl(1.25, 0.06, 'y', 12), { at: [x, y1 - 0.02, z], colour: shade(colour, -0.45), finish: 'matte' });
}
/** Split a stack height into standoff lengths of at most 10 mm (a kit has 5-20 mm pieces). */
export function stackSegments(h) {
  const n = Math.max(1, Math.ceil(h / 10 - 1e-6));
  return Array.from({ length: n }, () => h / n);
}

/** Drawer column: one stack the full height of its box; a screw down through the lid and one up through the base. */
export function buildColumn(part, palette, plateT = 0) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const af = Math.min(sx, sz) * Math.sqrt(3) / 2 > 5.5 ? 5.5 : Math.min(sx, sz) * 0.86;
  standoffStack(m, 0, 0, -sy / 2, sy / 2, stackSegments(sy), af, part.colour || NYLON, 'x');
  if (plateT > 0) { screwHead(m, [0, sy / 2 + plateT, 0], 'y', 1); screwHead(m, [0, -sy / 2 - plateT, 0], 'y', -1); }
  return m.build();
}

/** Pillar: two stacks along z at the pillar-foot plate's screw holes. */
export function buildPillar(part, palette, footPlate) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  let zs = [-(sz / 2 - 3.2), sz / 2 - 3.2];
  if (footPlate && footPlate.holes && footPlate.holes.length >= 2) {
    const { o, V } = plateFrame(footPlate);
    zs = footPlate.holes.map((h) => o[2] + h.centre[1] * V[2] - (part.position ? part.position[2] : 0));
  }
  const af = Math.min(5.5, sx * 0.98);
  for (const z of zs) standoffStack(m, 0, Math.max(-sz / 2 + 3, Math.min(sz / 2 - 3, z)), -sy / 2, sy / 2, stackSegments(sy), af, part.colour || NYLON, 'x');
  return m.build();
}

/** Rear stops: a standoff at each base-plate 'stop' hole (x from the data), across the box. */
export function buildRearStops(part, palette, basePlate, plateT = 0) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  let xs = [-(sx / 2 - 3), sx / 2 - 3];
  if (basePlate) {
    const { o, U } = plateFrame(basePlate);
    const hs = (basePlate.holes || []).filter((h) => /stop/i.test(h.id));
    if (hs.length >= 2) xs = hs.map((h) => o[0] + h.centre[0] * U[0] - (part.position ? part.position[0] : 0));
  }
  const af = Math.min(5.5, sz);
  for (const x of xs) {
    standoffStack(m, x, 0, -sy / 2, sy / 2, [sy], af, part.colour || NYLON, 'z');
    if (plateT > 0) screwHead(m, [x, -sy / 2 - plateT, 0], 'y', -1);
  }
  return m.build();
}

/** Bumper guide: one short standoff along z (head to flap); the guide screw's head on the flap, the nut behind the head. */
export function buildGuide(part, palette, plateT = 0) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const af = Math.min(sx, sy) * 0.9;
  const g = prim.hex(af, sz, 'z', 'x');
  m.add(g, { colour: part.colour || NYLON, finish: 'nylon' });
  m.add(prim.cyl(1.25, 0.06, 'z', 12), { at: [0, 0, sz / 2 - 0.02], colour: shade(part.colour || NYLON, -0.45), finish: 'matte' });
  if (plateT > 0) { screwHead(m, [0, 0, sz / 2 + plateT], 'z', 1); nut(m, [0, 0, -sz / 2 - plateT], 'z', -1); }
  return m.build();
}
