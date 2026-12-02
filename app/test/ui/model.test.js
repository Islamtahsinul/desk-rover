// UI view models against the real data (node, no DOM): every card, the parts tree, the cost gauge numbers, the
// stage text and the explode choreography. Expected numbers are read from data/*.json here, never typed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { prepareData, isDrawn } from '../../src/core/data.js';
import { resolveTokens } from '../../src/core/tokens.js';
import { splitRef } from '../../src/core/coords.js';
import * as M from '../../src/ui/model.js';
import * as F from '../../src/ui/format.js';
import { staggerProvider, staggeredT, STAGGER_SPREAD } from '../../src/ui/explode.js';
import { provider } from '../../src/models/index.js';
import { loadRaw, APP } from '../helpers/data.js';

const raw = loadRaw();
const data = prepareData(raw);
const tree = M.buildTree(data);
const resolve = (t) => resolveTokens(t, data).text;

test('format helpers: money, dates, durations, labels, safe links', () => {
  assert.equal(F.money(7.38), '£7.38');
  assert.equal(F.money(60), '£60.00');
  assert.equal(F.money(null), '£?');
  assert.equal(M.moneyShort(60), '£60');
  assert.equal(M.moneyShort(56.03), '£56.03');
  assert.equal(F.dateText('2026-11-29'), '29 Nov 2026');
  assert.equal(F.dateText('29/11/2026'), null);
  assert.equal(F.datesPhrase(['2026-11-30', '2026-11-29', '2026-11-29']), '29 and 30 Nov 2026');
  assert.equal(F.durationText(180), '3 h');
  assert.equal(F.durationText(75), '1 h 15 min');
  assert.equal(F.durationText(45), '45 min');
  assert.equal(F.sizeText([24, 10, 12]), '24 x 10 x 12 mm');
  assert.equal(F.sourceLabel('Measured'), 'Measured');
  assert.equal(F.sourceLabel('Listing'), 'Stated');
  assert.equal(F.sourceLabel('Datasheet'), 'Stated');
  assert.equal(F.sourceLabel('Estimate'), 'Estimate');
  assert.equal(F.evidenceLabel('V'), 'Verified price');
  assert.equal(F.evidenceLabel('B'), 'Unverified price');
  assert.equal(F.evidenceLabel('owned'), 'Not included');
  assert.equal(F.shortName('Edge sensor, front-left (TCRT5000 module, D0 used)'), 'Edge sensor, front-left');
  // data text is untrusted: only plain https addresses become links
  assert.equal(F.safeShopUrl('javascript:alert(1)'), null);
  assert.equal(F.safeShopUrl('data:text/html,hi'), null);
  assert.equal(F.safeShopUrl('file:///C:/x'), null);
  assert.equal(F.safeShopUrl('ht' + 'tp://example.com/'), null);
  assert.equal(F.safeShopUrl('https://user:pw@example.com/'), null);
  assert.equal(F.safeShopUrl('https://thepihut.com/products/x'), 'https://thepihut.com/products/x');
});

test('parts tree: every design part once, grouped by subsystem, plus supplies and tools', () => {
  const partKeys = tree.groups.filter((g) => g.kind === 'parts').flatMap((g) => g.items.map((i) => i.id));
  assert.equal(partKeys.length, data.design.parts.length);
  assert.deepEqual([...partKeys].sort(), data.design.parts.map((p) => p.partId).sort());
  for (const g of tree.groups.filter((x) => x.kind === 'parts')) for (const it of g.items) assert.equal(data.partById.get(it.id).subsystem, g.id);
  // find numbers 1..N, unique
  const nums = [...tree.findNo.values()];
  assert.deepEqual([...nums].sort((a, b) => a - b), nums.map((_, i) => i + 1));
  // supplies: parts.json lines without parts; tools: every tools.json line
  const supplies = tree.groups.find((g) => g.id === 'supplies');
  const wantSupplies = data.parts.lines.filter((l) => !l.partIds || !l.partIds.length).map((l) => l.lineId);
  assert.deepEqual(supplies ? supplies.items.map((i) => i.id) : [], wantSupplies);
  const tools = tree.groups.find((g) => g.id === 'tools');
  assert.deepEqual([...tools.items.map((i) => i.id)].sort(), data.tools.lines.map((t) => t.toolId).sort());
  assert.match(tools.gloss, new RegExp('£' + data.bomSpec.rules.capGBP + '\\b'), 'the tools gloss names the cap from bom-spec');
  // within a group, parts are in build order
  for (const g of tree.groups.filter((x) => x.kind === 'parts')) {
    const st = g.items.map((i) => (i.stage == null ? 99 : i.stage));
    assert.deepEqual(st, [...st].sort((a, b) => a - b), g.id + ' sorted by stage');
  }
});

