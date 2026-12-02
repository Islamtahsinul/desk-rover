// GPU resource disposal rules (app/CONTRACTS.md section 7 "Disposal").
// - Whoever creates a geometry, material or texture disposes it, unless it is marked shared.
// - Shared (cached) resources: set resource.userData.shared = true. disposeObject3D skips them; the cache owner
//   disposes them in its own dispose() at app teardown.
// - Core calls disposeObject3D on an item's object whenever it rebuilds or removes it, and on layers at teardown.

const TEXTURE_KEYS = ['map', 'alphaMap', 'aoMap', 'bumpMap', 'displacementMap', 'emissiveMap', 'envMap', 'lightMap', 'metalnessMap', 'normalMap', 'roughnessMap', 'specularMap', 'gradientMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap', 'anisotropyMap'];

const isShared = (r) => !!(r && r.userData && r.userData.shared);

/** Mark a geometry, material or texture as shared (never disposed by disposeObject3D). Returns it. */
export function markShared(resource) {
  resource.userData = resource.userData || {};
  resource.userData.shared = true;
  return resource;
}

function disposeMaterial(m) {
  if (!m || isShared(m)) return;
  for (const k of TEXTURE_KEYS) { const t = m[k]; if (t && t.isTexture && !isShared(t)) t.dispose(); }
  if (m.uniforms) for (const u of Object.values(m.uniforms)) { const t = u && u.value; if (t && t.isTexture && !isShared(t)) t.dispose(); }
  m.dispose();
}

/** Remove an object from its parent and dispose every non-shared geometry, material and texture under it. */
export function disposeObject3D(obj) {
  if (!obj) return;
  obj.traverse((o) => {
    if (o.geometry && !isShared(o.geometry)) o.geometry.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(disposeMaterial);
    if (o.isCSS2DObject && o.element && o.element.parentNode) o.element.parentNode.removeChild(o.element);
    if (typeof o.userData.dispose === 'function') { try { o.userData.dispose(); } catch (e) { console.error(e); } }
  });
  if (obj.parent) obj.parent.remove(obj);
}
