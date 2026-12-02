// Info card (right): what the selected part, wire, supply or tool is, what it costs and where to buy it.
// All text and numbers come from data/*.json through ui/model.js; data text goes in as text only.
// Shop links open in a new tab (target=_blank, rel="noopener noreferrer"); only https: addresses become links.

import { h, s, replace } from './dom.js';
import { plural } from './format.js';
import { partCard, wireCard, lineCard, toolCard, DRAFT_NOTE, DRAFT_NOTE_SHORT } from './model.js';

const BADGE = {
  V: 'dr-badge dr-badge--ok', B: 'dr-badge dr-badge--warn', X: 'dr-badge dr-badge--warn', owned: 'dr-badge dr-badge--own'
};

/** Inline swatch colour from wiring.json: data text is untrusted, so only a plain hex colour is used. */
const swatchStyle = (hex) => (typeof hex === 'string' && /^#[0-9a-f]{3,8}$/i.test(hex) ? 'background:' + hex : null);

function badge(cls, text, extra = {}) { return h('span', { class: cls, ...extra }, text); }

function row(label, ...value) {
  const v = value.flat().filter((x) => x != null && x !== '');
  if (!v.length) return null;
  return h('div', { class: 'dr-dl__row' }, h('dt', {}, label), h('dd', {}, v));
}

function shopLink(url, shop, cls = 'dr-link') {
  if (!url) return null;
  // "Open the Kitronik page", but "Open The Pi Hut page" (no "the The")
  const name = shop ? (/^the\s/i.test(shop) ? shop : 'the ' + shop) : 'the shop';
  return h('a', { class: cls, href: url, target: '_blank', rel: 'noopener noreferrer', 'data-role': 'shop-link' },
    'Open ' + name + ' page',
    h('span', { class: 'dr-sr' }, ' (opens in a new tab)'));
}

function details(summary, kids, attrs = {}) {
  const k = kids.flat().filter(Boolean);
  if (!k.length) return null;
  return h('details', { class: 'dr-more', ...attrs }, h('summary', {}, summary), h('div', { class: 'dr-more__body' }, k));
}

/** Price block: line price, unit, packs, shop, variant, checked date, label badge and link. */
function priceBlock(card, basket) {
  const p = card.price;
  if (!p) return null;
  if (p.state === 'owned') {
    return h('section', { class: 'dr-price dr-price--own', 'data-role': 'price', 'data-evidence': 'owned' },
      h('h3', { class: 'dr-h3' }, 'Price'),
      h('p', { class: 'dr-price__big' }, 'Not included'),
      h('p', { class: 'dr-quiet' }, 'Not included in the price (you may already have it).'));
  }
  if (p.state === 'virtual') {
    return h('section', { class: 'dr-price', 'data-role': 'price', 'data-evidence': 'none' },
      h('h3', { class: 'dr-h3' }, 'Price'),
      h('p', { class: 'dr-quiet' }, 'A soldered joint you make yourself: nothing to buy.'));
  }
  if (p.state === 'not-set') {
    return h('section', { class: 'dr-price', 'data-role': 'price', 'data-evidence': 'none' },
      h('h3', { class: 'dr-h3' }, 'Price'), h('p', { class: 'dr-quiet' }, 'Price not set yet.'));
  }
  if (p.state === 'missing') {
    return h('section', { class: 'dr-price', 'data-role': 'price', 'data-evidence': 'none' },
      h('h3', { class: 'dr-h3' }, 'Price'), h('p', { class: 'dr-quiet' }, 'Not on the shopping list yet.'));
  }
  const unitLine = p.unitText && p.packs != null
    ? p.unitText + ' x ' + plural(p.packs, 'pack') + (p.packQty != null ? ' of ' + p.packQty : '')
    : null;
  // The four things you need to buy it come first (price + label, date + shop, link); the detail rows follow.
  return h('section', { class: 'dr-price', 'data-role': 'price', 'data-evidence': p.evidence || '', 'data-price-gbp': p.lineGBP ?? '', 'data-url': p.url || '' },
    h('h3', { class: 'dr-h3' }, basket === 'uk' ? 'Price in the cheapest mix' : 'Price'),
    h('p', { class: 'dr-price__big' },
      h('span', {}, h('span', { class: 'dr-num', 'data-role': 'line-price' }, p.lineText), h('span', { class: 'dr-price__for' }, ' for this line')),
      badge(BADGE[p.evidence] || 'dr-badge dr-badge--warn', p.label, { 'data-role': 'evidence' })),
    h('p', { class: 'dr-price__meta' },
      'Checked ', h('span', { 'data-role': 'checked' }, p.checkedText || 'date not recorded'),
      p.shop ? [' at ', h('span', { 'data-role': 'shop' }, p.shop)] : null, '.',
      p.evidence === 'V' ? null : ' Check it before you buy.'),
    draftNote(card, !!card.hold), // a held line already says "wait" above: the short form is enough
    shopLink(p.url, p.shop),
    h('dl', { class: 'dr-dl dr-price__more' },
      row('Unit', unitLine ? h('span', { 'data-role': 'unit' }, unitLine) : null),
      row('Option', p.variant))
  );
}

/** Next to a shop link while the list is a draft: the same words as START-HERE's "Wait" box. */
function draftNote(card, short = false) {
  if (!card.draft) return null;
  return h('p', { class: 'dr-draftnote', 'data-role': 'draft-note' },
    h('span', { class: 'dr-wait__tag' }, 'Wait'), ' ', short ? DRAFT_NOTE_SHORT : DRAFT_NOTE);
}

function ukBlock(card, basket) {
  const u = card.uk;
  if (!u) return null;
  if (u.none) {
    return h('section', { class: 'dr-uk', 'data-role': 'uk' }, h('h3', { class: 'dr-h3' }, 'UK-only option'),
      h('p', { class: 'dr-quiet' }, 'No UK shop found that meets the spec.'));
  }
  const delivered = u.deliveredText ? h('span', {}, ', ' + u.deliveredText + ' with its own delivery') : null;
  return h('section', { class: 'dr-uk' + (basket === 'uk' ? ' dr-is-current' : ''), 'data-role': 'uk', 'data-price-gbp': u.priceGBP },
    h('h3', { class: 'dr-h3' }, u.same ? 'UK-only option (same shop)' : 'UK-only option'),
    h('p', {}, h('span', { 'data-role': 'uk-shop' }, u.shop || ''), ': ', h('span', { class: 'dr-num', 'data-role': 'uk-price' }, u.priceText), delivered, '.'),
    h('p', { class: 'dr-price__badges' }, badge(BADGE[u.evidence] || 'dr-badge dr-badge--warn', u.label), u.checkedText ? h('span', { class: 'dr-quiet' }, ' Checked ' + u.checkedText + '.') : null),
    u.same || !u.url ? null : draftNote(card, true),
    u.same ? null : shopLink(u.url, u.shop)
  );
}

function headBlock(card, kindLabel) {
  const badges = [];
  if (card.owned) badges.push(badge('dr-badge dr-badge--own', 'Not included', { 'data-role': 'owned' }));
  if (card.cameraAddOn) badges.push(badge('dr-badge dr-badge--cam', 'Camera add-on', { 'data-role': 'camera-addon' }));
  if (card.kind === 'part' && !card.onRover) badges.push(badge('dr-badge', 'Not on Pip'));
  if (card.kind === 'tool') badges.push(badge('dr-badge', 'Tool, outside the cap'));
  return h('header', { class: 'dr-card__head' },
    card.findNo != null ? h('span', { class: 'dr-balloon', 'aria-hidden': 'true' }, String(card.findNo)) : null,
    h('div', { class: 'dr-card__titles' },
      h('p', { class: 'dr-card__kind' }, kindLabel),
      h('h2', { class: 'dr-card__name', 'data-role': 'name' }, card.name)),
    badges.length ? h('p', { class: 'dr-card__badges' }, badges) : null
  );
}

function actions(app, ctx, card) {
  const btns = [];
  if (ctx.webgl && card.kind === 'part' && card.drawn) {
    btns.push(h('button', { class: 'dr-btn', type: 'button', 'data-role': 'show-me', onclick: () => ctx.showPart(card.id) }, 'Show me'));
  }
  if (ctx.webgl && (card.kind === 'part' ? card.drawn : card.kind === 'wire' && card.drawn)) {
    const on = app.state.get().ui.isolate === card.id;
    btns.push(h('button', { class: 'dr-btn', type: 'button', 'aria-pressed': String(on), 'data-role': 'isolate', onclick: () => ctx.isolate(on ? null : card.id) }, on ? 'Show everything' : 'Isolate'));
  }
  if (card.stage && card.stage.n !== app.state.get().step) {
    btns.push(h('button', { class: 'dr-btn', type: 'button', 'data-role': 'go-stage', onclick: () => app.state.setStep(card.stage.n) }, 'Go to stage ' + card.stage.n));
  }
  return btns.length ? h('p', { class: 'dr-card__actions' }, btns) : null;
}

function partBody(app, ctx, card, basket) {
  const st = app.state.get();
  const fittedNote = card.stage
    ? (card.stage.n > st.step ? h('p', { class: 'dr-note' }, 'Not on Pip yet: it is fitted in stage ' + card.stage.n + ', ' + card.stage.title + '.') : null)
    : null;
  const hidden = ctx.webgl && card.drawn && !ctx.filters.passes(card.id) ? h('p', { class: 'dr-note' }, 'Hidden by X-ray. Switch X-ray off to see it.') : null;
  const where = card.kind === 'part' && !card.onRover
    ? h('p', { class: 'dr-note' }, card.subsystem === 'bench' ? 'Not on Pip: it stays on your bench.' : 'Not on Pip: a spare or bench part.')
    : null;
  return [
    headBlock(card, card.subsystemLabel + (card.stage ? ', stage ' + card.stage.n : '')),
    card.hold ? h('p', { class: 'dr-hold', role: 'note', 'data-role': 'hold' }, card.hold.text) : null,
    // what it costs and where to buy it first (above the fold at 1366 x 768), then what it does
    priceBlock(card, basket),
    card.line ? h('p', { class: 'dr-qty', 'data-role': 'qty' }, 'You need ' + card.line.qty + (card.line.partIds.length > 1 ? ' on this line (this part is one of them).' : '.')) : null,
    fittedNote, hidden, where,
    card.whatItDoes ? h('section', {}, h('h3', { class: 'dr-h3' }, 'What it does'), h('p', { 'data-role': 'what' }, card.whatItDoes)) : null,
    card.keySpec ? h('section', {}, h('h3', { class: 'dr-h3' }, 'Key spec'), h('p', { 'data-role': 'spec' }, card.keySpec)) : null,
    ukBlock(card, basket),
    actions(app, ctx, card),
    h('section', {}, h('h3', { class: 'dr-h3' }, 'This part'),
      h('dl', { class: 'dr-dl' },
        row('Size', card.size ? [h('span', { 'data-role': 'size' }, card.size), ' ', badge('dr-badge dr-badge--plain', card.sizeSource, { 'data-role': 'size-source' })] : null),
        row('Mass', card.mass ? [card.mass, ' ', badge('dr-badge dr-badge--plain', card.massSource)] : null),
        row('Made of', card.material),
        row('Fitted', card.stage ? 'Stage ' + card.stage.n + ': ' + card.stage.title : null),
        row('Mount', card.mount),
        row('Notes', card.notes)
      )),
    card.wires.length ? details('Wires to this part (' + card.wires.length + ')', [
      h('ul', { class: 'dr-wirelist' }, card.wires.map((w) => h('li', {},
        h('button', { class: 'dr-linkbtn', type: 'button', 'data-wire': w.id, onclick: () => ctx.selectKey('wire:' + w.id) },
          h('span', { class: 'dr-swatch', style: swatchStyle(w.colourHex), 'aria-hidden': 'true' }), w.label))))
    ]) : null,
    details('Buyer\'s notes (' + (card.flags.length + (card.lineNotes ? 1 : 0)) + ')', [
      card.lineNotes ? h('p', {}, card.lineNotes) : null,
      card.flags.length ? h('ul', { class: 'dr-flags' }, card.flags.map((f) => h('li', {}, f))) : null
    ])
  ];
}

function wireBody(app, ctx, card) {
  const end = (e) => [e.partName, e.pinLabel ? ' (' + e.pinLabel + ')' : ''].join('');
  const title = (card.colour && card.colour !== 'none' ? card.colour.charAt(0).toUpperCase() + card.colour.slice(1) + ' wire' : 'Wire') + ': ' + end(card.from) + ' to ' + end(card.to);
  const st = app.state.get();
  return [
    headBlock({ ...card, name: title, findNo: null }, 'Wire' + (card.stage ? ', stage ' + card.stage.n : '')),
    card.stage && card.stage.n > st.step ? h('p', { class: 'dr-note' }, 'Not fitted yet: it goes in at stage ' + card.stage.n + ', ' + card.stage.title + '.') : null,
    h('dl', { class: 'dr-dl' },
      row('From', h('span', { 'data-role': 'from' }, end(card.from))),
      row('To', h('span', { 'data-role': 'to' }, end(card.to))),
      row('Kind', card.kindLabel),
      row('Colour', card.colour ? [h('span', { class: 'dr-swatch', style: swatchStyle(card.colourHex), 'aria-hidden': 'true' }), ' ', h('span', { 'data-role': 'colour' }, card.colour)] : null),
      row('Net', card.net ? [h('span', { 'data-role': 'net' }, card.net), card.netKindLabel ? ', ' + card.netKindLabel.toLowerCase() : ''] : null),
      row('Carries', card.netDescription),
      row('Length', card.length ? [h('span', { 'data-role': 'length' }, card.length), card.run ? ' (route about ' + card.run + ')' : ''] : null),
      row('Wire', card.gauge),
      row('Paper tag', card.tag ? h('span', { 'data-role': 'tag' }, card.tag) : null),
      row('Fitted', card.stage ? 'Stage ' + card.stage.n + ': ' + card.stage.title : null),
      row('Positions', card.positions ? Object.entries(card.positions).map(([k, v]) => k + ': ' + v).join(', ') : null),
      row('Note', card.note)
    ),
    h('p', { class: 'dr-card__actions' },
      card.from.partId && app.data.partById.has(card.from.partId) ? h('button', { class: 'dr-btn', type: 'button', onclick: () => ctx.selectKey('part:' + card.from.partId) }, 'Open ' + card.from.partName) : null,
      card.to.partId && app.data.partById.has(card.to.partId) ? h('button', { class: 'dr-btn', type: 'button', onclick: () => ctx.selectKey('part:' + card.to.partId) }, 'Open ' + card.to.partName) : null),
    actions(app, ctx, card)
  ];
}

function lineBody(app, ctx, card, basket) {
  const kind = card.kind === 'tool' ? 'Tool' : 'Supplies';
  return [
    headBlock(card, kind),
    card.hold ? h('p', { class: 'dr-hold', role: 'note', 'data-role': 'hold' }, card.hold.text) : null,
    priceBlock(card, basket),
    h('p', { class: 'dr-qty', 'data-role': 'qty' }, 'You need ' + card.qty + '.' + (card.kind === 'tool' && card.neededFrom ? ' First used in stage ' + card.neededFrom.n + ', ' + card.neededFrom.title + '.' : '')),
    card.whatItDoes ? h('section', {}, h('h3', { class: 'dr-h3' }, 'What it does'), h('p', { 'data-role': 'what' }, card.whatItDoes)) : null,
    card.keySpec ? h('section', {}, h('h3', { class: 'dr-h3' }, 'Key spec'), h('p', { 'data-role': 'spec' }, card.keySpec)) : null,
    ukBlock(card, basket),
    details('Buyer\'s notes (' + (card.flags.length + (card.lineNotes ? 1 : 0)) + ')', [
      card.lineNotes ? h('p', {}, card.lineNotes) : null,
      card.flags.length ? h('ul', { class: 'dr-flags' }, card.flags.map((f) => h('li', {}, f))) : null
    ])
  ];
}

function emptyBody(app, ctx) {
  const d = app.data;
  return [
    h('div', { class: 'dr-card__empty' },
      s('svg', { class: 'dr-card__emptyart', viewBox: '0 0 120 64', width: 120, height: 64, 'aria-hidden': 'true' },
        s('circle', { cx: 22, cy: 40, r: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }),
        s('path', { d: 'M28 34 L64 14', stroke: 'currentColor', 'stroke-width': 1.2, fill: 'none' }),
        s('circle', { cx: 28, cy: 34, r: 2, fill: 'currentColor' }),
        s('text', { x: 22, y: 44.5, 'text-anchor': 'middle', 'font-size': 13, fill: 'currentColor' }, '?'),
        s('rect', { x: 64, y: 6, width: 52, height: 16, rx: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2 })),
      h('h2', { class: 'dr-card__name' }, 'Pick a part'),
      h('p', {}, ctx.webgl ? 'Click any part of Pip, or choose one from the list on the left.' : 'Choose a part from the list on the left.'),
      h('p', {}, 'Its card shows what it does, what it costs and where to buy it.'),
      h('p', { class: 'dr-quiet' }, d.drawnParts.length + ' parts and ' + d.tubeWires.length + ' wires are drawn. ' + (d.design.parts.length - d.drawnParts.length) + ' more stay off Pip.'))
  ];
}

export function mountCard(el, app, ctx) {
  const box = h('article', { class: 'dr-card', 'aria-label': 'Selected part', tabindex: '-1' });
  el.append(box);
  let lastKey = undefined;
  function render(force) {
    const key = ctx.currentKey();
    const basket = app.state.get().basket;
    const sig = key + '|' + basket + '|' + app.state.get().step + '|' + (app.state.get().ui.isolate || '') + '|' + !!app.state.get().ui.xray;
    if (!force && sig === lastKey) return;
    const sameItem = lastKey !== undefined && String(key) === lastKey.split('|')[0];
    const keepScroll = sameItem ? el.scrollTop : 0;
    lastKey = sig;
    let body = null, card = null;
    if (key) {
      const i = key.indexOf(':');
      const kind = key.slice(0, i), id = key.slice(i + 1);
      if (kind === 'part') { card = partCard(app.data, id, ctx.tree); body = card && partBody(app, ctx, card, basket); }
      else if (kind === 'wire') { card = wireCard(app.data, id); body = card && wireBody(app, ctx, card); }
      else if (kind === 'line') { card = lineCard(app.data, id); body = card && lineBody(app, ctx, card, basket); }
      else if (kind === 'tool') { card = toolCard(app.data, id); body = card && lineBody(app, ctx, card, basket); }
    }
    // Keyboard users keep their place: if focus was on a control in the card, focus its new twin afterwards.
    const had = box.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = had ? [had.getAttribute('data-role'), had.getAttribute('data-wire'), had.textContent] : null;
    const openMore = sameItem ? [...box.querySelectorAll('details[open] > summary')].map((x) => x.textContent) : [];
    box.setAttribute('data-kind', card ? card.kind : 'none');
    box.setAttribute('data-id', card ? card.id : '');
    box.setAttribute('data-line-id', card && card.line ? card.line.lineId : card && (card.kind === 'line' || card.kind === 'tool') ? card.id : '');
    replace(box, card ? body : emptyBody(app, ctx));
    for (const sm of box.querySelectorAll('details > summary')) if (openMore.includes(sm.textContent)) sm.parentElement.open = true;
    el.scrollTop = keepScroll;
    if (focusKey) {
      const twin = sameItem ? [...box.querySelectorAll('button, a, summary')].find((e) =>
        (focusKey[0] && e.getAttribute('data-role') === focusKey[0]) || (focusKey[1] && e.getAttribute('data-wire') === focusKey[1]) || (!focusKey[0] && !focusKey[1] && e.textContent === focusKey[2])) : null;
      (twin || box).focus({ preventScroll: true }); // else the new card itself, so Tab carries on from here
    }
  }
  const offs = ['select', 'basket', 'step'].map((n) => app.bus.on(n, () => render()));
  offs.push(app.bus.on('ui', (p) => { if (p.keys.some((k) => k === 'line' || k === 'isolate' || k === 'xray')) render(); }));
  render(true);
  return { dispose() { offs.forEach((off) => off()); } };
}
