// Project data for the app. Pure (no three.js, no DOM): node tests import it directly.
// The JSON files are bundled at BUILD time by core/data-bundle.js (esbuild inlines data/*.json into Rover-3D.html);
// nothing is fetched at run time. Schemas: docs/CONTRACTS-DATA.md. This module only reads them.
// Generate, don't copy: every number the app shows comes from here; never type a price, pin or size into src/.

export const SCHEMAS = Object.freeze({
  design: 'pip-design/1', wiring: 'pip-wiring/1', steps: 'pip-steps/1', bomSpec: 'pip-bomspec/1', parts: 'pip-parts/1', tools: 'pip-tools/1'
});
/** Files the build cannot do without, and files that may not exist yet (scripts/basket.mjs writes them later). */
export const REQUIRED_FILES = Object.freeze(['design', 'wiring', 'steps', 'bomSpec']);
export const OPTIONAL_FILES = Object.freeze(['parts', 'tools']);
/** wiring.connections kinds that are NOT drawn as a tube (a component leg in a hole; documentation only). */
export const NOT_TUBE_KINDS = Object.freeze(['leg', 'trace']);
/** Baskets the gauge can show: the design's cheapest mix, or every line from a UK shop where one exists. */
export const BASKETS = Object.freeze(['cheapest', 'uk']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const round2 = (v) => Math.round(v * 100) / 100;

/** Is an optional file (parts / tools) usable: the right schema and a lines[] array? */
export function optionalUsable(file, key) {
  return isObj(file) && file.schema === SCHEMAS[key] && Array.isArray(file.lines);
}

/** A part the 3D model draws: on the rover, with a position, a size and an explode entry. */
export function isDrawn(part) {
  return !!(part && part.onRover === true && Array.isArray(part.position) && Array.isArray(part.sizeMm) && isObj(part.explode));
}

/** A connection drawn as one tube (every kind except component legs and documentation traces). */
export function isTubeWire(conn) {
  return !!(conn && typeof conn.id === 'string' && !NOT_TUBE_KINDS.includes(conn.kind));
}

/**
 * Check the raw files before use. Problems stop the build/app; warnings are shown in getState().warnings.
 * @param {{design?:any, wiring?:any, steps?:any, bomSpec?:any, parts?:any, tools?:any}} raw
 */
export function checkRaw(raw) {
  const problems = [], warnings = [];
  for (const k of REQUIRED_FILES) {
    const f = raw && raw[k];
    if (!isObj(f)) { problems.push(k + ': missing'); continue; }
    if (f.schema !== SCHEMAS[k]) problems.push(k + ': schema is ' + JSON.stringify(f.schema) + ', expected ' + SCHEMAS[k]);
    if (!isObj(f.meta) || typeof f.meta.rev !== 'string') problems.push(k + ': meta.rev missing');
  }
  if (!problems.length) {
    const revs = REQUIRED_FILES.map((k) => raw[k].meta.rev);
    if (new Set(revs).size !== 1) problems.push('revisions differ: ' + REQUIRED_FILES.map((k, i) => k + ' ' + revs[i]).join(', '));
    if (!Array.isArray(raw.design.parts)) problems.push('design: parts[] missing');
    if (!Array.isArray(raw.wiring.connections)) problems.push('wiring: connections[] missing');
    if (!Array.isArray(raw.steps.stages) || !raw.steps.stages.length) problems.push('steps: stages[] missing');
  }
  for (const k of OPTIONAL_FILES) {
    const f = raw && raw[k];
    if (f == null) { warnings.push(k === 'parts' ? 'parts.json not found yet: the gauge uses the design-time cost model (design.cost)' : k + '.json not found yet'); continue; }
    if (!isObj(f) || f.schema !== SCHEMAS[k]) { warnings.push(k + '.json has schema ' + JSON.stringify(f && f.schema) + ' (expected ' + SCHEMAS[k] + '): ignored'); continue; }
    if (!Array.isArray(f.lines)) { warnings.push(k + '.json has no lines[]: ignored'); continue; }
    const rev = isObj(f.meta) ? f.meta.rev : undefined;
    if (!problems.length && rev !== raw.design.meta.rev) warnings.push(k + '.json is rev ' + JSON.stringify(rev) + ', design is rev ' + raw.design.meta.rev);
  }
  return { problems, warnings };
}

/**
 * Index the raw files once. Throws when a required file is missing or broken (the build checks this too).
 * @returns {Readonly<{design:any, wiring:any, steps:any, bomSpec:any, parts:any|null, tools:any|null, rev:string,
 *   revs:Record<string,string|null>, warnings:string[], partById:Map<string,any>, wireById:Map<string,any>,
 *   drawnParts:any[], tubeWires:any[], stages:any[], stageCount:number, firstStep:number, lastStep:number}>}
 */
export function prepareData(raw) {
  const { problems, warnings } = checkRaw(raw);
  if (problems.length) throw new Error('data/*.json: ' + problems.join('; '));
  const usable = (k) => (optionalUsable(raw[k], k) ? raw[k] : null);
  const { design, wiring, steps, bomSpec } = raw;
  const parts = usable('parts'), tools = usable('tools');
  const partById = new Map(design.parts.map((p) => [p.partId, p]));
  const wireById = new Map(wiring.connections.map((c) => [c.id, c]));
  const stages = [...steps.stages].sort((a, b) => a.n - b.n);
  const revs = {};
  for (const k of [...REQUIRED_FILES, ...OPTIONAL_FILES]) revs[k] = isObj(raw[k]) && isObj(raw[k].meta) ? raw[k].meta.rev ?? null : null;
  return Object.freeze({
    design, wiring, steps, bomSpec, parts, tools,
    rev: design.meta.rev, revs, warnings,
    partById, wireById,
    drawnParts: design.parts.filter(isDrawn),
    tubeWires: wiring.connections.filter(isTubeWire),
    stages, stageCount: stages.length, firstStep: stages[0].n, lastStep: stages[stages.length - 1].n
  });
}

/** The stage object for step n (steps.json stage with that `n`), or null. */
export function stageAt(data, n) { return data.stages.find((s) => s.n === n) || null; }

/** Kind of an id: 'part' (design.parts), 'wire' (wiring.connections) or null. Part ids win. */
export function idKind(data, id) {
  if (typeof id !== 'string') return null;
  if (data.partById.has(id)) return 'part';
  if (data.wireById.has(id)) return 'wire';
  return null;
}

/**
 * Add up a basket. entries: [{ lineId, shop, priceGBP, deliveryGBP (null = unknown), cameraAddOn }].
 * Delivery counts once per shop (the highest delivery quoted for that shop); it goes to the core total unless every
 * line from that shop is a camera add-on line.
 */
export function sumBasket(entries) {
  const byShop = new Map();
  let coreGBP = 0, cameraAddOnGBP = 0;
  for (const e of entries) {
    const price = Number(e.priceGBP) || 0;
    if (e.cameraAddOn) cameraAddOnGBP += price; else coreGBP += price;
    const s = byShop.get(e.shop) || { shop: e.shop, linesGBP: 0, deliveryGBP: null, allAddOn: true, lines: [] };
    s.linesGBP += price;
    s.lines.push(e.lineId);
    if (!e.cameraAddOn) s.allAddOn = false;
    if (typeof e.deliveryGBP === 'number') s.deliveryGBP = Math.max(s.deliveryGBP ?? 0, e.deliveryGBP);
    byShop.set(e.shop, s);
  }
  let deliveryGBP = 0;
  const unknownDelivery = [];
  for (const s of byShop.values()) {
    if (s.deliveryGBP == null) { unknownDelivery.push(s.shop); continue; }
    deliveryGBP += s.deliveryGBP;
    if (s.allAddOn) cameraAddOnGBP += s.deliveryGBP; else coreGBP += s.deliveryGBP;
  }
  return {
    coreGBP: round2(coreGBP), cameraAddOnGBP: round2(cameraAddOnGBP), totalGBP: round2(coreGBP + cameraAddOnGBP), deliveryGBP: round2(deliveryGBP),
    byShop: [...byShop.values()].map((s) => ({ shop: s.shop, linesGBP: round2(s.linesGBP), deliveryGBP: s.deliveryGBP == null ? null : round2(s.deliveryGBP), lines: s.lines })),
    unknownDelivery
  };
}

/**
 * Totals for the gauge. which = 'cheapest' | 'uk'. Returns null for an unknown basket name.
 * - parts.json present: 'cheapest' = parts.totals as scripts/basket.mjs wrote them; 'uk' = its UK-only basket when
 *   parts.json has one (totals.ukOnly or a 'uk-only' scenario; lines with no UK source in "missingLines"), else
 *   each line's ukAlternative where it has one (its price + that shop's delivery once), else the chosen line
 *   ("keptLines").
 * - parts.json not there yet: 'cheapest' = design.cost scenario "as-cited"; 'uk' = the lowest delivered, in-stock
 *   UK option per line from design.cost.ukAlternatives (approximate: delivery as quoted bought alone; Kitronik parts
 *   ride on the tools order, whose delivery is a tools cost outside the cap, bom-spec.rules.deliveryRule).
 * The UI gauge shows it. Change the rules only through app/CONTRACTS.md.
 */
export function basketTotals(data, which = 'cheapest') {
  if (!BASKETS.includes(which)) return null;
  const rules = (data.bomSpec && data.bomSpec.rules) || {};
  const cost = data.design.cost || {};
  const capGBP = rules.capGBP ?? cost.capGBP ?? null, targetGBP = rules.targetGBP ?? cost.targetGBP ?? null;
  const finish = (t, extra) => {
    const out = { basket: which, capGBP, targetGBP, ...t, ...extra };
    out.underCap = capGBP == null ? null : out.totalGBP <= capGBP;
    out.coreUnderCap = capGBP == null ? null : out.coreGBP <= capGBP;
    out.underTarget = targetGBP == null ? null : out.totalGBP <= targetGBP;
    return out;
  };

  if (data.parts) {
    const P = data.parts, T = isObj(P.totals) ? P.totals : {};
    const buyLines = P.lines.filter((l) => l && !l.owned);
    if (which === 'cheapest') {
      const byShop = Array.isArray(T.byShop) ? T.byShop : [];
      return finish({
        coreGBP: T.coreGBP ?? null, cameraAddOnGBP: T.cameraAddOnGBP ?? null, totalGBP: T.totalGBP ?? null,
        deliveryGBP: round2(byShop.reduce((a, s) => a + (Number(s.deliveryGBP) || 0), 0)),
        verifiedGBP: T.verifiedGBP ?? null, unverifiedGBP: T.unverifiedGBP ?? null
      }, { source: 'parts.json', approximate: false, keptLines: [] });
    }
    // The basket script's own UK-only basket wins when parts.json has one (totals.ukOnly, or a 'uk-only' scenario).
    const scenUk = Array.isArray(T.scenarios) ? T.scenarios.find((s) => s && (s.id === 'uk-only' || s.id === 'uk')) : null;
    const given = isObj(T.ukOnly) && typeof T.ukOnly.totalGBP === 'number' ? T.ukOnly : scenUk && typeof scenUk.totalGBP === 'number' ? scenUk : null;
    if (given) {
      return finish({
        coreGBP: given.coreGBP ?? null, cameraAddOnGBP: given.cameraAddOnGBP ?? (scenUk ? scenUk.cameraAddOnGBP ?? 0 : 0), totalGBP: given.totalGBP,
        deliveryGBP: given.deliveryGBP ?? null, byShop: Array.isArray(given.byShop) ? given.byShop : undefined
      }, { source: 'parts.json', approximate: false, keptLines: [], missingLines: Array.isArray(given.missingLines) ? given.missingLines : [], note: typeof given.note === 'string' ? given.note : (scenUk && scenUk.note) || '' });
    }
    const shopDelivery = new Map((Array.isArray(T.byShop) ? T.byShop : []).map((s) => [s.shop, typeof s.deliveryGBP === 'number' ? s.deliveryGBP : null]));
    const kept = [];
    const entries = buyLines.map((l) => {
      const u = l.ukAlternative, c = l.chosen || {};
      if (isObj(u) && typeof u.priceGBP === 'number') return { lineId: l.lineId, shop: u.shop, priceGBP: u.priceGBP, deliveryGBP: typeof u.shippingGBP === 'number' ? u.shippingGBP : null, cameraAddOn: !!l.cameraAddOn };
      kept.push(l.lineId);
      const d = typeof c.shippingGBP === 'number' ? c.shippingGBP : shopDelivery.get(c.shop) ?? null;
      return { lineId: l.lineId, shop: c.shop, priceGBP: c.priceGBP, deliveryGBP: d, cameraAddOn: !!l.cameraAddOn };
    });
    return finish(sumBasket(entries), { source: 'parts.json', approximate: false, keptLines: kept });
  }

  const scen = (cost.scenarios || []).find((s) => s.id === 'as-cited');
  if (which === 'cheapest') {
    if (!scen) return finish({ coreGBP: null, cameraAddOnGBP: null, totalGBP: null, deliveryGBP: null }, { source: 'design.cost', approximate: true, keptLines: [] });
    return finish({ coreGBP: scen.coreGBP, cameraAddOnGBP: scen.cameraAddOnGBP, totalGBP: scen.totalGBP, deliveryGBP: scen.deliveryGBP, verifiedGBP: cost.verifiedGBP ?? null, unverifiedGBP: cost.unverifiedGBP ?? null }, { source: 'design.cost', approximate: false, keptLines: [] });
  }
  const alts = new Map((cost.ukAlternatives || []).map((u) => [u.lineId, u.options || []]));
  const kept = [];
  const entries = (cost.lines || []).map((l) => {
    const opts = (alts.get(l.lineId) || []).filter((o) => typeof o.priceGBP === 'number');
    const inStock = opts.filter((o) => o.inStock !== false);
    const pool = inStock.length ? inStock : [];
    const best = pool.sort((a, b) => (a.deliveredGBP ?? Infinity) - (b.deliveredGBP ?? Infinity))[0];
    const toolsOrder = (shop) => shop === 'Kitronik';
    if (best) return { lineId: l.lineId, shop: best.shop, priceGBP: best.priceGBP, deliveryGBP: toolsOrder(best.shop) ? 0 : best.deliveryGBP ?? null, cameraAddOn: !!l.cameraAddOn };
    kept.push(l.lineId);
    const d = toolsOrder(l.shop) ? 0 : l.shop === 'AliExpress' && scen ? scen.deliveryGBP : null;
    return { lineId: l.lineId, shop: l.shop, priceGBP: l.lineGBP, deliveryGBP: d, cameraAddOn: !!l.cameraAddOn };
  });
  return finish(sumBasket(entries), { source: 'design.cost', approximate: true, keptLines: kept });
}
