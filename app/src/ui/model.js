// View models for the UI panels: plain objects built from app.data (core/data.js prepareData).
// Pure (no DOM, no three.js), so test/ui/*.test.js checks every card against data/*.json in node.
// Generate, don't copy: every price, size, pin and count shown on screen comes through here from the data.

import { basketTotals, isDrawn, isTubeWire, stageAt } from '../core/data.js';
import { splitRef } from '../core/coords.js';
import { money, num, isNum, round2, dateText, datesPhrase, durationText, sizeText, sourceLabel, evidenceLabel, shortName, safeShopUrl, hostOf } from './format.js';

/** Parts-list groups, in this order (docs/CONTRACTS-DATA.md 1.1 subsystems), each with a short plain gloss. */
export const SUBSYSTEMS = Object.freeze([
  { id: 'brain', label: 'Brain', gloss: 'the main boards' },
  { id: 'drive', label: 'Drive', gloss: 'wheels and motors' },
  { id: 'sensing', label: 'Sensing', gloss: 'edge and distance sensors' },
  { id: 'face', label: 'Face', gloss: 'eyes, beeper and buttons' },
  { id: 'power', label: 'Power', gloss: 'bank, switch and leads' },
  { id: 'wiring', label: 'Wiring', gloss: 'breadboard and small parts' },
  { id: 'chassis', label: 'Chassis', gloss: 'the plywood body' },
  { id: 'fixings', label: 'Fixings', gloss: 'screws and standoffs' },
  { id: 'bench', label: 'Bench', gloss: 'stays on your bench' }
]);

/** Plain names for wiring.json connection kinds (a short gloss each). */
export const WIRE_KINDS = Object.freeze({
  'jumper-mf': 'Jumper wire (socket end to pin end)',
  'pigtail-mm': 'Pigtail (half a jumper, soldered)',
  'bb-link': 'Breadboard link (short jumper)',
  'switch-wire': 'ARM wire (the safety jumper)',
  'wire-soldered': 'Soldered wire',
  lead: 'Power lead core',
  'usb-lead': 'USB cable (camera add-on)',
  leg: 'Component leg',
  trace: 'Drawing note only'
});

/** Plain names for wiring.json net kinds. */
export const NET_KINDS = Object.freeze({
  power: 'Power', ground: 'Ground', signal: 'Signal', pwm: 'Motor speed signal (PWM)', i2c: 'I2C bus (two-wire link)', analog: 'Analogue signal'
});

export const stageOf = (p) => (p && p.explode && Number.isInteger(p.explode.order) ? p.explode.order : null);

/** "£60" for whole pounds, "£56.03" otherwise. */
export const moneyShort = (v) => (isNum(v) && Number.isInteger(v) ? '£' + v : money(v));

/** The cap as text ("£60"), from the gauge numbers (bom-spec.rules.capGBP). */
export function capText(data) {
  const t = basketTotals(data, 'cheapest');
  return t && isNum(t.capGBP) ? moneyShort(t.capGBP) : 'the';
}

/**
 * The parts list: groups by subsystem (parts sorted by the stage they are fitted in), then the supplies that are
 * bought but not drawn (parts.json lines without parts), then the tools (tools.json, outside the cap).
 * Every design part gets a find number (the drawing's item number) used by the list and the 3D balloon.
 */
