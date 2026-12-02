// Parts list (left): every design part grouped by subsystem, then supplies and tools.
// One Tab stop: the list is an ARIA tree that keeps focus on itself (aria-activedescendant).
//   Up / Down: previous / next row (a part row selects that part, so the card and the 3D outline follow).
//   Right: open a group, or go into it.  Left: back to the group, or close it.  Home / End: first / last row.
//   Enter or Space: open/close a group, or select the row.
// Mouse: click selects; pointing at a part row hovers it in 3D (blue outline), like pointing at it in the view.
// Rows show the find number (the same number as the 3D balloon), the short name and the stage it is fitted in;
// rows for parts not fitted yet at the current stage are dimmed, and the ones fitted at this stage are marked New.

import { h, s } from './dom.js';
import { money } from './format.js';
import { lineCard, toolCard } from './model.js';

export function mountPartsList(el, app, ctx) {
  const { tree } = ctx;
  const drawnCount = app.data.drawnParts.length;
  const offCount = app.data.design.parts.length - drawnCount;
  const title = h('h2', { class: 'dr-h2', id: 'dr-parts-title' }, 'Parts');
  const count = h('p', { class: 'dr-parts__count' }, drawnCount + ' on Pip, ' + offCount + ' off it');
  const list = h('ul', { class: 'dr-tree', role: 'tree', tabindex: '0', 'aria-labelledby': 'dr-parts-title', 'aria-describedby': 'dr-parts-keys' });
  const keysHint = h('p', { class: 'dr-sr', id: 'dr-parts-keys' }, 'Use the arrow keys to move through the parts. Each part you land on is selected.');

  /** key -> { li, row, item, group } */
  const rows = new Map();
  /** group id -> { li, sub, open } */
  const groups = new Map();
  const order = []; // every row key, groups and items, in DOM order

  const chevron = () => s('svg', { class: 'dr-tree__chev', viewBox: '0 0 10 10', width: 10, height: 10, 'aria-hidden': 'true' }, s('path', { d: 'M3 1.5 L7 5 L3 8.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }));

  function priceTag(card) {
    if (!card || !card.price) return null;
    if (card.price.state === 'owned') return h('span', { class: 'dr-tag dr-tag--own', title: 'Not included in the price: you may already have one' }, 'Extra');
    if (card.price.state === 'bought') return h('span', { class: 'dr-tree__price' }, money(card.price.lineGBP));
    return null;
  }

  for (const g of tree.groups) {
    const gkey = 'group:' + g.id;
    const gid = 'dr-ti-' + gkey.replace(/[^a-z0-9-]/gi, '-');
    const li = h('li', { class: 'dr-tree__group', role: 'treeitem', id: gid, 'aria-level': '1', 'aria-expanded': 'true', 'data-key': gkey, 'data-group': g.id });
    const head = h('div', { class: 'dr-tree__ghead' },
      chevron(),
      h('span', { class: 'dr-tree__glabel' }, g.label),
      h('span', { class: 'dr-tree__ggloss' }, g.gloss),
      h('span', { class: 'dr-tree__gcount', 'aria-label': g.items.length + ' rows' }, String(g.items.length))
    );
    const sub = h('ul', { class: 'dr-tree__items', role: 'group' });
    li.append(head, sub);
    list.append(li);
    groups.set(g.id, { li, sub, open: true, head });
    rows.set(gkey, { li, row: head, group: g.id, isGroup: true });
    order.push(gkey);

    for (const it of g.items) {
      const id = 'dr-ti-' + it.key.replace(/[^a-z0-9-]/gi, '-');
      const extra = [];
      if (it.kind === 'part') {
        if (it.owned) extra.push(h('span', { class: 'dr-tag dr-tag--own', title: 'Not included in the price: you may already have one' }, 'Extra'));
        else if (it.cameraAddOn) extra.push(h('span', { class: 'dr-tag dr-tag--cam' }, 'Add-on'));
        else if (it.virtual) extra.push(h('span', { class: 'dr-tag' }, 'Splice'));
        if (!it.onRover) extra.push(h('span', { class: 'dr-tag dr-tag--off' }, 'Off Pip'));
        if (it.stage != null) extra.push(h('span', { class: 'dr-tree__stage', 'aria-label': 'stage ' + it.stage }, String(it.stage)));
      } else if (it.kind === 'line') {
        const t = priceTag(lineCard(app.data, it.id));
        if (t) extra.push(t);
      } else if (it.kind === 'tool') {
        const t = priceTag(toolCard(app.data, it.id));
        if (t) extra.push(t);
      }
      const li2 = h('li', { class: 'dr-tree__item', role: 'treeitem', id, 'aria-level': '2', 'aria-selected': 'false', 'data-key': it.key, 'data-kind': it.kind, 'data-id': it.id, 'data-tip': it.name.length > 34 ? it.name : null },
        it.kind === 'part' ? h('span', { class: 'dr-findno', 'aria-hidden': 'true' }, String(it.findNo)) : h('span', { class: 'dr-findno dr-findno--none', 'aria-hidden': 'true' }),
        h('span', { class: 'dr-tree__name' }, it.shortName),
        h('span', { class: 'dr-tree__extra' }, extra)
      );
      li2.setAttribute('aria-label', (it.kind === 'part' ? 'Item ' + it.findNo + ': ' : '') + it.name + (it.stage != null ? ', stage ' + it.stage : '') + (it.owned ? ', not included in the price' : '') + (it.cameraAddOn ? ', camera add-on' : '') + (it.kind === 'part' && !it.onRover ? ', not on Pip' : ''));
      sub.append(li2);
      rows.set(it.key, { li: li2, row: li2, item: it, group: g.id, isGroup: false });
      order.push(it.key);
    }
  }

  el.append(h('div', { class: 'dr-parts__head' }, title, count), keysHint, list);

  // ---- active row (keyboard focus inside the tree) ----
  let active = null;
  const visibleKeys = () => order.filter((k) => { const r = rows.get(k); return r.isGroup || groups.get(r.group).open; });
  function setActive(key, { scroll = true } = {}) {
    if (!rows.has(key)) return;
    if (active && rows.has(active)) rows.get(active).li.classList.remove('dr-is-active');
    active = key;
    const r = rows.get(key);
    r.li.classList.add('dr-is-active');
    list.setAttribute('aria-activedescendant', r.li.id);
    if (scroll) (r.isGroup ? r.row : r.li).scrollIntoView({ block: 'nearest' });
  }
  function setOpen(gid, open) {
    const g = groups.get(gid);
    if (!g || g.open === open) return;
    g.open = open;
    g.li.setAttribute('aria-expanded', String(open));
    g.sub.hidden = !open;
    if (!open && active && rows.get(active).group === gid && !rows.get(active).isGroup) setActive('group:' + gid);
  }
  function choose(key) {
    const r = rows.get(key);
    if (!r) return;
    if (r.isGroup) { setOpen(r.group, !groups.get(r.group).open); return; }
    ctx.selectKey(key);
  }

  list.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const vis = visibleKeys();
    if (!vis.length) return;
    const cur = active && vis.includes(active) ? active : null;
    const i = cur ? vis.indexOf(cur) : -1;
    let next = null, handled = true;
    const r = cur ? rows.get(cur) : null;
    switch (e.key) {
      case 'ArrowDown': next = vis[Math.min(vis.length - 1, i + 1)]; break;
      case 'ArrowUp': next = i < 0 ? vis[0] : vis[Math.max(0, i - 1)]; break;
      case 'Home': next = vis[0]; break;
      case 'End': next = vis[vis.length - 1]; break;
      case 'ArrowRight':
        if (r && r.isGroup) { if (!groups.get(r.group).open) setOpen(r.group, true); else next = vis[i + 1]; }
        break;
      case 'ArrowLeft':
        if (r && r.isGroup) setOpen(r.group, false);
        else if (r) next = 'group:' + r.group;
        break;
      case 'Enter': case ' ': if (cur) choose(cur); else if (vis[0]) setActive(vis[0]); break;
      default: handled = false;
    }
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation(); // the 3D view must not also turn on these arrow keys
    if (next && next !== cur) {
      setActive(next);
      if (!rows.get(next).isGroup) ctx.selectKey(next); // selection follows focus on part, supply and tool rows
    }
  });
  list.addEventListener('focus', () => {
    if (!active) setActive(ctx.currentKey() && rows.has(ctx.currentKey()) ? ctx.currentKey() : order[0], { scroll: false });
  });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('[data-key]');
    if (!li || !list.contains(li)) return;
    const key = li.getAttribute('data-key');
    setActive(key, { scroll: false });
    choose(key);
  });

  // Pointing at a part row hovers it in 3D (and clears when the pointer leaves the list).
  let hovering = null;
  list.addEventListener('pointerover', (e) => {
    const li = e.target.closest('.dr-tree__item');
    const key = li ? li.getAttribute('data-key') : null;
    if (key === hovering) return;
    hovering = key;
    if (key && key.startsWith('part:')) app.state.hover(key.slice(5));
    else app.state.hover(null);
  });
  list.addEventListener('pointerleave', () => { if (hovering) { hovering = null; app.state.hover(null); } });

  // ---- reflect the state ----
  let selectedKey = null, hoverKey = null;
  function showSelection() {
    const key = ctx.currentKey();
    if (selectedKey && rows.has(selectedKey)) { const r = rows.get(selectedKey); r.li.classList.remove('dr-is-selected'); r.li.setAttribute('aria-selected', 'false'); }
    selectedKey = key && rows.has(key) ? key : null;
    if (!selectedKey) return;
    const r = rows.get(selectedKey);
    setOpen(r.group, true);
    r.li.classList.add('dr-is-selected');
    r.li.setAttribute('aria-selected', 'true');
    setActive(selectedKey);
  }
  function showHover() {
    const st = app.state.get();
    const key = st.hover && st.hoverKind === 'part' ? 'part:' + st.hover : null;
    if (hoverKey && rows.has(hoverKey)) rows.get(hoverKey).li.classList.remove('dr-is-hover');
    hoverKey = key && rows.has(key) ? key : null;
    if (hoverKey) rows.get(hoverKey).li.classList.add('dr-is-hover');
  }
  function showStep() {
    const step = app.state.get().step;
    for (const r of rows.values()) {
      if (r.isGroup || r.item.kind !== 'part' || r.item.stage == null) continue;
      r.li.classList.toggle('dr-is-future', r.item.stage > step);
      r.li.classList.toggle('dr-is-new', r.item.stage === step);
    }
  }
  const offs = [
    app.bus.on('select', showSelection),
    app.bus.on('ui', (p) => { if (p.keys.includes('line')) showSelection(); }),
    app.bus.on('hover', showHover),
    app.bus.on('step', showStep)
  ];
  showSelection(); showHover(); showStep();
  return { dispose() { offs.forEach((off) => off()); } };
}
