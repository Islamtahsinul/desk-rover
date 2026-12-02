// Explode: the animated assembled <-> exploded move, and its choreography.
//
// staggerProvider(provider, data): main.js wraps the Geometry provider once, before core sees it, so the parts come
// apart in reverse build order (the last-fitted parts lift off first, the base plate last) and go back together in
// build order. Only the timing between t = 0 and t = 1 changes: at t = 0 every offset is [0, 0, 0] and at t = 1
// every part is at explode.dir x explode.distMm, exactly as the contract tests check (app/CONTRACTS.md 2.4).
// A provider that staggers by itself sets `staggered: true` and is left alone.
//
// createExplodeAnimator(app): drives state.setExplode over about a second (instant under automation and with
// reduced motion, like the camera), and stops when the person drags the explode slider.

import { instantMotion } from '../views/motion.js';

/** Share of the explode time used to stagger the start of each stage's parts (0 = all together). */
export const STAGGER_SPREAD = 0.45;
const ANIM_MS = 1100;

const orderOf = (p) => (p && p.explode && Number.isInteger(p.explode.order) ? p.explode.order : null);
const smooth = (u) => u * u * (3 - 2 * u);

/** Local explode amount of a part for the global amount t (0..1), staggered by explode.order. */
export function staggeredT(order, t, minOrder, maxOrder, spread = STAGGER_SPREAD) {
  const k = Math.max(0, Math.min(1, Number(t) || 0));
  if (!(k > 0)) return 0;
  if (k >= 1) return 1;
  const share = maxOrder > minOrder && Number.isInteger(order) ? (maxOrder - order) / (maxOrder - minOrder) : 0;
  const u = Math.max(0, Math.min(1, (k - share * spread) / (1 - spread)));
  return smooth(u);
}

export function staggerProvider(provider, data) {
  if (!provider || provider.staggered === true || typeof provider.explodeOffset !== 'function') return provider;
  const orders = data.drawnParts.map(orderOf).filter(Number.isInteger);
  if (!orders.length) return provider;
  const minO = Math.min(...orders), maxO = Math.max(...orders);
  const inner = provider.explodeOffset;
  return Object.freeze({
    ...provider,
    explodeOffset(part, t) {
      const k = Math.max(0, Math.min(1, Number(t) || 0));
      return inner.call(provider, part, staggeredT(orderOf(part), k, minO, maxO));
    },
    staggered: true,
    staggeredBy: 'ui/explode.js'
  });
}

export function createExplodeAnimator(app) {
  let raf = 0;
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; }
  /** Move the explode amount to `target` (0..1), animated unless motion should be instant. */
  function to(target) {
    stop();
    const goal = Math.max(0, Math.min(1, target));
    const from = app.state.get().explode;
    if (instantMotion() || from === goal || typeof requestAnimationFrame !== 'function') { app.state.setExplode(goal); return; }
    const dur = ANIM_MS * Math.abs(goal - from);
    const t0 = performance.now();
    const step = (now) => {
      const u = Math.min(1, (now - t0) / dur);
      app.state.setExplode(from + (goal - from) * u);
      raf = u < 1 ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
  }
  return {
    to, stop,
    /** Assembled -> exploded, or back. */
    toggle() { to(app.state.get().explode >= 0.5 ? 0 : 1); },
    get running() { return !!raf; }
  };
}
