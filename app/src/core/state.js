// The app's one small state object. Pure (no DOM, no three.js); node tests import it.
// Every change goes through a setter here (the UI panels, the 3D input and window.__deskRover all call the same
// setters), and each real change emits ONE bus event named after the field (app/CONTRACTS.md section 4):
//   select {id, kind, prev}   hover {id, kind, prev}   explode {value, prev}   step {n, prev}
//   basket {name, prev}       view {name, prev, by}    ui {ui, keys}
// A setter returns true when the value is valid (applied, or already the current value) and false when refused.
// Setting the current value again emits nothing.

export const VIEW_NAMES = Object.freeze(['home', 'front', 'rear', 'left', 'right', 'top', 'under', 'stage']);

/**
 * @param {{bus: import('./bus.js').Bus, kindOf: (id:string) => ('part'|'wire'|null), firstStep: number, lastStep: number,
 *          baskets: readonly string[], views?: readonly string[]}} opts
 */
export function createState({ bus, kindOf, firstStep, lastStep, baskets, views = VIEW_NAMES }) {
  const s = {
    selection: null, selectionKind: null,
    hover: null, hoverKind: null,
    explode: 0,
    step: lastStep,           // the finished rover: every part is shown
    basket: baskets[0],
    view: 'home',             // a preset name, or null once the person moves the camera themselves ("free")
    ui: {}
  };

  const emit = (name, payload) => { if (bus) bus.emit(name, payload); };

  function pick(field, kindField, event, id) {
    if (id === undefined) id = null;
    if (id !== null) {
      const kind = typeof id === 'string' ? kindOf(id) : null;
      if (!kind) return false;
      if (s[field] === id) return true;
      const prev = s[field];
      s[field] = id; s[kindField] = kind;
      emit(event, { id, kind, prev });
      return true;
    }
    if (s[field] === null) return true;
    const prev = s[field];
    s[field] = null; s[kindField] = null;
    emit(event, { id: null, kind: null, prev });
    return true;
  }

  return {
    /** A JSON-safe copy of the whole state. */
    get() { return { ...s, ui: { ...s.ui } }; },
    /** Select a part or wire by id (null clears). Unknown ids are refused. */
    select: (id) => pick('selection', 'selectionKind', 'select', id),
    /** Hover a part or wire by id (null clears). The 3D view calls it on pointer move. */
    hover: (id) => pick('hover', 'hoverKind', 'hover', id),
    /** Explode amount 0 (assembled) .. 1 (fully apart). Numbers are clamped; anything else is refused. */
    setExplode(t) {
      if (typeof t !== 'number' || !Number.isFinite(t)) return false;
      const v = Math.max(0, Math.min(1, t));
      if (v === s.explode) return true;
      const prev = s.explode;
      s.explode = v;
      emit('explode', { value: v, prev });
      return true;
    },
    /** Build stage n (steps.json `n`, firstStep..lastStep): parts and wires added up to that stage are shown. */
    setStep(n) {
      if (!Number.isInteger(n) || n < firstStep || n > lastStep) return false;
      if (n === s.step) return true;
      const prev = s.step;
      s.step = n;
      emit('step', { n, prev });
      return true;
    },
    /** Gauge basket: one of `baskets` ('cheapest' | 'uk'). */
    setBasket(name) {
      if (!baskets.includes(name)) return false;
      if (name === s.basket) return true;
      const prev = s.basket;
      s.basket = name;
      emit('basket', { name, prev });
      return true;
    },
    /**
     * Camera preset by name (VIEW_NAMES; 'stage' = the current stage's camera from steps.json), or null = free camera
     * (the orbit view sets null, by: 'user', when the person drags or zooms). Asking for the current preset again
     * re-emits so the camera returns to it after a manual move.
     */
    setView(name, by = 'api') {
      if (name !== null && !views.includes(name)) return false;
      const prev = s.view;
      if (name === null && prev === null) return true;
      s.view = name;
      emit('view', { name, prev, by });
      return true;
    },
    /** UI-only keys (panel open/closed and similar). patch is shallow-merged; emits 'ui' with the changed keys. */
    setUi(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
      const keys = Object.keys(patch).filter((k) => s.ui[k] !== patch[k]);
      if (!keys.length) return true;
      s.ui = { ...s.ui, ...patch };
      emit('ui', { ui: { ...s.ui }, keys });
      return true;
    }
  };
}
