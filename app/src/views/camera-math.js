// Pure camera maths for the orbit view (no three.js, no DOM) so node tests can check it.
// Tuned for a ~150 mm object (Pip) rather than a room:
// orbit distance 150-1500 mm, "same view" tolerance 0.05 mm, zoom towards a point in 3D (parts sit up to ~110 mm high).
// Angles follow three.js Spherical: polar (phi) from +Y down, azimuth (theta) about +Y from +Z towards +X.
// offset = (r sin(phi) sin(theta), r cos(phi), r sin(phi) cos(theta)). Millimetres throughout.
// World frame (docs/CONTRACTS-DATA.md 0.2): origin on the desk midway between the wheel contact points,
// +X = rover right, +Y = up, +Z = forward. So azimuth 0 looks at Pip's face from the front.

export const D2R = Math.PI / 180;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * Orbit limits. Polar 5-175 degrees: Pip can be seen from underneath (the desk is drawn one-sided, so it hides
 * nothing from below; the cliff sensors live there). Radius 150-1500 mm.
 */
export const ORBIT_LIMITS = Object.freeze({ polarMin: 5 * D2R, polarMax: 175 * D2R, radiusMin: 150, radiusMax: 1500 });

/** Two camera states closer than this (mm, and degrees for angles) are "the same view". */
export const CLOSE_MM = 0.05;
export const CLOSE_DEG = 0.01;

/** Spherical state of a camera at `pos` looking at `look`. @returns {{radius:number, polar:number, azimuth:number}} */
export function sphericalFromLook(pos, look) {
  const dx = pos.x - look.x, dy = pos.y - look.y, dz = pos.z - look.z;
  const radius = Math.hypot(dx, dy, dz);
  if (radius === 0) return { radius: 0, polar: 0, azimuth: 0 };
  return { radius, polar: Math.acos(clamp(dy / radius, -1, 1)), azimuth: Math.atan2(dx, dz) };
}

/** Camera position for an orbit state. */
export function positionFromSpherical(target, radius, polar, azimuth) {
  const s = Math.sin(polar);
  return { x: target.x + radius * s * Math.sin(azimuth), y: target.y + radius * Math.cos(polar), z: target.z + radius * s * Math.cos(azimuth) };
}

/** Shortest signed difference b - a between two angles in radians, in (-PI, PI]. */
export function angleDelta(a, b) {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Smooth step 0..1 (ease in and out). */
export function ease(t) { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u); }

/** Fraction to move towards a goal this frame for exponential damping (frame-rate independent). */
export function dampFactor(dt, rate = 12) { return 1 - Math.exp(-rate * Math.max(0, dt)); }

/**
 * Blend two orbit states (azimuth takes the short way round). t in 0..1.
 * @param {{target:{x:number,y:number,z:number}, radius:number, polar:number, azimuth:number, fov:number}} a
 */
export function blendOrbit(a, b, t) {
  const k = clamp(t, 0, 1);
  const lerp = (x, y) => x + (y - x) * k;
  return {
    target: { x: lerp(a.target.x, b.target.x), y: lerp(a.target.y, b.target.y), z: lerp(a.target.z, b.target.z) },
    radius: lerp(a.radius, b.radius), polar: lerp(a.polar, b.polar), azimuth: a.azimuth + angleDelta(a.azimuth, b.azimuth) * k,
    fov: lerp(a.fov, b.fov)
  };
}

/** True when two orbit states are visually the same (within CLOSE_MM and CLOSE_DEG). */
export function orbitClose(a, b) {
  const e = CLOSE_DEG * D2R;
  return Math.abs(a.target.x - b.target.x) < CLOSE_MM && Math.abs(a.target.y - b.target.y) < CLOSE_MM && Math.abs(a.target.z - b.target.z) < CLOSE_MM &&
    Math.abs(a.radius - b.radius) < CLOSE_MM && Math.abs(a.polar - b.polar) < e && Math.abs(angleDelta(a.azimuth, b.azimuth)) < e && Math.abs(a.fov - b.fov) < 0.01;
}

