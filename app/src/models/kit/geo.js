// Geometry kit for the part models (app/src/models/**). Node-safe: plain three.js maths,
// no document, canvas or WebGL.
//
// How a part is drawn (keeps draw calls low, app/CONTRACTS.md section 6):
// - Every primitive of a part goes into ONE merged BufferGeometry drawn with the palette's shared "uber" material.
//   Colour is a per-vertex attribute (from design.json colours), the surface finish (roughness / metalness) is a
//   texel of a tiny finish texture picked through the second UV set (uv1), and textured areas (plywood grain,
//   breadboard holes, the OLED face, labels) pick a region of one shared atlas through uv.
// - So a part is normally ONE mesh = one draw call. Geometry that the data places outside the part's box (header pins
//   behind the head, legs that reach another part, fixings) goes into a second mesh marked userData.noPick, so the
//   clickable body always stays inside +-sizeMm/2 (the contract rule) and nothing is hidden from view.
// - Coordinates are the part's LOCAL frame (mm, centred on its box). Build in plain data coordinates: the core
//   mirrors the whole world in X and three.js fixes the winding (negative determinant), so geometry needs no flip.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const D2R = Math.PI / 180;
/** A pickable primitive may stick out of the part's box by this much (the contract allows 0.5 mm). */
export const BOX_TOL_MM = 0.45;

/** Surface finishes: [roughness, metalness]. The index is the finish texel (palette finish texture, uv1). */
export const FINISHES = Object.freeze({
  matte: [0.85, 0], satin: [0.55, 0], gloss: [0.22, 0], rubber: [0.96, 0],
  metal: [0.36, 0.55], brushed: [0.5, 0.45], gold: [0.3, 0.62], pcb: [0.48, 0],
  wood: [0.82, 0], glass: [0.08, 0.1], chrome: [0.14, 0.72], paint: [0.62, 0],
  foam: [1, 0], solder: [0.28, 0.6], nylon: [0.68, 0], led: [0.3, 0]
});
export const FINISH_NAMES = Object.freeze(Object.keys(FINISHES));
export const FINISH_COUNT = FINISH_NAMES.length;
/** uv1 of a finish: the centre of its texel in the 16 x 1 finish texture. */
export function finishUV(name) {
  const i = Math.max(0, FINISH_NAMES.indexOf(name));
  return [(i + 0.5) / FINISH_COUNT, 0.5];
}

const _c = new THREE.Color();
/** Linear-space [r, g, b] of a '#RRGGBB' colour (design.json colours are sRGB hex). */
export function rgb(colour, fallback = '#9AA0A6') {
  const ok = typeof colour === 'string' && /^#[0-9a-fA-F]{6}$/.test(colour);
  _c.set(ok ? colour : fallback);
  return [_c.r, _c.g, _c.b];
}
/** Mix two hex colours (t = 0 -> a, 1 -> b); returns hex. */
export function mixHex(a, b, t) {
  const ca = new THREE.Color(a), cb = new THREE.Color(b);
  return '#' + ca.lerp(cb, t).getHexString();
}
/** Lighten (t > 0, towards white) or darken (t < 0, towards black) a hex colour. */
export function shade(hex, t) { return t >= 0 ? mixHex(hex, '#FFFFFF', t) : mixHex(hex, '#000000', -t); }

// ---------------------------------------------------------------- transforms
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
/** Matrix for position (mm), rotation (deg, Euler XYZ) and scale. */
export function trs(at = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1]) {
  _e.set((rot[0] || 0) * D2R, (rot[1] || 0) * D2R, (rot[2] || 0) * D2R, 'XYZ');
  _q.setFromEuler(_e);
  _p.set(at[0] || 0, at[1] || 0, at[2] || 0);
  _s.set(...(Array.isArray(scale) ? scale : [scale, scale, scale]));
  return new THREE.Matrix4().compose(_p, _q, _s);
}

// ---------------------------------------------------------------- primitives (BufferGeometry, centred, mm)
const AXIS_ROT = { x: [0, 0, -90], y: [0, 0, 0], z: [90, 0, 0] };
function toAxis(g, axis) {
  if (axis && axis !== 'y') g.applyMatrix4(trs([0, 0, 0], AXIS_ROT[axis]));
  return g;
}
const pos0 = (v) => Math.max(0.05, v);

