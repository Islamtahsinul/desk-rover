// Coordinate helpers for data/*.json (docs/CONTRACTS-DATA.md 0.2). Pure maths: no three.js, no DOM,
// so node tests can check them (test/core/coords.test.js compares them with three.js).
// World frame: mm, origin on the desk midway between the two wheel contact points, +X = rover right, +Y = up,
// +Z = forward. A part's `position` is the world centre of its LOCAL bounding box (`sizeMm`) when assembled.
// `rotationDeg` = [rx, ry, rz], Euler order XYZ (three.js default: matrix = Rx * Ry * Rz) about the box centre.

export const D2R = Math.PI / 180;

/** 3x3 rotation matrix (row-major, 9 numbers) for Euler XYZ angles in degrees. Same numbers as three.js. */
export function rotationXYZ(rotationDeg) {
  const [rx, ry, rz] = (rotationDeg || [0, 0, 0]).map((d) => (Number(d) || 0) * D2R);
  const a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  return [
    c * e, -c * f, d,
    af + be * d, ae - bf * d, -b * c,
    bf - ae * d, be + af * d, a * c
  ];
}

/** m (row-major 3x3) times v [x, y, z]. */
export function rotate(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
  ];
}

/** World point of a part-local point (mm), assembled (no explode). Null for parts that are not drawn. */
export function localToWorld(part, local) {
  if (!part || !Array.isArray(part.position)) return null;
  const r = rotate(rotationXYZ(part.rotationDeg), local || [0, 0, 0]);
  return [r[0] + part.position[0], r[1] + part.position[1], r[2] + part.position[2]];
}

/** Split a pin reference "partId.pin" (exactly one dot). Returns null when it is malformed. */
export function splitRef(ref) {
  if (typeof ref !== 'string') return null;
  const i = ref.indexOf('.');
  if (i <= 0 || i !== ref.lastIndexOf('.') || i === ref.length - 1) return null;
  return { partId: ref.slice(0, i), pin: ref.slice(i + 1) };
}

/**
 * World position of a pin reference such as "brain.GPIO39" or "bb.a1" (assembled), or null if the part or pin is
 * unknown or the part is not drawn. partById: Map partId -> part (core/data.js builds it).
 */
export function pinWorld(partById, ref) {
  const r = splitRef(ref);
  if (!r) return null;
  const part = partById.get(r.partId);
  if (!part || !Array.isArray(part.position)) return null;
  const pin = (part.pins || []).find((p) => p.name === r.pin);
  if (!pin || !Array.isArray(pin.local)) return null;
  return localToWorld(part, pin.local);
}

/** World axis-aligned box {x0,x1,y0,y1,z0,z1} of a part's rotated local box, moved by `offset` [dx,dy,dz]. */
export function partWorldBox(part, offset = [0, 0, 0]) {
  if (!part || !Array.isArray(part.position) || !Array.isArray(part.sizeMm)) return null;
  const m = rotationXYZ(part.rotationDeg);
  const [sx, sy, sz] = part.sizeMm.map((s) => s / 2);
  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const cx of [-sx, sx]) for (const cy of [-sy, sy]) for (const cz of [-sz, sz]) {
    const p = rotate(m, [cx, cy, cz]);
    const x = p[0] + part.position[0] + offset[0], y = p[1] + part.position[1] + offset[1], z = p[2] + part.position[2] + offset[2];
    if (x < box.x0) box.x0 = x; if (x > box.x1) box.x1 = x;
    if (y < box.y0) box.y0 = y; if (y > box.y1) box.y1 = y;
    if (z < box.z0) box.z0 = z; if (z > box.z1) box.z1 = z;
  }
  return box;
}

/** Union of boxes (nulls skipped). Null when there are none. */
export function unionBoxes(boxes) {
  let out = null;
  for (const b of boxes) {
    if (!b) continue;
    if (!out) { out = { ...b }; continue; }
    out.x0 = Math.min(out.x0, b.x0); out.x1 = Math.max(out.x1, b.x1);
    out.y0 = Math.min(out.y0, b.y0); out.y1 = Math.max(out.y1, b.y1);
    out.z0 = Math.min(out.z0, b.z0); out.z1 = Math.max(out.z1, b.z1);
  }
  return out;
}
