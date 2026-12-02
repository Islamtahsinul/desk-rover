// Pip (DR-1) minimal PDF reader for the print checks. Standard library only (zlib).
// Reads the PDFs Chrome writes (page.pdf): finds the page objects in order, their MediaBox and their content
// streams (FlateDecode), and runs a small content-stream interpreter that returns every filled path's bounding
// box in PDF points (origin bottom-left), with the current transformation matrix applied.
// It is not a general PDF parser: it handles what Chrome/Skia emits (uncompressed object dictionaries, optional
// object streams for the dictionaries, Flate content streams). Each function says so when it cannot read a file.

import { inflateSync } from 'node:zlib';

const latin = (buf) => buf.toString('latin1');

/** Every "N G obj ... endobj" in the file: { num, dict (text), stream (Buffer|null) }. Includes objects inside object streams. */
export function readObjects(buf) {
  const text = latin(buf);
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(text))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const end = text.indexOf('endobj', start);
    if (end < 0) break;
    const body = text.slice(start, end);
    const si = body.indexOf('stream');
    let dict = body, stream = null;
    if (si >= 0 && /^\s*<</.test(body)) {
      dict = body.slice(0, si);
      let s0 = start + si + 'stream'.length;
      if (text[s0] === '\r') s0++;
      if (text[s0] === '\n') s0++;
      const lenM = dict.match(/\/Length\s+(\d+)(?:\s+(\d+)\s+R)?/);
      let len = lenM && !lenM[2] ? Number(lenM[1]) : null;
      if (len == null) { const e = text.indexOf('endstream', s0); len = e - s0; }
      stream = buf.subarray(s0, s0 + len);
    }
    objs.set(num, { num, dict, stream });
    re.lastIndex = end;
  }
  // Object streams (/Type /ObjStm): unpack the dictionaries inside.
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const data = latin(decode(o));
    const n = Number((o.dict.match(/\/N\s+(\d+)/) || [])[1]);
    const first = Number((o.dict.match(/\/First\s+(\d+)/) || [])[1]);
    const head = data.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[2 * i], off = head[2 * i + 1];
      const next = i + 1 < n ? head[2 * (i + 1) + 1] : data.length - first;
      if (!objs.has(num)) objs.set(num, { num, dict: data.slice(first + off, first + next), stream: null });
    }
  }
  return objs;
}

/** Decoded stream bytes (FlateDecode or none). */
export function decode(o) {
  if (!o.stream) return Buffer.alloc(0);
  if (/\/Filter\s*\/FlateDecode/.test(o.dict) || /\/Filter\s*\[\s*\/FlateDecode\s*\]/.test(o.dict)) return inflateSync(o.stream);
  return o.stream;
}

const refList = (s) => [...String(s).matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1]));

/** Pages in document order: [{ num, mediaBox:[x0,y0,x1,y1], contents:[objNum] }]. */
export function readPages(buf) {
  const objs = readObjects(buf);
  const root = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  if (!root) throw new Error('no /Catalog');
  const pagesRef = Number((root.dict.match(/\/Pages\s+(\d+)\s+\d+\s+R/) || [])[1]);
  const out = [];
  const walk = (num, inherited) => {
    const o = objs.get(num);
    if (!o) throw new Error('missing object ' + num);
    const mb = o.dict.match(/\/MediaBox\s*\[([^\]]+)\]/);
    const box = mb ? mb[1].trim().split(/\s+/).map(Number) : inherited;
    if (/\/Type\s*\/Pages\b/.test(o.dict)) {
      const kids = o.dict.match(/\/Kids\s*\[([^\]]*)\]/);
      for (const k of refList(kids ? kids[1] : '')) walk(k, box);
    } else if (/\/Type\s*\/Page\b/.test(o.dict)) {
      const c = o.dict.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/);
      out.push({ num, mediaBox: box, contents: refList(c ? c[1] : ''), dict: o.dict });
    }
  };
  walk(pagesRef, null);
  return { objs, pages: out };
}