/**
 * Distance from the target that fits a box in a perspective view (bounding sphere, with a margin).
 * @param {{x0:number,x1:number,y0:number,y1:number,z0:number,z1:number}} box  mm
 * @param {number} fovDeg vertical field of view @param {number} aspect width / height
 */
export function fitDistance(box, fovDeg, aspect = 1, margin = 1.25) {
  const r = Math.hypot(box.x1 - box.x0, box.y1 - box.y0, box.z1 - box.z0) / 2;
  const vHalf = (fovDeg * D2R) / 2;
  const hHalf = Math.atan(Math.tan(vHalf) * Math.max(0.1, aspect));
  const half = Math.min(vHalf, hHalf);
  return (r * margin) / Math.sin(half);
}

/** fitDistance kept inside the orbit radius limits. */
export function fitRadius(box, fovDeg, aspect = 1, margin = 1.25) {
  return clamp(fitDistance(box, fovDeg, aspect, margin), ORBIT_LIMITS.radiusMin, ORBIT_LIMITS.radiusMax);
}

/** Centre of a box. */
export function boxCentre(b) { return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, z: (b.z0 + b.z1) / 2 }; }

/** Box {x0..z1} from a centre [x, y, z] and a size [x, y, z] (mm). */
export function boxFromCentreSize(c, s) {
  return { x0: c[0] - s[0] / 2, x1: c[0] + s[0] / 2, y0: c[1] - s[1] / 2, y1: c[1] + s[1] / 2, z0: c[2] - s[2] / 2, z1: c[2] + s[2] / 2 };
}

/**
 * Orthographic half-extents that show `span` mm across the shorter side of the viewport.
 * @returns {{halfW:number, halfH:number}}
 */
export function orthoExtents(span, width, height) {
  const aspect = Math.max(1, width) / Math.max(1, height);
  const halfH = aspect >= 1 ? span / 2 : span / 2 / aspect;
  return { halfW: halfH * aspect, halfH };
}

/**
 * Zoom an orbit about a point under the pointer: the target moves towards `p` by the same fraction the radius
 * shrinks, so the point under the pointer stays (roughly) put. 3D: Pip's parts sit at many heights.
 */
export function zoomTowards(target, p, oldRadius, newRadius) {
  if (!p || !(oldRadius > 0)) return { ...target };
  const k = 1 - newRadius / oldRadius;
  return { x: target.x + (p.x - target.x) * k, y: target.y + (p.y - target.y) * k, z: target.z + (p.z - target.z) * k };
}

/** Clamp an orbit target into a box grown by `pad` mm on every side (keeps Pip from being panned off screen). */
export function clampTarget(t, box, pad = 0) {
  return {
    x: clamp(t.x, box.x0 - pad, box.x1 + pad),
    y: clamp(t.y, Math.max(-pad, box.y0 - pad), box.y1 + pad),
    z: clamp(t.z, box.z0 - pad, box.z1 + pad)
  };
}

// ---- Handedness --------------------------------------------------------------------------------------------
// The data frame (+X = rover right, +Y = up, +Z = forward) is LEFT-handed; three.js is right-handed. Drawn as-is,
// Pip would be a mirror image (its right side would show on your left when you stand behind it). So core draws
// all data under one root mirrored in X (renderer.js `world`, scale.x = -1): a data point (x, y, z) shows at
// three.js world (-x, y, z). The orbit camera works in three.js (display) space; these convert at the boundary.
// Everything the test API reports is in DATA coordinates again.

/** Data point -> three.js world point (and back: the mirror is its own inverse). */
export const toDisplay = (p) => ({ x: -p.x, y: p.y, z: p.z });
export const toData = toDisplay;
/** Data box -> display box. */
export function boxToDisplay(b) { return { x0: -b.x1, x1: -b.x0, y0: b.y0, y1: b.y1, z0: b.z0, z1: b.z1 }; }

/**
 * Preset camera directions in DATA terms (azimuth 0 = in front of Pip, +90 = on Pip's right side).
 * 'top' and 'under' sit slightly behind so Pip's front points up the screen.
 */
