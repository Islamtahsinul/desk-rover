// Wire routing for the 3D model. Node-safe (three.js maths only).
// Every waypoint comes from the data: pin positions (design.parts[].pins), the lid / base / head plates and their
// cut-outs (design.chassis.plates), heights (design.geometry), part boxes, and the connector kind of each end
// (wiring.connections[].kind / endFemale). Routes follow the build guide's story:
//   - wires under the base come up through the base slot or notch named for them, rise between the lid's front edge
//     and the head (or outside the lid's side edge) and come over onto the deck;
//   - wires from the brain's downward pins run back under the brain in their own lanes;
//   - wires into the breadboard climb at its edge and arrive from above ("bridges", staggered in height so they
//     cross without touching), then drop into their Dupont housing;
//   - anything else on the deck hops over the parts it meets (a height field of the part boxes and housings).
// The result per connection: a dense centre line (data frame, mm), the tube radius, and the two ends with their
// connector kind (for the housings and solder joints drawn in wires.js).

import * as THREE from 'three';
import { pinWorld, splitRef, partWorldBox } from '../core/coords.js';
import { kindOf, pinInfo } from './catalogue.js';
import { plateFrame } from './builders/chassis.js';
import { filletPath } from './kit/geo.js';

/** Tube radius by connection kind (mm): 28 AWG jumper insulation ~1.3 mm, 26 AWG lead core ~1.1 mm, USB cable 3 mm. */
export const WIRE_RADIUS = Object.freeze({ 'jumper-mf': 0.65, 'pigtail-mm': 0.65, 'bb-link': 0.7, 'switch-wire': 0.7, 'wire-soldered': 0.55, lead: 0.55, 'usb-lead': 1.5 });
/** Dupont housings (mm): female (socket end) and male (pin end in a breadboard hole). */
export const HOUSING = Object.freeze({ female: 14, male: 12, crimp: 1.2, side: 2.54 });
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- the scene, from the data
function plateWorldBox(plate) {
  if (!plate) return null;
  const { o, U, V: Vv, N } = plateFrame(plate);
  const pts = plate.outline.map(([u, v]) => [o[0] + u * U[0] + v * Vv[0], o[1] + u * U[1] + v * Vv[1], o[2] + u * U[2] + v * Vv[2]]);
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const p of pts) for (const [k, i] of [['x', 0], ['y', 1], ['z', 2]]) { b[k + '0'] = Math.min(b[k + '0'], p[i]); b[k + '1'] = Math.max(b[k + '1'], p[i]); }
  return b;
}
function cutoutsWorld(plate) {
  if (!plate) return [];
  const { o, U, V: Vv } = plateFrame(plate);
  return (plate.cutouts || []).map((c) => {
    const [u, v] = c.centre;
    const p = [o[0] + u * U[0] + v * Vv[0], o[1] + u * U[1] + v * Vv[1], o[2] + u * U[2] + v * Vv[2]];
    return { id: c.id, purpose: c.purpose || '', at: p, sizeMm: c.sizeMm, uAxis: U, vAxis: Vv };
  });
}

/** Everything the router needs, derived once from app.data. */
export function anchors(data) {
  const design = data.design;
  const g = design.geometry || {};
  const plates = new Map(((design.chassis && design.chassis.plates) || []).map((p) => [p.partId, p]));
  const t = (design.chassis && design.chassis.thicknessMm) || 3;
  const lidB = plateWorldBox(plates.get('lid')), baseB = plateWorldBox(plates.get('base')), headB = plateWorldBox(plates.get('head'));
  const lid = { top: g.lidTopMm ?? (lidB ? lidB.y0 + t : 64), bottom: g.lidBottomMm ?? (lidB ? lidB.y0 : 61), ...(lidB || { x0: -44, x1: 44, z0: -110, z1: 33 }) };
  const base = { top: g.plateTopMm ?? 31, bottom: g.plateBottomMm ?? 28, ...(baseB || { x0: -60, x1: 60, z0: -120, z1: 50 }) };
  const headBack = g.headBackZMm ?? (headB ? headB.z0 : 45);
  const head = { back: headBack, front: headBack + t, ...(headB || { x0: -42, x1: 42, y0: 20, y1: 120 }) };
  const parts = design.parts.filter((p) => p.onRover && Array.isArray(p.position) && Array.isArray(p.sizeMm));
  const byKind = (k) => parts.find((p) => kindOf(p, design) === k) || null;
  const bbPart = byKind('breadboard');
  const bb = bbPart ? { part: bbPart, ...partWorldBox(bbPart) } : null;
  if (bb) bb.top = bb.y1;
  const brainPart = byKind('devkitc');
  const brain = brainPart ? { part: brainPart, ...partWorldBox(brainPart) } : null;
  const slots = cutoutsWorld(plates.get('base')).filter((c) => /sensor|lead|wire|notch/i.test(c.purpose));
  const headCuts = cutoutsWorld(plates.get('head'));
  return {
    design, data, lid, base, head, bb, brain, slots, headCuts, parts,
    deckY: lid.top, // wires lying on the lid add their radius
    housingTop: bb ? bb.top + HOUSING.male + HOUSING.crimp : lid.top + 20
  };
}

