// Small components: resistors (colour bands from the data's value), ceramic and electrolytic capacitors, the 6 x 6 mm
// buttons, the PS1240 piezo, the slide switch and the two soldered star splices. Node-safe.
// Legs: every component leg ends at its pin (part.pins[].local, the breadboard hole when the pin has holeOf). When a
// wiring.json 'leg' joins that pin to another part's pin elsewhere (cap-drv to the driver), the leg is drawn on to it.

import { Model } from '../kit/model.js';
import { prim, shade } from '../kit/geo.js';
import { pinWorld } from '../../core/coords.js';

const LEG = '#C9CDD2';
const legR = 0.25;

/** Far ends of this part's legs that reach another part's pin: Map(pinName -> local point). */
export function legTargets(part, palette, m) {
  const out = new Map();
  const data = palette && palette.data;
  if (!data || !data.wiring || !part.position) return out;
  for (const c of data.wiring.connections) {
    if (c.kind !== 'leg') continue;
    for (const [mine, other] of [[c.from, c.to], [c.to, c.from]]) {
      const [pid, pn] = String(mine).split('.');
      if (pid !== part.partId || String(other).startsWith('bb.')) continue;
      const w = pinWorld(data.partById, other);
      const pinp = (part.pins || []).find((p) => p.name === pn);
      if (!w || !pinp) continue;
      const l = m.toLocal(w);
      if (Math.hypot(l[0] - pinp.local[0], l[1] - pinp.local[1], l[2] - pinp.local[2]) > 0.5) out.set(pn, l);
    }
  }
  return out;
}

/** Resistance in ohms from the bom line id or the name ('resistors-10k', '1k pull-up'). */
export function resistance(part) {
  const m = /(\d+(?:\.\d+)?)(k|M|R)?$/i.exec(String(part.bomLineId || '')) || /(\d+(?:\.\d+)?)\s*(k|M|R)\b/i.exec(String(part.name || ''));
  if (!m) return null;
  const v = parseFloat(m[1]), u = (m[2] || '').toLowerCase();
  return u === 'k' ? v * 1e3 : u === 'm' ? v * 1e6 : v;
}
const BAND = ['#000000', '#7B4A26', '#D21F1F', '#F28C1E', '#F2D21E', '#2E9E4A', '#2F5FD6', '#8A3FBF', '#8A8A8A', '#F4F4F4'];
/** Four colour bands (2 digits, multiplier, gold). */
export function bands(ohms) {
  if (!(ohms > 0)) return ['#7B4A26', '#000000', '#D21F1F', '#C9A227'];
  const e = Math.floor(Math.log10(ohms)) - 1;
  const two = Math.round(ohms / 10 ** e);
  const d1 = Math.floor(two / 10) % 10, d2 = two % 10;
  return [BAND[d1], BAND[d2], BAND[Math.max(0, Math.min(9, e))], '#C9A227'];
}

/** A leg as straight segments with round joints: segments inside the box stay in the body, the rest go noPick. */
export function legPath(m, pts, r = legR, colour = LEG) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) < 1e-3) continue;
    m.add(prim.wire([a, b], r, 6, 0), { colour, finish: 'solder' });
    if (i > 0) m.add(prim.sphere(r, 8, 6), { at: a, colour, finish: 'solder' });
  }
}
function legsDown(m, from, to) { legPath(m, [from, to]); }

