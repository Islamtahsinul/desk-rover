// Materials palette (app/CONTRACTS.md section 2.3).
// One shared "uber" MeshStandardMaterial draws every part: vertex colours carry the design.json colours, a 16 x 1
// finish texture (through uv1) carries roughness and metalness per primitive, and one atlas (uv) carries the
// plywood grain, the breadboard top, the OLED face and the labels. So most parts are one draw call.
// Wires use palette.wire(colourName) (one shared material per wiring.json colour); their housings and solder ends
// use the uber material. Every material and texture is cached, marked shared (core/dispose.js markShared) and freed
// by palette.dispose() at teardown. Textures: 3 (atlas 1024 px, emissive 512 px, finish 16 x 1), budget 8.
// Node-safe: DataTextures only, no document or canvas.

import * as THREE from 'three';
import { markShared } from '../core/dispose.js';
import { buildAtlas } from './kit/atlas.js';
import { breadboardLayout } from './builders/breadboard.js';

/** Fallback colour for a part with no `colour` in design.json. */
export const DEFAULT_PART_COLOUR = '#9AA0A6';
/** Fallback for a wire colour name that wiring.colours does not list. */
export const DEFAULT_WIRE_COLOUR = '#B0B0B0';
/** Highlight tints (multiplied into the albedo) for the optional provider.highlight(). */
export const HIGHLIGHT_TINT = Object.freeze({ selected: '#FFC9A6', hover: '#BFD2FF' });

const hexOk = (c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
/** Which palette made a material (highlight() finds the palette from a mesh's material). */
const OWNER = new WeakMap();
export function paletteOf(material) { return (material && OWNER.get(material)) || null; }

/**
 * @param {object|null} [data]  app.data (core/data.js prepareData)
 * @returns palette { data, uber, atlas, forPart(part), wire(colourName), wireColour(name), named(name),
 *   highlighted(material, mode), count(), textures(), dispose() }
 */
export function createMaterials(data = null) {
  const cache = new Map();
  const design = (data && data.design) || null;
  const wiring = (data && data.wiring) || null;
  const wireColours = (wiring && wiring.colours) || {};
  const parts = (design && design.parts) || [];
  const bank = parts.find((p) => p.bomLineId === 'bank') || parts.find((p) => p.partId === 'bank');
  const bb = parts.find((p) => p.key === 'breadboard-400') || parts.find((p) => p.partId === (wiring && wiring.breadboard && wiring.breadboard.partId));
  const atlas = buildAtlas({ bankColour: bank && bank.colour, breadboard: bb ? breadboardLayout(bb, wiring) : null });
  for (const t of Object.values(atlas)) markShared(t);

  let palette = null;
  function get(key, make) {
    let m = cache.get(key);
    if (!m) { m = markShared(make()); m.name = key; cache.set(key, m); OWNER.set(m, palette); }
    return m;
  }

  palette = {};
  const uber = get('uber', () => new THREE.MeshStandardMaterial({
    vertexColors: true, map: atlas.map, emissiveMap: atlas.emissive, emissive: new THREE.Color('#FFFFFF'),
    roughnessMap: atlas.finish, metalnessMap: atlas.finish, roughness: 1, metalness: 1
  }));

  Object.assign(palette, {
    data,
    uber,
    atlas,
    /** Plain material in a part's design.json colour (used by the generic fallback model and swatches). */
    forPart(part) {
      const c = hexOk(part && part.colour) ? part.colour.toUpperCase() : DEFAULT_PART_COLOUR;
      const metal = /metal|steel/i.test((part && part.material) || '');
      return get('part:' + c + (metal ? ':metal' : ''), () => new THREE.MeshStandardMaterial({ color: c, roughness: metal ? 0.4 : 0.65, metalness: metal ? 0.5 : 0 }));
    },
    /** Hex colour of a wiring.json colour name. */
    wireColour(name) { return hexOk(wireColours[name]) ? wireColours[name].toUpperCase() : DEFAULT_WIRE_COLOUR; },
    /** Material for a wire's insulation by wiring colour name ('red', 'black', 'none' ...). */
    wire(colourName) {
      const c = palette.wireColour(colourName);
      return get('wire:' + c, () => new THREE.MeshStandardMaterial({ color: c, roughness: 0.48, metalness: 0 }));
    },
    /** Named extras: 'desk', 'fittings' (= the uber material). */
    named(name) {
      if (name === 'fittings' || name === 'uber') return uber;
      if (name === 'desk') return uber;
      return null;
    },
    /** Highlight copy of a palette material (cached, shared; the original is never changed). */
    highlighted(material, mode) {
      if (!material || !HIGHLIGHT_TINT[mode]) return material;
      return get('hl:' + mode + ':' + material.uuid, () => {
        const m = material.clone();
        m.color.multiply(new THREE.Color(HIGHLIGHT_TINT[mode]));
        m.userData = { highlightOf: material.uuid };
        return m;
      });
    },
    count: () => cache.size,
    textures: () => Object.values(atlas),
    dispose() {
      for (const m of cache.values()) m.dispose();
      cache.clear();
      for (const t of Object.values(atlas)) t.dispose();
    }
  });
  return palette;
}