// ---------------------------------------------------------------- ends
/**
 * One end of a connection: pin point P, the way the wire leaves (dir), the connector, and `exit` = where the bare
 * wire starts (after the housing). connector: 'female' | 'male' (Dupont in a breadboard hole) | 'bare' (stripped
 * solid core in a hole) | 'solder' | 'core' (lead core out of the plug) | 'micro-usb' | 'cable' (into a plug part).
 */
export function endOf(conn, which, A) {
  const ref = which === 'from' ? conn.from : conn.to;
  const r = splitRef(ref);
  const part = A.data.partById.get(r.partId);
  const P = V(...pinWorld(A.data.partById, ref));
  const info = pinInfo(part, r.pin, A.design);
  const onBB = info.kind === 'breadboard';
  let connector;
  const k = conn.kind;
  if (onBB) connector = k === 'jumper-mf' || k === 'pigtail-mm' ? 'male' : 'bare';
  else if (k === 'jumper-mf') connector = (conn.endFemale || 'from') === which ? 'female' : 'male';
  else if (k === 'usb-lead') connector = which === 'from' ? 'micro-usb' : 'cable';
  else if (k === 'lead' && info.kind === 'usb-plug') connector = 'core';
  else connector = 'solder';
  const dir = info.dir.clone();
  let exit = P.clone(), housing = null;
  if (connector === 'female') {
    const exposed = info.exposed || 0;
    const a = P.clone().addScaledVector(dir, -exposed), b = a.clone().addScaledVector(dir, HOUSING.female);
    housing = { a, b, kind: 'female' };
    exit = b.clone().addScaledVector(dir, HOUSING.crimp);
  } else if (connector === 'male') {
    const b = P.clone().addScaledVector(dir, HOUSING.male);
    housing = { a: P.clone(), b, kind: 'male' };
    exit = b.clone().addScaledVector(dir, HOUSING.crimp);
  } else if (connector === 'micro-usb') {
    const b = P.clone().addScaledVector(dir, 13);
    housing = { a: P.clone(), b, kind: 'micro-usb' };
    exit = b.clone();
  } else if (connector === 'bare') {
    exit = P.clone().addScaledVector(dir, 1.2);
  } else {
    exit = P.clone().addScaledVector(dir, 0.6);
  }
  return { ref, part, partKind: info.kind, pin: r.pin, P, dir, connector, exit, housing, zone: zoneOf(P, info.kind, A) };
}

function zoneOf(P, kind, A) {
  if (kind === 'breadboard') return 'bb';
  if (P.y < A.base.bottom) return 'under';
  if (P.z > A.head.front - 0.2) return 'front';
  if (P.z < A.lid.z0 - 1) return 'rear';
  if (P.z > A.lid.z1 && P.y < A.lid.top + 2) return 'gap';
  return 'deck';
}

// ---------------------------------------------------------------- lanes
/** Lanes under the brain: each pin row's wires step outwards (front pins outermost) so none passes through another. */
function brainLanes(plans, A) {
  const lanes = new Map();
  if (!A.brain) return lanes;
  const rows = new Map();
  for (const p of plans) for (const e of [p.a, p.b]) if (e.partKind === 'devkitc') {
    const key = Math.round(e.P.x * 10);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push({ plan: p, end: e });
  }
  // wires run from the brain towards the breadboard: the pin nearest the board is k = 0 (its wire passes no other pin)
  const toBoard = A.bb ? Math.sign((A.bb.z0 + A.bb.z1) / 2 - (A.brain.z0 + A.brain.z1) / 2) || -1 : -1;
  for (const list of rows.values()) {
    list.sort((u, v) => (v.end.P.z - u.end.P.z) * toBoard);
    const side = Math.sign(list[0].end.P.x) || 1;
    list.forEach((it, k) => lanes.set(it.plan.conn.id, { x: it.end.P.x + side * 1.35 * k, y: A.deckY + 1.4, k }));
  }
  return lanes;
}

