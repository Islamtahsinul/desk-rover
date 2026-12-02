// The "wait before you pay" notice (App QA APP-002): driven by parts.json / tools.json meta.status and the holds,
// with START-HERE's words; it must disappear once the lists are frozen. Node, no DOM.
// Expected values are read from data/*.json here, never typed in. Each rule is checked on today's data AND on a
// copy forced to 'draft' and to 'frozen', so the tests hold whatever the lists' status is on the day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareData } from '../../src/core/data.js';
import * as M from '../../src/ui/model.js';
import { shortName } from '../../src/ui/format.js';
import { loadRaw, clone } from '../helpers/data.js';

const raw = loadRaw();

/** A copy of the raw data with both lists set to `status` (frozen also clears the holds, as --freeze needs). */
function withStatus(status) {
  const r = clone(raw);
  for (const k of ['parts', 'tools']) if (r[k]) {
    r[k].meta.status = status;
    if (status === 'frozen') { r[k].meta.freezeBlockers = []; for (const l of r[k].lines) l.hold = null; }
  }
  if (status === 'frozen' && r.parts && r.parts.totals) r.parts.totals.holds = [];
  return r;
}

const CASES = [['today', raw], ['forced draft', withStatus('draft')], ['forced frozen', withStatus('frozen')]];

function expectNotice(label, r) {
  const data = prepareData(r);
  const partsDraft = !!r.parts && r.parts.meta.status !== 'frozen', toolsDraft = !!r.tools && r.tools.meta.status !== 'frozen';
  const w = M.draftView(data);
  if (!partsDraft && !toolsDraft) { assert.equal(w, null, label + ': no notice once both lists are frozen'); return; }
  assert.ok(w, label + ': a notice while a list is a draft');
  assert.equal(w.parts, partsDraft);
  assert.equal(w.tools, toolsDraft);
  assert.equal(w.title, 'Draft list.');
  assert.ok(w.text.startsWith('Wait for the frozen list before you pay'), w.text);
  const held = new Set([
    ...((r.parts.totals && r.parts.totals.holds) || []).filter((h) => h.scope !== 'tools').flatMap((h) => String(h.lineId).split(/,\s*/)),
    ...r.parts.lines.filter((l) => l.hold).map((l) => l.lineId)
  ]);
  for (const id of held) {
    const l = r.parts.lines.find((x) => x.lineId === id);
    const name = shortName(l ? l.name : id);
    assert.ok(w.holds.some((h) => h.id === id && h.name === name), label + ': ' + id + ' is named as on hold');
    assert.ok(w.text.toLowerCase().includes(name.toLowerCase()), label + ': the notice text names ' + name);
  }
  assert.equal(/ on hold\.$/.test(w.text), held.size > 0, w.text);
  assert.equal(M.costView(data, 'cheapest').wait.text, w.text, 'the gauge carries the notice');
  assert.equal(M.costView(data, 'uk').wait.text, w.text, 'the UK-only basket too');
}

function expectNotes(label, r) {
  const data = prepareData(r);
  const tree = M.buildTree(data);
  const partsDraft = r.parts.meta.status !== 'frozen', toolsDraft = r.tools.meta.status !== 'frozen';
  for (const p of data.design.parts) {
    const c = M.partCard(data, p.partId, tree);
    if (c.price.state === 'bought') assert.equal(c.draft, partsDraft, label + ': ' + p.partId);
    else assert.equal(c.draft, false, label + ': ' + p.partId + ' (' + c.price.state + ')');
  }
  for (const l of r.parts.lines.filter((x) => !x.partIds || !x.partIds.length)) {
    assert.equal(M.lineCard(data, l.lineId).draft, !l.owned && partsDraft, label + ': ' + l.lineId);
  }
  for (const t of r.tools.lines) assert.equal(M.toolCard(data, t.toolId).draft, !t.owned && toolsDraft, label + ': ' + t.toolId);
}

test('the Wait notice uses START-HERE\'s words and names every line on hold (today, forced draft, forced frozen)', () => {
  for (const [label, r] of CASES) expectNotice(label, r);
});

test('every bought line carries the note by its shop link while its list is a draft; owned lines never do', () => {
  for (const [label, r] of CASES) expectNotes(label, r);
});

test('freezing removes the notice and the notes and moves no number', () => {
  const f = prepareData(withStatus('frozen')), d = prepareData(withStatus('draft'));
  assert.equal(M.draftView(f), null);
  assert.equal(M.costView(f, 'cheapest').wait, null);
  assert.equal(M.costView(f, 'cheapest').draft, false);
  assert.equal(M.costView(d, 'cheapest').draft, true);
  for (const k of ['core', 'cam', 'total', 'margin']) assert.equal(M.costView(f, 'cheapest')[k], M.costView(d, 'cheapest')[k], k);
});

test('a list without a status counts as a draft (wait unless it says frozen); no parts.json means no notice', () => {
  const r = withStatus('frozen');
  delete r.parts.meta.status;
  const w = M.draftView(prepareData(r));
  assert.ok(w && w.parts === true && w.tools === false);
  const none = clone(raw); none.parts = null; none.tools = null;
  assert.equal(M.draftView(prepareData(none)), null);
});

test('one line on hold reads "line is on hold", two read "lines are on hold"; a name in capitals keeps them', () => {
  const r = withStatus('draft');
  for (const l of r.parts.lines) l.hold = null;
  if (r.parts.totals) r.parts.totals.holds = [];
  const free = r.parts.lines.filter((l) => !l.owned);
  free[0].name = 'Ball test line (x)'; free[0].hold = { kind: 'data-fix' };
  const one = M.draftView(prepareData(r));
  assert.equal(one.text, 'Wait for the frozen list before you pay: the ball test line line is on hold.');
  free[1].name = 'OLED test line (y)'; free[1].hold = { kind: 'decision' };
  const two = M.draftView(prepareData(r));
  assert.equal(two.text, 'Wait for the frozen list before you pay: the ball test line and OLED test line lines are on hold.');
  for (const l of r.parts.lines) l.hold = null;
  assert.equal(M.draftView(prepareData(r)).text, 'Wait for the frozen list before you pay.', 'no holds: no hold clause');
});