/** Axial resistor: flat (body along the leg line) or standing hairpin (box taller than wide). */
export function buildResistor(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const body = part.colour || '#C9A66B';
  const cols = bands(resistance(part));
  const R = 1.15, Lb = 6.0;
  if (pins.length < 2) { m.add(prim.cyl(R, Math.min(Lb, Math.max(sx, sz)), sx >= sz ? 'x' : 'z'), { colour: body, finish: 'satin' }); return m.build(); }
  const [a, b] = pins.map((p) => p.local);
  const standing = sy > Math.max(sx, sz) + 0.5;
  if (standing) {
    // body upright over pin a; the other leg loops over the top and down into pin b
    const d = [b[0] - a[0], 0, b[2] - a[2]], dl = Math.hypot(d[0], d[2]) || 1;
    const u = [d[0] / dl, 0, d[2] / dl];
    const bx = a[0] + u[0] * 0.55, bz = a[2] + u[2] * 0.55;
    const len = Math.min(Lb, sy - 3.4), y0 = a[1] + 0.9, y1 = y0 + len;
    addBody(m, [bx, (y0 + y1) / 2, bz], 'y', len, R, body, cols);
    legsDown(m, [bx, y0, bz], a);
    const top = sy / 2 - 0.35;
    legPath(m, [[bx, y1, bz], [bx, top, bz], [b[0], top, b[2]], [b[0], b[1], b[2]]]);
    return m.build();
  }
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const axis = Math.abs(d[0]) >= Math.abs(d[2]) ? 'x' : 'z';
  const span = Math.abs(axis === 'x' ? d[0] : d[2]);
  const extent = axis === 'x' ? sx : sz;
  const len = Math.min(Lb, Math.max(3, extent - 0.8));
  const cy = sy / 2 - R - 0.05;
  const mid = [(a[0] + b[0]) / 2, cy, (a[2] + b[2]) / 2];
  addBody(m, mid, axis, len, R, body, cols);
  for (const [p, s] of [[a, Math.sign(axis === 'x' ? a[0] - b[0] : a[2] - b[2]) || -1], [b, Math.sign(axis === 'x' ? b[0] - a[0] : b[2] - a[2]) || 1]]) {
    const end = axis === 'x' ? [mid[0] + s * len / 2, cy, mid[2]] : [mid[0], cy, mid[2] + s * len / 2];
    const elbow = axis === 'x' ? [Math.abs(p[0] - mid[0]) > len / 2 ? p[0] : end[0] + s * 0.4, cy, p[2]] : [p[0], cy, Math.abs(p[2] - mid[2]) > len / 2 ? p[2] : end[2] + s * 0.4];
    legPath(m, [end, elbow, [p[0], p[1], p[2]]]);
  }
  return m.build();
}
function addBody(m, at, axis, len, R, colour, cols) {
  // dog-bone body: fatter ends, four colour bands
  const ax = { x: 0, y: 1, z: 2 }[axis];
  const off = (t) => { const p = at.slice(); p[ax] += t; return p; };
  m.add(prim.cyl(R * 0.86, len - 1.2, axis, 14), { at, colour, finish: 'satin' });
  for (const s of [-1, 1]) m.add(prim.sphere(R, 12, 8), { at: off(s * (len / 2 - R * 0.85)), scale: axis === 'x' ? [0.85, 1, 1] : axis === 'y' ? [1, 0.85, 1] : [1, 1, 0.85], colour, finish: 'satin' });
  const pos = [-len / 2 + 1.1, -len / 2 + 2.0, -len / 2 + 2.9, len / 2 - 1.2];
  cols.forEach((c, i) => m.add(prim.cyl(R * (i === 0 || i === 3 ? 1.02 : 0.9), 0.5, axis, 14), { at: off(pos[i]), colour: c, finish: i === 3 ? 'gold' : 'satin' }));
}