/** Lanes for the head wires (OLED, ToF, bump button) under the brain, clear of the pillar and the brain's pin rows. */
function headLanes(plans, A) {
  const lanes = new Map();
  const list = plans.filter((p) => p.cat === 'head-bb' || p.cat === 'front-bb');
  if (!list.length) return lanes;
  // clear band: outside the pillar (the standoff stack under the brain) and inside the brain's pin rows
  const pillar = A.parts.find((p) => p.key === 'standoff-kit-m3' && A.brain && Math.abs(p.position[0] - (A.brain.x0 + A.brain.x1) / 2) < 1 && p.position[1] < A.brain.y0 + 10);
  const px = pillar ? pillar.sizeMm[0] / 2 + 0.9 : 3.8;
  const rowX = A.brain ? (A.brain.x1 - A.brain.x0) / 2 - 2.1 : 10;
  const foot = A.parts.find((p) => p.key === 'ply-3mm' && A.brain && p.position[1] < A.brain.y0 && p.position[1] > A.lid.top && Math.abs(p.position[2] - (A.brain.z0 + A.brain.z1) / 2) < 5);
  const y0 = foot ? foot.position[1] + foot.sizeMm[1] / 2 + 1.0 : A.deckY + 4;
  const slots = [];
  for (const layer of [0, 1, 2]) {
    const y = y0 + layer * 1.45;
    const off = layer % 2 ? 0.65 : 0;
    for (let x = px + off; x <= rowX - 0.65; x += 1.35) { slots.push({ x: -x, y }); slots.push({ x, y }); }
  }
  // left-going wires take left slots first (sorted by where they are going), right-going take right slots
  const target = (p) => (p.a.zone === 'bb' ? p.a : p.b).P.x;
  const left = list.filter((p) => target(p) < 0).sort((u, v) => target(v) - target(u));
  const right = list.filter((p) => target(p) >= 0).sort((u, v) => target(u) - target(v));
  const ls = slots.filter((s) => s.x < 0).sort((u, v) => u.y - v.y || v.x - u.x);
  const rs = slots.filter((s) => s.x > 0).sort((u, v) => u.y - v.y || u.x - v.x);
  // a head wire whose own pin is on the right but goes left still uses a right slot until it is past the pillar
  for (const p of left) { const s = ls.shift() || rs.shift(); if (s) lanes.set(p.conn.id, s); }
  for (const p of right) { const s = rs.shift() || ls.shift(); if (s) lanes.set(p.conn.id, s); }
  return lanes;
}

// ---------------------------------------------------------------- category of a connection
function category(a, b) {
  if (a.zone === 'bb' && b.zone === 'bb') return 'link';
  const bbEnd = a.zone === 'bb' ? a : b.zone === 'bb' ? b : null;
  const other = bbEnd === a ? b : a;
  if (bbEnd) {
    if (other.partKind === 'devkitc') return 'brain-bb';
    if (other.zone === 'under') return 'under-bb';
    if (other.zone === 'gap' || other.partKind === 'oled' || other.partKind === 'tof') return 'head-bb';
    if (other.zone === 'front') return 'front-bb';
    if (other.housing && other.housing.kind === 'female' && other.dir.y > 0.7) return 'up-bb';
    return 'deck-bb';
  }
  if (a.connector === 'micro-usb' || b.connector === 'micro-usb') return 'cam';
  if (a.zone === 'under' || b.zone === 'under') return 'deck-under';
  if (a.zone === 'rear' || b.zone === 'rear') return 'rear-deck';
  return 'deck-deck';
}