export const prim = {
  box: (sx, sy, sz) => new THREE.BoxGeometry(pos0(sx), pos0(sy), pos0(sz)),
  /** Rounded box; the radius is clamped to fit. */
  rbox(sx, sy, sz, r = 1, seg = 2) {
    const rr = Math.max(0.01, Math.min(r, Math.min(sx, sy, sz) / 2 - 0.01));
    return new RoundedBoxGeometry(pos0(sx), pos0(sy), pos0(sz), seg, rr);
  },
  /** Cylinder along `axis` ('x' | 'y' | 'z'), centred; rTop applies to the +axis end. */
  cyl(r, h, axis = 'y', seg = 20, { rTop = r, open = false, thetaStart = 0, thetaLength = Math.PI * 2 } = {}) {
    return toAxis(new THREE.CylinderGeometry(pos0(rTop), pos0(r), pos0(h), seg, 1, open, thetaStart, thetaLength), axis);
  },
  /** Hexagon prism (nut, standoff): `af` across flats; `flatsAlong` = the axis that measures af ('x' or 'z' for axis y). */
  hex(af, h, axis = 'y', flatsAlong = 'x') {
    const g = new THREE.CylinderGeometry(af / Math.sqrt(3), af / Math.sqrt(3), pos0(h), 6, 1, false, flatsAlong === 'x' ? 0 : Math.PI / 6);
    return toAxis(g, axis);
  },
  sphere: (r, ws = 16, hs = 12) => new THREE.SphereGeometry(pos0(r), ws, hs),
  /** Half sphere (dome) on the +Y side. */
  dome: (r, ws = 16, hs = 8) => new THREE.SphereGeometry(pos0(r), ws, hs, 0, Math.PI * 2, 0, Math.PI / 2),
  /** Torus around `axis`. */
  torus(R, r, axis = 'z', radialSeg = 8, tubularSeg = 24, arc = Math.PI * 2) {
    const g = new THREE.TorusGeometry(R, pos0(r), radialSeg, tubularSeg, arc);
    if (axis === 'x') g.applyMatrix4(trs([0, 0, 0], [0, 90, 0]));
    if (axis === 'y') g.applyMatrix4(trs([0, 0, 0], [90, 0, 0]));
    return g;
  },
  /** Surface of revolution of [[radius, height], ...] around `axis`. */
  lathe(profile, axis = 'y', seg = 24) {
    const pts = profile.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
    return toAxis(new THREE.LatheGeometry(pts, seg), axis);
  },
  /** Hollow cylinder (heat-shrink, spacer) built from flat-shaded pieces. */
  ring(rOut, rIn, h, axis = 'y', seg = 20) {
    const parts = [
      new THREE.CylinderGeometry(rOut, rOut, h, seg, 1, true),
      flipWinding(new THREE.CylinderGeometry(rIn, rIn, h, seg, 1, true), true),
      new THREE.RingGeometry(rIn, rOut, seg).applyMatrix4(trs([0, h / 2, 0], [-90, 0, 0])),
      new THREE.RingGeometry(rIn, rOut, seg).applyMatrix4(trs([0, -h / 2, 0], [90, 0, 0]))
    ];
    return toAxis(mergeRaw(parts), axis);
  },
  /** Flat quad in the XY plane facing +Z (w along x, h along y). */
  quad: (w, h) => new THREE.PlaneGeometry(pos0(w), pos0(h)),
  /** Thin round wire through points (mm), corners rounded. */
  wire(points, r = 0.3, radialSeg = 6, cornerMm = 1.2) {
    const path = filletPath(points.map((p) => new THREE.Vector3(...p)), cornerMm);
    const len = path.getLength();
    return new THREE.TubeGeometry(path, Math.max(4, Math.min(64, Math.round(len / 1.2))), r, radialSeg, false);
  }
};