test('part cards: price, shop, link, date, label and UK option come from parts.json; size and stage from design.json', () => {
  for (const p of data.design.parts) {
    const c = M.partCard(data, p.partId, tree);
    assert.ok(c, p.partId);
    assert.equal(c.name, p.name);
    assert.equal(c.findNo, tree.findNo.get(p.partId));
    assert.equal(c.drawn, isDrawn(p));
    assert.equal(c.stage ? c.stage.n : null, p.explode ? p.explode.order : null, p.partId + ' stage');
    assert.equal(c.size, F.sizeText(p.sizeMm));
    assert.equal(c.sizeSource, F.sourceLabel(p.sizeSource));
    const line = data.parts.lines.find((l) => l.lineId === p.bomLineId) || null;
    if (p.virtual) { assert.equal(c.price.state, 'virtual', p.partId); continue; }
    assert.ok(line, p.partId + ' has a parts.json line (' + p.bomLineId + ')');
    assert.ok(!line.partIds.length || line.partIds.includes(p.partId), p.partId + ' is listed by its line');
    assert.equal(c.line.lineId, line.lineId);
    assert.equal(c.whatItDoes, line.whatItDoes);
    assert.equal(c.keySpec, line.keySpec);
    if (line.owned) {
      assert.equal(c.price.state, 'owned', p.partId);
      assert.equal(c.uk, null);
      assert.equal(c.owned, true, p.partId + ' owned part is marked owned in design.json too');
      continue;
    }
    const ch = line.chosen;
    assert.equal(c.price.state, 'bought');
    assert.equal(c.price.lineGBP, ch.priceGBP);
    assert.equal(c.price.lineText, F.money(ch.priceGBP));
    assert.equal(c.price.unitGBP, ch.unitPriceGBP);
    assert.equal(c.price.packs, ch.packs);
    assert.equal(c.price.shop, ch.shop);
    assert.equal(c.price.url, ch.url, p.partId + ' url');
    assert.equal(c.price.evidence, ch.evidence);
    assert.equal(c.price.label, F.evidenceLabel(ch.evidence));
    if (ch.priceLabel) assert.equal(c.price.label, ch.priceLabel, p.partId + ' label matches the parts.json label');
    assert.equal(c.price.checkedText, F.dateText(ch.checkedOn));
    assert.equal(c.cameraAddOn, !!line.cameraAddOn, p.partId + ' camera add-on flag agrees with its line');
    if (line.ukAlternative && typeof line.ukAlternative.priceGBP === 'number') {
      assert.equal(c.uk.none, false);
      assert.equal(c.uk.priceGBP, line.ukAlternative.priceGBP);
      assert.equal(c.uk.shop, line.ukAlternative.shop);
      assert.equal(c.uk.deliveredGBP, line.ukAlternative.deliveredGBP ?? null);
    } else assert.equal(c.uk.none, true);
    assert.equal(!!c.hold, !!line.hold);
  }
});

