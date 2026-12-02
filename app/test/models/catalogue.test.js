// Geometry: which model draws which part (from the data, not from ids), how every purchasable line in
// data/parts.json (and bom-spec.json) is shown, and how each wire meets each pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { data, built } from './_setup.js';
import { kindOf, pinInfo, MODEL_KINDS } from '../../src/models/parts.js';
import { modelForLine, LINE_MODELS, modelKindOf } from '../../src/models/index.js';

const { groups } = built();
const KEY_KIND = { 'ir-tcrt5000': 'tcrt', 'n20-motor': 'motor', 'wheel-n20': 'wheel', 'ball-caster': 'caster', 'breadboard-400': 'breadboard', 'ply-3mm': 'plate', 'tof-vl53l0x': 'tof', 'oled-ssd1306-096': 'oled' };

test('model kinds come from the data: key, bom line, chassis plate or shape', () => {
  for (const p of data.design.parts) {
    const k = kindOf(p, data.design);
    assert.ok(MODEL_KINDS.includes(k), p.partId + ' ' + k);
    assert.equal(modelKindOf(p, data.design), k);
    if (KEY_KIND[p.key]) assert.equal(k, KEY_KIND[p.key], p.partId);
  }
  // the owned DevKitC-1 is the brain in every stage (Rev C): drawn as the DevKitC-1, on the rover
  const brain = data.design.parts.filter((p) => kindOf(p, data.design) === 'devkitc');
  assert.equal(brain.length, 1);
  assert.equal(brain[0].onRover, true);
  // the camera add-on: an ESP32-CAM on its MB board
  const cam = data.design.parts.filter((p) => p.cameraAddOn).map((p) => kindOf(p, data.design)).sort();
  assert.deepEqual(cam, ['cam-board', 'cam-mb', 'usb-plug']);
});

test('every purchasable line in parts.json and bom-spec.json is shown: as its parts, or (consumables) as wires and details', () => {
  const lines = [...((data.parts && data.parts.lines) || []), ...data.bomSpec.lines];
  assert.ok(lines.length > 0);
  const drawnKinds = new Set(data.drawnParts.map((p) => kindOf(p, data.design)));
  const wireKinds = new Set(data.tubeWires.map((c) => c.kind));
  for (const line of lines) {
    const m = modelForLine(line, data.design);
    assert.ok(m && m.shownAs !== 'none', line.lineId + ' is shown');
    if (m.shownAs === 'parts') {
      for (const id of m.partIds) assert.ok(groups.has(id), line.lineId + ': part ' + id + ' has a model');
    } else {
      assert.ok(LINE_MODELS[line.lineId], line.lineId + ' has a consumable entry');
      for (const k of m.wireKinds || []) assert.ok(wireKinds.has(k), line.lineId + ': wires of kind ' + k + ' are drawn');
      for (const k of m.modelKinds || []) assert.ok(drawnKinds.has(k), line.lineId + ': shown on ' + k);
    }
  }
});

test('every tube wire end knows how it meets its pin: a unit direction, a female socket only where the pin can take it', () => {
  for (const c of data.tubeWires) for (const ref of [c.from, c.to]) {
    const [pid, pin] = ref.split('.');
    const part = data.partById.get(pid);
    const info = pinInfo(part, pin, data.design);
    assert.ok(Math.abs(info.dir.length() - 1) < 1e-9, ref + ' direction');
    if (c.kind === 'jumper-mf' && ref === (c.endFemale === 'to' ? c.to : c.from)) assert.ok(info.exposed > 0, ref + ': a female housing has a pin to slide on');
  }
});