// ---------------------------------------------------------------- path pieces
/** Base slot / notch for an end under the plate (purpose keywords first, then the nearest). */
function slotFor(e, otherEnd, A) {
  const motor = e.partKind === 'motor' || (otherEnd && otherEnd.partKind === 'motor');
  const cands = A.slots.slice();
  if (!cands.length) return null;
  const pref = motor ? cands.filter((s) => /motor/i.test(s.purpose)) : [];
  const pool = pref.length ? pref : cands;
  return pool.sort((s, t) => Math.hypot(s.at[0] - e.P.x, s.at[2] - e.P.z) - Math.hypot(t.at[0] - e.P.x, t.at[2] - e.P.z))[0];
}
/** Offset inside a slot so several wires through it sit side by side. */
function inSlot(slot, k, n, r) {
  const w = slot.sizeMm[0] - 2 * r - 0.6;
  const x = n > 1 ? -w / 2 + (w * k) / (n - 1) : 0;
  return [slot.at[0] + Math.max(-w / 2, Math.min(w / 2, x)), slot.at[2]];
}
/** Climb from the deck at the breadboard edge facing `from`, ending above the board at the bridge height. */
function climbToBridge(from, x, A, bridgeY) {
  const bb = A.bb;
  const pts = [];
  if (from.z > bb.z1) { pts.push(V(x, from.y, bb.z1 + 1.7), V(x, bridgeY, bb.z1 - 1.5)); return pts; }
  if (from.z < bb.z0) { pts.push(V(x, from.y, bb.z0 - 1.7), V(x, bridgeY, bb.z0 + 1.5)); return pts; }
  const sx = from.x < (bb.x0 + bb.x1) / 2 ? bb.x0 - 1.7 : bb.x1 + 1.7;
  pts.push(V(sx, from.y, from.z), V(sx - Math.sign(sx) * 3.2, bridgeY, from.z));
  return pts;
}

// ---------------------------------------------------------------- planning
/** Plan every drawn connection: [{ conn, cat, a, b, radius, points: Vector3[] (dense centre line) }]. */
export function planWires(data, A = anchors(data)) {
  const plans = data.tubeWires.map((conn) => {
    const a = endOf(conn, 'from', A), b = endOf(conn, 'to', A);
    return { conn, a, b, cat: category(a, b), radius: WIRE_RADIUS[conn.kind] || 0.65 };
  });
  const bl = brainLanes(plans, A), hl = headLanes(plans, A);
  // bridge heights: staggered by the hole's row so crossing wires never touch
  let bi = 0;
  const bridgeY = () => A.housingTop + 2.6 + ((bi++ * 2) % 3) * 1.45;
  // slot shares
  const slotUse = new Map();
  for (const p of plans) for (const e of [p.a, p.b]) if (e.zone === 'under') { const s = slotFor(e, e === p.a ? p.b : p.a, A); if (s) { const l = slotUse.get(s.id) || []; l.push(p.conn.id); slotUse.set(s.id, l); } }
  const slotIndex = (s, id) => { const l = slotUse.get(s.id) || [id]; return { k: Math.max(0, l.indexOf(id)), n: l.length }; };
  for (const p of plans) {
    try {
      p.coarse = coarsePath(p, A, { bl, hl, bridgeY, slotIndex });
    } catch (e) {
      p.coarse = [p.a.P, p.a.exit, p.b.exit, p.b.P];
      p.error = String(e && e.message || e);
    }
    p.points = densify(p, A);
  }
  return plans;
}