test('wire cards: both ends named with printed pin labels, stage and colour from wiring.json', () => {
  for (const w of data.tubeWires) {
    const c = M.wireCard(data, w.id);
    for (const [end, ref] of [[c.from, w.from], [c.to, w.to]]) {
      const r = splitRef(ref);
      const part = data.partById.get(r.partId);
      assert.ok(part, w.id + ' end ' + ref);
      assert.equal(end.partName, F.shortName(part.name));
      const pin = part.pins.find((x) => x.name === r.pin);
      assert.ok(pin, w.id + ' pin ' + ref);
      assert.equal(end.pinLabel, pin.label || r.pin);
    }
    assert.equal(c.stage.n, w.stage);
    assert.equal(c.colourHex, data.wiring.colours[w.colour] || null);
    assert.ok(M.WIRE_KINDS[w.kind], 'a plain name for wire kind ' + w.kind);
  }
});

test('supplies and tool cards come from parts.json and tools.json', () => {
  for (const l of data.parts.lines.filter((x) => !x.partIds || !x.partIds.length)) {
    const c = M.lineCard(data, l.lineId);
    assert.equal(c.name, l.name);
    assert.equal(c.price.lineGBP ?? null, l.owned ? null : l.chosen.priceGBP);
  }
  for (const t of data.tools.lines) {
    const c = M.toolCard(data, t.toolId);
    assert.equal(c.name, t.name);
    if (t.owned) assert.equal(c.price.state, 'owned');
    else { assert.equal(c.price.lineGBP, t.chosen.priceGBP); assert.equal(c.price.url, t.chosen.url); }
  }
});

