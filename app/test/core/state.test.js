// core/state.js and core/bus.js: setters, refusals, one event per real change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBus } from '../../src/core/bus.js';
import { createState, VIEW_NAMES } from '../../src/core/state.js';
import { prepareData, idKind, BASKETS } from '../../src/core/data.js';
import { loadRaw } from '../helpers/data.js';

const data = prepareData(loadRaw());

function setup() {
  const bus = createBus();
  const events = [];
  for (const name of ['select', 'hover', 'explode', 'step', 'basket', 'view', 'ui']) bus.on(name, (p) => events.push([name, p]));
  const state = createState({ bus, kindOf: (id) => idKind(data, id), firstStep: data.firstStep, lastStep: data.lastStep, baskets: BASKETS, views: VIEW_NAMES });
  return { bus, state, events };
}

test('starts at the finished rover, assembled, cheapest basket, home view, nothing selected', () => {
  const { state } = setup();
  assert.deepEqual(state.get(), { selection: null, selectionKind: null, hover: null, hoverKind: null, explode: 0, step: data.lastStep, basket: 'cheapest', view: 'home', ui: {} });
});

test('select / hover: parts and wires by id, unknown refused, one event per change', () => {
  const { state, events } = setup();
  const part = data.drawnParts[0].partId, wire = data.tubeWires[0].id;
  assert.equal(state.select(part), true);
  assert.equal(state.select(part), true); // same again: no event
  assert.equal(state.select('nope'), false);
  assert.equal(state.get().selection, part);
  assert.equal(state.select(wire), true);
  assert.equal(state.get().selectionKind, 'wire');
  assert.equal(state.select(null), true);
  assert.equal(state.select(null), true);
  assert.deepEqual(events.map((e) => e[0]), ['select', 'select', 'select']);
  assert.deepEqual(events[1][1], { id: wire, kind: 'wire', prev: part });
  assert.equal(state.hover(part), true);
  assert.equal(state.get().hoverKind, 'part');
  assert.equal(state.hover(undefined), true);
  assert.equal(state.get().hover, null);
});

test('explode is clamped to 0..1; non-numbers refused', () => {
  const { state, events } = setup();
  assert.equal(state.setExplode(0.5), true);
  assert.equal(state.setExplode(7), true);
  assert.equal(state.get().explode, 1);
  assert.equal(state.setExplode(-3), true);
  assert.equal(state.get().explode, 0);
  for (const bad of ['1', NaN, Infinity, null, undefined]) assert.equal(state.setExplode(bad), false);
  assert.deepEqual(events.map((e) => e[1].value), [0.5, 1, 0]);
});

test('step: integers in the stage range only', () => {
  const { state, events } = setup();
  assert.equal(state.setStep(data.firstStep), true);
  assert.equal(state.setStep(data.lastStep + 1), false);
  assert.equal(state.setStep(data.firstStep - 1), false);
  assert.equal(state.setStep(1.5), false);
  assert.equal(state.setStep('3'), false);
  assert.equal(state.get().step, data.firstStep);
  assert.deepEqual(events, [['step', { n: data.firstStep, prev: data.lastStep }]]);
});

test('basket and view: names from the lists; view null = free camera; same preset re-emits', () => {
  const { state, events } = setup();
  assert.equal(state.setBasket('uk'), true);
  assert.equal(state.setBasket('amazon'), false);
  assert.equal(state.get().basket, 'uk');
  assert.equal(state.setView('top'), true);
  assert.equal(state.setView('sideways'), false);
  assert.equal(state.setView(null, 'user'), true);
  assert.equal(state.setView(null, 'user'), true); // already free: no event
  assert.equal(state.setView('home'), true);
  assert.equal(state.setView('home'), true); // asking again re-emits (the camera goes back to it)
  assert.deepEqual(events.map((e) => [e[0], e[1].name ?? null]), [['basket', 'uk'], ['view', 'top'], ['view', null], ['view', 'home'], ['view', 'home']]);
  for (const v of ['home', 'front', 'rear', 'left', 'right', 'top', 'under', 'stage']) assert.ok(VIEW_NAMES.includes(v), v);
});

test('setUi merges and reports changed keys', () => {
  const { state, events } = setup();
  assert.equal(state.setUi({ help: true }), true);
  assert.equal(state.setUi({ help: true }), true);
  assert.equal(state.setUi([1]), false);
  assert.deepEqual(state.get().ui, { help: true });
  assert.deepEqual(events.map((e) => e[1].keys), [['help']]);
});

test('bus: a throwing listener does not stop the others; on() returns an unsubscribe', () => {
  const bus = createBus();
  const seen = [];
  const errs = console.error; console.error = () => {};
  try {
    bus.on('x', () => { throw new Error('boom'); });
    const off = bus.on('x', (p) => seen.push(p));
    bus.emit('x', 1);
    off();
    bus.emit('x', 2);
  } finally { console.error = errs; }
  assert.deepEqual(seen, [1]);
  assert.equal(bus.count('x'), 1);
});