function coarsePath(p, A, ctx) {
  const { a, b, cat } = p;
  const r = p.radius;
  const deck = A.deckY + r + 0.15;
  const pts = [];
  // orient so that the breadboard end (if any) is last
  let s = a, e = b;
  if (cat.endsWith('-bb') && a.zone === 'bb') { s = b; e = a; p.reversed = true; }
  const push = (...q) => { for (const v of q) pts.push(v.clone ? v.clone() : V(...v)); };
  push(s.P, s.exit);
  const toBB = (from, lane) => {
    const by = ctx.bridgeY();
    const climb = climbToBridge(from, lane ? lane.x : from.x, A, by);
    push(...climb);
    const top = e.exit;
    push(V(top.x, by, top.z + Math.sign(climb[climb.length - 1].z - top.z || 1) * 1.2), V(top.x, top.y + 2.2, top.z));
  };
  switch (cat) {
    case 'link': {
      const span = Math.hypot(e.P.x - s.P.x, e.P.z - s.P.z);
      const flat = Math.abs(e.P.z - s.P.z) < 0.5 && span <= 10.5;
      const overHousings = crossesHousings(s.P, e.P, A, p.conn.id);
      const h = flat ? 1.0 : overHousings ? (A.housingTop - A.bb.top) + 2.6 : 2.2 + span * 0.06;
      push(V(s.P.x, A.bb.top + h, s.P.z), V(e.P.x, A.bb.top + h, e.P.z));
      break;
    }
    case 'brain-bb': {
      const lane = ctx.bl.get(p.conn.id) || { x: s.P.x, y: deck };
      const y = Math.max(deck, lane.y);
      push(V(s.exit.x, y + 1.6, s.exit.z - 0.6), V(lane.x, y, s.exit.z - 2.6));
      toBB(V(lane.x, y, s.exit.z - 2.6), lane);
      break;
    }
    case 'up-bb': {
      const by = ctx.bridgeY();
      push(V(s.exit.x, by, s.exit.z - 1.5));
      push(V(e.exit.x, by, e.exit.z + 1.2), V(e.exit.x, e.exit.y + 2.2, e.exit.z));
      break;
    }
    case 'head-bb': case 'front-bb': {
      const lane = ctx.hl.get(p.conn.id) || { x: s.P.x, y: deck + 3 };
      if (cat === 'front-bb') {
        const cut = A.headCuts.find((c) => /bump|button/i.test(c.purpose)) || A.headCuts[0];
        const btn = s.part;
        const cx = cut ? cut.at[0] : s.P.x - 9, cy = cut ? cut.at[1] : s.P.y;
        if (btn && btn.position && (s.P.x - btn.position[0]) * (cx - btn.position[0]) < 0) {
          // this leg is on the far side of the button from the slot: go round it (below if the plate leaves room)
          const below = btn.position[1] - btn.sizeMm[1] / 2 - r - 0.4;
          const y = below - r > A.base.top + 0.3 ? below : btn.position[1] + btn.sizeMm[1] / 2 + r + 0.4;
          push(V(s.exit.x, y, s.exit.z), V(cx + Math.sign(s.P.x - cx) * 1.2, y, A.head.front + 1.0));
        }
        push(V(cx + (lane.x < cx ? -0.7 : 0.7), cy, A.head.front + 0.6), V(cx + (lane.x < cx ? -0.7 : 0.7), cy, A.head.back - 1.4));
        push(V(lane.x, A.lid.top + 2.6, (A.lid.z1 + A.head.back) / 2), V(lane.x, lane.y, A.lid.z1 - 1.5));
      } else if (s.P.y < A.lid.bottom - 1) {
        // ToF: the housings end just in front of the bank; curl up under the lid, out into the gap, over the edge
        const zb = s.exit.z - 0.6;
        push(V(s.exit.x, s.exit.y + 2.5, zb), V(s.exit.x, A.lid.bottom - r - 0.7, zb));
        push(V(lane.x, A.lid.bottom - r - 0.9, A.lid.z1 + 3.0), V(lane.x, A.lid.top + 3.0, A.lid.z1 + 3.0), V(lane.x, lane.y, A.lid.z1 - 1.5));
      } else {
        push(V(s.exit.x, Math.max(lane.y, s.exit.y + 1.2), s.exit.z - 1.4), V(lane.x, lane.y, s.exit.z - 4.5));
      }
      const back = A.brain ? A.brain.z0 - 1.2 : A.bb.z1 + 3;
      push(V(lane.x, lane.y, Math.min(back, A.bb.z1 + 3)));
      toBB(V(lane.x, lane.y, Math.min(back, A.bb.z1 + 3)), lane);
      break;
    }
    case 'under-bb': {
      const slot = slotFor(s, e, A);
      const { k, n } = slot ? ctx.slotIndex(slot, p.conn.id) : { k: 0, n: 1 };
      const [sx, sz] = slot ? inSlot(slot, k, n, r) : [s.P.x, s.P.z];
      push(V(s.exit.x + s.dir.x * 1.5, s.exit.y + 3, s.exit.z), V(sx, A.base.bottom - 3.2, sz), V(sx, A.base.top + 1.6, sz));
      const frontOfLid = slot && slot.at[2] - slot.sizeMm[1] / 2 > A.lid.z1;
      let onDeck;
      if (frontOfLid) {
        // up between the lid's front edge and the head, then one slack arc straight to the board's front edge
        const laneX = sideLaneX(sx, k, A);
        push(V(sx, A.lid.top + 2.6, (A.lid.z1 + A.head.back) / 2 - 1), V(laneX, A.lid.top + r + 1.6, A.lid.z1 - 1.5));
        const by = ctx.bridgeY();
        const top = e.exit;
        push(V(laneX, by, A.bb.z1 - 1.0), V(top.x, by, top.z + 1.2), V(top.x, top.y + 2.2, top.z));
        break;
      } else {
        // a side notch under the lid: out past the lid's side edge, up, run along to level with the target, over
        const side = Math.sign(sx) || 1;
        const ex = side > 0 ? A.lid.x1 + r + 1.2 : A.lid.x0 - r - 1.2;
        const zt = e.P.z + (k - (n - 1) / 2) * 1.5;
        push(V(ex, A.base.top + 4, sz), V(ex, A.lid.top + 2.2 + k * 0.2, sz), V(ex, A.lid.top + 2.2 + k * 0.2, zt), V(ex - side * 3.5, deck, zt));
        onDeck = V(ex - side * 6, deck, zt);
        push(onDeck);
      }
      toBB(onDeck, null);
      break;
    }
    case 'deck-bb': {
      // pigtails from the splices: lift, then over to the board
      toBB(V(s.exit.x, deck, s.exit.z), null);
      break;
    }
    case 'deck-under': {
      // driver outputs -> down the gap through the motor slot -> under the plate to the motor tabs
      const top = s.zone === 'under' ? e : s, bot = top === s ? e : s;
      if (top !== s) { p.reversedUnder = true; }
      const slot = slotFor(bot, top, A);
      const { k, n } = slot ? ctx.slotIndex(slot, p.conn.id) : { k: 0, n: 1 };
      const [sx, sz] = slot ? inSlot(slot, k, n, r) : [top.P.x, A.lid.z1 + 4];
      const laneX = Math.max(A.lid.x0 + 3, Math.min(A.lid.x1 - 3, sx + 1.2));
      const seq = [V(top.exit.x, top.exit.y + 2.2, top.exit.z), V(laneX, deck + 3.2, top.exit.z + 1), V(laneX, deck + 3.2, A.lid.z1 - 1.0),
        V(sx, A.lid.top + 1.2, (A.lid.z1 + A.head.back) / 2 - 2), V(sx, A.base.top + 1.6, sz), V(sx, A.base.bottom - 2.6, sz)];
      // under the plate: run inboard in front of the motors, then in to the tab
      const tab = bot.exit;
      const mid = V((sx + tab.x) / 2, A.base.bottom - 3.0 - (k % 2) * 1.3, Math.max(tab.z + 9, (sz + tab.z) / 2 - 4));
      // come in square to the inner end of the motor, clear of its bracket
      seq.push(mid, V(tab.x + bot.dir.x * 2.5, tab.y + 2.2, tab.z + 8), V(tab.x + bot.dir.x * 2.5, tab.y + 2.2, tab.z + 1.5));
      if (top === s) { push(...seq, bot.exit); } else { pts.length = 0; push(bot.P, bot.exit, ...seq.reverse(), top.exit); }
      push((top === s ? bot : top).P);
      return pts;
    }
    case 'cam': {
      const notch = A.headCuts.find((c) => /camera|lead/i.test(c.purpose) && /notch|open/i.test(c.purpose + c.id)) || null;
      const nx = notch ? notch.at[0] : A.head.x0 + 2, ny = notch ? notch.at[1] : s.P.y - 20;
      const edgeX = A.lid.x0 - 0.5, cy = A.deckY + r + 0.05;
      const plug = e;
      push(V(s.exit.x, s.exit.y - 3, s.exit.z + 0.6), V(nx + 1.2, ny + 1.0, A.head.front + r + 1.2), V(nx, ny, A.head.front - 0.5), V(nx, ny, A.head.back - r - 0.6));
      push(V(edgeX, A.lid.top + r + 1.2, A.head.back - r - 2.5), V(edgeX, cy, A.lid.z1 - 4));
      push(V(edgeX, cy, A.lid.z0 + 4), V(edgeX + 6, A.lid.top + r + 2.2, A.lid.z0 - 2.5));
      push(V(plug.exit.x - 6, Math.max(plug.exit.y + 7, A.lid.top - 4), plug.exit.z - 4.5), V(plug.exit.x, plug.exit.y + 2.5, plug.exit.z - 3.2));
      break;
    }
    case 'rear-deck': case 'deck-deck': {
      let rear = s.zone === 'rear' ? s : e.zone === 'rear' ? e : null;
      const seq = [];
      if (rear) {
        const other = rear === s ? e : s;
        // come over the lid's rear edge level with the far end when that end is beside the breadboard
        const bx = A.bb ? A.bb.x1 + 1.0 : 0;
        const ex = Math.abs(other.P.x) > bx ? other.P.x - Math.sign(other.P.x) * 2 : rear.exit.x;
        seq.push(V(rear.exit.x, rear.exit.y + 2.5, rear.exit.z - 2.5), V(rear.exit.x, A.lid.top + 3.2, rear.exit.z - 1),
          V(ex, A.lid.top + 2.6, A.lid.z0 - 2.0), V(ex, deck, A.bb ? (A.bb.z0 + A.lid.z0) / 2 : A.lid.z0 + 2));
        seq.push(...deckRoute(seq[seq.length - 1], other, A, deck, ctx.bridgeY));
        if (rear === e) seq.reverse();
      } else {
        seq.push(...deckRoute(s.exit.clone().addScaledVector(s.dir, 3), e, A, deck, ctx.bridgeY));
      }
      push(...seq);
      break;
    }
    default: break;
  }
  push(e.exit, e.P);
  if (p.reversed) pts.reverse();
  return pts;
}

