// The desk Pip stands on (optional provider.buildDesk, app/CONTRACTS.md 2.5). Node-safe.
// A light-wood top (a typical desk is light wood or white) drawn ONE-SIDED (facing up), so the 'under' view sees
// through it to the edge sensors. The atlas 'desk' region (a soft, low-contrast grain) is tiled by mirroring (so it
// is seamless); the vertex colours give the tone and a soft vignette. Never pickable.

import * as THREE from 'three';
import { regionUV } from './kit/atlas.js';
import { finishUV, rgb } from './kit/geo.js';

export const DESK = Object.freeze({ widthMm: 1600, depthMm: 1200, tileMm: 400, colour: '#E7D7B9', centreZ: -30 });

export function buildDesk(palette, opts = {}) {
  const W = opts.widthMm || DESK.widthMm, D = opts.depthMm || DESK.depthMm, T = DESK.tileMm;
  const nx = Math.round(W / T) * 4, nz = Math.round(D / T) * 4;
  const g = new THREE.PlaneGeometry(W, D, nx, nz);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, DESK.centreZ);
  const pos = g.attributes.position, n = pos.count;
  const uv = g.attributes.uv.array;
  const col = new Float32Array(n * 3), uv1 = new Float32Array(n * 2);
  const base = rgb(opts.colour || DESK.colour);
  const f = finishUV('wood');
  const tri = (t) => { const m = ((t % 2) + 2) % 2; return m <= 1 ? m : 2 - m; };
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), z = pos.getZ(i) - DESK.centreZ;
    const w = regionUV('desk', tri((x + W / 2) / T), tri((z + D / 2) / T));
    uv[i * 2] = w[0]; uv[i * 2 + 1] = w[1];
    // vignette: full tone near Pip, a little darker towards the edges of the desk
    const r = Math.min(1, Math.hypot(x / (W / 2), z / (D / 2)));
    const k = 1 - 0.16 * r * r;
    col[i * 3] = base[0] * k; col[i * 3 + 1] = base[1] * k; col[i * 3 + 2] = base[2] * k;
    uv1[i * 2] = f[0]; uv1[i * 2 + 1] = f[1];
  }
  g.attributes.uv.needsUpdate = true;
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  const mesh = new THREE.Mesh(g, palette.uber);
  mesh.name = 'desk';
  mesh.receiveShadow = true;
  mesh.userData.noPick = true;
  return mesh;
}