/** Ceramic disc capacitor: disc facing along the box's thinnest axis, legs down to the pins (or on to their target). */
export function buildCeramic(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const colour = part.colour || '#D9A441';
  const thin = sx <= sz ? 'x' : 'z';
  const dia = Math.min(5, sy - 0.1, thin === 'x' ? sz - 0.4 : sx - 0.4);
  const T = Math.min(2.2, (thin === 'x' ? sx : sz) - 0.4);
  const pinY = pins.length ? pins.reduce((a, p) => a + p.local[1], 0) / pins.length : -sy / 2;
  // the disc sits above the legs; for legs that come out sideways (motor caps) keep it centred
  const legsBelow = pins.every((p) => p.local[1] <= -sy / 2 + 0.6);
  const cy = legsBelow ? sy / 2 - dia / 2 - 0.05 : 0;
  m.add(prim.cyl(dia / 2, T, thin, 20), { at: [0, cy, 0], scale: [1, 1, 1], colour, finish: 'satin' });
  m.add(prim.cyl(dia / 2 + 0.05, T * 0.5, thin, 20), { at: [0, cy, 0], colour: shade(colour, -0.1), finish: 'satin' });
  const targets = legTargets(part, palette, m);
  const h = m.half;
  const clampIn = (q) => q.map((v, i) => Math.max(-h[i] + legR + 0.05, Math.min(h[i] - legR - 0.05, v)));
  for (const p of pins) {
    const t = p.local;
    const startOff = thin === 'x' ? [0, cy - dia / 2 + 0.6, Math.sign(t[2]) * Math.min(dia / 2 - 0.6, 1.3)] : [Math.sign(t[0]) * Math.min(dia / 2 - 0.6, 1.3), cy - dia / 2 + 0.6, 0];
    if (!legsBelow) startOff[1] = cy + Math.sign(t[1] - cy) * 0.5;
    const pts = [startOff];
    if (legsBelow) pts.push([t[0], Math.max(t[1] + 0.8, cy - dia / 2 - 0.3), t[2]]);
    else pts.push(clampIn([t[0] * 0.35, t[1], t[2]]));
    pts.push(t);
    const far = targets.get(p.name);
    if (far) pts.push(far);
    legPath(m, pts);
  }
  return m.build();
}

/** Electrolytic: can along the longest box axis, stripe on the minus side, rubber bung at the leg end. */
export function buildElectrolytic(part, palette) {
  const m = new Model(part, palette);
  const size = m.size;
  const ax = size.indexOf(Math.max(...size));
  const axis = 'xyz'[ax];
  const L = size[ax], D = Math.min(...size.filter((_, i) => i !== ax));
  const colour = part.colour || '#20307A';
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const plus = pins.find((p) => /PLUS|\+/.test(p.name + p.label)) || pins[0];
  const minus = pins.find((p) => p !== plus) || null;
  const legEnd = pins.length ? Math.sign(pins.reduce((a, p) => a + p.local[ax], 0)) || 1 : 1;
  const at = (t, other = [0, 0, 0]) => { const p = other.slice(); p[ax] = t; return p; };
  const bung = 1.6, top = 0.8;
  m.add(prim.cyl(D / 2, L - bung - top, axis, 28), { at: at(-legEnd * (bung - top) / 2), colour, finish: 'gloss' });
  m.add(prim.cyl(D / 2 - 0.5, bung, axis, 24), { at: at(legEnd * (L / 2 - bung / 2)), colour: '#151515', finish: 'rubber' });
  m.add(prim.cyl(D / 2 - 0.25, top, axis, 28), { at: at(-legEnd * (L / 2 - top / 2)), colour: '#C8CCD0', finish: 'brushed' });
  // pressure vent cross on the aluminium top
  for (const r of [0, 90]) {
    const g = prim.box(...(ax === 0 ? [0.1, D * 0.6, 0.35] : ax === 1 ? [D * 0.6, 0.1, 0.35] : [D * 0.6, 0.35, 0.1]));
    m.add(g, { at: at(-legEnd * (L / 2 + 0.02)), rot: ax === 0 ? [r, 0, 0] : ax === 1 ? [0, r, 0] : [0, 0, r], colour: '#8E9297', finish: 'brushed' });
  }
  // minus stripe (a light band down the side nearest the minus leg)
  if (minus && plus) {
    const dir = minus.local.map((v, i) => (i === ax ? 0 : v - plus.local[i]));
    const sAx = Math.abs(dir[(ax + 1) % 3]) > Math.abs(dir[(ax + 2) % 3]) ? (ax + 1) % 3 : (ax + 2) % 3;
    const sgn = Math.sign(dir[sAx]) || 1;
    const p = at(-legEnd * (bung - top) / 2); p[sAx] = sgn * (D / 2 - 0.25);
    const s = [0, 0, 0]; s[ax] = L - bung - top - 0.4; s[sAx] = 0.6; s[3 - ax - sAx] = D * 0.32;
    m.add(prim.box(...s), { at: p, colour: '#B9C2D6', finish: 'gloss' });
  }
  // legs: out of the bung, then to the pin (and on to a far target)
  const targets = legTargets(part, palette, m);
  for (const p of pins) {
    const start = p.local.slice(); start[ax] = legEnd * (L / 2 - 0.3);
    const out = p.local.slice(); out[ax] = legEnd * (L / 2 + 0.4);
    const pts = [start];
    const lat = p.local.map((v, i) => (i === ax ? 0 : v));
    const latOff = Math.hypot(...lat);
    if (latOff > D / 2) { // the pin is beside the can: leave the bung near the axis, then run over
      start[(ax + 1) % 3] = Math.sign(p.local[(ax + 1) % 3]) * Math.min(Math.abs(p.local[(ax + 1) % 3]), 2.5);
      start[(ax + 2) % 3] = Math.sign(p.local[(ax + 2) % 3]) * Math.min(Math.abs(p.local[(ax + 2) % 3]), 2.5);
      const lift = start.slice(); lift[ax] = legEnd * (L / 2 + 0.6);
      pts.push(lift);
      const over = p.local.slice(); over[1] = Math.max(p.local[1] + 1.0, lift[1]); over[ax] = p.local[ax] + (Math.abs(p.local[ax]) < L / 2 ? 0 : legEnd * 0.01);
      pts.push(over);
    } else if (Math.abs(p.local[ax]) > L / 2 + 0.2) pts.push(out);
    pts.push(p.local.slice());
    const far = targets.get(p.name);
    if (far) { const mid = p.local.slice(); mid[ax] += legEnd * 1.6; pts.push(mid, far); }
    legPath(m, pts, 0.3);
  }
  return m.build();
}

