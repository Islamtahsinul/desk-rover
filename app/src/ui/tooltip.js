// Tooltips for every icon button: name plus shortcut, after 400 ms of hover, at once on
// keyboard focus, hidden by Esc. Any element with data-tip="Top view (T)" gets one.

import { h } from './dom.js';

export function installTooltips(host) {
  const tip = h('div', { class: 'dr-tooltip', role: 'tooltip', id: 'dr-tooltip', hidden: true });
  host.append(tip);
  let timer = null, current = null;

  function show(el) {
    const text = el.getAttribute('data-tip');
    if (!text) return;
    current = el;
    tip.textContent = text;
    tip.hidden = false;
    el.setAttribute('aria-describedby', 'dr-tooltip');
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let top = r.bottom + 6;
    if (top + th > window.innerHeight - 4) top = r.top - th - 6;
    const left = Math.max(4, Math.min(window.innerWidth - tw - 4, r.left + r.width / 2 - tw / 2));
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }
  function hide() {
    clearTimeout(timer); timer = null;
    if (current) current.removeAttribute('aria-describedby');
    current = null;
    tip.hidden = true;
  }
  const target = (e) => (e.target && e.target.closest ? e.target.closest('[data-tip]') : null);

  // An element that was just clicked keeps quiet until the pointer leaves it (the tip came back over
  // the list it had just opened).
  let quiet = null;
  document.addEventListener('pointerover', (e) => {
    const el = target(e);
    if (!el || el === current || el === quiet) return;
    hide();
    timer = setTimeout(() => show(el), 400);
  });
  document.addEventListener('pointerout', (e) => {
    const el = target(e);
    if (el && (!e.relatedTarget || !el.contains(e.relatedTarget))) { hide(); if (el === quiet) quiet = null; }
  });
  document.addEventListener('focusin', (e) => {
    const el = target(e);
    if (!el) { hide(); return; }
    let keyboard = true;
    try { keyboard = el.matches(':focus-visible'); } catch { /* old browser */ }
    if (keyboard) { hide(); show(el); }
  });
  document.addEventListener('focusout', () => hide());
  document.addEventListener('pointerdown', (e) => { hide(); quiet = target(e); }, true);
  // A click (mouse, keyboard or script) that opens a panel or menu must not leave its tooltip on top.
  document.addEventListener('click', (e) => { hide(); quiet = target(e) || quiet; }, true);
  document.addEventListener('keydown', (e) => { if (current && (e.key === 'Enter' || e.key === ' ')) hide(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !tip.hidden) hide(); }, true);
  return { show, hide, element: tip };
}
