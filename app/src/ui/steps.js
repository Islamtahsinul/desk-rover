// Build stages (bottom): a slider over the steps.json stages, the stage title and its one-line goal, and a drawer
// with the stage's steps and its red STOP checks. All stage text goes through app.resolveText, so
// every number in it comes from the data ({{tokens}}). Moving the slider sets state.step: core then shows only the
// parts and wires fitted up to that stage.

import { h, replace, uid } from './dom.js';
import { stageView, fittedCounts } from './model.js';
import { plural } from './format.js';

export function mountSteps(el, app, ctx) {
  const d = app.data;
  const resolve = (t) => app.resolveText(t).text;
  const span = Math.max(1, d.lastStep - d.firstStep);
  const sliderId = uid('dr-stage');

  const slider = h('input', {
    type: 'range', id: sliderId, class: 'dr-rail__input', min: d.firstStep, max: d.lastStep, step: 1, value: app.state.get().step,
    'aria-label': 'Build stage', 'data-role': 'stage-slider'
  });
  slider.addEventListener('input', () => app.state.setStep(Number(slider.value)));
  slider.addEventListener('change', () => app.state.setStep(Number(slider.value)));

  const marks = h('div', { class: 'dr-rail__marks', 'aria-hidden': 'true' },
    d.stages.map((st) => h('button', {
      type: 'button', tabindex: '-1', class: 'dr-rail__mark', 'data-n': st.n, 'data-tip': 'Stage ' + st.n + ': ' + st.title,
      style: '--f:' + ((st.n - d.firstStep) / span).toFixed(4), onclick: () => app.state.setStep(st.n)
    }, String(st.n))));

  const prev = h('button', { type: 'button', class: 'dr-iconbtn', 'aria-label': 'Previous stage', 'data-tip': 'Previous stage ([)', 'data-role': 'prev', onclick: () => app.state.setStep(app.state.get().step - 1) }, '‹');
  const next = h('button', { type: 'button', class: 'dr-iconbtn', 'aria-label': 'Next stage', 'data-tip': 'Next stage (])', 'data-role': 'next', onclick: () => app.state.setStep(app.state.get().step + 1) }, '›');
  const rail = h('div', { class: 'dr-rail' },
    h('label', { class: 'dr-rail__label', for: sliderId }, 'Build stage'),
    h('div', { class: 'dr-rail__track' }, prev, h('div', { class: 'dr-rail__slider' }, slider, marks), next));

  const num = h('span', { class: 'dr-stage__n', 'data-role': 'stage-n' });
  const title = h('h2', { class: 'dr-stage__title', 'data-role': 'stage-title' });
  const time = h('span', { class: 'dr-stage__time', 'data-role': 'stage-time' });
  const goal = h('p', { class: 'dr-stage__goal', 'data-role': 'stage-goal' });
  const added = h('p', { class: 'dr-stage__added', 'data-role': 'stage-added' });
  const camBtn = h('button', { type: 'button', class: 'dr-btn', 'data-role': 'stage-camera', 'aria-pressed': 'false', 'data-tip': 'Look from this stage\'s camera (S)', disabled: !ctx.webgl, onclick: () => app.state.setView('stage') }, 'Stage camera');
  const drawerId = uid('dr-drawer');
  const moreBtn = h('button', { type: 'button', class: 'dr-btn dr-btn--stop', 'aria-expanded': 'false', 'aria-controls': drawerId, 'data-role': 'stage-more', onclick: () => app.state.setUi({ stepsOpen: !app.state.get().ui.stepsOpen }) });
  const text = h('div', { class: 'dr-stage' },
    h('div', { class: 'dr-stage__line' }, num, title, time),
    goal,
    h('div', { class: 'dr-stage__foot' }, added, h('p', { class: 'dr-stage__btns' }, camBtn, moreBtn)));

  const drawer = h('div', { class: 'dr-drawer', id: drawerId, hidden: true, 'data-role': 'stage-drawer' });
  el.append(h('div', { class: 'dr-steps' }, rail, text), drawer);

  function renderDrawer(v) {
    const stopBoxes = v.stops.map((st) => h('section', { class: 'dr-stop', 'data-stop': st.id },
      h('h4', { class: 'dr-stop__head' }, h('span', { class: 'dr-stop__chip' }, 'STOP'), h('span', {}, st.check)),
      h('dl', { class: 'dr-stop__dl' },
        h('dt', {}, 'How'), h('dd', {}, st.how),
        h('dt', {}, 'Pass'), h('dd', {}, st.pass),
        h('dt', {}, 'Fail'), h('dd', {}, st.fail))));
    replace(drawer,
      h('div', { class: 'dr-drawer__col dr-drawer__col--steps' },
        v.before.length ? [h('h3', { class: 'dr-h3' }, 'Before you start'), h('ul', { class: 'dr-before' }, v.before.map((b) => h('li', {}, b)))] : null,
        h('h3', { class: 'dr-h3' }, 'Steps'),
        h('ol', { class: 'dr-steplist', 'data-role': 'steps' }, v.steps.map((t) => h('li', {}, t))),
        v.tools.length ? h('p', { class: 'dr-quiet' }, 'Tools: ' + v.tools.join(', ') + '.') : null),
      h('div', { class: 'dr-drawer__col dr-drawer__col--stops' },
        h('h3', { class: 'dr-h3' }, 'STOP checks: do these before you go on'),
        h('div', { class: 'dr-stops', 'data-role': 'stops' }, stopBoxes)));
  }

  function render() {
    const st = app.state.get();
    const v = stageView(d, st.step, resolve);
    if (!v) return;
    slider.value = String(st.step);
    slider.setAttribute('aria-valuetext', 'Stage ' + v.n + ': ' + v.title);
    for (const m of marks.children) {
      const n = Number(m.getAttribute('data-n'));
      m.classList.toggle('dr-is-current', n === st.step);
      m.classList.toggle('dr-is-done', n < st.step);
    }
    prev.disabled = v.first;
    next.disabled = v.last;
    num.textContent = 'Stage ' + v.n;
    title.textContent = v.title;
    time.textContent = v.time ? 'about ' + v.time : '';
    goal.textContent = v.goal;
    const c = fittedCounts(d, st.step);
    added.textContent = (v.partsAdded || v.wiresAdded
      ? 'New here: ' + plural(v.partsAdded, 'part') + ', ' + plural(v.wiresAdded, 'wire') + '.'
      : 'Nothing new is fitted at this stage.') + ' On Pip now: ' + c.parts + ' of ' + d.drawnParts.length + ' parts.';
    moreBtn.textContent = 'Steps (' + v.steps.length + ') and STOP checks (' + v.stops.length + ')';
    const open = !!st.ui.stepsOpen;
    moreBtn.setAttribute('aria-expanded', String(open));
    drawer.hidden = !open;
    if (open) renderDrawer(v);
    camBtn.setAttribute('aria-pressed', String(st.view === 'stage'));
  }
  const offs = [
    app.bus.on('step', render), app.bus.on('view', render),
    app.bus.on('ui', (p) => { if (p.keys.includes('stepsOpen')) render(); })
  ];
  render();
  return { dispose() { offs.forEach((off) => off()); } };
}