/** Wire lanes beside the driver / brain for the edge-sensor wires coming over the lid's front edge. */
function sideLaneX(sx, k, A) {
  const side = Math.sign(sx) || 1;
  const brainEdge = A.brain ? (side > 0 ? A.brain.x1 : -A.brain.x0) : 14;
  // lanes just outside the brain's outermost jumper lanes (which step out up to ~9 x 1.35 mm from its pin rows)
  const base = brainEdge + 9.5;
  return side * (base + k * 1.35);
}

/**
 * Deck route between two deck points (p, then the end `qe`): direct; or, when the straight line would cross the
 * breadboard, along the lane behind it (both ends beside or behind the board) or over it on a bridge.
 */
function deckRoute(p, qe, A, deck, bridgeY) {
  const out = [];
  const q = qe.exit.clone().addScaledVector(qe.dir, 3);
  q.y = Math.max(q.y, deck);
  const bb = A.bb;
  if (bb && segmentHitsRect(p.x, p.z, q.x, q.z, bb.x0 - 0.8, bb.x1 + 0.8, bb.z0 - 0.8, bb.z1 + 0.8)) {
    const beside = (v) => Math.abs(v.x) > bb.x1 + 0.6 || v.z < bb.z0;
    const zr = (bb.z0 + A.lid.z0) / 2;
    const sx = (v) => (Math.abs(v.x) > bb.x1 + 0.6 ? v.x : Math.sign(v.x || 1) * (bb.x1 + 1.3));
    const lane = [];
    if (p.z > zr + 0.5) lane.push(V(sx(p), deck, p.z));
    lane.push(V(sx(p), deck, zr), V(sx(q), deck, zr));
    if (q.z > zr + 0.5) lane.push(V(sx(q), deck, Math.min(q.z, bb.z1)));
    const polyLen = (list) => list.reduce((acc, v, i) => acc + (i ? v.distanceTo(list[i - 1]) : 0), 0);
    const laneLen = polyLen([p, ...lane, q]);
    const bridgeLen = Math.hypot(q.x - p.x, q.z - p.z) + 2 * Math.max(0, A.housingTop + 3 - deck);
    // the shorter way: real wires are cut to length, so a long detour would not reach
    if (beside(p) && beside(q) && laneLen <= bridgeLen) {
      out.push(...lane);
    } else {
      const by = bridgeY();
      out.push(...climbToBridge(p, p.x, A, by));
      const down = climbToBridge(q, q.x, A, by).reverse();
      out.push(...down);
    }
  }
  out.push(q);
  return out;
}
function segmentHitsRect(x0, z0, x1, z1, rx0, rx1, rz0, rz1) {
  for (let i = 0; i <= 40; i++) { const t = i / 40, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t; if (x > rx0 && x < rx1 && z > rz0 && z < rz1) return true; }
  return false;
}
/** Does the straight line between two breadboard holes pass over another jumper's housing? */
function crossesHousings(pa, pb, A, selfId) {
  for (const c of A.data.tubeWires) {
    if (c.id === selfId || (c.kind !== 'jumper-mf' && c.kind !== 'pigtail-mm')) continue;
    const ref = String(c.to).startsWith('bb.') ? c.to : String(c.from).startsWith('bb.') ? c.from : null;
    if (!ref) continue;
    const h = pinWorld(A.data.partById, ref);
    if (!h) continue;
    // distance from the hole to the segment (xz)
    const dx = pb.x - pa.x, dz = pb.z - pa.z, L = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((h[0] - pa.x) * dx + (h[2] - pa.z) * dz) / L));
    const d = Math.hypot(pa.x + dx * t - h[0], pa.z + dz * t - h[2]);
    if (d < 2.3 && t > 0.02 && t < 0.98) return true;
  }
  return false;
}

