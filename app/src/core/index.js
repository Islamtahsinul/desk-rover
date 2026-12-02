// App bootstrap.
// createApp() wires the bus, the bundled data, the state object, the renderer host, the scene assembly, the orbit
// view, input and the test API. main.js then calls models.install(app) and ui.install(app), then
// app.start(). The `app` object is the ONE thing each area receives; its members are listed in app/CONTRACTS.md.

import { createBus } from './bus.js';
import { RAW_DATA } from './data-bundle.js';
import { prepareData, basketTotals, idKind, stageAt, BASKETS } from './data.js';
import { createState, VIEW_NAMES } from './state.js';
import { createRendererHost, webglAvailable, NO_3D_MESSAGE } from './renderer.js';
import { createAssembly } from './scene.js';
import { createInput, routeKeys } from './input.js';
import { installTestApi } from './testapi.js';
import { disposeObject3D, markShared } from './dispose.js';
import * as coords from './coords.js';
import { resolveTokens } from './tokens.js';
import { createOrbitView } from '../views/orbit.js';

export const APP_VERSION = '0.2.0';
/** index.html slots (data-slot="..."): panels mount into these. */
export const SLOTS = Object.freeze(['toolbar', 'left', 'viewport', 'right', 'bottom', 'overlay']);

/**
 * @param {{root: HTMLElement, raw?: object, webgl?: boolean}} opts  root holds the [data-slot] elements.
 */
export function createApp({ root, raw = RAW_DATA, webgl = webglAvailable() }) {
  const errors = [];
  window.addEventListener('error', (e) => errors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.message) || e.reason)));

  const slots = {};
  for (const s of SLOTS) {
    slots[s] = root.querySelector('[data-slot="' + s + '"]');
    if (!slots[s]) throw new Error('index.html is missing the "' + s + '" slot');
  }

  const bus = createBus();
  const data = prepareData(raw);
  const state = createState({ bus, kindOf: (id) => idKind(data, id), firstStep: data.firstStep, lastStep: data.lastStep, baskets: BASKETS, views: VIEW_NAMES });

  let host = null;
  if (webgl) {
    try { host = createRendererHost(slots.viewport, bus); } catch (e) { console.error('[core] WebGL renderer failed:', e); host = null; }
  }

  const panels = [];
  const app = {
    version: APP_VERSION,
    bus, data, state, host, errors,
    dom: { root, slots },
    coords,
    viewNames: VIEW_NAMES, baskets: BASKETS,
    /** Gauge totals for a basket (default: the current one). See core/data.js basketTotals. */
    basketTotals: (which) => basketTotals(data, which || state.get().basket),
    /** steps.json stage for step n (default: the current step). */
    stage: (n) => stageAt(data, n === undefined ? state.get().step : n),
    /** Stage text with its {{tokens}} filled from data (core/tokens.js): { text, unresolved[] }. */
    resolveText: (text) => resolveTokens(text, data),
    dispose: { disposeObject3D, markShared },
    assembly: host ? createAssembly({ host, data, state, errors, bus }) : null,
    view: null,
    input: null,
    /** Window key routing without WebGL (core/input.js routeKeys); with WebGL it lives inside app.input. */
    keys: null,
    started: false,
    /** Geometry: register the provider (app/CONTRACTS.md section 2). Call once, before start(). */
    useGeometry(provider) {
      if (!app.assembly) return false; // no WebGL: nothing is drawn, the provider is not needed
      app.assembly.setProvider(provider);
      return true;
    },
    /** UI: register a panel. spec = { slot, order?, mount(el, app) -> { dispose?() } | void }. */
    registerPanel(name, spec) {
      if (app.started) throw new Error('registerPanel("' + name + '") after start()');
      if (!spec || typeof spec.mount !== 'function') throw new Error('panel "' + name + '" needs a mount(el, app) function');
      if (!SLOTS.includes(spec.slot) || spec.slot === 'viewport') throw new Error('panel "' + name + '": slot must be one of ' + SLOTS.filter((s) => s !== 'viewport').join(', '));
      if (panels.some((p) => p.name === name)) throw new Error('panel "' + name + '" is registered twice');
      panels.push({ name, ...spec });
    },
    panels: () => panels.map((p) => ({ name: p.name, slot: p.slot, order: p.order ?? 100 }))
  };

  /** Mount panels, build the scene, start the view and the render loop, then set ready. */
  app.start = function start() {
    if (app.started) return;
    app.started = true;

    for (const p of [...panels].sort((a, b) => (a.order ?? 100) - (b.order ?? 100))) {
      const el = document.createElement('div');
      el.className = 'dr-panel dr-panel--' + p.name;
      el.dataset.panel = p.name;
      slots[p.slot].appendChild(el);
      try { p.mounted = p.mount(el, app) || null; } catch (e) { console.error('[core] panel "' + p.name + '" failed to mount:', e); errors.push('panel ' + p.name + ': ' + e.message); el.textContent = 'This part of the screen failed to load.'; }
    }

    const api = installTestApi(app);

    if (!host) {
      const msg = document.createElement('div');
      msg.className = 'dr-no3d';
      msg.setAttribute('role', 'alert');
      msg.textContent = NO_3D_MESSAGE;
      slots.viewport.appendChild(msg);
      // No 3D view, but the keyboard still reaches the UI's shortcuts (stages 0-9, [ ], ?, Esc) through the bus.
      app.keys = routeKeys(app, null);
      api.ready = true;
      document.documentElement.dataset.ready = 'true';
      bus.emit('ready', { webgl: false });
      return;
    }

    app.assembly.build();
    app.view = createOrbitView(app);
    host.setCamera(app.view.getCamera());
    app.view.activate();
    app.input = createInput(app, app.view);

    bus.on('explode', () => { app.assembly.apply(); app.view.onExplode(); });
    bus.on('step', () => { app.assembly.apply(); app.view.onStep(); });
    bus.on('select', () => app.assembly.updateHighlights());
    bus.on('hover', () => app.assembly.updateHighlights());
    bus.on('view', (p) => app.view.onView(p));
    bus.on('resize', () => app.view.onResize());
    bus.on('context:restored', () => { app.assembly.apply(); });

    host.onFrame((info) => {
      try { return app.view.frame(info); } catch (e) { console.error('[core] view frame failed:', e); return false; }
    });

    const offReady = bus.on('rendered', () => {
      offReady();
      api.ready = true;
      document.documentElement.dataset.ready = 'true';
      bus.emit('ready', { webgl: true });
    });
    host.start();
  };

  return app;
}
