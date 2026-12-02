// Half-size breadboard (part `bb`, key breadboard-400) and its hole grid. Node-safe.
// The grid comes from the data: every hole the wiring uses is a pin of `bb` (local mm); the full grid (rows, columns,
// rails) is fitted to those pins, using the rules in docs/CONTRACTS-DATA.md 1.2: rows 1.. at the front, columns a-e
// left and f-j right, rails Lp/Ln/Rp/Rn with holes 1-25 in groups of five, rail hole k level with row k + floor((k-1)/5).

import { Model } from '../kit/model.js';
import { prim, shade } from '../kit/geo.js';

const COLS = 'abcdefghij';

function fitLine(pairs) { // least squares y = a + b x
  const n = pairs.length;
  if (!n) return null;
  if (n === 1) return { a: pairs[0][1], b: 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [x, y] of pairs) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const d = n * sxx - sx * sx;
  const b = d ? (n * sxy - sx * sy) / d : 0;
  return { a: (sy - b * sx) / n, b };
}

/** Tie points of a breadboard from its key or name ("breadboard-400", "400-point"); 400 if unknown. */
export function tiePoints(part) {
  const m = /(\d{3,4})/.exec(String(part.key || '') + ' ' + String(part.name || ''));
  return m ? +m[1] : 400;
}

/**
 * The breadboard's full hole grid in its local frame.
 * @returns {{ sizeMm, rowCount, railCount, rowZ(r), columns[{name, x}], rails[{name, x, polarity, net, holes[{k, z}]}], holes[{name, x, z}] }}
 */
export function breadboardLayout(part, wiring = null) {
  const pins = (part.pins || []).filter((p) => Array.isArray(p.local));
  const at = (re) => pins.map((p) => ({ m: re.exec(p.name), p })).filter((q) => q.m);
  const term = at(/^([a-j])(\d+)$/);
  const railPins = at(/^(Lp|Ln|Rp|Rn)(\d+)$/);
  const N = tiePoints(part);
  const railCount = 25;
  const rowCount = Math.max(1, Math.round((N - 4 * railCount) / 10), ...term.map((q) => +q.m[2]));
  const rowFit = fitLine(term.map((q) => [+q.m[2], q.p.local[2]])) || { a: part.sizeMm[2] / 2 - 4.17, b: -2.54 };
  const rowZ = (r) => rowFit.a + rowFit.b * r;
  const pitch = Math.abs(rowFit.b) || 2.54;
  // columns: known x where used; others from a fit per half
  const colX = {};
  for (const q of term) colX[q.m[1]] = q.p.local[0];
  for (const half of ['abcde', 'fghij']) {
    const fit = fitLine([...half].filter((c) => c in colX).map((c) => [half.indexOf(c), colX[c]]));
    for (const c of half) if (!(c in colX)) colX[c] = fit ? fit.a + (fit.b || pitch) * half.indexOf(c) : (half === 'abcde' ? -1 : 1) * (pitch * 1.5 + pitch * (half === 'abcde' ? 4 - half.indexOf(c) : half.indexOf(c)));
  }
  const columns = [...COLS].map((c) => ({ name: c, x: colX[c] }));
  const railNet = (wiring && wiring.breadboard && wiring.breadboard.rails) || {};
  const railNames = ['Lp', 'Ln', 'Rp', 'Rn'];
  const railX = {};
  for (const q of railPins) railX[q.m[1]] = q.p.local[0];
  const edge = part.sizeMm[0] / 2;
  for (const r of railNames) if (!(r in railX)) railX[r] = (r[0] === 'L' ? -1 : 1) * (edge - (r[1] === 'p' ? 5.1 : 7.6));
  const rails = railNames.map((name) => ({
    name, x: railX[name], polarity: name[1] === 'p' ? '+' : '-', net: (railNet[name] && railNet[name].net) || null,
    holes: Array.from({ length: railCount }, (_, i) => { const k = i + 1; return { k, z: rowZ(k + Math.floor((k - 1) / 5)) }; })
  }));
  const holes = [];
  for (const c of columns) for (let r = 1; r <= rowCount; r++) holes.push({ name: c.name + r, x: c.x, z: rowZ(r) });
  for (const rl of rails) for (const h of rl.holes) holes.push({ name: rl.name + h.k, x: rl.x, z: h.z });
  return { sizeMm: part.sizeMm.slice(), rowCount, railCount, rowZ, pitch, columns, rails, holes };
}

/** buildPart for the breadboard: white body, the printed top from the atlas (holes, rails, numbers), foam base. */
export function buildBreadboard(part, palette) {
  const m = new Model(part, palette);
  const [sx, sy, sz] = m.size;
  const body = part.colour || '#F7F7F7';
  const foam = 0.9;
  // body with softly rounded edges, sitting on its adhesive foam
  m.add(prim.rbox(sx, sy - foam, sz, 1.1, 2), { at: [0, foam / 2, 0], colour: body, finish: 'satin' });
  m.add(prim.box(sx - 1.2, foam, sz - 1.2), { at: [0, -sy / 2 + foam / 2, 0], colour: '#E9E4D6', finish: 'foam' });
  // the printed top (atlas region 'bb'): u along +X, v along +Z (front at the top of the region)
  const top = prim.quad(sx - 1.6, sz - 1.6);
  m.add(top, {
    rot: [-90, 0, 0], at: [0, sy / 2 + 0.02, 0], colour: '#FFFFFF', finish: 'satin',
    uv: { region: 'bb', fn: (p) => [(p[0] + sx / 2) / sx, (p[2] + sz / 2) / sz] }
  });
  // small locating tabs on the sides (the dovetails that join boards), a touch darker
  for (const s of [-1, 1]) for (const z of [-sz / 4, sz / 4]) m.add(prim.box(0.6, sy - foam - 2, 4), { at: [s * sx / 2, foam / 2, z], colour: shade(body, -0.08), finish: "satin" });
  return m.build();
}
