// core/data.js against the real data/*.json (whatever revision is there) and against small synthetic cases.
// Every expected number is derived from the data in the test, never typed in (generate, don't copy).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareData, checkRaw, basketTotals, sumBasket, isDrawn, isTubeWire, idKind, stageAt, SCHEMAS, BASKETS, optionalUsable } from '../../src/core/data.js';
import { pinWorld } from '../../src/core/coords.js';
import { loadRaw, clone } from '../helpers/data.js';

const raw = loadRaw();
const data = prepareData(raw);

test('the real data passes the app checks (schemas, one revision)', () => {
  const { problems } = checkRaw(raw);
  assert.deepEqual(problems, []);
  assert.equal(data.rev, raw.design.meta.rev);
  for (const k of ['design', 'wiring', 'steps', 'bomSpec']) assert.equal(raw[k].schema, SCHEMAS[k]);
});

test('drawn parts = on-rover parts with a position, size and explode entry', () => {
  const expected = raw.design.parts.filter((p) => p.onRover === true && Array.isArray(p.position) && Array.isArray(p.sizeMm) && p.explode);
  assert.equal(data.drawnParts.length, expected.length);
  assert.ok(data.drawnParts.length > 0);
  for (const p of raw.design.parts.filter((q) => !q.onRover)) assert.equal(isDrawn(p), false, p.partId + ' is off the rover');
  for (const p of data.drawnParts) {
    assert.equal(p.sizeMm.length, 3, p.partId);
    assert.ok(p.sizeMm.every((v) => v > 0), p.partId + ' has a positive size');
    assert.equal(p.position.length, 3, p.partId);
  }
});

test('every drawn part is fitted in a stage that exists, and that stage lists it (step slider)', () => {
  const ns = new Set(data.stages.map((s) => s.n));
  for (const p of data.drawnParts) {
    assert.ok(ns.has(p.explode.order), p.partId + ' explode.order ' + p.explode.order);
    assert.ok(stageAt(data, p.explode.order).partsAdded.includes(p.partId), p.partId + ' listed in stage ' + p.explode.order);
  }
  assert.equal(data.firstStep, Math.min(...ns));
  assert.equal(data.lastStep, Math.max(...ns));
  assert.equal(data.stageCount, raw.steps.stages.length);
});

test('tube wires: every connection except legs and traces; both ends resolve to a drawn pin', () => {
  const expected = raw.wiring.connections.filter((c) => c.kind !== 'leg' && c.kind !== 'trace');
  assert.equal(data.tubeWires.length, expected.length);
  for (const c of data.tubeWires) {
    assert.ok(isTubeWire(c));
    assert.ok(pinWorld(data.partById, c.from), c.id + ' from ' + c.from);
    assert.ok(pinWorld(data.partById, c.to), c.id + ' to ' + c.to);
    assert.ok(Number.isInteger(c.stage) && c.stage >= data.firstStep && c.stage <= data.lastStep, c.id + ' stage');
    assert.ok(stageAt(data, c.stage).wiresAdded.includes(c.id), c.id + ' listed in its stage');
  }
});

test('idKind: part ids, wire ids, unknown', () => {
  const p = data.drawnParts[0].partId, w = data.tubeWires[0].id;
  assert.equal(idKind(data, p), 'part');
  assert.equal(idKind(data, w), 'wire');
  assert.equal(idKind(data, 'no-such-thing'), null);
  assert.equal(idKind(data, 42), null);
  // No id is both a part and a wire (a selection must be unambiguous).
  for (const id of data.wireById.keys()) assert.equal(data.partById.has(id), false, id);
});

test('checkRaw: a missing required file, a wrong schema and mixed revisions are problems', () => {
  const a = clone(raw); a.steps = null;
  assert.ok(checkRaw(a).problems.some((m) => m.startsWith('steps')));
  const b = clone(raw); b.wiring.schema = 'pip-wiring/9';
  assert.ok(checkRaw(b).problems.some((m) => m.includes('pip-wiring/1')));
  const c = clone(raw); c.steps.meta.rev = c.steps.meta.rev + 'x';
  assert.ok(checkRaw(c).problems.some((m) => m.startsWith('revisions differ')));
  assert.throws(() => prepareData(a), /steps/);
});

test('optional files: missing or wrong schema are warnings and are not used', () => {
  const a = clone(raw); a.parts = null; a.tools = null;
  const r = checkRaw(a);
  assert.deepEqual(r.problems, []);
  assert.ok(r.warnings.some((m) => m.startsWith('parts.json not found')));
  const b = clone(raw); b.parts = { schema: 'something-else', lines: [] };
  assert.ok(checkRaw(b).warnings.some((m) => m.includes('ignored')));
  assert.equal(prepareData(b).parts, null);
  assert.equal(optionalUsable({ schema: 'pip-parts/1', lines: [] }, 'parts'), true);
  assert.equal(optionalUsable({ schema: 'pip-parts/1' }, 'parts'), false);
});

