// Cost gauge (right, top): the basket against the cap, drawn as a steel rule marked in pounds.
// Numbers: app.basketTotals() through ui/model.js costView (parts.json totals; the UK-only basket from scripts/basket.mjs).
// The cap and the design target come from the data (bom-spec.rules); the camera add-on is drawn as a dashed
// segment after the core when it is a separate list, and the tools are shown on their own (outside the cap).
// While parts.json / tools.json is a draft (meta.status not 'frozen') a "Wait" box sits at the top, with the
// words START-HERE uses; it goes away by itself once the list is frozen.

import { h, s, replace, uid } from './dom.js';
import { money, plural } from './format.js';
import { costView, moneyShort } from './model.js';

const W = 300, PADL = 10, PADR = 14;

function ruler(v) {
  const max = v.rulerMax;
  const x = (gbp) => PADL + (Math.max(0, Math.min(max, gbp)) / max) * (W - PADL - PADR);
  const hatch = uid('dr-hatch'), camHatch = uid('dr-camhatch');
  const kids = [
    s('defs', {},
      s('pattern', { id: hatch, width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
        s('rect', { width: 5, height: 5, fill: '#5A1F1C' }), s('rect', { width: 2.2, height: 5, fill: '#E5484D' })),
      s('pattern', { id: camHatch, width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(-45)' },
        s('rect', { width: 1.2, height: 4, fill: '#79A3FF', opacity: 0.55 })))
  ];
  // the steel: a dark bar with tick marks every pound (every 2 when the rule is long)
  kids.push(s('rect', { x: PADL - 6, y: 20, width: W - PADL - PADR + 12, height: 24, rx: 2, class: 'dr-rule__steel' }));
  // pound labels every 10 (every 20 on a long rule), so the 12 px numbers never touch
  const minor = max > 80 ? 2 : 1, label = max > 80 ? 20 : 10;
  for (let g = 0; g <= max + 1e-9; g += minor) {
    const big = g % label === 0, mid = !big && g % 5 === 0;
    kids.push(s('line', { x1: x(g), x2: x(g), y1: 20, y2: 20 + (big ? 10 : mid ? 7 : 4), class: big ? 'dr-rule__tick dr-rule__tick--big' : 'dr-rule__tick' }));
    // the cap's own number is printed in red; a number right next to it is left out so they never collide
    const nearCap = v.cap != null && g !== v.cap && Math.abs(g - v.cap) < label * 0.6;
    if (big && !nearCap) kids.push(s('text', { x: x(g), y: 41, 'text-anchor': g === 0 ? 'start' : 'middle', class: g === v.cap ? 'dr-rule__num dr-rule__num--cap' : 'dr-rule__num' }, '£' + g));
  }
  if (v.cap != null && v.cap % label !== 0) kids.push(s('text', { x: x(v.cap), y: 41, 'text-anchor': 'middle', class: 'dr-rule__num dr-rule__num--cap' }, moneyShort(v.cap)));
  // what is spent: the part the cap applies to, then the camera add-on
  const capped = v.capped ?? 0, cap = v.cap;
  const fillEnd = cap != null ? Math.min(capped, cap) : capped;
  kids.push(s('rect', { x: x(0), y: 6, width: Math.max(0, x(fillEnd) - x(0)), height: 11, class: 'dr-rule__fill', 'data-role': 'fill' }));
  if (cap != null && capped > cap) kids.push(s('rect', { x: x(cap), y: 6, width: x(capped) - x(cap), height: 11, fill: 'url(#' + hatch + ')', 'data-role': 'over' }));
  if (v.separate && v.cam != null && v.core != null && v.cam > 0) {
    kids.push(s('rect', { x: x(v.core), y: 7.5, width: Math.max(1, x(v.core + v.cam) - x(v.core)), height: 8, fill: 'url(#' + camHatch + ')', class: 'dr-rule__cam', 'data-role': 'cam' }));
  }
  if (v.target != null) {
    kids.push(s('path', { d: 'M' + x(v.target) + ' 18 l-3.5 -5 h7 z', class: 'dr-rule__target' }));
  }
  if (cap != null) kids.push(s('line', { x1: x(cap), x2: x(cap), y1: 3, y2: 32, class: 'dr-rule__cap', 'data-role': 'cap-line' }));
  return s('svg', { class: 'dr-rule', viewBox: '0 0 ' + W + ' 46', role: 'img', 'aria-label': ruleLabel(v) }, kids);
}

function ruleLabel(v) {
  const parts = [(v.separate ? 'Core rover ' : 'Total ') + money(v.capped)];
  if (v.cap != null) parts.push((v.margin >= 0 ? money(v.margin) + ' under' : money(-v.margin) + ' over') + ' the ' + moneyShort(v.cap) + ' cap');
  if (v.separate && v.cam != null) parts.push('camera add-on ' + money(v.cam) + ' on its own list');
  return parts.join(', ');
}

function verdict(v) {
  if (v.cap == null || v.margin == null) return h('p', { class: 'dr-cost__verdict' }, 'No cap set in the data.');
  const capT = moneyShort(v.cap);
  if (v.margin >= 0) return h('p', { class: 'dr-cost__verdict dr-is-ok', 'data-role': 'verdict' }, money(v.margin) + ' under the ' + capT + ' cap.');
  return h('p', { class: 'dr-cost__verdict dr-is-over', 'data-role': 'verdict' }, money(-v.margin) + ' over the ' + capT + ' cap.');
}

function line(label, value, role, note) {
  return h('div', { class: 'dr-cost__line', 'data-role': role },
    h('div', { class: 'dr-cost__row' }, h('span', { class: 'dr-cost__label' }, label), h('span', { class: 'dr-num dr-cost__value', 'data-role': role + '-value' }, value)),
    note ? h('p', { class: 'dr-cost__note dr-cost__extra' }, note) : null);
}

/** The "wait before you pay" box while the shopping list is a draft (ui/model.js draftView; gone once frozen). */
export function waitNotice(w, extra = {}) {
  if (!w) return null;
  return h('p', { class: 'dr-wait', role: 'note', 'data-role': 'draft-notice', ...extra },
    h('span', { class: 'dr-wait__tag' }, 'Wait'),
    h('span', { class: 'dr-wait__text' }, h('b', {}, w.title), ' ', w.text));
}

function body(app, v) {
  const capT = v.cap != null ? moneyShort(v.cap) : '';
  const out = [];
  out.push(waitNotice(v.wait));
  out.push(ruler(v));
  out.push(line(v.separate ? 'Core rover' : 'Pip, everything', money(v.capped), 'core',
    v.cappedDeliveryGBP != null ? 'Parts ' + money(v.cappedPartsGBP) + ' plus delivery ' + money(v.cappedDeliveryGBP) + '.' : null));
  out.push(verdict(v));
  if (v.missingCore.length) out.push(h('p', { class: 'dr-cost__warn', 'data-role': 'missing' }, 'No UK shop for: ' + v.missingCore.map((m) => m.name).join(', ') + '. This total leaves them out.'));
  if (v.cam != null) {
    const note = v.separate
      ? (v.total != null ? 'A separate list. With it, the total is ' + money(v.total) + (v.cap != null && v.total > v.cap ? ', over the cap.' : '.') : 'A separate list.')
      : 'Inside the cap, on one list.';
    out.push(line(v.separate ? 'Camera add-on' : 'of which camera add-on', money(v.cam), 'camera', note + (v.missingCamera.length ? ' No UK shop for: ' + v.missingCamera.map((m) => m.name).join(', ') + '.' : '')));
  }
  if (v.tools && v.tools.totalGBP != null) {
    out.push(line('Tools, outside the cap', money(v.tools.totalGBP), 'tools', plural(v.tools.bought, 'tool') + ' to buy' + (v.tools.shop ? ' from ' + v.tools.shop : '') + '.' +
      (v.tools.owned ? ' ' + plural(v.tools.owned, 'item') + ' not included in the price (you may already have ' + (v.tools.owned === 1 ? 'it' : 'them') + ').' : '')));
  }
  const ev = [];
  if (v.source === 'design.cost') ev.push('Design estimate: no shop basket yet' + (v.approximate ? ' (approximate).' : '.'));
  else {
    if (v.basket === 'cheapest') {
      ev.push(v.unverifiedLines.length ? 'Unverified prices: ' + v.unverifiedLines.join(', ') + '. Check them before you buy.' : 'Line prices Verified' + (v.checked ? ' (' + v.checked + ')' : '') + '.');
      if (v.unverifiedDelivery.length) ev.push(v.unverifiedDelivery.join(' and ') + ' delivery is an Unverified allowance.');
    } else {
      ev.push('Verified UK prices only' + (v.checked ? ' (' + v.checked + ')' : '') + '.');
    }
  }
  out.push(h('p', { class: 'dr-cost__evidence dr-cost__extra', 'data-role': 'evidence' }, ev.join(' ')));
  if (v.shops.length) {
    out.push(h('details', { class: 'dr-more dr-cost__extra', 'data-role': 'by-shop' },
      h('summary', {}, 'How this adds up'),
      h('table', { class: 'dr-shops' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Shop'), h('th', { scope: 'col' }, 'Parts'), h('th', { scope: 'col' }, 'Delivery'), h('th', { scope: 'col' }, 'Add-on'))),
        h('tbody', {}, v.shops.map((sh) => h('tr', {},
          h('th', { scope: 'row' }, sh.shop),
          h('td', { class: 'dr-num' }, money(sh.linesGBP)),
          h('td', { class: 'dr-num' }, money(sh.deliveryGBP), sh.deliveryEvidence === 'B' ? h('span', { class: 'dr-quiet', title: 'Unverified allowance' }, '*') : null),
          h('td', { class: 'dr-num' }, sh.cameraGBP ? money(sh.cameraGBP) : '-')))),
      ),
      v.unverifiedDelivery.length ? h('p', { class: 'dr-quiet' }, '* An allowance: the shop page did not show it (Unverified).') : null,
      v.draft ? h('p', { class: 'dr-quiet' }, 'This is the draft basket: re-check every price on the day you order.') : null,
      v.target != null ? h('p', { class: 'dr-quiet' }, 'The small triangle marks the design target of ' + moneyShort(v.target) + (v.underTarget ? ': met.' : ': not met. Pip is designed to the ' + capT + ' cap.')) : null,
      v.note ? h('p', { class: 'dr-quiet' }, v.note) : null
    ));
  }
  return out;
}

export function mountGauge(el, app, ctx = null) {
  const name = uid('dr-basket');
  const radios = {};
  const seg = h('div', { class: 'dr-seg', role: 'radiogroup', 'aria-label': 'Which shops' },
    ['cheapest', 'uk'].map((b) => {
      const input = h('input', { type: 'radio', name, value: b, class: 'dr-seg__input', 'data-basket': b });
      radios[b] = input;
      input.addEventListener('change', () => { if (input.checked) app.state.setBasket(b); });
      return h('label', { class: 'dr-seg__opt', 'data-tip': b === 'cheapest' ? 'AliExpress for modules, UK shops for the rest' : 'Only UK shops (Verified prices)' }, input, h('span', {}, b === 'cheapest' ? 'Cheapest mix' : 'UK-only'));
    }));
  const head = h('div', { class: 'dr-cost__head' }, h('h2', { class: 'dr-h2', id: 'dr-cost-title' }, 'Cost'), seg);
  const box = h('div', { class: 'dr-cost__body' });
  // While a card is open the gauge keeps only its numbers (the notes fold away), so the card's price, label, date
  // and shop link stay above the fold at 1366 x 768. "Show the cost details" brings the notes back.
  let expanded = false;
  const more = h('button', { type: 'button', class: 'dr-linkbtn dr-cost__more', 'data-role': 'cost-more', 'aria-expanded': 'false', hidden: true,
    onclick: () => { expanded = !expanded; compact(); } }, 'Show the cost details');
  const section = h('section', { class: 'dr-cost', 'aria-labelledby': 'dr-cost-title' }, head, box, more);
  el.append(section);
  function compact() {
    const open = !!(ctx && ctx.currentKey());
    if (!open) expanded = false;
    const small = open && !expanded;
    section.classList.toggle('dr-cost--compact', small);
    more.hidden = !open;
    more.textContent = small ? 'Show the cost details' : 'Hide the cost details';
    more.setAttribute('aria-expanded', String(!small));
  }
  function render() {
    const b = app.state.get().basket;
    for (const [k, r] of Object.entries(radios)) r.checked = k === b;
    const v = costView(app.data, b);
    box.setAttribute('data-basket', b);
    replace(box, v ? body(app, v) : h('p', {}, 'No cost data.'));
  }
  const offs = [app.bus.on('basket', render), app.bus.on('select', compact), app.bus.on('ui', (p) => { if (p.keys.includes('line')) compact(); })];
  render();
  compact();
  return { dispose() { offs.forEach((off) => off()); } };
}