export function buildTree(data) {
  const bySub = new Map();
  for (const p of data.design.parts) {
    const s = p.subsystem || 'other';
    if (!bySub.has(s)) bySub.set(s, []);
    bySub.get(s).push(p);
  }
  const known = SUBSYSTEMS.map((s) => s.id);
  const order = [...known.filter((id) => bySub.has(id)), ...[...bySub.keys()].filter((k) => !known.includes(k))];
  const groups = [], findNo = new Map(), items = new Map();
  let n = 0;
  for (const sid of order) {
    const meta = SUBSYSTEMS.find((s) => s.id === sid) || { id: sid, label: sid.charAt(0).toUpperCase() + sid.slice(1), gloss: '' };
    const sorted = bySub.get(sid).map((p, i) => ({ p, i }))
      .sort((a, b) => (stageOf(a.p) ?? 99) - (stageOf(b.p) ?? 99) || a.i - b.i).map((x) => x.p);
    const list = sorted.map((p) => {
      n++;
      findNo.set(p.partId, n);
      const it = {
        kind: 'part', key: 'part:' + p.partId, id: p.partId, findNo: n, name: p.name, shortName: shortName(p.name),
        owned: !!p.owned, cameraAddOn: !!p.cameraAddOn, onRover: p.onRover === true, drawn: isDrawn(p), virtual: !!p.virtual, stage: stageOf(p)
      };
      items.set(it.key, it);
      return it;
    });
    groups.push({ id: sid, kind: 'parts', label: meta.label, gloss: meta.gloss, items: list });
  }
  if (data.parts) {
    const lines = data.parts.lines.filter((l) => l && (!Array.isArray(l.partIds) || l.partIds.length === 0));
    if (lines.length) {
      const list = lines.map((l) => {
        const it = { kind: 'line', key: 'line:' + l.lineId, id: l.lineId, name: l.name, shortName: shortName(l.name), owned: !!l.owned, cameraAddOn: !!l.cameraAddOn, drawn: false };
        items.set(it.key, it);
        return it;
      });
      groups.push({ id: 'supplies', kind: 'lines', label: 'Supplies', gloss: 'bought, but not drawn', items: list });
    }
  }
  if (data.tools) {
    const tools = [...data.tools.lines.filter((t) => t && !t.owned), ...data.tools.lines.filter((t) => t && t.owned)];
    const list = tools.map((t) => {
      const it = { kind: 'tool', key: 'tool:' + t.toolId, id: t.toolId, name: t.name, shortName: shortName(t.name), owned: !!t.owned, cameraAddOn: false, drawn: false };
      items.set(it.key, it);
      return it;
    });
    groups.push({ id: 'tools', kind: 'tools', label: 'Tools', gloss: 'outside the ' + capText(data) + ' cap', items: list });
  }
  return { groups, findNo, items };
}

/** The parts.json line that buys a design part (by bomLineId, else by partIds), or null. */
export function lineFor(data, part) {
  const P = data.parts;
  if (!P || !part) return null;
  if (part.bomLineId) {
    const l = P.lines.find((x) => x && x.lineId === part.bomLineId);
    if (l) return l;
  }
  return P.lines.find((x) => x && Array.isArray(x.partIds) && x.partIds.includes(part.partId)) || null;
}

/** Price block for a parts.json / tools.json line. state: owned | bought. */
export function priceView(line) {
  if (!line) return null;
  const c = line.chosen || {};
  if (line.owned || c.evidence === 'owned') return { state: 'owned', label: evidenceLabel('owned') };
  const url = safeShopUrl(c.url);
  return {
    state: 'bought', shop: c.shop || null, url, host: url ? hostOf(url) : '', variant: c.variant || null, title: c.title || null,
    packQty: isNum(c.packQty) ? c.packQty : null, packs: isNum(c.packs) ? c.packs : null,
    unitGBP: isNum(c.unitPriceGBP) ? c.unitPriceGBP : null, lineGBP: isNum(c.priceGBP) ? c.priceGBP : null,
    lineText: money(c.priceGBP), unitText: isNum(c.unitPriceGBP) ? money(c.unitPriceGBP) : null,
    evidence: c.evidence || null, label: evidenceLabel(c.evidence),
    checkedOn: c.checkedOn || null, checkedText: dateText(c.checkedOn),
    shippingGBP: isNum(c.shippingGBP) ? c.shippingGBP : null, fromPrice: !!c.fromPrice,
    unitsNeeded: isNum(c.unitsNeeded) ? c.unitsNeeded : null, unitsBought: isNum(c.unitsBought) ? c.unitsBought : null
  };
}

/** UK-only option for a bought line: null for owned lines, { none: true } when no UK source meets the spec. */
export function ukView(line) {
  if (!line || line.owned) return null;
  const u = line.ukAlternative, c = line.chosen || {};
  if (!u || !isNum(u.priceGBP)) return { none: true };
  const url = safeShopUrl(u.url);
  return {
    none: false, shop: u.shop || null, url, host: url ? hostOf(url) : '', variant: u.variant || null,
    priceGBP: u.priceGBP, priceText: money(u.priceGBP),
    deliveredGBP: isNum(u.deliveredGBP) ? u.deliveredGBP : null, deliveredText: isNum(u.deliveredGBP) ? money(u.deliveredGBP) : null,
    evidence: u.evidence || null, label: evidenceLabel(u.evidence), checkedText: dateText(u.checkedOn), note: u.note || null,
    same: !!((u.recordId && u.recordId === c.recordId) || (u.url && u.url === c.url))
  };
}

