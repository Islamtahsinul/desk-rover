// Text formatting for the UI. Pure (no DOM, no three.js): node tests import it.
// Generate, don't copy: these helpers only FORMAT numbers that come from data/*.json; they never hold a price, pin or
// dimension of their own.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const round2 = (v) => Math.round(v * 100) / 100;

/** "£7.38" for a GBP number; "£?" when the number is missing. */
export function money(v) {
  return isNum(v) ? '£' + v.toFixed(2) : '£?';
}

/** A plain number as stored, trimmed: 24 -> "24", 6.5 -> "6.5", 10.16 -> "10.16". */
export function num(v) {
  if (!isNum(v)) return '?';
  return String(round2(v));
}

/** "29 Nov 2026" from "2026-11-29" (no time zones involved), or null. */
export function dateText(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return Number(m[3]) + ' ' + MONTHS[mo - 1] + ' ' + m[1];
}

/** A list of ISO dates as one phrase: "29 Nov 2026", "29 and 30 Nov 2026", "28, 29 and 30 Nov 2026". */
export function datesPhrase(isos) {
  const uniq = [...new Set((isos || []).filter((d) => dateText(d)))].sort();
  if (!uniq.length) return null;
  if (uniq.length === 1) return dateText(uniq[0]);
  const sameMonth = uniq.every((d) => d.slice(0, 7) === uniq[0].slice(0, 7));
  if (sameMonth) {
    const days = uniq.map((d) => String(Number(d.slice(8, 10))));
    const tail = dateText(uniq[uniq.length - 1]).split(' ').slice(1).join(' ');
    return days.slice(0, -1).join(', ') + ' and ' + days[days.length - 1] + ' ' + tail;
  }
  const all = uniq.map(dateText);
  return all.slice(0, -1).join(', ') + ' and ' + all[all.length - 1];
}

/** Minutes as "45 min", "3 h", "1 h 15 min". */
export function durationText(min) {
  if (!isNum(min) || min < 0) return '';
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  if (!h) return m + ' min';
  return m ? h + ' h ' + m + ' min' : h + ' h';
}

/** "24 x 10 x 12 mm" from sizeMm [x, y, z]. */
export function sizeText(sizeMm) {
  return Array.isArray(sizeMm) && sizeMm.length === 3 ? sizeMm.map(num).join(' x ') + ' mm' : null;
}

/**
 * Display label for a size or mass source (docs/CONTRACTS-DATA.md 0: Measured / Stated / Estimate).
 * Datasheet and Listing values were stated by the maker or the shop, so they read "Stated".
 */
export function sourceLabel(src) {
  if (src === 'Measured') return 'Measured';
  if (src === 'Datasheet' || src === 'Listing') return 'Stated';
  return 'Estimate';
}

/** Display label for a price evidence tag: V, B, X, owned. */
export function evidenceLabel(evidence) {
  if (evidence === 'V') return 'Verified price';
  if (evidence === 'B') return 'Unverified price';
  if (evidence === 'X') return 'Check manually';
  if (evidence === 'owned') return 'Not included';
  return 'Price not set yet';
}

/** "Edge sensor, front-left" from "Edge sensor, front-left (TCRT5000 module, D0 used)". */
export function shortName(name) {
  const s = String(name || '');
  const i = s.indexOf(' (');
  return i > 0 ? s.slice(0, i) : s;
}

/**
 * A shop link from data, or null. Data text is untrusted input: only plain https: addresses become links (never
 * javascript:, data: or file:), and the address is rebuilt by the URL parser.
 */
export function safeShopUrl(u) {
  if (typeof u !== 'string' || !u) return null;
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' || !x.hostname || x.username || x.password) return null;
    return x.href;
  } catch { return null; }
}

/** The host name for a link label: "thepihut.com". */
export function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/** "1 pack" / "2 packs". */
export const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
