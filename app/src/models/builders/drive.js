// Drive parts: N20 wheels, N20 gear motors, motor brackets, the ball caster. Node-safe.
// Sizes come from each part's sizeMm; which end is "inner" comes from the data (pins, position), never from the id.

import { Model } from '../kit/model.js';
import { prim, prismGeometry, basisMatrix, circleRing, shade, roundRectRing } from '../kit/geo.js';
import { plateFrame } from './chassis.js';

const axisVec = (i) => [0, 1, 2].map((k) => (k === i ? 1 : 0));

/** Wheel: rubber tyre with staggered tread blocks, a spoked plastic hub and the D-shaft end. Axis = local x. */
export function buildWheel(part, palette) {
  const m = new Model(part, palette);
  const [W, sy, sz] = m.size;
  const R = Math.min(sy, sz) / 2;
  const outer = Math.sign((part.position && part.position[0]) || 1) || 1; // the face away from the rover
  const tyre = part.colour || '#1B1B1B';
  const hub = shade(tyre, 0.1);
  const tread = 0.65, rT = R - tread, rRim = R - 5.4;
  // tyre carcass: rounded shoulders (lathe around x; profile = [radius, axial])
  m.add(prim.lathe([[rRim, -W / 2 + 0.7], [rT - 1.4, -W / 2], [rT - 0.3, -W / 2 + 0.6], [rT, -W / 2 + 1.6], [rT, W / 2 - 1.6], [rT - 0.3, W / 2 - 0.6], [rT - 1.4, W / 2], [rRim, W / 2 - 0.7]], 'x', 48), { colour: tyre, finish: 'rubber' });
  // staggered tread blocks (two rows, offset by half a pitch)
  const N = 22;
  for (let i = 0; i < N; i++) for (const side of [-1, 1]) {
    const a = ((i + (side > 0 ? 0.5 : 0)) / N) * 360;
    const g = prim.box(W / 2 - 2.6, tread, (2 * Math.PI * R) / N * 0.52);
    m.add(g, { at: [0, 0, 0], rot: [0, 0, 0], matrix: null, colour: tyre, finish: 'rubber', ...placeOnRim(side * (W / 4 - 0.15), rT + tread / 2 - 0.02, a) });
  }
  // rim and hub
  m.add(prim.ring(rRim + 0.05, rRim - 1.2, W - 1.8, 'x', 40), { colour: hub, finish: 'satin' });
  m.add(prim.cyl(rRim - 1.1, 1.2, 'x', 40), { colour: hub, finish: 'satin' });
  m.add(prim.cyl(3.6, W - 3.2, 'x', 20), { colour: hub, finish: 'satin' });
  for (let i = 0; i < 6; i++) {
    const a = i * 60;
    m.add(prim.box(W - 6, 1.6, rRim - 4.6), { colour: hub, finish: 'satin', ...placeOnRim(0, 3.4 + (rRim - 4.6) / 2, a, true) });
  }
  // the D-shaft end and the boss face on the outer side
  m.add(prim.cyl(1.5, 0.5, 'x', 16), { at: [outer * (W / 2 - 1.35), 0, 0], colour: '#C9CDD2', finish: 'metal' });
  m.add(prim.cyl(2.7, 0.3, 'x', 20), { at: [outer * (W / 2 - 1.55), 0, 0], colour: shade(hub, -0.2), finish: 'matte' });
  return m.build();
}
/** Transform for a block on the rim at axial x, radius r, angle a (deg) around the x axis. */
function placeOnRim(x, r, aDeg, radialAlongZ = false) {
  const a = aDeg * Math.PI / 180;
  const y = r * Math.cos(a), z = r * Math.sin(a);
  // the block's local +y points outwards (radial); rotate about x by -a so +y -> (cos a, sin a) in (y, z)
  return { at: [x, y, z], rot: [aDeg, 0, 0], ...(radialAlongZ ? { rot: [aDeg - 90, 0, 0] } : {}) };
}

/** N20 profile: circle r = h/2 + 1 cut flat to the box height (12 x 10 mm). */
function n20Ring(w, h, n = 40) {
  const r = w / 2;
  const out = [];
  for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; out.push([r * Math.cos(t), Math.max(-h / 2, Math.min(h / 2, r * Math.sin(t)))]); }
  return out.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-3);
}

