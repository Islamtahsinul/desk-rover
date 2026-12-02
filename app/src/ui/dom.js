// Tiny DOM helpers for the UI. Text always goes in with textContent / text nodes, never innerHTML,
// so text from data/*.json can never become markup (untrusted input rule).

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * h('button', { class: 'dr-btn', onclick: fn, 'aria-label': 'Undo' }, 'text', childEl)
 * Attributes: on* = listeners; true = boolean attribute; false/null = left out; dataset via 'data-x'.
 */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, kids);
  return el;
}

export function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'value' && 'value' in el) el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') el[k] = !!v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, String(v));
  }
  return el;
}

export function append(el, kids) {
  for (const c of [kids].flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** An SVG element (for icons, footprints and the wordmark). */
export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== false && v != null) el.setAttribute(k, String(v));
  for (const c of kids.flat()) if (c) el.append(c);
  return el;
}

/** Visually hidden text for screen readers. */
export const srOnly = (text) => h('span', { class: 'dr-sr' }, text);

/** Unique ids for label/aria wiring. */
let n = 0;
export const uid = (p = 'dr') => p + '-' + (++n);

/** Keyboard focusable descendants (for dialogs and menus). */
export function focusables(root) {
  return [...root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((e) => !e.disabled && !e.hidden && e.offsetParent !== null);
}

/** True when the key event is in a text field (shortcuts must leave it alone). */
export function typing(e) {
  const t = e && e.target;
  return !!(t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable));
}

/** Remove every child of an element (text-safe replacement for innerHTML = ''). */
export function clear(el) {
  while (el && el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** Swap an element's children for new ones in one go. */
export function replace(el, ...kids) {
  clear(el);
  return append(el, kids);
}