/** Next to a shop link while the list is a draft (START-HERE's words); the short form sits by a second link. */
export const DRAFT_NOTE = 'Draft list: wait for the frozen list before you pay.';
export const DRAFT_NOTE_SHORT = 'Draft list: wait before you pay.';

/** True while a shopping list (parts.json or tools.json) is not frozen yet (meta.status). */
export function listIsDraft(list) {
  return !!list && !(list.meta && list.meta.status === 'frozen');
}

/** "ball caster" from "Ball caster"; a name that starts with capitals ("OLED display") keeps them. */
const lowerFirst = (s) => (typeof s === 'string' && /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const joinAnd = (list) => (list.length <= 1 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);

/**
 * The "wait before you pay" notice while parts.json or tools.json is a draft (the same rule and words as
 * START-HERE: 'Draft list. Wait for the frozen list before you pay: the ... line is on hold.').
 * The lines on hold come from parts.json totals.holds and the lines' own `hold`. null once both lists are frozen.
 */
export function draftView(data) {
  const lists = { parts: data.parts || null, tools: data.tools || null };
  const draft = { parts: listIsDraft(lists.parts), tools: listIsDraft(lists.tools) };
  if (!draft.parts && !draft.tools) return null;
  const idOf = (scope, l) => (scope === 'tools' ? l.toolId : l.lineId);
  const held = { parts: new Set(), tools: new Set() };
  const T = lists.parts && lists.parts.totals ? lists.parts.totals : {};
  for (const hd of Array.isArray(T.holds) ? T.holds : []) {
    const scope = hd && hd.scope === 'tools' ? 'tools' : 'parts';
    for (const id of String((hd && hd.lineId) || '').split(/,\s*/)) if (id) held[scope].add(id);
  }
  for (const scope of ['parts', 'tools']) for (const l of (lists[scope] && lists[scope].lines) || []) if (l && l.hold) held[scope].add(idOf(scope, l));
  const holds = [];
  for (const scope of ['parts', 'tools']) {
    if (!draft[scope]) continue;
    for (const id of held[scope]) {
      const l = ((lists[scope] && lists[scope].lines) || []).find((x) => x && idOf(scope, x) === id);
      holds.push({ scope, id, name: l ? shortName(l.name) : id });
    }
  }
  const holdText = holds.length ? ': the ' + joinAnd(holds.map((x) => lowerFirst(x.name))) + (holds.length > 1 ? ' lines are' : ' line is') + ' on hold' : '';
  return {
    parts: draft.parts, tools: draft.tools, holds,
    title: 'Draft list.', text: 'Wait for the frozen list before you pay' + holdText + '.',
    near: DRAFT_NOTE
  };
}

/** A line on order hold, in plain words (or null). */
export function holdView(line) {
  const h = line && line.hold;
  if (!h) return null;
  if (h.kind === 'data-fix') return { kind: h.kind, text: 'On hold: this part\'s drawing data is still being updated. Do not order it until the list is frozen.' };
  return { kind: h.kind || 'hold', text: 'On hold: re-check this line before you order it (see docs/Release-Note.md).' };
}

function stageRef(data, n) {
  const st = Number.isInteger(n) ? stageAt(data, n) : null;
  return st ? { n: st.n, title: st.title } : null;
}

/** One end of a wire: part name and printed pin label. */
function wireEnd(data, ref) {
  const r = splitRef(ref);
  const part = r ? data.partById.get(r.partId) : null;
  const pin = part ? (part.pins || []).find((p) => p.name === r.pin) : null;
  return {
    ref, partId: r ? r.partId : null, partName: part ? shortName(part.name) : (r ? r.partId : String(ref)),
    pin: r ? r.pin : null, pinLabel: pin && pin.label ? pin.label : (r ? r.pin : null)
  };
}

const cap1 = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** A short label for a wire, seen from one of its parts: "Yellow jumper to Breadboard (b1)". */
export function wireLabel(data, w, fromPartId) {
  const a = wireEnd(data, w.from), b = wireEnd(data, w.to);
  const other = a.partId === fromPartId ? b : a;
  const kind = { 'jumper-mf': 'jumper', 'pigtail-mm': 'pigtail', 'bb-link': 'link', 'switch-wire': 'ARM wire', 'wire-soldered': 'wire', lead: 'lead core', 'usb-lead': 'USB cable' }[w.kind] || 'wire';
  return cap1((w.colour && w.colour !== 'none' ? w.colour + ' ' : '') + kind) + ' to ' + other.partName + (other.pinLabel ? ' (' + other.pinLabel + ')' : '');
}

/** The card for a design part. */
export function partCard(data, partId, tree) {
  const p = data.partById.get(partId);
  if (!p) return null;
  const line = lineFor(data, p);
  const sub = SUBSYSTEMS.find((s) => s.id === p.subsystem);
  let price;
  if (p.virtual || (!p.bomLineId && !line)) price = { state: 'virtual' };
  else if (!data.parts) price = { state: 'not-set', label: evidenceLabel(null) };
  else if (!line) price = { state: 'missing' };
  else price = priceView(line);
  const wires = data.tubeWires.filter((w) => {
    const a = splitRef(w.from), b = splitRef(w.to);
    return (a && a.partId === partId) || (b && b.partId === partId);
  }).map((w) => ({ id: w.id, label: wireLabel(data, w, partId), colour: w.colour, colourHex: (data.wiring.colours || {})[w.colour] || null, stage: w.stage }));
  return {
    kind: 'part', id: p.partId, findNo: tree && tree.findNo ? tree.findNo.get(p.partId) ?? null : null,
    name: p.name, shortName: shortName(p.name), subsystem: p.subsystem, subsystemLabel: sub ? sub.label : p.subsystem,
    owned: !!p.owned, cameraAddOn: !!p.cameraAddOn, onRover: p.onRover === true, drawn: isDrawn(p), virtual: !!p.virtual,
    whatItDoes: line && line.whatItDoes ? line.whatItDoes : null, keySpec: line && line.keySpec ? line.keySpec : null,
    size: sizeText(p.sizeMm), sizeSource: sourceLabel(p.sizeSource),
    mass: isNum(p.massG) ? num(p.massG) + ' g' : null, massSource: sourceLabel(p.massSource),
    material: p.material || null, mount: p.mount || null, notes: p.notes || null,
    stage: stageRef(data, stageOf(p)),
    line: line ? { lineId: line.lineId, name: line.name, qty: line.qty, partIds: line.partIds || [], critical: !!line.critical, cameraAddOn: !!line.cameraAddOn } : null,
    price, uk: line ? ukView(line) : null, hold: holdView(line), flags: line && Array.isArray(line.flags) ? line.flags : [],
    lineNotes: line && line.notes ? line.notes : null, wires,
    draft: !!(line && !line.owned && price.state === 'bought' && listIsDraft(data.parts))
  };
}

/** The card for a wire (wiring.json connection). */
export function wireCard(data, wireId) {
  const w = data.wireById.get(wireId);
  if (!w) return null;
  const net = (data.wiring.nets || []).find((x) => x.net === w.net) || null;
  return {
    kind: 'wire', id: w.id, from: wireEnd(data, w.from), to: wireEnd(data, w.to),
    colour: w.colour || null, colourHex: (data.wiring.colours || {})[w.colour] || null,
    net: w.net || null, netKind: net ? net.kind : null, netKindLabel: net ? NET_KINDS[net.kind] || net.kind : null, netDescription: net ? net.description : null,
    wireKind: w.kind, kindLabel: WIRE_KINDS[w.kind] || w.kind,
    length: isNum(w.lengthMm) && w.lengthMm > 0 ? num(w.lengthMm) + ' mm' : null, run: isNum(w.runMm) && w.runMm > 0 ? num(w.runMm) + ' mm' : null,
    gauge: w.gauge || null, tag: w.tag || null, note: w.note || null, stage: stageRef(data, w.stage),
    positions: w.positions || null, drawn: isTubeWire(w)
  };
}

/** The card for a supplies line (parts.json line with no drawn part). */
export function lineCard(data, lineId) {
  const l = data.parts ? data.parts.lines.find((x) => x && x.lineId === lineId) : null;
  if (!l) return null;
  return {
    kind: 'line', id: l.lineId, name: l.name, shortName: shortName(l.name), whatItDoes: l.whatItDoes || null, keySpec: l.keySpec || null,
    qty: l.qty, owned: !!l.owned, cameraAddOn: !!l.cameraAddOn, price: priceView(l), uk: ukView(l), hold: holdView(l),
    flags: Array.isArray(l.flags) ? l.flags : [], lineNotes: l.notes || null,
    draft: !l.owned && listIsDraft(data.parts)
  };
}

/** The card for a tool (tools.json line). */
export function toolCard(data, toolId) {
  const t = data.tools ? data.tools.lines.find((x) => x && x.toolId === toolId) : null;
  if (!t) return null;
  return {
    kind: 'tool', id: t.toolId, name: t.name, shortName: shortName(t.name), whatItDoes: t.whatItDoes || null, keySpec: t.keySpec || null,
    qty: t.qty, owned: !!t.owned, neededFrom: stageRef(data, t.neededFromStage), price: priceView(t), uk: ukView(t),
    hold: holdView(t), flags: Array.isArray(t.flags) ? t.flags : [], lineNotes: t.notes || null,
    draft: !t.owned && listIsDraft(data.tools)
  };
}

/** A tool's name for the steps panel (tools.json, else the owned tool id in words). */
export function toolName(data, id) {
  const t = data.tools ? data.tools.lines.find((x) => x && x.toolId === id) : null;
  return t ? shortName(t.name) : cap1(String(id).replace(/-/g, ' '));
}

/**
 * Cost gauge numbers for a basket ('cheapest' | 'uk'): core.basketTotals plus what the gauge prints around it.
 * The cap applies to the core rover when the camera add-on is a separate list (listMode 'camera-addon').
 */
export function costView(data, which) {
  const t = basketTotals(data, which);
  if (!t) return null;
  const P = data.parts, T = P && P.totals ? P.totals : null;
  const listMode = (T && T.listMode) || (data.design.cost && data.design.cost.cameraAddOn && data.design.cost.cameraAddOn.listMode) || 'single';
  const separate = listMode === 'camera-addon';
  const cap = isNum(t.capGBP) ? t.capGBP : null, target = isNum(t.targetGBP) ? t.targetGBP : null;
  const core = isNum(t.coreGBP) ? t.coreGBP : null, cam = isNum(t.cameraAddOnGBP) ? t.cameraAddOnGBP : null, total = isNum(t.totalGBP) ? t.totalGBP : null;
  const capped = separate ? core : total;
  const margin = cap != null && capped != null ? round2(cap - capped) : null;
  const lineOf = (id) => (P ? P.lines.find((l) => l && l.lineId === id) : null);
  const missing = (t.missingLines || []).map((id) => { const l = lineOf(id); return { id, name: l ? shortName(l.name) : id, cameraAddOn: !!(l && l.cameraAddOn) }; });

  let shops = [];
  if (which === 'cheapest' && T && Array.isArray(T.byShop)) {
    shops = T.byShop.map((s) => ({
      shop: s.shop, lines: s.lines ?? null, linesGBP: isNum(s.coreLinesGBP) ? s.coreLinesGBP : s.linesGBP,
      deliveryGBP: isNum(s.coreDeliveryGBP) ? s.coreDeliveryGBP : s.deliveryGBP, deliveryEvidence: s.deliveryEvidence || null,
      cameraGBP: isNum(s.cameraAddOnGBP) ? round2(s.cameraAddOnGBP + (isNum(s.cameraDeliveryGBP) ? s.cameraDeliveryGBP : 0)) : 0,
      totalGBP: s.totalGBP
    }));
  } else if (Array.isArray(t.byShop)) {
    shops = t.byShop.map((s) => ({
      shop: s.shop, lines: s.lines ?? null, linesGBP: isNum(s.linesGBP) && isNum(s.cameraAddOnGBP) ? round2(s.linesGBP - s.cameraAddOnGBP) : s.linesGBP,
      deliveryGBP: s.deliveryGBP, deliveryEvidence: s.deliveryEvidence || null,
      cameraGBP: isNum(s.cameraAddOnGBP) ? round2(s.cameraAddOnGBP + (isNum(s.cameraDeliveryGBP) ? s.cameraDeliveryGBP : 0)) : 0,
      totalGBP: s.totalGBP
    }));
  }
  const bought = P ? P.lines.filter((l) => l && !l.owned) : [];
  const checked = datesPhrase(bought.map((l) => l.chosen && l.chosen.checkedOn));
  const unverifiedLines = bought.filter((l) => l.chosen && l.chosen.evidence && l.chosen.evidence !== 'V').map((l) => shortName(l.name));
  const unverifiedDelivery = shops.filter((s) => s.deliveryEvidence === 'B').map((s) => s.shop);
  const tools = data.tools && data.tools.totals ? {
    totalGBP: isNum(data.tools.totals.totalGBP) ? data.tools.totals.totalGBP : null, linesGBP: data.tools.totals.linesGBP ?? null,
    deliveryGBP: data.tools.totals.deliveryGBP ?? null, shop: data.tools.totals.shop || null,
    bought: data.tools.lines.filter((l) => l && !l.owned).length, owned: data.tools.lines.filter((l) => l && l.owned).length
  } : null;
  // delivery inside the capped total: the shops' core delivery (camera-only delivery sits in the add-on)
  const shopDelivery = shops.filter((s) => isNum(s.deliveryGBP)).map((s) => s.deliveryGBP);
  const coreDelivery = shopDelivery.length ? round2(shopDelivery.reduce((a, b) => a + b, 0)) : null;
  const cappedDeliveryGBP = separate ? coreDelivery : (isNum(t.deliveryGBP) ? t.deliveryGBP : coreDelivery);
  const ends = [cap, target, capped, core != null && cam != null && separate ? core + cam : null, total].filter(isNum);
  const rulerMax = Math.max(10, Math.ceil(Math.max(...ends, 0) / 10) * 10);
  return {
    basket: which, source: t.source, approximate: !!t.approximate, draft: listIsDraft(P), wait: draftView(data),
    listMode, separate, cap, target, core, cam, total, capped, margin,
    underCap: margin != null ? margin >= 0 : null, underTarget: target != null && capped != null ? capped <= target : null,
    deliveryGBP: isNum(t.deliveryGBP) ? t.deliveryGBP : null, cappedDeliveryGBP, cappedPartsGBP: cappedDeliveryGBP != null && capped != null ? round2(capped - cappedDeliveryGBP) : null,
    verifiedGBP: isNum(t.verifiedGBP) ? t.verifiedGBP : null, unverifiedGBP: isNum(t.unverifiedGBP) ? t.unverifiedGBP : null,
    missing, missingCore: missing.filter((m) => !m.cameraAddOn), missingCamera: missing.filter((m) => m.cameraAddOn),
    keptLines: t.keptLines || [], note: t.note || '', shops, checked, unverifiedLines, unverifiedDelivery, tools, rulerMax
  };
}

/** A build stage with all its text resolved (resolve = app.resolveText(t).text). */
export function stageView(data, n, resolve) {
  const st = stageAt(data, n);
  if (!st) return null;
  const R = (t) => (t == null ? '' : resolve(String(t)));
  return {
    n: st.n, id: st.id, title: R(st.title), goal: R(st.goal), time: durationText(st.timeMin),
    steps: (st.steps || []).map(R), before: (st.before || []).map(R),
    stops: (st.stop || []).map((s) => ({ id: s.id, check: R(s.check), how: R(s.how), pass: R(s.pass), fail: R(s.fail) })),
    tools: (st.tools || []).map((id) => toolName(data, id)),
    partsAdded: (st.partsAdded || []).length, wiresAdded: (st.wiresAdded || []).length,
    first: st.n === data.firstStep, last: st.n === data.lastStep
  };
}

/** Parts and wires fitted up to step n (the same rule core uses to show them). */
export function fittedCounts(data, n) {
  return {
    parts: data.drawnParts.filter((p) => stageOf(p) != null && stageOf(p) <= n).length,
    wires: data.tubeWires.filter((w) => Number.isInteger(w.stage) && w.stage <= n).length
  };
}