/** N20 gear motor along local x: gearbox (outer end, shaft) + motor can + end cap with two tabs (inner end). */
export function buildMotor(part, palette) {
  const m = new Model(part, palette);
  const [L, H, Wz] = m.size;
  const tabs = (part.pins || []).filter((p) => Array.isArray(p.local));
  const inner = tabs.length ? Math.sign(tabs[0].local[0]) || 1 : -Math.sign((part.position && part.position[0]) || 1);
  const metal = part.colour || '#B8BCC2';
  const brass = '#C8A64B';
  const ax = (a) => inner * a; // axial coordinate: +L/2 = inner end, -L/2 = outer (shaft) end
  const gearL = Math.min(9, L * 0.375), capL = 1.2;
  const canL = L - gearL - capL - 0.6;
  // motor can (N20 profile prism along x)
  const profile = n20Ring(Wz, H);
  const canStart = -L / 2 + gearL;
  const prismAlongX = (ring, len, a0, colour, finish) => {
    const g = prismGeometry(ring, [], len);
    // (u, v, w) = (z, y, axial)
    const M = basisMatrix([ax(a0), 0, 0], [0, 0, 1], [0, 1, 0], [inner, 0, 0]);
    m.add(g, { matrix: M, colour, finish });
  };
  prismAlongX(profile, canL, canStart, metal, 'metal');
  // a band of the can's label colour and the end cap
  prismAlongX(n20Ring(Wz - 0.6, H - 0.5), capL, canStart + canL, '#1C1C1C', 'matte');
  // terminal tabs at the inner end (where the data puts the pins)
  for (const t of tabs) {
    const z = t.local[2], y = t.local[1];
    m.add(prim.box(1.6, 0.35, 1.7), { at: [ax(L / 2 - 0.8), y, z], rot: [90, 0, 0], colour: brass, finish: 'gold' });
    m.add(prim.cyl(0.35, 0.4, 'y', 8), { at: [ax(L / 2 - 0.6), y, z], rot: [90, 0, 0], colour: '#111111', finish: 'matte' });
  }
  // gearbox: two plates, the gear stack between, four posts
  m.add(prim.box(0.9, H, Wz), { at: [ax(-L / 2 + 0.45 + 0.05), 0, 0], colour: shade(metal, 0.12), finish: 'metal' });
  m.add(prim.box(0.9, H, Wz), { at: [ax(-L / 2 + gearL - 0.45), 0, 0], colour: shade(metal, 0.12), finish: 'metal' });
  m.add(prim.box(gearL - 1.8, H - 1.6, Wz - 2.2), { at: [ax(-L / 2 + gearL / 2), -0.2, 0], colour: brass, finish: 'gold' });
  for (const y of [-H / 2 + 0.9, H / 2 - 0.9]) for (const z of [-Wz / 2 + 0.9, Wz / 2 - 0.9]) m.add(prim.cyl(0.55, gearL - 1.8, 'x', 8), { at: [ax(-L / 2 + gearL / 2), y, z], colour: '#9EA3A8', finish: 'metal' });
  // the shaft stub and bearing at the outer face (the shaft itself runs on into the wheel hub)
  m.add(prim.cyl(1.7, 0.3, 'x', 16), { at: [ax(-L / 2 - 0.05), 2.2, 0], colour: brass, finish: 'gold' });
  m.add(prim.cyl(1.5, 0.45, 'x', 16), { at: [ax(-L / 2 - 0.2), 2.2, 0], colour: '#D5D8DC', finish: 'metal' });
  return m.build();
}

/** Motor bracket: a U clamp over the motor, flange on top (against the base plate). Its screws sit under the bank. */
export function buildBracket(part, palette) {
  const m = new Model(part, palette);
  const [L, H, Wz] = m.size;
  const c = part.colour || '#DADADA';
  const t = 1.2;
  m.add(prim.rbox(L, t + 0.3, Wz, 0.4, 1), { at: [0, H / 2 - (t + 0.3) / 2, 0], colour: c, finish: 'satin' });
  for (const s of [-1, 1]) {
    m.add(prim.box(L * 0.62, H - t, 1.0), { at: [0, -t / 2, s * (Wz / 2 - 0.5)], colour: c, finish: 'satin' });
    // rounded lower lip that hooks under the motor
    m.add(prim.cyl(0.6, L * 0.62, 'x', 8), { at: [0, -H / 2 + 0.6, s * (Wz / 2 - 0.7)], colour: c, finish: 'satin' });
  }
  return m.build();
}

/** Ball caster: chrome ball in a cup, a flange with the two holes, and the nylon spacer stacks up to the plate. */
export function buildCaster(part, palette, basePlate, spacerMm) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const metal = part.colour || '#C0C4CA';
  const ball = Math.min(sx, sz) * 0.86 / 2; // 12 mm ball in a 14 mm wide caster
  const spacer = Math.max(0, Math.min(sy - 2 * ball - 3, spacerMm || 0));
  const flangeTop = sy / 2 - spacer, flangeT = 1.6;
  const cy = -sy / 2 + ball;
  m.add(prim.sphere(ball, 24, 16), { at: [0, cy, 0], colour: shade(metal, 0.2), finish: 'chrome' });
  // the cup round the top of the ball
  const cupR = ball + 1.1;
  m.add(prim.lathe([[ball * 0.82, cy - ball * 0.25], [cupR - 0.2, cy - 0.2], [cupR, cy + ball * 0.5], [cupR - 0.4, flangeTop - flangeT], [ball * 0.5, flangeTop - flangeT]], 'y', 32), { colour: metal, finish: 'metal' });
  // flange with the two mounting holes (spacing from the base plate's caster holes)
  let hx = [-sx / 2 + 4.5, sx / 2 - 4.5];
  if (basePlate) {
    const { o, U } = plateFrame(basePlate);
    const hs = (basePlate.holes || []).filter((h) => /caster/i.test(h.id));
    if (hs.length >= 2) hx = hs.map((h) => o[0] + h.centre[0] * U[0] - (part.position ? part.position[0] : 0));
  }
  const ring = roundRectRing(0, 0, sx, sz, Math.min(sx, sz) / 2 - 0.2, 6);
  const holes = hx.map((x) => circleRing(x, 0, 2, 16));
  const g = prismGeometry(ring, holes, flangeT);
  m.add(g, { matrix: basisMatrix([0, flangeTop - flangeT, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0]), colour: metal, finish: 'metal' });
  // nylon spacer stacks (white) from the flange up to the plate
  if (spacer > 0.5) for (const x of hx) {
    const n = Math.max(1, Math.ceil(spacer / 6 - 1e-6));
    for (let i = 0; i < n; i++) {
      const h = spacer / n;
      m.add(prim.hex(5.5, h - 0.25, 'y', 'z'), { at: [x, flangeTop + h * i + h / 2, 0], colour: '#EDEDED', finish: 'nylon' });
    }
  }
  return m.build();
}