export const PRESETS = Object.freeze({
  home: Object.freeze({ polarDeg: 58, azimuthDeg: 38 }),
  front: Object.freeze({ polarDeg: 80, azimuthDeg: 0 }),
  rear: Object.freeze({ polarDeg: 80, azimuthDeg: 180 }),
  left: Object.freeze({ polarDeg: 80, azimuthDeg: -90 }),
  right: Object.freeze({ polarDeg: 80, azimuthDeg: 90 }),
  top: Object.freeze({ polarDeg: ORBIT_LIMITS.polarMin / D2R, azimuthDeg: 180 }),
  under: Object.freeze({ polarDeg: ORBIT_LIMITS.polarMax / D2R, azimuthDeg: 180 })
});

/**
 * How much of the 3D view a preset gives Pip: the content box, as seen from the preset's side, spans this fraction
 * of the view in its tighter direction (width or height), so Pip fills about two thirds of the shorter side.
 */
export const PRESET_FILL = 0.74;

/** Camera 'up' the orbit view uses (orbit.js applyCamera): +Y, except within 2 degrees of straight down or up. */
export function cameraUpFor(polar) {
  return polar < 2 * D2R || polar > 178 * D2R ? { x: 0, y: 0, z: -1 } : { x: 0, y: 1, z: 0 };
}

/**
 * Orthonormal camera basis (display space) for an orbit direction, as three.js lookAt builds it:
 * `back` points from the target to the camera, `right` and `up` span the screen.
 */
export function cameraBasis(polar, azimuth) {
  const back = { x: Math.sin(polar) * Math.sin(azimuth), y: Math.cos(polar), z: Math.sin(polar) * Math.cos(azimuth) };
  const u = cameraUpFor(polar);
  let right = { x: u.y * back.z - u.z * back.y, y: u.z * back.x - u.x * back.z, z: u.x * back.y - u.y * back.x };
  const l = Math.hypot(right.x, right.y, right.z) || 1;
  right = { x: right.x / l, y: right.y / l, z: right.z / l };
  const up = { x: back.y * right.z - back.z * right.y, y: back.z * right.x - back.x * right.z, z: back.x * right.y - back.y * right.x };
  return { back, right, up };
}

/** The 8 corners of a box {x0..z1}. */
export function boxCorners(b) {
  const out = [];
  for (const x of [b.x0, b.x1]) for (const y of [b.y0, b.y1]) for (const z of [b.z0, b.z1]) out.push({ x, y, z });
  return out;
}

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * Perspective fit for one viewing direction (display space): the distance from `target` at which every point lies
 * within `fill` of the view's half-width and half-height. Exact for the points given (Pip: the corners of every
 * part's box), so a long, flat or tall rover is framed by what the camera really sees from that side.
 */
export function fitDistanceToPoints(points, target, polar, azimuth, fovDeg, aspect = 1, fill = PRESET_FILL) {
  const { back, right, up } = cameraBasis(polar, azimuth);
  const tanV = Math.tan((fovDeg * D2R) / 2), tanH = tanV * Math.max(0.1, aspect);
  const f = clamp(fill, 0.05, 1);
  let d = 0;
  for (const p of points) {
    const v = { x: p.x - target.x, y: p.y - target.y, z: p.z - target.z };
    const toward = dot(v, back); // how much nearer the camera than the target
    d = Math.max(d, toward + Math.abs(dot(v, right)) / (f * tanH), toward + Math.abs(dot(v, up)) / (f * tanV));
  }
  return d;
}

/** Where the points land in normalised device coordinates (-1..1) for a camera at target + d * back. */
export function ndcExtent(points, target, d, polar, azimuth, fovDeg, aspect = 1) {
  const { back, right, up } = cameraBasis(polar, azimuth);
  const tanV = Math.tan((fovDeg * D2R) / 2), tanH = tanV * Math.max(0.1, aspect);
  const r = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const p of points) {
    const v = { x: p.x - target.x, y: p.y - target.y, z: p.z - target.z };
    const depth = Math.max(1e-6, d - dot(v, back));
    const x = dot(v, right) / (depth * tanH), y = dot(v, up) / (depth * tanV);
    if (x < r.x0) r.x0 = x; if (x > r.x1) r.x1 = x;
    if (y < r.y0) r.y0 = y; if (y > r.y1) r.y1 = y;
  }
  return r;
}

