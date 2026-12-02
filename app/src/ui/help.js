// Help ("How do I...?") dialog (overlay). Opens with the Help button or "?", closes with Esc or
// the Close button, keeps keyboard focus inside while open and gives it back to whatever had it before.
// Numbers in the text (the cap) come from the data.

import { h, focusables } from './dom.js';
import { capText, draftView } from './model.js';

const KEYS = [
  ['Drag', 'Turn Pip round'], ['Right-drag or Shift + drag', 'Slide the view'], ['Wheel', 'Zoom towards the pointer'],
  ['Click', 'Select a part'], ['Double-click', 'Zoom to that part'],
  ['Arrow keys', 'Turn (when the 3D view has focus)'], ['+ and -', 'Zoom'], ['Home or H', 'Home view'],
  ['F B L R T U', 'Front, back, left, right, top, underside'], ['S', 'Stage camera'],
  ['E', 'Explode'], ['I', 'Isolate'], ['X', 'X-ray'], ['0 to 9, [ and ]', 'Go to a build stage'], ['Esc', 'Clear the selection'], ['?', 'This help']
];

function faq(app) {
  const cap = capText(app.data);
  const wait = draftView(app.data);
  return [
    ['look all round Pip?', 'Drag in the 3D view. Scroll to zoom. Press Home to go back to the start.'],
    ['find out what a part is?', 'Point at it to see its name. Click it: the card on the right says what it does, what it costs and where to buy it.'],
    ['see one part on its own?', 'Select it, then press Isolate (or I). Press it again to see everything.'],
    ['see inside the body?', 'Press X-ray (or X). The plywood plates turn into dashed outlines, like hidden lines on a drawing.'],
    ['see the edge sensors?', 'Press Under (or U). You look up at Pip from below the desk.'],
    ['see how Pip comes apart?', 'Press Explode (or E), or drag the slider next to it.'],
    ['follow the build?', 'Drag the build stage slider at the bottom, or press 0 to 9. Pip shows only the parts fitted by that stage. Open "Steps and STOP checks" for the stage\'s steps and its red STOP checks.'],
    ['check the cost?', 'The rule on the right shows the core rover against the ' + cap + ' cap. The camera add-on and the tools are shown on their own. Switch between the cheapest mix and UK-only shops. While a card is open, the panel keeps only the totals: press "Show the cost details" for the rest.'],
    wait ? ['know when to buy?', 'Not yet. The orange Wait box means the list is still a draft. ' + wait.text] : null,
    ['read the price labels?', 'Verified price: seen on the shop page on the date shown. Unverified price: from a search card or a "from" price, so check it before you buy. Not included: not in the price (you may already have it).'],
    ['read the sizes?', 'Measured or Stated: from a ruler, a datasheet or the shop page. Estimate: a best guess until you measure the part.']
  ];
}

export function mountHelp(el, app) {
  const titleId = 'dr-help-title';
  const closeBtn = h('button', { type: 'button', class: 'dr-btn', 'data-role': 'help-close', onclick: () => close() }, 'Close');
  const dialog = h('div', { class: 'dr-help', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' },
    h('header', { class: 'dr-help__head' }, h('h2', { class: 'dr-help__title', id: titleId }, 'How do I...'), closeBtn),
    h('div', { class: 'dr-help__body' },
      h('dl', { class: 'dr-faq' }, faq(app).filter(Boolean).map(([q, a]) => [h('dt', {}, '...' + q), h('dd', {}, a)])),
      h('section', { class: 'dr-help__keys' },
        h('h3', { class: 'dr-h3' }, 'Mouse and keys'),
        h('table', { class: 'dr-keys' }, h('tbody', {}, KEYS.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, v))))))),
    h('footer', { class: 'dr-help__foot' },
      h('p', { 'data-role': 'about' }, 'About: Pip 3D model ' + app.version + ', data rev ' + app.data.rev),
      h('p', { class: 'dr-quiet' }, 'Pip (DR-1) desk rover. This file works offline and sends nothing anywhere.')));
  const backdrop = h('div', { class: 'dr-help__backdrop', hidden: true }, dialog);
  el.append(backdrop);
  backdrop.addEventListener('pointerdown', (e) => { if (e.target === backdrop) close(); });

  let returnTo = null;
  function open() {
    if (!backdrop.hidden) return;
    returnTo = document.activeElement;
    backdrop.hidden = false;
    closeBtn.focus();
  }
  function close() {
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    if (app.state.get().ui.help) app.state.setUi({ help: false });
    const back = returnTo && document.contains(returnTo) ? returnTo : document.querySelector('[data-role="help"]');
    if (back && back.focus) back.focus();
  }
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') {
      const f = focusables(dialog);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    e.stopPropagation(); // keys inside the dialog never turn the 3D view or trigger shortcuts
  });
  const off = app.bus.on('ui', (p) => { if (p.keys.includes('help')) (app.state.get().ui.help ? open : close)(); });
  return { dispose() { off(); } };
}