// ---------------------------------------------------------------- dense line, obstacle lift, smoothing
const _obstacles = new WeakMap();
/** Height field of things on the deck: part boxes resting on the lid (not the brain and its pillar) and housings. */
function obstacles(A) {
  if (_obstacles.has(A)) return _obstacles.get(A);
  const list = [];
  const skip = new Set();
  if (A.brain) for (const p of A.parts) {
    const b = partWorldBox(p);
    const under = b.x0 > A.brain.x0 - 1 && b.x1 < A.brain.x1 + 1 && b.z0 > A.brain.z0 - 1 && b.z1 < A.brain.z1 + 1 && b.y0 >= A.lid.top - 0.5;
    if (under || p === A.brain.part) skip.add(p.partId);
  }
  for (const p of A.parts) {
    if (skip.has(p.partId) || (A.bb && p === A.bb.part)) continue;
    const b = partWorldBox(p);
    if (b.y0 < A.lid.top - 1.0 || b.y1 > A.lid.top + 40) continue;
    if (b.z1 < A.lid.z0 - 2 || b.z0 > A.lid.z1 + 2) continue;
    list.push(b);
  }
  if (A.bb) list.push({ x0: A.bb.x0, x1: A.bb.x1, z0: A.bb.z0, z1: A.bb.z1, y1: A.bb.top, y0: A.bb.y0 });
  // Dupont housings on the deck (breadboard male ends, female ends on pins that point up)
  for (const c of A.data.tubeWires) {
    if (c.kind !== 'jumper-mf' && c.kind !== 'pigtail-mm') continue;
    for (const which of ['from', 'to']) {
      const e = endOf(c, which, A);
      if (!e.housing || e.dir.y < 0.7) continue;
      const lo = e.housing.a, hi = e.housing.b;
      const hs = HOUSING.side / 2;
      list.push({ x0: lo.x - hs, x1: lo.x + hs, z0: lo.z - hs, z1: lo.z + hs, y0: lo.y, y1: hi.y + HOUSING.crimp });
    }
  }
  _obstacles.set(A, list);
  return list;
}
function liftAt(x, z, y, r, A) {
  let need = -Infinity;
  for (const o of obstacles(A)) {
    const m = r + 0.15;
    if (x > o.x0 - m && x < o.x1 + m && z > o.z0 - m && z < o.z1 + m && y > o.y0 - 2 && y < o.y1 + r + 0.3) need = Math.max(need, o.y1 + r + 0.3);
  }
  return need;
}