/** Flip the triangle winding of an indexed (or non-indexed) geometry; optionally negate its normals. */
export function flipWinding(g, negateNormals = false) {
  if (g.index) {
    const a = g.index.array;
    for (let i = 0; i < a.length; i += 3) { const t = a[i + 1]; a[i + 1] = a[i + 2]; a[i + 2] = t; }
    g.index.needsUpdate = true;
  } else {
    for (const name of Object.keys(g.attributes)) {
      const at = g.attributes[name], n = at.itemSize, arr = at.array;
      for (let i = 0; i < at.count; i += 3) for (let k = 0; k < n; k++) { const t = arr[(i + 1) * n + k]; arr[(i + 1) * n + k] = arr[(i + 2) * n + k]; arr[(i + 2) * n + k] = t; }
    }
  }
  if (negateNormals && g.attributes.normal) { const nn = g.attributes.normal.array; for (let i = 0; i < nn.length; i++) nn[i] = -nn[i]; }
  return g;
}

// ---------------------------------------------------------------- paths
/** CurvePath through points with each inner corner rounded by a quadratic Bezier (cut <= cornerMm, <= 45 % of a leg). */
export function filletPath(points, cornerMm = 3, cornerFor = null) {
  const pts = [];
  for (const p of points) if (!pts.length || p.distanceTo(pts[pts.length - 1]) > 1e-3) pts.push(p.clone());
  const path = new THREE.CurvePath();
  if (pts.length < 2) { path.add(new THREE.LineCurve3(pts[0] || new THREE.Vector3(), (pts[0] || new THREE.Vector3()).clone().add(new THREE.Vector3(0, 0.01, 0)))); return path; }
  let from = pts[0].clone();
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const la = a.distanceTo(b), lc = b.distanceTo(c);
    const want = cornerFor ? cornerFor(i) : cornerMm;
    const d = Math.min(want, la * 0.45, lc * 0.45);
    const p0 = b.clone().add(a.clone().sub(b).setLength(d));
    const p1 = b.clone().add(c.clone().sub(b).setLength(d));
    if (from.distanceTo(p0) > 1e-3) path.add(new THREE.LineCurve3(from, p0));
    path.add(new THREE.QuadraticBezierCurve3(p0, b.clone(), p1));
    from = p1;
  }
  const last = pts[pts.length - 1];
  if (from.distanceTo(last) > 1e-3) path.add(new THREE.LineCurve3(from, last.clone()));
  return path;
}

