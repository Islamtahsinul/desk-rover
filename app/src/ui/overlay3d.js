// Drawing-sheet layer over the 3D view (overlay slot; never takes a click).
//  - Balloon callout for the selection: a leader line from the part to a numbered balloon (the parts-list find
//    number) and its name, as on an assembly drawing. Follows the part on every drawn frame.
//  - Hover tag: the name of the part or wire under the pointer (or of the list row being pointed at).
//  - View label and a scale bar that is true at the centre of the view, plus chips for Explode / X-ray / Isolate.
//  - A hint when nothing is fitted yet at the current stage.
// Everything here has pointer-events: none, so clicks always reach the 3D canvas underneath.

import * as THREE from 'three';
import { h, s } from './dom.js';
import { shortName } from './format.js';
import { VIEW_LABELS } from './context.js';
import { wireCard } from './model.js';

const NICE_MM = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

export function mountOverlay3d(el, app, ctx) {
  el.classList.add('dr-sheet');
  if (!app.host) { el.hidden = true; return null; }
  const vpEl = app.dom.slots.viewport;
  const leader = s('line', { class: 'dr-callout__leader' });
  const dot = s('circle', { class: 'dr-callout__dot', r: 2.6 });
  const svg = s('svg', { class: 'dr-callout__svg', width: '100%', height: '100%', 'aria-hidden': 'true' }, leader, dot);
  const balloonNo = h('span', { class: 'dr-balloon dr-balloon--big' });
  const balloonName = h('span', { class: 'dr-callout__name' });
  const balloon = h('div', { class: 'dr-callout', hidden: true, 'data-role': 'callout' }, balloonNo, balloonName);
  const hoverTag = h('div', { class: 'dr-hovertag', hidden: true, 'data-role': 'hover-tag' });
  const viewName = h('span', { class: 'dr-viewlabel__name', 'data-role': 'view-label' });
  const scaleLine = s('path', { class: 'dr-scale__bar' });
  const scaleSvg = s('svg', { class: 'dr-scale__svg', width: 140, height: 12, 'aria-hidden': 'true' }, scaleLine);
  const scaleText = h('span', { class: 'dr-scale__text', 'data-role': 'scale' });
  const chips = h('div', { class: 'dr-chips', 'data-role': 'chips' });
  const hint = h('p', { class: 'dr-emptyhint', hidden: true, 'data-role': 'empty-hint' });
  const label = h('div', { class: 'dr-viewlabel' }, viewName, h('span', { class: 'dr-scale' }, scaleSvg, scaleText), chips);
  el.append(svg, balloon, hoverTag, label, hint);

  // ---- keep this layer exactly over the viewport ----
  let W = 1, H = 1;
  function place() {
    const r = vpEl.getBoundingClientRect();
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    el.style.left = r.left + 'px'; el.style.top = r.top + 'px';
    el.style.width = W + 'px'; el.style.height = H + 'px';
  }
  const ro = new ResizeObserver(() => { place(); update(); });
  ro.observe(vpEl);
  window.addEventListener('resize', place);
  place();

  // ---- projection (three.js display space -> px inside the viewport) ----
  const cam = () => (app.view && app.view.getCamera ? app.view.getCamera() : app.host.camera);
  const v = new THREE.Vector3(), box = new THREE.Box3();
  function toPx(world) {
    const p = world.clone().project(cam());
    if (!(p.z >= -1 && p.z <= 1)) return null;
    return { x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H };
  }
  function anchorOf(id, kind) {
    if (!app.assembly || !app.assembly.isShown(id) || !ctx.filters.passes(id)) return null;
    if (kind === 'part') {
      const g = app.assembly.partObject(id);
      if (!g) return null;
      g.updateWorldMatrix(true, false);
      return toPx(g.localToWorld(v.set(0, 0, 0)));
    }
    const o = app.assembly.wireObject(id);
    if (!o) return null;
    box.setFromObject(o);
    return box.isEmpty() ? null : toPx(box.getCenter(v));
  }
  const nameOf = (id, kind) => {
    if (kind === 'part') { const p = app.data.partById.get(id); return p ? shortName(p.name) : id; }
    const c = wireCard(app.data, id);
    if (!c) return id;
    const col = c.colour && c.colour !== 'none' ? c.colour.charAt(0).toUpperCase() + c.colour.slice(1) + ' wire: ' : 'Wire: ';
    return col + c.from.partName + ' to ' + c.to.partName;
  };

  // ---- the selection balloon ----
  function updateCallout() {
    const st = app.state.get();
    const id = st.selection, kind = st.selectionKind;
    const a = id && !app.host.isContextLost() ? anchorOf(id, kind) : null;
    const onScreen = a && a.x > -4 && a.x < W + 4 && a.y > -4 && a.y < H + 4;
    if (!onScreen) { balloon.hidden = true; leader.style.display = 'none'; dot.style.display = 'none'; return; }
    const cx = W / 2, cy = H * 0.48;
    let dx = a.x - cx, dy = a.y - cy;
    const len = Math.hypot(dx, dy);
    if (len < 24) { dx = 0.7; dy = -0.7; } else { dx /= len; dy /= len; }
    if (dy > -0.25) dy = -0.25; // balloons sit above or beside the part, never under the wheels
    const k = Math.hypot(dx, dy); dx /= k; dy /= k;
    const reach = 74;
    const bx = Math.max(26, Math.min(W - 26, a.x + dx * reach));
    const by = Math.max(26, Math.min(H - 70, a.y + dy * reach));
    const n = kind === 'part' ? ctx.tree.findNo.get(id) : null;
    balloonNo.textContent = n != null ? String(n) : 'W';
    balloonName.textContent = nameOf(id, kind);
    balloon.hidden = false;
    balloon.classList.toggle('dr-callout--left', bx < a.x);
    balloon.style.transform = 'translate(' + Math.round(bx) + 'px,' + Math.round(by) + 'px)';
    // leader: from the part to the edge of the balloon circle (radius 13)
    const ex = bx - a.x, ey = by - a.y, el2 = Math.hypot(ex, ey) || 1;
    leader.setAttribute('x1', a.x.toFixed(1)); leader.setAttribute('y1', a.y.toFixed(1));
    leader.setAttribute('x2', (bx - (ex / el2) * 13).toFixed(1)); leader.setAttribute('y2', (by - (ey / el2) * 13).toFixed(1));
    dot.setAttribute('cx', a.x.toFixed(1)); dot.setAttribute('cy', a.y.toFixed(1));
    leader.style.display = ''; dot.style.display = '';
    balloon.setAttribute('data-x', a.x.toFixed(1)); balloon.setAttribute('data-y', a.y.toFixed(1));
  }

  // ---- hover tag (at the pointer when it is over the canvas, else at the part) ----
  let pointer = null;
  const canvas = app.host.canvas;
  canvas.addEventListener('pointermove', (e) => { const r = vpEl.getBoundingClientRect(); pointer = { x: e.clientX - r.left, y: e.clientY - r.top }; if (!hoverTag.hidden) updateHover(); }, { passive: true });
  canvas.addEventListener('pointerleave', () => { pointer = null; updateHover(); });
  canvas.addEventListener('pointerdown', () => { hoverTag.hidden = true; });
  function updateHover() {
    const st = app.state.get();
    const id = st.hover, kind = st.hoverKind;
    if (!id || id === st.selection || app.host.isContextLost()) { hoverTag.hidden = true; return; }
    const at = pointer || anchorOf(id, kind);
    if (!at) { hoverTag.hidden = true; return; }
    const n = kind === 'part' ? ctx.tree.findNo.get(id) : null;
    hoverTag.textContent = (n != null ? n + '  ' : '') + nameOf(id, kind);
    hoverTag.hidden = false;
    const x = Math.min(W - 12, at.x + 14), y = Math.max(8, at.y - 30);
    hoverTag.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
    hoverTag.classList.toggle('dr-hovertag--flip', x + hoverTag.offsetWidth > W - 8);
  }

  // ---- view label, scale bar, chips, empty hint ----
  let chipSig = '', scaleSig = '';
  function updateLabel() {
    const st = app.state.get();
    viewName.textContent = st.view === 'stage' ? 'Stage ' + st.step + ' camera' : st.view ? VIEW_LABELS[st.view] + ' view' : 'Your view';
    const vs = app.view && app.view.getState ? app.view.getState() : null;
    if (vs && vs.radius > 0 && vs.fov > 0) {
      const mmPerPx = (2 * vs.radius * Math.tan((vs.fov * Math.PI) / 360)) / H;
      let mm = NICE_MM[0];
      for (const m of NICE_MM) if (m / mmPerPx <= 120) mm = m;
      const px = Math.max(8, Math.min(130, mm / mmPerPx));
      const sig = mm + ':' + px.toFixed(0);
      if (sig !== scaleSig) {
        scaleSig = sig;
        scaleLine.setAttribute('d', 'M1 2 V10 M1 6 H' + (1 + px).toFixed(1) + ' M' + (1 + px).toFixed(1) + ' 2 V10');
        scaleSvg.setAttribute('width', String(Math.ceil(px + 3)));
        scaleText.textContent = mm + ' mm at the centre';
        scaleText.setAttribute('data-mm', String(mm));
        scaleText.setAttribute('data-px', px.toFixed(2));
      }
    }
    const pct = Math.round(st.explode * 100);
    const sig = pct + '|' + !!st.ui.xray + '|' + (st.ui.isolate || '');
    if (sig !== chipSig) {
      chipSig = sig;
      const c = [];
      if (st.explode > 0) c.push(h('span', { class: 'dr-chip' }, 'Exploded ' + pct + '%'));
      if (st.ui.xray) c.push(h('span', { class: 'dr-chip dr-chip--xray' }, 'X-ray: the body as dashed hidden lines'));
      if (st.ui.isolate) c.push(h('span', { class: 'dr-chip dr-chip--iso' }, 'Isolated: ' + nameOf(st.ui.isolate, app.data.partById.has(st.ui.isolate) ? 'part' : 'wire') + '. Press I to see everything.'));
      chips.replaceChildren(...c);
    }
    const counts = app.assembly ? app.assembly.counts() : null;
    const isoHidden = st.ui.isolate && !app.assembly.isShown(st.ui.isolate);
    if (isoHidden) {
      const p = app.data.partById.get(st.ui.isolate);
      const n = p && p.explode ? p.explode.order : (app.data.wireById.get(st.ui.isolate) || {}).stage;
      hint.textContent = 'This is fitted at stage ' + n + '. Move the stage slider to ' + n + ' or later to see it.';
      hint.hidden = false;
    } else if (counts && counts.parts.visible === 0) {
      hint.textContent = 'Nothing is fitted to Pip yet at stage ' + st.step + '. Move the stage slider to watch Pip being built.';
      hint.hidden = false;
    } else hint.hidden = true;
  }

  function update() { updateCallout(); updateHover(); updateLabel(); }
  const offs = [
    app.bus.on('rendered', update),
    app.bus.on('select', updateCallout),
    app.bus.on('hover', updateHover),
    app.bus.on('ui', updateLabel),
    app.bus.on('step', updateLabel),
    app.bus.on('context:lost', () => { balloon.hidden = true; hoverTag.hidden = true; leader.style.display = 'none'; dot.style.display = 'none'; })
  ];
  update();
  return {
    dispose() { offs.forEach((off) => off()); ro.disconnect(); window.removeEventListener('resize', place); }
  };
}
