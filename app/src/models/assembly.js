// Explode and step data from design.json and steps.json (kept simple on purpose):
// the explode is LINEAR along explode.dir and does not stagger, because core's node
// scene test and the smoke test read it at t = 0.5 and t = 1, and ui/explode.js adds the choreography (no
// `staggered` flag here). Rules: app/CONTRACTS.md 2.4; tests: test/core/geometry-contract.test.js and
// test/models/assembly.test.js. Pure: no three.js, no DOM.

/**
 * Explode offset [dx, dy, dz] (mm, DATA frame) of a part at explode amount t (0 = assembled, 1 = fully apart):
 * the part moves along design.json explode.dir by explode.distMm * t.
 */
export function explodeOffset(part, t) {
  const e = part && part.explode;
  const k = Math.max(0, Math.min(1, Number(t) || 0));
  if (!e || !Array.isArray(e.dir) || !(k > 0)) return [0, 0, 0];
  const d = (Number(e.distMm) || 0) * k;
  return [e.dir[0] * d, e.dir[1] * d, e.dir[2] * d];
}

/** Stage n in which a part is fitted: design.json explode.order (equals the steps.json stage that lists it). */
export function partStage(part) {
  const n = part && part.explode ? part.explode.order : null;
  return Number.isInteger(n) ? n : null;
}

/** Stage n in which a wire is fitted: wiring.json connection.stage (equals the stage whose wiresAdded lists it). */
export function wireStage(conn) {
  const n = conn ? conn.stage : null;
  return Number.isInteger(n) ? n : null;
}

/**
 * What changes at each stage, for the steps panel and QA: [{ n, id, title, partsAdded, wiresAdded }] where the id
 * lists come from steps.json, cross-checked against explode.order / connection.stage (mismatches in `problems`).
 */
export function stageSummary(design, wiring, steps) {
  const problems = [];
  const out = steps.stages.map((s) => ({ n: s.n, id: s.id, title: s.title, partsAdded: [...(s.partsAdded || [])], wiresAdded: [...(s.wiresAdded || [])] }));
  const byN = new Map(out.map((s) => [s.n, s]));
  for (const p of design.parts) {
    const n = partStage(p);
    if (n == null) continue;
    const s = byN.get(n);
    if (!s || !s.partsAdded.includes(p.partId)) problems.push('part ' + p.partId + ' has explode.order ' + n + ' but stage ' + n + ' does not list it');
  }
  for (const c of wiring.connections) {
    const n = wireStage(c);
    if (n == null) continue;
    const s = byN.get(n);
    if (!s || !s.wiresAdded.includes(c.id)) problems.push('wire ' + c.id + ' has stage ' + n + ' but stage ' + n + ' does not list it');
  }
  return { stages: out, problems };
}
