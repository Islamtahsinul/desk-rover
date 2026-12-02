// Event bus: tiny synchronous pub/sub.
// Event names and payloads: app/CONTRACTS.md section 4 ("Events").
// A listener that throws is reported to console.error and never stops the other listeners.

/**
 * @typedef {object} Bus
 * @property {(name: string, fn: (payload: any) => void) => () => void} on   Returns an unsubscribe function.
 * @property {(name: string, fn: (payload: any) => void) => () => void} once
 * @property {(name: string, fn: (payload: any) => void) => void} off
 * @property {(name: string, payload?: any) => void} emit
 * @property {(name: string) => number} count  Number of listeners (for tests and leak checks).
 */

/** @returns {Bus} */
export function createBus() {
  /** @type {Map<string, Set<Function>>} */
  const map = new Map();

  function on(name, fn) {
    if (typeof fn !== 'function') throw new TypeError('bus.on needs a function for "' + name + '"');
    let set = map.get(name);
    if (!set) map.set(name, (set = new Set()));
    set.add(fn);
    return () => off(name, fn);
  }

  function off(name, fn) {
    const set = map.get(name);
    if (set) set.delete(fn);
  }

  function once(name, fn) {
    const un = on(name, (p) => { un(); fn(p); });
    return un;
  }

  function emit(name, payload) {
    const set = map.get(name);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (err) { console.error('[bus] listener for "' + name + '" failed:', err); }
    }
  }

  function count(name) { const s = map.get(name); return s ? s.size : 0; }

  return { on, once, off, emit, count };
}
