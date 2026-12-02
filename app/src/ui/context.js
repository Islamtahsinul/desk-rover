// Shared UI context: one object the panels share (tree, filters, explode animator) and the selection helpers.
// Every change still goes through core state setters (app/CONTRACTS.md section 4):
//  - a design part or wire is THE selection: state.select(id);
//  - a supplies line or a tool has no 3D object, so it is a UI key: state.setUi({ line: 'line:<id>' | 'tool:<id>' }).

import { buildTree } from './model.js';
import { createFilters } from './filters.js';
import { createExplodeAnimator } from './explode.js';

export const VIEW_LABELS = Object.freeze({
  home: 'Home', front: 'Front', rear: 'Rear', left: 'Left', right: 'Right', top: 'Top', under: 'Under', stage: 'Stage camera'
});

export function createContext(app) {
  const tree = buildTree(app.data);
  const ctx = {
    app, tree,
    filters: createFilters(app),
    explode: createExplodeAnimator(app),
    webgl: !!app.host,
    /** The key of what the card shows: 'part:<id>', 'wire:<id>', 'line:<id>', 'tool:<id>' or null. */
    currentKey() {
      const s = app.state.get();
      if (s.selection) return s.selectionKind + ':' + s.selection;
      return s.ui.line || null;
    },
    /** Select by key (null clears everything). */
    selectKey(key) {
      if (!key) { app.state.select(null); app.state.setUi({ line: null }); return true; }
      const i = key.indexOf(':');
      const kind = key.slice(0, i), id = key.slice(i + 1);
      if (kind === 'part' || kind === 'wire') {
        app.state.setUi({ line: null });
        return app.state.select(id);
      }
      if ((kind === 'line' || kind === 'tool') && tree.items.has(key)) {
        app.state.select(null);
        return app.state.setUi({ line: key });
      }
      return false;
    },
    /** Frame a drawn part in the 3D view ("Show me"). */
    showPart(id) {
      if (!app.view || !app.assembly || !app.assembly.partObject(id)) return false;
      return app.view.frameBox(app.assembly.partBox(id));
    },
    /** Isolate a part or wire (null = off). */
    isolate(id) { return app.state.setUi({ isolate: id || null }); },
    toggleIsolate() {
      const s = app.state.get();
      if (s.ui.isolate) return ctx.isolate(null);
      return s.selection ? ctx.isolate(s.selection) : false;
    },
    toggleXray() { return app.state.setUi({ xray: !app.state.get().ui.xray }); }
  };
  return ctx;
}
