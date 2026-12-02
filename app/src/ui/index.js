// UI area entry (app/src/ui/**, app/src/main.js, app/src/styles/**).
// Look: a workbench at night. The panels are the dark bench; the 3D view is the pool of warm task light on the
// light desk, framed like a view on an engineering drawing (view label, true scale bar, numbered balloon callout,
// dashed hidden lines in X-ray). Orange always means selected and blue always means pointed at, in the list and in
// the 3D outlines alike; red is kept for STOP checks and for going over the cap.
//
// Panels (app.registerPanel, app/CONTRACTS.md 3.2): toolbar | parts list (left) | cost gauge + info card (right) |
// build stages (bottom) | drawing layer over the 3D view + help dialog (overlay). All of them work without WebGL;
// the 3D-only controls are switched off then. Data text goes in as text only (ui/dom.js), never as markup.

import { installTooltips } from './tooltip.js';
import { createContext } from './context.js';
import { mountToolbar } from './toolbar.js';
import { mountPartsList } from './parts-list.js';
import { mountGauge } from './gauge.js';
import { mountCard } from './card.js';
import { mountSteps } from './steps.js';
import { mountOverlay3d } from './overlay3d.js';
import { mountHelp } from './help.js';
import { installShortcuts } from './shortcuts.js';
import { unionBoxes, splitRef } from '../core/coords.js';

export function install(app) {
  const ctx = createContext(app);

  app.registerPanel('toolbar', { slot: 'toolbar', order: 10, mount: (el) => mountToolbar(el, app, ctx) });
  app.registerPanel('parts', { slot: 'left', order: 10, mount: (el) => mountPartsList(el, app, ctx) });
  app.registerPanel('cost', { slot: 'right', order: 10, mount: (el) => mountGauge(el, app, ctx) });
  app.registerPanel('card', { slot: 'right', order: 20, mount: (el) => mountCard(el, app, ctx) });
  app.registerPanel('steps', { slot: 'bottom', order: 10, mount: (el) => mountSteps(el, app, ctx) });
  app.registerPanel('sheet', { slot: 'overlay', order: 10, mount: (el) => mountOverlay3d(el, app, ctx) });
  app.registerPanel('help', { slot: 'overlay', order: 20, mount: (el) => mountHelp(el, app, ctx) });

  installTooltips(app.dom.slots.overlay);
  installShortcuts(app, ctx);

  // ---- Isolate and X-ray: apply the display filters and move the camera to what is isolated ----
  let viewBefore = null;
  function frameIsolated(id) {
    if (!app.view || !app.assembly) return;
    let box = null;
    if (app.data.partById.has(id)) box = app.assembly.partObject(id) ? app.assembly.partBox(id) : null;
    else {
      const w = app.data.wireById.get(id);
      if (w) box = unionBoxes([splitRef(w.from), splitRef(w.to)].map((r) => (r && app.assembly.partObject(r.partId) ? app.assembly.partBox(r.partId) : null)));
    }
    if (box) app.view.frameBox(box);
  }
  app.bus.on('ui', (p) => {
    if (!p.keys.includes('isolate') && !p.keys.includes('xray')) return;
    ctx.filters.apply();
    if (p.keys.includes('isolate') && app.view) {
      const id = p.ui.isolate;
      if (id) {
        const v = app.state.get().view;
        if (viewBefore === null && v) viewBefore = v;
        frameIsolated(id);
      } else if (viewBefore) {
        const back = viewBefore;
        viewBefore = null;
        app.state.setView(back);
      }
    }
  });
  // Isolate follows the selection: picking another part (in the list or the card) isolates that one instead.
  // Clearing the selection (a click on empty space) keeps the isolated part on screen.
  app.bus.on('select', (p) => {
    const iso = app.state.get().ui.isolate;
    if (iso && p.id && p.id !== iso) ctx.isolate(p.id);
  });
}