// ---------------------------------------------------------------- polygon prism (plates, PCBs with holes)
/** Signed area of a 2D ring ([[u, v], ...]); > 0 = counter-clockwise. */
export function ringArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) { const p = ring[i], q = ring[(i + 1) % ring.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
/** Circle as a ring of n points. */
export function circleRing(cx, cy, r, n = 20) {
  const out = [];
  for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  return out;
}
/** Axis-aligned rectangle ring (counter-clockwise). */
export function rectRing(cx, cy, w, h) {
  return [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];
}
/** Rounded rectangle ring (counter-clockwise), corner radius r, `n` points per corner. */
export function roundRectRing(cx, cy, w, h, r, n = 4) {
  const rr = Math.max(0, Math.min(r, w / 2 - 0.01, h / 2 - 0.01));
  if (rr <= 0.01) return rectRing(cx, cy, w, h);
  const out = [];
  const corners = [[cx + w / 2 - rr, cy - h / 2 + rr, -90], [cx + w / 2 - rr, cy + h / 2 - rr, 0], [cx - w / 2 + rr, cy + h / 2 - rr, 90], [cx - w / 2 + rr, cy - h / 2 + rr, 180]];
  for (const [x, y, a0] of corners) for (let i = 0; i <= n; i++) { const t = (a0 + (90 * i) / n) * D2R; out.push([x + rr * Math.cos(t), y + rr * Math.sin(t)]); }
  return out;
}

/**
 * Remove an axis-aligned rectangle that crosses the outline's edge (a notch) from a counter-clockwise ring.
 * Handles one entry and one exit (the usual edge notch). Returns the new ring, or null if it cannot.
 */
export function notchRing(ring, rect) {
  // grow the rectangle a hair so a side that lies exactly on the outline's edge crosses it cleanly
  const g = 0.01;
  const [x0, x1, y0, y1] = [rect.cx - rect.w / 2 - g, rect.cx + rect.w / 2 + g, rect.cy - rect.h / 2 - g, rect.cy + rect.h / 2 + g];
  const inside = (p) => p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1;
  const n = ring.length;
  const hits = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    const local = [];
    const tryT = (t) => {
      if (!(t > 1e-9 && t < 1 - 1e-9)) return;
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (p[0] >= x0 - 1e-9 && p[0] <= x1 + 1e-9 && p[1] >= y0 - 1e-9 && p[1] <= y1 + 1e-9) local.push({ i, t, p });
    };
    if (b[0] !== a[0]) { tryT((x0 - a[0]) / (b[0] - a[0])); tryT((x1 - a[0]) / (b[0] - a[0])); }
    if (b[1] !== a[1]) { tryT((y0 - a[1]) / (b[1] - a[1])); tryT((y1 - a[1]) / (b[1] - a[1])); }
    local.sort((p, q) => p.t - q.t);
    hits.push(...local);
  }
  if (hits.length !== 2) return null;
  const [h0, h1] = hits;
  // is the stretch of outline from h0 forward to h1 inside the rectangle (the part to remove)?
  const firstAfter = h0.i === h1.i ? [(h0.p[0] + h1.p[0]) / 2, (h0.p[1] + h1.p[1]) / 2] : ring[(h0.i + 1) % n];
  const fwdInside = inside(firstAfter);
  const entry = fwdInside ? h0 : h1, exit = fwdInside ? h1 : h0;
  const out = [exit.p];
  for (let c = 0; c < n; c++) {
    const k = (exit.i + 1 + c) % n;
    out.push(ring[k]);
    if (k === entry.i) break;
  }
  out.push(entry.p);
  // walk round the rectangle from the entry to the exit point, through the corners that lie inside the outline
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const L = 2 * ((x1 - x0) + (y1 - y0));
  const perim = (p) => {
    if (Math.abs(p[1] - y0) < 1e-6) return p[0] - x0;
    if (Math.abs(p[0] - x1) < 1e-6) return (x1 - x0) + (p[1] - y0);
    if (Math.abs(p[1] - y1) < 1e-6) return (x1 - x0) + (y1 - y0) + (x1 - p[0]);
    return 2 * (x1 - x0) + (y1 - y0) + (y1 - p[1]);
  };
  const cornerPos = [0, x1 - x0, (x1 - x0) + (y1 - y0), 2 * (x1 - x0) + (y1 - y0)];
  const walk = (from, to, dir) => {
    const span = dir > 0 ? (to - from + L) % L : (from - to + L) % L;
    return cornerPos.map((c, k) => ({ k, d: dir > 0 ? (c - from + L) % L : (from - c + L) % L }))
      .filter((c) => c.d > 1e-9 && c.d < span - 1e-9).sort((a, b) => a.d - b.d).map((c) => corners[c.k]);
  };
  const pin = perim(entry.p), pout = perim(exit.p);
  const options = [walk(pin, pout, 1), walk(pin, pout, -1)];
  const via = options.find((cs) => cs.length && cs.every((pt) => pointInRing(pt, ring))) || options[0];
  out.push(...via);
  return ringArea(out) > 0 ? out : out.reverse();
}
/** Even-odd point in polygon test. */
export function pointInRing(p, ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1] + 1e-12) + a[0]) ins = !ins;
  }
  return ins;
}

/**
 * Prism of a 2D ring with holes, `depth` along w. Returns a geometry in (u, v, w) coordinates: x = u, y = v, z = w in
 * [0, depth]. Cap and side UVs come from callbacks: capUV(u, v, top) and sideUV(along, w, ringIndex) -> [u, v].
 */