test('items priced 0 (owned: true) read "Not included" in the cards and in parts.json / tools.json', () => {
  const owned = [...data.parts.lines.filter((l) => l && l.owned).map((l) => ['line', l, M.lineCard(data, l.lineId)]),
    ...data.tools.lines.filter((t) => t && t.owned).map((t) => ['tool', t, M.toolCard(data, t.toolId)])];
  assert.ok(owned.length > 0, 'the data has items that are not included in the price');
  for (const [kind, l, c] of owned) {
    const id = kind + ' ' + (l.lineId || l.toolId);
    assert.equal(c.price.state, 'owned', id);
    assert.equal(c.price.label, 'Not included', id + ': card label');
    if (l.chosen && l.chosen.shop) assert.equal(l.chosen.shop, 'Not included', id + ': chosen.shop');
    if (l.chosen && l.chosen.priceLabel) assert.equal(l.chosen.priceLabel, 'Not included', id + ': chosen.priceLabel');
    assert.ok(!/\(yours\)|^your\b|\(your\b/i.test(l.name), id + ': name still says yours: ' + l.name);
  }
});

test('cost gauge: cheapest mix equals parts.json totals, UK-only equals totals.ukOnly, cap from bom-spec, tools separate', () => {
  const T = data.parts.totals;
  const v = M.costView(data, 'cheapest');
  assert.equal(v.cap, data.bomSpec.rules.capGBP);
  assert.equal(v.target, data.bomSpec.rules.targetGBP);
  assert.equal(v.core, T.coreGBP);
  assert.equal(v.cam, T.cameraAddOnGBP);
  assert.equal(v.total, T.totalGBP);
  assert.equal(v.listMode, T.listMode);
  assert.equal(v.separate, T.listMode === 'camera-addon');
  assert.equal(v.capped, v.separate ? T.coreGBP : T.totalGBP);
  assert.equal(v.underCap, v.separate ? T.coreUnderCap : T.underCap);
  assert.equal(v.margin, F.round2(T.capGBP - v.capped));
  assert.equal(v.tools.totalGBP, data.tools.totals.totalGBP);
  assert.equal(v.shops.length, T.byShop.length);
  if (v.separate) {
    assert.equal(v.cappedDeliveryGBP, T.coreDeliveryGBP, 'core delivery = parts.json coreDeliveryGBP');
    assert.equal(v.cappedPartsGBP, T.coreLinesGBP, 'core parts = parts.json coreLinesGBP');
  }
  const uk = M.costView(data, 'uk');
  const U = T.ukOnly || T.scenarios.find((s) => s.id === 'uk-only');
  assert.equal(uk.core, U.coreGBP);
  assert.equal(uk.total, U.totalGBP);
  assert.equal(uk.cam, U.cameraAddOnGBP);
  assert.deepEqual(uk.missing.map((m) => m.id), U.missingLines || []);
  if (uk.separate && typeof U.coreDeliveryGBP === 'number') assert.equal(uk.cappedDeliveryGBP, U.coreDeliveryGBP);
  assert.ok(uk.rulerMax >= uk.capped && uk.rulerMax >= uk.cap);
});

test('every stage resolves all of its tokens (titles, goals, steps and STOP boxes)', () => {
  assert.equal(data.stages.length, raw.steps.stages.length);
  for (const st of data.stages) {
    const v = M.stageView(data, st.n, resolve);
    const all = JSON.stringify(v);
    assert.ok(!all.includes('[?]') && !all.includes('{{'), 'stage ' + st.n + ' has unresolved tokens');
    assert.equal(v.steps.length, st.steps.length);
    assert.equal(v.stops.length, st.stop.length);
    assert.equal(v.partsAdded, st.partsAdded.length);
  }
});

test('explode choreography: 0 and 1 unchanged, in between the last-fitted parts lead', () => {
  const sp = staggerProvider(provider, data);
  assert.equal(sp.staggered, true);
  assert.equal(staggerProvider(sp, data), sp, 'an already staggered provider is left alone');
  for (const p of data.drawnParts) {
    assert.deepEqual(sp.explodeOffset(p, 0).map((v) => v + 0), [0, 0, 0], p.partId + ' at 0');
    const full = sp.explodeOffset(p, 1), want = p.explode.dir.map((d) => d * p.explode.distMm);
    assert.ok(full.every((v, i) => Math.abs(v - want[i]) < 1e-9), p.partId + ' at 1');
    assert.deepEqual(sp.explodeOffset(p, 7), full, 'clamped above 1');
    assert.deepEqual(sp.explodeOffset(p, -1).map((v) => v + 0), [0, 0, 0], 'clamped below 0');
  }
  const orders = data.drawnParts.map((p) => p.explode.order);
  const lo = Math.min(...orders), hi = Math.max(...orders);
  const t = STAGGER_SPREAD * 0.8;
  assert.ok(staggeredT(hi, t, lo, hi) > 0, 'the last-fitted stage has started moving');
  assert.equal(staggeredT(lo, t, lo, hi), 0, 'the first-fitted stage has not');
  for (let k = 0; k <= 20; k++) {
    const a = staggeredT(hi, k / 20, lo, hi), b = staggeredT(lo, k / 20, lo, hi);
    assert.ok(a >= b - 1e-12, 'later stages are always at least as far out');
  }
});

/** Code without comments, so the scan only looks at what runs. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
}
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out;
}

test('generate, do not copy: no price, size or pin is typed into the UI code', () => {
  const files = [...walk(path.join(APP, 'src', 'ui')), path.join(APP, 'src', 'main.js'), path.join(APP, 'src', 'styles', 'app.css')];
  const bad = [];
  for (const f of files) {
    const text = stripComments(readFileSync(f, 'utf8'));
    for (const m of text.matchAll(/['"`][^'"`\n]*['"`]/g)) {
      const str = m[0];
      if (/£\s*\d/.test(str)) bad.push(path.basename(f) + ': price ' + str);
      if (/\b\d+(\.\d+)?\s?mm\b/.test(str)) bad.push(path.basename(f) + ': size ' + str);
      if (/\bGPIO\s?\d/.test(str)) bad.push(path.basename(f) + ': pin ' + str);
    }
  }
  assert.deepEqual(bad, []);
});