/** Fillet the coarse path, sample it every ~1 mm, lift samples clear of deck obstacles, smooth the lifts. */
function densify(p, A) {
  const pts = p.coarse.filter((v, i, a) => i === 0 || v.distanceTo(a[i - 1]) > 0.05);
  const n = pts.length;
  const path = filletPath(pts, 4, (i) => (i <= 1 || i >= n - 2 ? 1.2 : p.cat === 'link' ? 1.6 : 4.5));
  const len = path.getLength();
  const N = Math.max(8, Math.min(400, Math.round(len / 1.0)));
  const raw = path.getSpacedPoints(N);
  // distance along the path of each sample, and of the two exits (no lifting inside the connector approaches)
  const acc = [0];
  for (let i = 1; i < raw.length; i++) acc.push(acc[i - 1] + raw[i].distanceTo(raw[i - 1]));
  const total = acc[acc.length - 1];
  const keepA = p.a.exit.distanceTo(p.a.P) + 4, keepB = p.b.exit.distanceTo(p.b.P) + 4;
  const lift = raw.map((q, i) => {
    if (acc[i] < keepA || total - acc[i] < keepB) return -Infinity;
    if (p.cat === 'link') return -Infinity;
    if (A.brain && q.x > A.brain.x0 - 1 && q.x < A.brain.x1 + 1 && q.z > A.brain.z0 - 1 && q.z < A.brain.z1 + 1 && q.y < A.brain.y0) return -Infinity;
    if (q.y < A.lid.top - 0.5) return -Infinity;
    return liftAt(q.x, q.z, q.y, p.radius, A);
  });
  // max-filter then blur the required height so hops are smooth and still clear
  const W = 3;
  const need = lift.map((_, i) => { let m = -Infinity; for (let k = Math.max(0, i - W); k <= Math.min(lift.length - 1, i + W); k++) m = Math.max(m, lift[k]); return m; });
  const out = raw.map((q, i) => {
    if (need[i] === -Infinity) return q.clone();
    let s = 0, c = 0;
    for (let k = Math.max(0, i - 4); k <= Math.min(need.length - 1, i + 4); k++) { s += need[k] === -Infinity ? q.y : Math.max(q.y, need[k]); c++; }
    return V(q.x, Math.max(q.y, s / c, lift[i]), q.z);
  });
  return out;
}
