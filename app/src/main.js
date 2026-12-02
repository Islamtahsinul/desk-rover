// Entry point (boot order only; the state object and its events live in core/state.js so the UI,
// the 3D input and window.__deskRover all use the same setters - app/CONTRACTS.md section 4).
// Creates the app, lets each area install itself, then starts it. Models first (the 3D provider), UI last
// (panels mount at start, in their `order`).
// The Geometry provider passes through ui/explode.js staggerProvider on its way to core, so the explode comes
// apart in reverse build order (explode.order); t = 0 and t = 1 are unchanged (app/CONTRACTS.md 2.4 and change log).

import './styles/app.css';
import { createApp } from './core/index.js';
import * as models from './models/index.js';
import * as ui from './ui/index.js';
import { staggerProvider } from './ui/explode.js';

const AREAS = [['models', models], ['ui', ui]];

function boot() {
  let app;
  try {
    app = createApp({ root: document.getElementById('dr-app') });
  } catch (e) {
    console.error('[main] the app could not start:', e);
    const p = document.createElement('p');
    p.className = 'dr-fatal';
    p.setAttribute('role', 'alert');
    p.textContent = "Pip's 3D model could not start: " + (e && e.message ? e.message : String(e));
    document.body.prepend(p);
    return;
  }
  const useGeometry = app.useGeometry;
  app.useGeometry = (provider) => useGeometry(staggerProvider(provider, app.data));
  for (const [name, area] of AREAS) {
    try { area.install(app); } catch (e) { console.error('[main] area "' + name + '" failed to install:', e); app.errors.push(name + ': ' + e.message); }
  }
  app.start();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
