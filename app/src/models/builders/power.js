// Power parts: your power bank (generic, labelled "YOUR POWER BANK"), the USB-A plugs of the power lead and the camera
// lead. Node-safe.

import { Model } from '../kit/model.js';
import { prim, shade } from '../kit/geo.js';
import { patchUV } from '../kit/atlas.js';

/**
 * Power bank (design envelope): rounded two-tone shell, label on both sides and the top, the ports face (-Z in the data:
 * bankEnvelope.portsFace) with a USB-A socket wherever a plug part (isPlug) goes in, a USB-C input and four charge LEDs.
 */
export function buildBank(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const c = part.colour || '#3A3F47';
  const design = palette.data && palette.data.design;
  const portsFace = design && design.bankEnvelope && /\+Z/.test(design.bankEnvelope.portsFace || '') ? 1 : -1;
  const r = Math.min(4, sy / 2 - 0.5);
  m.add(prim.rbox(sx, sy, sz, r, 3), { colour: c, finish: 'gloss' });
  // a seam round the middle and a lighter top panel
  m.add(prim.rbox(sx + 0.2, 0.5, sz + 0.2, 0.24, 1), { at: [0, -sy * 0.12, 0], colour: shade(c, -0.35), finish: 'satin' });
  m.add(prim.rbox(sx - 2 * r, 0.3, sz - 2 * r, 0.14, 1), { at: [0, sy / 2 + 0.05, 0], colour: shade(c, 0.1), finish: 'satin' });
  // labels: both sides (read standing at that side) and the top
  const lw = Math.min(sz * 0.62, 96), lh = lw / 4;
  for (const s of [-1, 1]) {
    const cc = [s * (sx / 2 + 0.06), sy * 0.08, 0];
    m.add(prim.quad(Math.min(lw, sz - 2 * r - 4), Math.min(lh, sy - 2 * r - 2)), { at: cc, rot: [0, s * 90, 0], colour: '#FFFFFF', finish: 'satin', uv: { region: 'label', fn: patchUV(part, cc, [s, 0, 0], Math.min(lw, sz - 2 * r - 4), Math.min(lh, sy - 2 * r - 2)) } });
  }
  const tc = [0, sy / 2 + 0.22, 0];
  const tw = Math.min(sz - 2 * r - 10, 110), th = Math.min(sx - 2 * r - 6, tw / 4);
  m.add(prim.quad(th, tw), { at: tc, rot: [-90, 0, 0], colour: '#FFFFFF', finish: 'satin', uv: { region: 'label', fn: patchUV(part, tc, [0, 1, 0], tw, th, [0, 0, -1]) } });
  // ports face: sockets where the plugs go, a USB-C input, four LEDs and a button
  const zf = portsFace * (sz / 2 + 0.12);
  const plugs = design ? design.parts.filter((p) => p.isPlug && Array.isArray(p.position) && part.position) : [];
  const sockets = plugs.length ? plugs.map((p) => [p.position[0] - part.position[0], p.position[1] - part.position[1]]) : [[-sx * 0.17, 0], [sx * 0.17, 0]];
  for (const [x, y] of sockets) {
    m.add(prim.box(13.2, 6.0, 0.3), { at: [x, y, zf], colour: '#C9CDD2', finish: 'metal' });
    m.add(prim.box(12.0, 4.6, 0.32), { at: [x, y, zf + portsFace * 0.02], colour: '#0E0E0E', finish: 'matte' });
  }
  const xs = sockets.map((s) => s[0]);
  const freeX = xs.length ? (Math.max(...xs) + sx / 2 - r) / 2 + 2 : sx * 0.33;
  m.add(prim.rbox(9.2, 3.4, 0.3, 1.2, 2), { at: [Math.min(sx / 2 - r - 5, freeX), -sy * 0.05, zf], colour: '#C9CDD2', finish: 'metal' });
  m.add(prim.rbox(7.6, 2.0, 0.34, 0.8, 2), { at: [Math.min(sx / 2 - r - 5, freeX), -sy * 0.05, zf + portsFace * 0.02], colour: '#0E0E0E', finish: 'matte' });
  const ledX0 = Math.max(-sx / 2 + r + 3, Math.min(...xs, 0) - 16);
  for (let i = 0; i < 4; i++) m.add(prim.cyl(0.8, 0.25, 'z', 12), { at: [ledX0 + i * 3, sy * 0.3, zf], colour: i < 3 ? '#7FD1FF' : '#2B4A5E', finish: 'led', ...(i < 3 ? { glow: 'blue' } : {}) });
  m.add(prim.cyl(1.6, 0.3, 'z', 16), { at: [ledX0 - 5, sy * 0.3, zf], colour: shade(c, -0.3), finish: 'satin' });
  return m.build();
}

/**
 * USB-A plug of a lead, standing out of the bank: moulded body, the visible lip of the metal shell at the bank face,
 * a ridged strain relief, the cable (or the two cores of the cut power lead) at the far end.
 */
export function buildUsbPlug(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const c = part.colour || '#111111';
  const design = palette.data && palette.data.design;
  const bank = design && design.parts.find((p) => p.bomLineId === 'bank' && Array.isArray(p.position));
  const toBank = bank && part.position ? Math.sign(bank.position[2] - part.position[2]) || 1 : 1;
  const relief = Math.min(11, sz * 0.3);
  const bodyL = sz - relief;
  const bodyZ = toBank * (sz / 2 - bodyL / 2);
  m.add(prim.rbox(sx, sy, bodyL, 1.6, 2), { at: [0, 0, bodyZ], colour: c, finish: 'satin' });
  // grip ridges on both flat faces
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) m.add(prim.box(sx * 0.6, 0.25, 0.8), { at: [0, s * (sy / 2 + 0.05), bodyZ - toBank * (bodyL * 0.25 - i * 1.6)], colour: shade(c, 0.15), finish: 'satin' });
  // the metal shell's lip just outside the bank socket
  m.add(prim.box(12.0, 4.5, 0.4), { at: [0, 0, toBank * (sz / 2 - 0.2)], colour: '#C9CDD2', finish: 'metal' });
  // strain relief (ridged taper) towards the cable exit
  const prof = [];
  const r0 = Math.min(sx, sy) / 2 - 0.4, r1 = Math.min(2.2, r0 * 0.6);
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const t = i / n, r = r0 + (r1 - r0) * t;
    prof.push([r * (i % 2 ? 0.92 : 1), -relief / 2 + relief * t]);
  }
  const g = prim.lathe([[0.01, -relief / 2], ...prof, [0.01, relief / 2]], 'z', 20);
  m.add(g, { at: [0, 0, -toBank * (sz / 2 - relief / 2)], rot: toBank > 0 ? [0, 180, 0] : [0, 0, 0], colour: shade(c, 0.05), finish: 'satin' });
  return m.build();
}