/** 6 x 6 mm tactile button; the plunger points away from the legs (up on the breadboard, forward behind the bumper). */
export function buildButton(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  // the plunger axis: opposite the side the legs are on
  const mean = [0, 1, 2].map((i) => pins.reduce((a, p) => a + p.local[i], 0) / Math.max(1, pins.length));
  const ax = pins.length ? [0, 1, 2].reduce((best, i) => (Math.abs(mean[i]) / m.size[i] > Math.abs(mean[best]) / m.size[best] ? i : best), 1) : 1;
  const sgn = pins.length ? -Math.sign(mean[ax]) || 1 : 1;
  const axis = 'xyz'[ax];
  const H = m.size[ax];
  const others = [0, 1, 2].filter((i) => i !== ax);
  const w0 = Math.min(6, m.size[others[0]]), w1 = Math.min(6, m.size[others[1]]);
  const bodyH = H * 0.62, plateH = 0.3, plungerH = H - bodyH - plateH;
  const along = (t) => { const p = [0, 0, 0]; p[ax] = sgn * t; return p; };
  const dims = (h, a, b) => { const s = [0, 0, 0]; s[ax] = h; s[others[0]] = a; s[others[1]] = b; return s; };
  m.add(prim.box(...dims(bodyH, w0, w1)), { at: along(-H / 2 + bodyH / 2), colour: '#1E1E1E', finish: 'matte' });
  m.add(prim.box(...dims(plateH, w0 - 0.2, w1 - 0.2)), { at: along(-H / 2 + bodyH + plateH / 2), colour: '#C9CDD2', finish: 'metal' });
  m.add(prim.cyl(1.75, plungerH, axis, 20), { at: along(H / 2 - plungerH / 2), colour: part.colour || '#3D3D3D', finish: 'satin' });
  for (const p of pins) {
    const base = p.local.slice(); base[ax] = sgn * (-H / 2 + 0.4);
    const inset = base.slice();
    for (const o of others) inset[o] = Math.sign(p.local[o]) * Math.min(Math.abs(p.local[o]), m.size[o] / 2 - 0.6);
    legPath(m, [inset, [inset[0] + (p.local[0] - inset[0]) * 0.6, inset[1] + (p.local[1] - inset[1]) * 0.6, inset[2] + (p.local[2] - inset[2]) * 0.6], p.local.slice()], 0.3);
  }
  return m.build();
}

