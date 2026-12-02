// M3 nylon screw heads and nuts at the plate holes the data's mount texts name. Node-safe.
// They belong to the part they fix (so they appear in its stage), but they are not that part's body: they are drawn
// in its noPick mesh (clicks pass through to the plate they sit on).

import { prim, shade } from '../kit/geo.js';

export const NYLON = '#EDEDED';
const HEAD_D = 5.5, HEAD_H = 1.8, NUT_AF = 5.5, NUT_H = 2.4;

/**
 * A cheese-head screw whose under-head face is at `at` (local), the head growing along `axis` ('x'|'y'|'z') in
 * direction `sign` (+1 / -1), with its slot.
 */
export function screwHead(m, at, axis = 'y', sign = 1, colour = NYLON) {
  const ax = { x: 0, y: 1, z: 2 }[axis];
  const c = at.slice(); c[ax] += sign * HEAD_H / 2;
  m.add(prim.cyl(HEAD_D / 2, HEAD_H, axis, 16), { at: c, colour, finish: 'nylon', noPick: true });
  const s = at.slice(); s[ax] += sign * (HEAD_H - 0.25);
  const dims = [0, 0, 0]; dims[ax] = 0.6; dims[(ax + 1) % 3] = HEAD_D * 0.8; dims[(ax + 2) % 3] = 0.7;
  m.add(prim.box(...dims), { at: s, colour: shade(colour, -0.35), finish: 'matte', noPick: true });
}

/** A hex nut whose face is at `at` (local), growing along axis in direction sign. */
export function nut(m, at, axis = 'y', sign = 1, colour = NYLON) {
  const ax = { x: 0, y: 1, z: 2 }[axis];
  const c = at.slice(); c[ax] += sign * NUT_H / 2;
  m.add(prim.hex(NUT_AF, NUT_H, axis, axis === 'y' ? 'x' : 'x'), { at: c, colour, finish: 'nylon', noPick: true });
}
