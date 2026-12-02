// Data tokens in steps.json text (docs/CONTRACTS-DATA.md 0.1). Pure: node tests import it.
//   {{<file>.<path>}}   file = design | wiring | steps | bomSpec | parts | tools
//   path = segment ("." segment)*;  segment = key | key "[" index "]" | key "[" field "=" value "]"  (keys may hold "-")
// The UI shows stage text through resolveTokens(), so a dimension, pin or price is never typed into the app.

export const TOKEN_FILES = Object.freeze(['design', 'wiring', 'steps', 'bomSpec', 'parts', 'tools']);
const TOKEN_RE = /\{\{([^{}]+)\}\}/g;

/** Parse "pinMap[signal=CLIFF_FL].gpio" into [{ key, sel: [{ index } | { field, value }] }], or null if malformed. */
export function parsePath(path) {
  if (typeof path !== 'string' || !path) return null;
  const segs = [];
  let i = 0;
  while (i < path.length) {
    const m = /^[A-Za-z0-9_-]+/.exec(path.slice(i));
    if (!m) return null;
    const seg = { key: m[0], sel: [] };
    i += m[0].length;
    while (path[i] === '[') {
      const end = path.indexOf(']', i);
      if (end < 0) return null;
      const inner = path.slice(i + 1, end);
      if (/^\d+$/.test(inner)) seg.sel.push({ index: Number(inner) });
      else {
        const eq = inner.indexOf('=');
        if (eq <= 0) return null;
        seg.sel.push({ field: inner.slice(0, eq), value: inner.slice(eq + 1) });
      }
      i = end + 1;
    }
    segs.push(seg);
    if (i < path.length) { if (path[i] !== '.') return null; i++; if (i === path.length) return null; }
  }
  return segs;
}

/**
 * Value of a token body such as "design.safety.edge.heightMm" against files { design, wiring, steps, bomSpec,
 * parts, tools } (raw JSON objects; missing files may be null). Returns undefined when it does not resolve.
 */
export function resolvePath(files, body) {
  const dot = typeof body === 'string' ? body.indexOf('.') : -1;
  if (dot <= 0) return undefined;
  const file = body.slice(0, dot);
  if (!TOKEN_FILES.includes(file)) return undefined;
  const segs = parsePath(body.slice(dot + 1));
  if (!segs) return undefined;
  let cur = files ? files[file] : undefined;
  for (const s of segs) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[s.key];
    for (const sel of s.sel) {
      if (!Array.isArray(cur)) return undefined;
      cur = 'index' in sel ? cur[sel.index] : cur.find((x) => x && typeof x === 'object' && String(x[sel.field]) === sel.value);
    }
  }
  return typeof cur === 'number' || typeof cur === 'string' ? cur : undefined;
}

/** Every token body in a text. */
export function tokensIn(text) {
  return typeof text === 'string' ? [...text.matchAll(TOKEN_RE)].map((m) => m[1]) : [];
}

/**
 * Replace each {{token}} with its value (numbers printed as stored). Unresolved tokens stay as "[?]" and are listed,
 * so a broken token is visible on screen and in tests instead of silently printing a wrong number.
 * @returns {{ text: string, unresolved: string[] }}
 */
export function resolveTokens(text, files) {
  const unresolved = [];
  const out = String(text ?? '').replace(TOKEN_RE, (_, body) => {
    const v = resolvePath(files, body);
    if (v === undefined) { unresolved.push(body); return '[?]'; }
    return String(v);
  });
  return { text: out, unresolved };
}