/** PS1240 piezo: black can with the sound hole, pins underneath into the breadboard. */
export function buildBuzzer(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const c = part.colour || '#202020';
  const R = Math.min(sx, sz) / 2;
  m.add(prim.lathe([[0.01, -sy / 2 + 0.6], [R - 0.4, -sy / 2 + 0.6], [R, -sy / 2 + 1.0], [R, sy / 2 - 0.5], [R - 0.5, sy / 2], [1.4, sy / 2], [1.1, sy / 2 - 0.6], [0.01, sy / 2 - 0.6]], 'y', 36), { colour: c, finish: 'satin' });
  m.add(prim.ring(R - 1.0, R - 1.6, 0.05, 'y', 32), { at: [0, sy / 2 + 0.02, 0], colour: shade(c, 0.12), finish: 'satin' });
  for (const p of (part.pins || []).filter((q) => Array.isArray(q.local))) m.add(prim.box(0.6, 0.7, 0.6), { at: [p.local[0], p.local[1] + 0.35, p.local[2]], colour: LEG, finish: 'solder' });
  // a '+' moulded beside the plus pin
  const plus = (part.pins || []).find((p) => /^P|\+/.test(p.name));
  if (plus) for (const r of [0, 90]) m.add(prim.box(1.6, 0.06, 0.35), { at: [R * 0.55, sy / 2 + 0.01, Math.sign(plus.local[2] || 1) * R * 0.45], rot: [0, r, 0], colour: shade(c, 0.35), finish: 'satin' });
  return m.build();
}

/** Slide switch on its side: body on foam tape, slider out of the face away from the pins, three solder tabs. */
export function buildSwitch(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const pinSide = pins.length ? Math.sign(pins[0].local[0]) || -1 : -1;
  const tape = 1.0;
  const bx0 = pinSide * (sx / 2 - 0.9), bx1 = -pinSide * (sx / 2 - 1.1);
  const bw = Math.abs(bx1 - bx0), bc = (bx0 + bx1) / 2;
  m.add(prim.box(bw - 0.4, tape, sz - 1), { at: [bc, -sy / 2 + tape / 2, 0], colour: '#E9E2CF', finish: 'foam' });
  m.add(prim.box(bw, sy - tape, sz), { at: [bc, tape / 2, 0], colour: part.colour || '#2B2B2B', finish: 'satin' });
  // tin-plated frame on the slider face, with two mounting ears
  m.add(prim.box(0.3, sy - tape - 0.6, sz - 0.6), { at: [bx1 - pinSide * 0.15, tape / 2, 0], colour: '#C9CDD2', finish: 'metal' });
  // slider: sticks out of the face away from the pins
  m.add(prim.box(1.0, 2.2, 3.2), { at: [-pinSide * (sx / 2 - 0.5), tape / 2 + 0.6, -sz * 0.12], colour: '#F2F2F2', finish: 'satin' });
  for (const p of pins) {
    m.add(prim.box(Math.abs(p.local[0] - bx0) + 0.2, 1.6, 0.4), { at: [(p.local[0] + bx0) / 2, p.local[1], p.local[2]], colour: '#C9CDD2', finish: 'metal' });
  }
  return m.build();
}

/** Star splice: three wires twisted and soldered under heat-shrink (the joint bulges in the middle). */
export function buildSplice(part, palette) {
  const m = new Model(part, palette);
  const size = m.size;
  const ax = size.indexOf(Math.max(...size));
  const L = size[ax], R = Math.min(...size.filter((_, i) => i !== ax)) / 2;
  const c = part.colour || '#D62828';
  const axis = 'xyz'[ax];
  m.add(prim.lathe([[0.01, -L / 2], [R * 0.62, -L / 2], [R * 0.7, -L / 2 + 1.5], [R * 0.96, -L / 4], [R, 0], [R * 0.96, L / 4], [R * 0.7, L / 2 - 1.5], [R * 0.62, L / 2], [0.01, L / 2]], axis, 24), { colour: c, finish: 'gloss' });
  return m.build();
}
