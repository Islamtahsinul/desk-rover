// Toolbar (top): the Pip wordmark, the view presets, Explode (with its slider), Isolate, X-ray and Help.
// Every button goes through core state (state.setView, setExplode, setUi); the pressed state is
// read back from the state, so the 3D view, the keys and the test API always agree with what the buttons show.

import { h, s } from './dom.js';
import { VIEW_LABELS } from './context.js';

const VIEWS = [
  ['home', 'Home view, above the front right (H or Home)'],
  ['front', 'Front view (F)'],
  ['rear', 'Rear view (B)'],
  ['left', 'Left side (L)'],
  ['right', 'Right side (R)'],
  ['top', 'Top view, front at the top (T)'],
  ['under', 'Underside: see the edge sensors (U)']
];

function wordmark(app) {
  // An original mark: a wheel in a drafting circle with its centre lines (no robot face, nothing commercial).
  const mark = s('svg', { class: 'dr-mark', viewBox: '0 0 28 28', width: 28, height: 28, 'aria-hidden': 'true' },
    s('circle', { cx: 14, cy: 14, r: 11, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }),
    s('circle', { cx: 14, cy: 14, r: 4.2, fill: 'currentColor' }),
    s('path', { d: 'M14 1 V7 M14 21 V27 M1 14 H7 M21 14 H27', stroke: 'currentColor', 'stroke-width': 1.1 }));
  return h('div', { class: 'dr-brandbox' }, mark,
    h('div', { class: 'dr-brandtext' },
      h('span', { class: 'dr-brandname' }, 'Pip'),
      h('span', { class: 'dr-brandsub' }, 'DR-1 desk rover')));
}

export function mountToolbar(el, app, ctx) {
  const viewBtns = new Map();
  const views = h('div', { class: 'dr-group', role: 'group', 'aria-label': 'Views' },
    h('span', { class: 'dr-group__label', 'aria-hidden': 'true' }, 'View'),
    VIEWS.map(([name, tip]) => {
      const b = h('button', { type: 'button', class: 'dr-tbtn', 'aria-pressed': 'false', 'data-view': name, 'data-tip': tip, disabled: !ctx.webgl, onclick: () => app.state.setView(name) }, VIEW_LABELS[name]);
      viewBtns.set(name, b);
      return b;
    }));

  const explodeBtn = h('button', { type: 'button', class: 'dr-tbtn dr-tbtn--wide', 'aria-pressed': 'false', 'data-role': 'explode', 'data-tip': 'Explode: pull the parts apart (E)', disabled: !ctx.webgl, onclick: () => ctx.explode.toggle() }, 'Explode');
  const explodeRange = h('input', { type: 'range', class: 'dr-range', min: 0, max: 100, step: 1, value: 0, 'aria-label': 'How far apart', 'data-role': 'explode-range', disabled: !ctx.webgl });
  explodeRange.addEventListener('input', () => { ctx.explode.stop(); app.state.setExplode(Number(explodeRange.value) / 100); });
  const explode = h('div', { class: 'dr-group', role: 'group', 'aria-label': 'Explode' }, explodeBtn, explodeRange);

  // aria-disabled (not disabled) while nothing is selected, so its tooltip can still say why.
  const isoBtn = h('button', { type: 'button', class: 'dr-tbtn', 'aria-pressed': 'false', 'aria-disabled': 'true', 'data-role': 'isolate', 'data-tip': 'Isolate: show the selected part on its own (I)', disabled: !ctx.webgl, onclick: () => ctx.toggleIsolate() }, 'Isolate');
  const xrayBtn = h('button', { type: 'button', class: 'dr-tbtn', 'aria-pressed': 'false', 'data-role': 'xray', 'data-tip': 'X-ray: see through the plywood body (X)', disabled: !ctx.webgl, onclick: () => ctx.toggleXray() }, 'X-ray');
  const tools = h('div', { class: 'dr-group', role: 'group', 'aria-label': 'Show' }, isoBtn, xrayBtn);

  const helpBtn = h('button', { type: 'button', class: 'dr-tbtn dr-tbtn--help', 'aria-haspopup': 'dialog', 'data-role': 'help', 'data-tip': 'How do I...? (?)', onclick: () => app.state.setUi({ help: true }) },
    h('span', { class: 'dr-help-q', 'aria-hidden': 'true' }, '?'), h('span', {}, 'Help'));

  el.append(wordmark(app), views, explode, tools, h('div', { class: 'dr-spacer' }), helpBtn);

  function render() {
    const st = app.state.get();
    for (const [name, b] of viewBtns) b.setAttribute('aria-pressed', String(st.view === name));
    explodeBtn.setAttribute('aria-pressed', String(st.explode >= 0.5));
    const pct = Math.round(st.explode * 100);
    if (Number(explodeRange.value) !== pct) explodeRange.value = String(pct);
    explodeRange.setAttribute('aria-valuetext', pct + '% apart');
    explodeRange.style.setProperty('--v', pct + '%');
    const canIsolate = ctx.webgl && !!(st.ui.isolate || st.selection);
    isoBtn.setAttribute('aria-disabled', String(!canIsolate));
    isoBtn.setAttribute('aria-pressed', String(!!st.ui.isolate));
    isoBtn.setAttribute('data-tip', st.ui.isolate ? 'Show everything again (I)' : st.selection ? 'Isolate: show the selected part on its own (I)' : 'Isolate: select a part first (I)');
    xrayBtn.setAttribute('aria-pressed', String(!!st.ui.xray));
  }
  const offs = ['view', 'explode', 'select'].map((n) => app.bus.on(n, render));
  offs.push(app.bus.on('ui', render));
  render();
  return { dispose() { offs.forEach((off) => off()); } };
}