export function prismGeometry(outer, holes, depth, { capUV = null, sideUV = null } = {}) {
  const O = ringArea(outer) > 0 ? outer : [...outer].reverse();
  const H = holes.map((h) => (ringArea(h) < 0 ? h : [...h].reverse()));
  const pos = [], nor = [], uv = [], idx = [];
  const contour = O.map(([x, y]) => new THREE.Vector2(x, y));
  const holeV = H.map((h) => h.map(([x, y]) => new THREE.Vector2(x, y)));
  const tris = THREE.ShapeUtils.triangulateShape(contour, holeV);
  const flat = [...O, ...H.flat()];
  for (const top of [true, false]) {
    const base = pos.length / 3, w = top ? depth : 0;
    for (const [x, y] of flat) {
      pos.push(x, y, w); nor.push(0, 0, top ? 1 : -1);
      uv.push(...(capUV ? capUV(x, y, top) : [0, 0]));
    }
    for (const t of tris) {
      // triangulateShape gives counter-clockwise triangles (seen from +w) for a counter-clockwise contour
      const a = flat[t[0]], b = flat[t[1]], c = flat[t[2]];
      const ccw = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
      const [i0, i1, i2] = ccw === top ? [t[0], t[1], t[2]] : [t[0], t[2], t[1]];
      idx.push(base + i0, base + i1, base + i2);
    }
  }
  const rings = [O, ...H];
  rings.forEach((ring, ri) => {
    let along = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      // outer ring CCW, holes CW: the outward normal (away from the material) is (dy, -dx) for both
      const nx = dy / len, ny = -dx / len;
      const base = pos.length / 3;
      pos.push(a[0], a[1], 0, b[0], b[1], 0, b[0], b[1], depth, a[0], a[1], depth);
      for (let k = 0; k < 4; k++) nor.push(nx, ny, 0);
      const s = sideUV || (() => [0, 0]);
      uv.push(...s(along, 0, ri), ...s(along + len, 0, ri), ...s(along + len, depth, ri), ...s(along, depth, ri));
      // face normal of (a0, b0, b1): (b-a) x (up) -> must point along (nx, ny)
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      along += len;
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  fixWindingToNormals(g);
  return g;
}

/** Make every triangle's winding agree with its stored vertex normals (robust for hand-built geometry). */
export function fixWindingToNormals(g) {
  const p = g.attributes.position.array, n = g.attributes.normal.array, ix = g.index.array;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], c = ix[i + 2];
    const e1 = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]];
    const e2 = [p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]];
    const fx = e1[1] * e2[2] - e1[2] * e2[1], fy = e1[2] * e2[0] - e1[0] * e2[2], fz = e1[0] * e2[1] - e1[1] * e2[0];
    const nx = n[a * 3] + n[b * 3] + n[c * 3], ny = n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1], nz = n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2];
    if (fx * nx + fy * ny + fz * nz < 0) { ix[i + 1] = c; ix[i + 2] = b; }
  }
  return g;
}

/** Matrix taking prism coordinates (u, v, w) to a frame with origin `o` and unit axes U, V, N (arrays). */
export function basisMatrix(o, U, V, N) {
  return new THREE.Matrix4().set(U[0], V[0], N[0], o[0], U[1], V[1], N[1], o[1], U[2], V[2], N[2], o[2], 0, 0, 0, 1);
}

// ---------------------------------------------------------------- merge
/** Make a geometry indexed and give it position, normal, uv attributes only (uv zero if missing). */
export function normalise(g) {
  if (!g.attributes.normal) g.computeVertexNormals();
  const n = g.attributes.position.count;
  if (!g.index) { const a = n > 65535 ? new Uint32Array(n) : new Uint16Array(n); for (let i = 0; i < n; i++) a[i] = i; g.setIndex(new THREE.BufferAttribute(a, 1)); }
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'uv1', 'color'].includes(k)) g.deleteAttribute(k);
  g.clearGroups();
  return g;
}

/** Concatenate geometries that share attributes (position, normal, uv [, uv1, color]). Disposes the inputs. */
export function mergeRaw(list) {
  const geos = list.map(normalise);
  const names = ['position', 'normal', 'uv', 'uv1', 'color'].filter((k) => geos.every((g) => g.attributes[k]));
  let nv = 0, ni = 0;
  for (const g of geos) { nv += g.attributes.position.count; ni += g.index.count; }
  const out = new THREE.BufferGeometry();
  const arrays = {};
  for (const k of names) arrays[k] = new Float32Array(nv * geos[0].attributes[k].itemSize);
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let vo = 0, io = 0;
  for (const g of geos) {
    const count = g.attributes.position.count;
    for (const k of names) {
      const at = g.attributes[k], sz = at.itemSize;
      const src = at.array;
      if (at.isInterleavedBufferAttribute || src.length !== count * sz) { for (let i = 0; i < count; i++) for (let c = 0; c < sz; c++) arrays[k][(vo + i) * sz + c] = at.getComponent(i, c); }
      else arrays[k].set(src, vo * sz);
    }
    const ia = g.index.array;
    for (let i = 0; i < ia.length; i++) idx[io++] = ia[i] + vo;
    vo += count;
    g.dispose();
  }
  for (const k of names) out.setAttribute(k, new THREE.BufferAttribute(arrays[k], k === 'uv' || k === 'uv1' ? 2 : 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}