const mul = (a, b) => [ // a then b (PDF: [a b c d e f])
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/**
 * Filled paths of one page: [{ x0, y0, x1, y1, w, h, fill: [r,g,b]|null }] in PDF points (bottom-left origin).
 * Follows q/Q/cm, Form XObjects (Do) and the path operators m l c v y h re; f F f* B B* b b* fill, n/S discard.
 */
export function filledBoxes(pdf, page) {
  const { objs } = pdf;
  const out = [];
  const TOKENS = /\[|\]|<<|>>|\/[^\s/\[\]()<>{}%]*|\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*]+|%[^\n]*/g;
  const run = (content, ctm0, resDict, depth) => {
    if (depth > 6) return;
    // A fresh tokenizer per content stream: a Form XObject (Do) runs its own stream in a nested call, and a shared
    // /g regex would reset the outer stream's position (the outer scan would start again: an endless loop).
    const tokRe = new RegExp(TOKENS.source, 'g');
    let ctm = ctm0.slice(); const stack = [];
    let fill = null; const fillStack = [];
    let path = []; // points in device space
    const ops = [];
    let m;
    while ((m = tokRe.exec(content))) {
      const t = m[0];
      if (t[0] === '%') continue;
      if (/^[-+]?(?:\d|\.)/.test(t)) { ops.push(Number(t)); continue; }
      if (t[0] === '/' || t[0] === '(' || t[0] === '<' || t === '[' || t === ']' || t === '>>') { ops.push(t); continue; }
      const n = (k) => ops.slice(-k).map(Number);
      switch (t) {
        case 'q': stack.push(ctm.slice()); fillStack.push(fill); break;
        case 'Q': ctm = stack.pop() || ctm0.slice(); fill = fillStack.length ? fillStack.pop() : fill; break;
        case 'cm': ctm = mul(n(6), ctm); break;
        case 'rg': fill = n(3); break;
        case 'g': fill = [n(1)[0], n(1)[0], n(1)[0]]; break;
        case 'k': { const [c, mm, y, kk] = n(4); fill = [(1 - c) * (1 - kk), (1 - mm) * (1 - kk), (1 - y) * (1 - kk)]; break; }
        case 'm': case 'l': { const [x, y] = n(2); path.push(apply(ctm, x, y)); break; }
        case 'c': { const v = n(6); path.push(apply(ctm, v[0], v[1]), apply(ctm, v[2], v[3]), apply(ctm, v[4], v[5])); break; }
        case 'v': case 'y': { const v = n(4); path.push(apply(ctm, v[0], v[1]), apply(ctm, v[2], v[3])); break; }
        case 're': { const [x, y, w, h] = n(4); path.push(apply(ctm, x, y), apply(ctm, x + w, y), apply(ctm, x + w, y + h), apply(ctm, x, y + h)); break; }
        case 'h': break;
        case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': {
          if (path.length) {
            const xs = path.map((p) => p[0]), ys = path.map((p) => p[1]);
            const b = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys), fill };
            b.w = b.x1 - b.x0; b.h = b.y1 - b.y0;
            out.push(b);
          }
          path = []; break;
        }
        case 'n': case 'S': case 's': path = []; break;
        case 'Do': {
          const name = ops[ops.length - 1];
          const xo = resDict && resDict.xobj && resDict.xobj[name];
          if (xo) {
            const o = objs.get(xo);
            if (o && /\/Subtype\s*\/Form/.test(o.dict)) {
              const mt = o.dict.match(/\/Matrix\s*\[([^\]]+)\]/);
              const fm = mt ? mt[1].trim().split(/\s+/).map(Number) : [1, 0, 0, 1, 0, 0];
              run(latin(decode(o)), mul(fm, ctm), resources(objs, o.dict), depth + 1);
            }
          }
          break;
        }
        default: break;
      }
      ops.length = 0;
    }
  };
  const res = resources(objs, page.dict);
  const content = page.contents.map((c) => latin(decode(objs.get(c)))).join('\n');
  run(content, [1, 0, 0, 1, 0, 0], res, 0);
  return out;
}

/** The XObject names of a resource dictionary (inline or by reference): { xobj: { '/Name': objNum } }. */
function resources(objs, dict) {
  let r = dict.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
  let text = r ? (objs.get(Number(r[1])) || {}).dict || '' : dict;
  const xm = text.match(/\/XObject\s*(<<[\s\S]*?>>|\d+\s+\d+\s+R)/);
  let xt = xm ? xm[1] : '';
  const ref = xt.match(/^(\d+)\s+\d+\s+R$/);
  if (ref) xt = (objs.get(Number(ref[1])) || {}).dict || '';
  const xobj = {};
  for (const mm of xt.matchAll(/(\/[^\s/<>\[\]]+)\s+(\d+)\s+\d+\s+R/g)) xobj[mm[1]] = Number(mm[2]);
  return { xobj };
}

export const PT_PER_MM = 72 / 25.4;