/**
 * Frame display-space points from one direction: fit the distance, then slide the target in the screen plane so
 * the points sit in the middle of the view (a perspective view of a box is lopsided), and fit again.
 * @returns {{ target: {x,y,z}, distance: number }}
 */
export function framePoints(points, polar, azimuth, fovDeg, aspect = 1, fill = PRESET_FILL, start = null) {
  if (!points.length) return null;
  let target = start || boxCentre(points.reduce((b, p) => ({
    x0: Math.min(b.x0, p.x), x1: Math.max(b.x1, p.x), y0: Math.min(b.y0, p.y), y1: Math.max(b.y1, p.y), z0: Math.min(b.z0, p.z), z1: Math.max(b.z1, p.z)
  }), { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity }));
  const { right, up } = cameraBasis(polar, azimuth);
  const tanV = Math.tan((fovDeg * D2R) / 2), tanH = tanV * Math.max(0.1, aspect);
  let d = fitDistanceToPoints(points, target, polar, azimuth, fovDeg, aspect, fill);
  for (let i = 0; i < 4; i++) {
    const r = ndcExtent(points, target, d, polar, azimuth, fovDeg, aspect);
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    if (Math.abs(cx) < 0.002 && Math.abs(cy) < 0.002) break;
    const kx = cx * d * tanH, ky = cy * d * tanV; // NDC offset -> mm in the screen plane at the target
    target = { x: target.x + right.x * kx + up.x * ky, y: target.y + right.y * kx + up.y * ky, z: target.z + right.z * kx + up.z * ky };
    d = fitDistanceToPoints(points, target, polar, azimuth, fovDeg, aspect, fill);
  }
  return { target, distance: d };
}

/**
 * The named camera presets (setView names except 'stage') as DISPLAY-space orbit states framing Pip.
 * `dataBox` is Pip's content box (DATA coordinates); `partBoxes` (optional) the box of every drawn part, so the fit
 * follows Pip's real outline from each side instead of the empty corners of one big box. Pip then fills `fill` of
 * the view in its tighter direction, centred, kept inside the orbit radius limits. polar/azimuth in radians.
 */
export function presetOrbit(name, dataBox, fovDeg, aspect = 1, fill = PRESET_FILL, partBoxes = null) {
  const P = PRESETS[name];
  if (!P || !dataBox) return null;
  const polar = P.polarDeg * D2R, azimuth = -P.azimuthDeg * D2R;
  const boxes = Array.isArray(partBoxes) && partBoxes.some(Boolean) ? partBoxes.filter(Boolean) : [dataBox];
  const points = boxes.flatMap((b) => boxCorners(boxToDisplay(b)));
  const fit = framePoints(points, polar, azimuth, fovDeg, aspect, fill, toDisplay(boxCentre(dataBox)));
  const radius = clamp(fit.distance, ORBIT_LIMITS.radiusMin, ORBIT_LIMITS.radiusMax);
  return { target: fit.target, radius, polar, azimuth, fov: fovDeg };
}

/**
 * DISPLAY-space orbit state from a steps.json stage `view` { position:[x,y,z], target:[x,y,z] } (DATA mm),
 * kept inside the limits.
 */
export function orbitFromStageView(view, fovDeg) {
  if (!view || !Array.isArray(view.position) || !Array.isArray(view.target)) return null;
  const pos = toDisplay({ x: view.position[0], y: view.position[1], z: view.position[2] });
  const target = toDisplay({ x: view.target[0], y: view.target[1], z: view.target[2] });
  const s = sphericalFromLook(pos, target);
  if (!(s.radius > 0)) return null;
  return {
    target, fov: fovDeg,
    radius: clamp(s.radius, ORBIT_LIMITS.radiusMin, ORBIT_LIMITS.radiusMax),
    polar: clamp(s.polar, ORBIT_LIMITS.polarMin, ORBIT_LIMITS.polarMax),
    azimuth: s.azimuth
  };
}
