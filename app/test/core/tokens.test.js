// core/tokens.js: the CONTRACTS-DATA 0.1 token grammar, and every token in steps.json resolves against the real data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePath, resolvePath, resolveTokens, tokensIn } from '../../src/core/tokens.js';
import { loadRaw } from '../helpers/data.js';

const raw = loadRaw();

test('grammar: keys, indexes, field=value selectors, keys with dashes', () => {
  assert.deepEqual(parsePath('safety.edge.heightMm'), [{ key: 'safety', sel: [] }, { key: 'edge', sel: [] }, { key: 'heightMm', sel: [] }]);
  assert.deepEqual(parsePath('pinMap[signal=CLIFF_FL].gpio'), [{ key: 'pinMap', sel: [{ field: 'signal', value: 'CLIFF_FL' }] }, { key: 'gpio', sel: [] }]);
  assert.deepEqual(parsePath('a[3]'), [{ key: 'a', sel: [{ index: 3 }] }]);
  assert.deepEqual(parsePath('checks.rail-no-load.min')[1], { key: 'rail-no-load', sel: [] });
  for (const bad of ['', 'a..b', 'a.', 'a[', 'a[=x]', '.a', 'a b']) assert.equal(parsePath(bad), null, JSON.stringify(bad));
});

test('resolvePath: numbers and strings only; unknown files, keys and selectors are undefined', () => {
  const files = { design: { x: { y: 6, s: 'ok', o: {} }, list: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] } };
  assert.equal(resolvePath(files, 'design.x.y'), 6);
  assert.equal(resolvePath(files, 'design.x.s'), 'ok');
  assert.equal(resolvePath(files, 'design.x.o'), undefined, 'objects are not printable');
  assert.equal(resolvePath(files, 'design.list[id=b].v'), 2);
  assert.equal(resolvePath(files, 'design.list[1].v'), 2);
  assert.equal(resolvePath(files, 'design.list[id=c].v'), undefined);
  assert.equal(resolvePath(files, 'parts.lines[0].x'), undefined, 'a missing file does not resolve');
  assert.equal(resolvePath(files, 'file.path'), undefined);
});

test('resolveTokens replaces values and marks unresolved ones', () => {
  const files = { design: { a: 4.8 } };
  assert.deepEqual(resolveTokens('min {{design.a}} V, {{design.nope}}', files), { text: 'min 4.8 V, [?]', unresolved: ['design.nope'] });
});

test('every token in every steps.json stage resolves against data/*.json', () => {
  const texts = [];
  for (const st of raw.steps.stages) {
    texts.push(st.title, st.goal, ...(st.before || []), ...(st.steps || []));
    for (const s of st.stop || []) texts.push(s.check, s.how, s.pass, s.fail);
  }
  const all = texts.flatMap(tokensIn);
  assert.ok(all.length > 0, 'the stages use tokens');
  const bad = [];
  for (const t of texts) bad.push(...resolveTokens(t, raw).unresolved);
  // Tokens into parts.json / tools.json can only resolve once scripts/basket.mjs has written them.
  const missingFile = (b) => (b.startsWith('parts.') && !raw.parts) || (b.startsWith('tools.') && !raw.tools);
  assert.deepEqual(bad.filter((b) => !missingFile(b)), []);
});
