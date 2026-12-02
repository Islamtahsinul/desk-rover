// Model: collects the primitives of ONE part and merges them into one mesh (plus one noPick mesh for anything the
// data places outside the part's box). Node-safe.
// Usage (inside a builder):
//   const m = new Model(part, palette);
//   m.add(prim.box(10, 2, 5), { at: [0, 1, 0], colour: '#1F4FA8', finish: 'pcb' });
//   m.add(prim.cyl(1, 4, 'z'), { at, rot, colour, finish: 'metal' });
//   m.add(geo, { colour: '#FFFFFF', finish: 'wood', uv: { region: 'grain', fn: (p) => [u, v] } });  // textured
//   return m.build();          // THREE.Group tagged userData.partId, NOT placed (core places it)

import * as THREE from 'three';
import { normalise, mergeRaw, trs, rgb, finishUV, BOX_TOL_MM, flipWinding } from './geo.js';
import { regionUV, WHITE_UV, GLOW_UV } from './atlas.js';

export class Model {
  /**
   * @param {object} part  design.json part (sizeMm, partId, colour ...)
   * @param {object} palette  createMaterials() palette (uber material, atlas layout)
   */
  constructor(part, palette) {
    this.part = part;
    this.palette = palette;
    this.size = (part.sizeMm || [1, 1, 1]).map(Number);
    this.half = this.size.map((s) => s / 2);
    this.body = [];
    this.extra = [];
    this.stats = { primitives: 0, outside: 0 };
  }

  /**
   * Add a primitive (the geometry is consumed).
   * opts: at [x,y,z], rot [deg x,y,z] (Euler XYZ), scale, matrix (Matrix4, applied after at/rot/scale),
   *       colour '#RRGGBB', finish (geo.js FINISHES), glow ('red'|'green'|'blue'|'white'|'amber'),
   *       uv: { region, fn(p, n) -> [u, v] in 0..1 of the region } | { region, keep: true } (geometry's own uv),
   *       noPick: true to force the noPick mesh.
   */
  add(geometry, opts = {}) {
    const g = normalise(geometry);
    if (opts.at || opts.rot || opts.scale) g.applyMatrix4(trs(opts.at, opts.rot, opts.scale));
    if (opts.matrix) {
      g.applyMatrix4(opts.matrix);
      if (opts.matrix.determinant() < 0) flipWinding(g);
    }
    const n = g.attributes.position.count;
    const [r, gg, b] = rgb(opts.colour || this.part.colour);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const f = finishUV(opts.finish || 'satin');
    const uv1 = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { uv1[i * 2] = f[0]; uv1[i * 2 + 1] = f[1]; }
    g.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    const uv = g.attributes.uv.array;
    if (opts.uv && (opts.uv.region || opts.uv.regionOf)) {
      const P = g.attributes.position.array, N = g.attributes.normal.array;
      const own = opts.uv.keep ? Float32Array.from(uv) : null;
      for (let i = 0; i < n; i++) {
        const local = own ? [own[i * 2], own[i * 2 + 1]] : opts.uv.fn([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]]);
        const w = regionUV(opts.uv.regionOf ? opts.uv.regionOf(i) : opts.uv.region, local[0], local[1]);
        uv[i * 2] = w[0]; uv[i * 2 + 1] = w[1];
      }
    } else {
      const w = opts.glow ? (GLOW_UV[opts.glow] || WHITE_UV) : WHITE_UV;
      for (let i = 0; i < n; i++) { uv[i * 2] = w[0]; uv[i * 2 + 1] = w[1]; }
    }
    g.attributes.uv.needsUpdate = true;
    g.computeBoundingBox();
    const bb = g.boundingBox, h = this.half;
    const out = bb.min.x < -h[0] - BOX_TOL_MM || bb.max.x > h[0] + BOX_TOL_MM || bb.min.y < -h[1] - BOX_TOL_MM || bb.max.y > h[1] + BOX_TOL_MM || bb.min.z < -h[2] - BOX_TOL_MM || bb.max.z > h[2] + BOX_TOL_MM;
    this.stats.primitives++;
    if (opts.noPick || out) { this.extra.push(g); if (out) this.stats.outside++; } else this.body.push(g);
    return this;
  }

  /** Build the part group: one mesh for the body (pickable) and one noPick mesh for anything outside the box. */
  build() {
    const part = this.part;
    const group = new THREE.Group();
    group.name = 'part:' + part.partId;
    group.userData.partId = part.partId;
    const mat = this.palette.uber;
    if (this.body.length) {
      const mesh = new THREE.Mesh(mergeRaw(this.body), mat);
      mesh.name = part.partId + ':body';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    if (this.extra.length) {
      const mesh = new THREE.Mesh(mergeRaw(this.extra), mat);
      mesh.name = part.partId + ':outside-box';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.noPick = true;
      group.add(mesh);
    }
    group.userData.modelStats = { ...this.stats };
    this.body = []; this.extra = [];
    return group;
  }

  /** Everything added so far as ONE merged geometry (no box split); used for wire fittings. Null if empty. */
  mergedGeometry() {
    const all = [...this.body, ...this.extra];
    this.body = []; this.extra = [];
    return all.length ? mergeRaw(all) : null;
  }

  /** Point in this part's local frame from a WORLD (assembled, data frame) point. */
  toLocal(world) {
    const p = this.part;
    const r = p.rotationDeg || [0, 0, 0];
    const m = trs(p.position || [0, 0, 0], r).invert();
    return new THREE.Vector3(...world).applyMatrix4(m).toArray();
  }
}