test('sumBasket: delivery once per shop (highest quote); add-on-only shops charge the add-on', () => {
  const t = sumBasket([
    { lineId: 'a', shop: 'S1', priceGBP: 2, deliveryGBP: 3, cameraAddOn: false },
    { lineId: 'b', shop: 'S1', priceGBP: 1, deliveryGBP: 3.5, cameraAddOn: false },
    { lineId: 'c', shop: 'S2', priceGBP: 4, deliveryGBP: 1, cameraAddOn: true },
    { lineId: 'd', shop: 'S3', priceGBP: 1, deliveryGBP: null, cameraAddOn: false }
  ]);
  assert.equal(t.coreGBP, 2 + 1 + 3.5 + 1);
  assert.equal(t.cameraAddOnGBP, 4 + 1);
  assert.equal(t.totalGBP, t.coreGBP + t.cameraAddOnGBP);
  assert.equal(t.deliveryGBP, 4.5);
  assert.deepEqual(t.unknownDelivery, ['S3']);
});

test('basketTotals without parts.json: cheapest = design.cost as-cited; uk is a labelled estimate', () => {
  const noParts = prepareData({ ...raw, parts: null });
  const cheap = basketTotals(noParts, 'cheapest');
  const asCited = raw.design.cost.scenarios.find((s) => s.id === 'as-cited');
  assert.equal(cheap.source, 'design.cost');
  assert.equal(cheap.totalGBP, asCited.totalGBP);
  assert.equal(cheap.coreGBP, asCited.coreGBP);
  assert.equal(cheap.capGBP, raw.bomSpec.rules.capGBP);
  assert.equal(cheap.underCap, asCited.totalGBP <= raw.bomSpec.rules.capGBP);
  const uk = basketTotals(noParts, 'uk');
  assert.equal(uk.source, 'design.cost');
  assert.equal(uk.approximate, true);
  assert.ok(Number.isFinite(uk.totalGBP) && uk.totalGBP > 0);
  assert.equal(basketTotals(noParts, 'nope'), null);
  assert.deepEqual([...BASKETS], ['cheapest', 'uk']);
});

test('basketTotals with a parts.json shaped like CONTRACTS-DATA section 5', () => {
  const parts = {
    schema: 'pip-parts/1', meta: { name: 'Pip', rev: raw.design.meta.rev },
    lines: [
      { lineId: 'motors', owned: false, cameraAddOn: false, chosen: { shop: 'AliExpress', priceGBP: 7.38, shippingGBP: null }, ukAlternative: { shop: 'Pimoroni', priceGBP: 8, shippingGBP: 3.9 } },
      { lineId: 'brain', owned: false, cameraAddOn: true, chosen: { shop: 'AliExpress', priceGBP: 4.6, shippingGBP: null }, ukAlternative: null },
      { lineId: 'bank', owned: true, cameraAddOn: false, chosen: { shop: 'Not included', priceGBP: 0 }, ukAlternative: null }
    ],
    totals: { byShop: [{ shop: 'AliExpress', linesGBP: 11.98, deliveryGBP: 3.9, totalGBP: 15.88 }], coreGBP: 11.28, cameraAddOnGBP: 4.6, totalGBP: 15.88, verifiedGBP: 7.38, unverifiedGBP: 4.6, capGBP: 50, targetGBP: 46 }
  };
  const d = prepareData({ ...raw, parts });
  const cheap = basketTotals(d, 'cheapest');
  assert.equal(cheap.source, 'parts.json');
  assert.equal(cheap.totalGBP, parts.totals.totalGBP);
  assert.equal(cheap.deliveryGBP, 3.9);
  const uk = basketTotals(d, 'uk');
  assert.deepEqual(uk.keptLines, ['brain']);
  // motors from Pimoroni (8 + 3.9 delivery) in the core; the brain stays at AliExpress (4.6 + its 3.9) in the add-on.
  assert.equal(uk.coreGBP, 11.9);
  assert.equal(uk.cameraAddOnGBP, 8.5);
  // When parts.json has its own UK-only basket, the gauge shows it.
  const withUk = clone(parts);
  withUk.totals.ukOnly = { totalGBP: 20.5, coreGBP: 20.5, deliveryGBP: 3.9, missingLines: ['brain'], note: 'no UK source for the brain' };
  const u2 = basketTotals(prepareData({ ...raw, parts: withUk }), 'uk');
  assert.equal(u2.totalGBP, 20.5);
  assert.deepEqual(u2.missingLines, ['brain']);
  assert.equal(u2.source, 'parts.json');
  const withScen = clone(parts);
  withScen.totals.scenarios = [{ id: 'uk-only', coreGBP: 30, cameraAddOnGBP: 0, totalGBP: 30, deliveryGBP: 4 }];
  assert.equal(basketTotals(prepareData({ ...raw, parts: withScen }), 'uk').totalGBP, 30);
});

test('basketTotals on whatever data/parts.json holds now (if any): numbers or nulls, never a crash', () => {
  if (!data.parts) return;
  for (const b of BASKETS) {
    const t = basketTotals(data, b);
    assert.equal(t.basket, b);
    assert.equal(t.source, 'parts.json');
    assert.ok(t.totalGBP === null || Number.isFinite(t.totalGBP), b + ' total');
  }
});
