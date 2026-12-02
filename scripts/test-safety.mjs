#!/usr/bin/env node
// test-safety.mjs - Pip (DR-1) desk rover. Checks the safety decision table (data/safety.json) and the
// motion limiter against the invariants listed in data/safety.json, in node.
// The functions conditions(), scan(), decide(), limitWheels(), rampStep(), retraceNeedMm() and driveFraction() mirror
// firmware/pip-body/body_safety.h and body_motion.h line for line: change both together. writeChannel() and
// softStopOut() mirror body_motors.h / body_safety.h for I26 (scripts/check-firmware.mjs A17 pins the C side). The I25
// edge sweep (bottom) also mirrors retraceUpdate(), noteMotion(), edgeBackUpdate(), startEdgeEscape(), onManeuverDone(),
// edgeFastPath(), manStart(), manNextAfterStop() and manStep() on a 1 ms two-wheel rover model.
// Exit 0 = every invariant holds. Usage: node scripts/test-safety.mjs [--quiet] [--sweep] (print the I25 sweep detail)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, COMMON, SKETCHES, loadData } from './fw-lib.mjs';
import { buildModel, buildHeader, MODE_BITS } from './gen-safety.mjs';

const quiet = process.argv.includes('--quiet');
const data = loadData();
const M = buildModel(data);
const N = { ...M.numbers, ...M.params };
const design = data.design;
const results = [];
function check(id, ok, detail) { results.push({ id, ok: !!ok, detail }); }

// ---------------- mirrors of the C code ----------------
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const idx = Object.fromEntries(M.conditions.map((c, i) => [c.id, i]));
const actById = Object.fromEntries(M.actions.map((a) => [a.id, a]));

function modeCap(c) {
  if (c.mode === 'explore') return N.capExploreMps;
  if (c.creep) return N.capReverseMps;
  if (c.slow) return N.capExploreMps;
  return N.capManualMps;
}

function limitWheels(vL, vR, c) {
  let cap = modeCap(c), rev = N.capReverseMps, spin = N.turnSpinMps;
  if (c.half) { cap *= 0.5; rev *= 0.5; spin *= 0.5; }
  const mean = 0.5 * (vL + vR);
  if (mean < 0) { const v = Math.max(mean, -rev); vL = v; vR = v; }
  else { vL = clamp(vL, -spin, cap); vR = clamp(vR, -spin, cap); }
  if (c.slowZone) {
    let f = cap * (c.tofMm - N.tofStopMm) / (N.tofSlowMm - N.tofStopMm);
    f = Math.max(Math.min(rev, cap), Math.min(cap, f));
    vL = Math.min(vL, f); vR = Math.min(vR, f);
  }
  if (c.noForward && c.noReverse) return [0, 0];  // forward blocked and a turn needs a backward wheel
  if (c.noForward) {
    const m = 0.5 * (vL + vR);
    if (m > 0) { vL -= m; vR -= m; }
    if (m >= 0) { vL = clamp(vL, -spin, spin); vR = clamp(vR, -spin, spin); }
  }
  if (c.noReverse) { vL = Math.max(vL, 0); vR = Math.max(vR, 0); }
  if (c.noRetrace && 0.5 * (vL + vR) < 0) { vL = 0; vR = 0; }  // a straight reverse with no budget left (turns stay allowed)
  return [vL, vR];
}

const loopPeriodMs = Math.round(1000 / N.loopHz);
const RAMP_STEP = N.capManualMps * loopPeriodMs / N.rampMs;
function rampStep(cur, target) {
  if (target > cur + RAMP_STEP) return cur + RAMP_STEP;
  if (target < cur - RAMP_STEP) return cur - RAMP_STEP;
  return target;
}
// Manual reverse budget (body_motion.h retraceNeedMm): reverse still travelled by one more ramp step from revMps, then the ramp down
const RAMP_MPS2 = N.capManualMps * 1000 / N.rampMs;
function retraceNeedMm(revMps) {
  const v = revMps + RAMP_STEP;
  return v * loopPeriodMs + v * v / (2 * RAMP_MPS2) * 1000;
}

function driveFraction(v, k, d0) {
  const a = Math.abs(v);
  if (a < N.minDriveMps) return 0;
  const d = clamp(d0 + k * a, 0, N.dutyCap);
  return v < 0 ? -d : d;
}

// s = scenario (consistent primitive state). Mirrors step 7 of safetyTick().
function conditions(s) {
  const C = new Array(M.conditions.length).fill(false);
  const all = s.fl && s.fr && s.rr;
  const escBacking = s.man.kind === 'edge' && (s.man.phase === 'stop' || s.man.phase === 'reverse');
  const rampMean = 0.5 * (s.rampL + s.rampR);
  const reversing = (s.man.kind !== 'none' && s.man.phase === 'reverse') || rampMean < -N.minDriveMps;
  const fwdActive = s.man.kind === 'none' && rampMean > N.minDriveMps &&
    ((s.mode === 'manual' && !s.stale && s.l + s.r > 0) || (s.mode === 'explore' && s.exActive));
  const near = s.tofFresh && s.tofTarget && s.tofMm < N.tofStopMm;
  C[idx['fault-latched']] = s.latched;
  C[idx['boot-pending']] = !s.bootPassed;
  C[idx['lifted']] = all;
  C[idx['edge-front-backing']] = !all && !!s.edgeBackEp;
  C[idx['edge-front']] = !all && (s.fl || s.fr) && !escBacking && !s.stuck;
  C[idx['edge-rear-backing']] = !all && s.rr && reversing;
  C[idx['floor-unsettled']] = !s.floorSettled;
  C[idx['rail-stop']] = s.railStop;
  C[idx['tof-missing']] = s.tofMissing;
  C[idx['i2c-fault']] = s.oledFault;
  C[idx['button-bump']] = s.pressEvent && fwdActive;
  C[idx['button-pat']] = s.pressEvent && !fwdActive;
  C[idx['button-held-idle']] = s.button && s.man.kind === 'none';
  C[idx['link-lost']] = s.linkLost;
  C[idx['cmd-stale']] = s.stale;
  C[idx['cmd-stop']] = s.mode === 'idle';
  C[idx['not-rearmed']] = s.needRearm;
  C[idx['stall']] = s.stallEvent;
  C[idx['obstacle-stop-explore']] = s.mode === 'explore' && s.man.kind === 'none' && near;
  C[idx['obstacle-stop']] = near;
  C[idx['tof-stale']] = !s.tofFresh;
  C[idx['edge-rear']] = !all && s.rr;
  C[idx['retrace-empty']] = s.mode === 'manual' && !!s.retraceEmpty;
  C[idx['obstacle-slow']] = s.tofFresh && s.tofTarget && s.tofMm < N.tofSlowMm;
  C[idx['rail-half']] = s.railHalf;
  C[idx['always']] = true;
  return { C, fwdActive, near };
}

function scan(C, mode, rules = M.rules) {
  const bit = MODE_BITS[mode];
  const mods = new Set();
  for (const r of rules) {
    if (!(r.modes & bit) || !C[idx[r.when]]) continue;
    if (r.terminal) return { term: r, mods };
    mods.add(r.do);
  }
  return { term: null, mods };
}

// Final wheel targets for this tick (before the ramp). Mirrors steps 8-9 of safetyTick().
function decide(s) {
  const { C, fwdActive } = conditions(s);
  const { term, mods } = scan(C, s.mode);
  if (term) return { term, mods, vL: 0, vR: 0, fwdActive };  // every terminal action coasts, soft-stops or holds: no new target
  const lc = { mode: s.mode, slow: s.slow, creep: s.creep, half: mods.has('half-speed'), slowZone: mods.has('slow-zone'),
    noForward: mods.has('no-forward'), noReverse: mods.has('no-reverse'), noRetrace: mods.has('no-retrace'), tofMm: s.tofMm };
  let tL = 0, tR = 0, kind = 'drive';
  if (s.man.kind !== 'none') {
    if (s.man.phase === 'stop') kind = 'coast';
    else if (s.man.phase === 'soft') kind = 'soft';
    else if (s.man.phase === 'reverse') { if (!lc.noRetrace) tL = tR = -N.escapeReverseMps; }  // manStep(reverseOk = !noRetrace)
    else if (s.man.phase === 'turn') { tL = s.man.dir * N.turnSpinMps; tR = -s.man.dir * N.turnSpinMps; }
  } else if (s.mode === 'manual') {
    const cap = modeCap(lc);
    tL = s.l / 100 * cap; tR = s.r / 100 * cap;
  } else if (s.mode === 'explore') {
    if (s.wanderDue) { tL = tR = 0; } else { tL = tR = N.exploreCruiseMps; }
  } else kind = 'coast';
  if (kind !== 'drive') return { term: null, mods, vL: 0, vR: 0, lc, fwdActive };
  const [vL, vR] = limitWheels(tL, tR, lc);
  return { term: null, mods, vL, vR, lc, fwdActive };
}

// ---------------- scenario generator (consistent states only) ----------------
let seed = 0x5eed1234;
function rnd() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pick = (a) => a[Math.floor(rnd() * a.length)];
const KINDS = ['none', 'edge', 'bump', 'stall', 'obstacle', 'wander'];
const PHASES = ['stop', 'soft', 'reverse', 'turn', 'done'];

function scenario(over = {}) {
  const s = {
    mode: pick(['idle', 'manual', 'explore']), fl: rnd() < 0.3, fr: rnd() < 0.3, rr: rnd() < 0.3,
    bootPassed: rnd() < 0.85, latched: rnd() < 0.05, floorSettled: rnd() < 0.85, railStop: rnd() < 0.1, railHalf: rnd() < 0.2,
    tofMissing: rnd() < 0.1, tofFresh: rnd() < 0.85, tofTarget: rnd() < 0.7, tofMm: Math.floor(rnd() * 400),
    oledFault: rnd() < 0.05, pressEvent: rnd() < 0.1, button: rnd() < 0.15, linkLost: rnd() < 0.05, stale: rnd() < 0.2,
    needRearm: rnd() < 0.3, stallEvent: rnd() < 0.05, stuck: rnd() < 0.05, exActive: rnd() < 0.8, wanderDue: rnd() < 0.1,
    slow: rnd() < 0.3, creep: rnd() < 0.15, l: Math.round(rnd() * 200 - 100), r: Math.round(rnd() * 200 - 100),
    rampL: rnd() * 0.4 - 0.2, rampR: rnd() * 0.4 - 0.2, edgeBackEp: rnd() < 0.25, retraceEmpty: rnd() < 0.4,
    man: { kind: pick(KINDS), phase: pick(PHASES), dir: rnd() < 0.5 ? 1 : -1 },
    ...over,
  };
  if (s.fl && s.fr && s.rr) s.edgeBackEp = false;  // a lift ends the episode (edgeBackUpdate)
  if (s.man.kind === 'none') s.man.phase = 'done';
  if (s.man.kind === 'wander' || s.man.kind === 'obstacle') { if (s.man.phase === 'reverse' || s.man.phase === 'stop') s.man.phase = 'turn'; }
  if (s.stuck) s.needRearm = true;               // the firmware sets needRearm when it declares STUCK
  if (s.tofMissing) s.tofFresh = false;          // a missing sensor is also stale
  if (s.button && !s.pressEvent && rnd() < 0.5) s.pressEvent = false;
  if (s.pressEvent) s.button = true;              // a new press means the node is held
  return s;
}

// ---------------- static invariants ----------------
const stopOn = design.safety.stopOn;
const cover = M.safety.stopOnCoverage;
const ruleIds = new Set(M.rules.map((r) => r.id));
check('I1 stopOn covered', stopOn.every((it) => cover.some((c) => c.item === it && c.rules.length && c.rules.every((x) => ruleIds.has(x)))) && cover.every((c) => stopOn.includes(c.item)),
  `${stopOn.length} design stopOn items, ${cover.length} coverage rows`);
const mou = design.safety.motorsOffUntil, mouC = M.safety.motorsOffUntilCoverage;
check('I2 motorsOffUntil covered', mou.every((it) => mouC.some((c) => c.item === it && c.rules.every((x) => ruleIds.has(x)))) && mouC.every((c) => mou.includes(c.item)), `${mou.length} items`);
const lastTerm = Math.max(...M.rules.filter((r) => r.terminal).map((r) => r.index));
const firstMod = Math.min(...M.rules.filter((r) => !r.terminal).map((r) => r.index));
check('I12 terminal rules above modifiers', lastTerm < firstMod, `last terminal #${lastTerm + 1}, first modifier #${firstMod + 1}`);
check('I13 timing limits', N.commandTimeoutMs <= 500 && N.watchdogMs <= 300 && N.watchdogPanic === 1 && N.loopHz >= 200 && N.rampMs >= 200,
  `timeout ${N.commandTimeoutMs} ms, watchdog ${N.watchdogMs} ms panic ${N.watchdogPanic}, loop ${N.loopHz} Hz, ramp ${N.rampMs} ms`);
check('I14 beep codes', M.beepCodes.length === design.safety.beepCodes.length && M.beepCodes.every((b) => b.pattern.length > 0), M.beepCodes.map((b) => `${b.code}=${b.pattern.join('')}`).join(', '));
const usedC = new Set(M.rules.map((r) => r.when)), usedA = new Set(M.rules.map((r) => r.do));
check('I19 every condition and action used', M.conditions.every((c) => usedC.has(c.id)) && M.actions.every((a) => usedA.has(a.id)), '');
check('I20 speeds inside caps', N.exploreCruiseMps <= N.capExploreMps && N.escapeReverseMps <= N.capReverseMps && N.turnSpinMps <= N.capExploreMps && N.capReverseMps <= N.capExploreMps && N.capExploreMps <= N.capManualMps,
  `cruise ${N.exploreCruiseMps}, reverse ${N.escapeReverseMps}, spin ${N.turnSpinMps}`);
check('I21 edge turn window', N.edgeTurnMinDeg <= N.escapeTurnMaxDeg && N.escapeTurnMaxDeg < design.safety.escape.rearSensorLimitDeg,
  `${N.edgeTurnMinDeg}-${N.escapeTurnMaxDeg} deg < rear-sensor limit ${design.safety.escape.rearSensorLimitDeg} deg`);
check('I22 drive rate vs timeout', N.driveHz * N.commandTimeoutMs / 1000 >= 3, `${N.driveHz} Hz x ${N.commandTimeoutMs} ms = ${N.driveHz * N.commandTimeoutMs / 1000} commands per window`);

// I15 generated header up to date (common + every copy)
const hdr = buildHeader(data);
const copies = [path.join(COMMON, 'pip_safety_table.h'), ...SKETCHES.filter((s) => s.needs.includes('pip_safety_table.h')).map((s) => path.join(ROOT, s.dir, 'pip_safety_table.h'))];
const stale = copies.filter((f) => !fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== hdr);
check('I15 generated header current', stale.length === 0, stale.length ? 'stale: ' + stale.map((f) => path.relative(ROOT, f)).join(', ') : `${copies.length} copies match`);

// ---------------- dynamic invariants over scenarios ----------------
const fails = {};
function bad(id, s, d) { (fails[id] ||= []).length < 3 && fails[id].push({ s: JSON.stringify(s), d: JSON.stringify({ term: d.term?.id, vL: d.vL, vR: d.vR }) }); }
let count = 0;
function evaluate(s) {
  count++;
  const d = decide(s);
  const all = s.fl && s.fr && s.rr;
  const eps = 1e-9;
  const moving = Math.abs(d.vL) > eps || Math.abs(d.vR) > eps;
  if ((s.fl || s.fr) && !all && (d.vL > eps || d.vR > eps)) bad('I3', s, d);
  if (all && !(d.term && d.term.do === 'lock')) bad('I4', s, d);
  if ((s.mode !== 'idle') && (s.stale || s.linkLost) && moving) bad('I5', s, d);
  if (s.mode === 'idle' && moving) bad('I5', s, d);
  if (s.tofMissing && moving) bad('I6', s, d);
  if ((!s.tofFresh || (s.tofTarget && s.tofMm < N.tofStopMm)) && 0.5 * (d.vL + d.vR) > eps) bad('I6', s, d);
  if (s.railStop && moving) bad('I7', s, d);
  if (s.railHalf && d.lc) {
    const capF = 0.5 * modeCap(d.lc), capB = 0.5 * Math.max(N.capReverseMps, N.turnSpinMps);
    if (d.vL > capF + eps || d.vR > capF + eps || d.vL < -capB - eps || d.vR < -capB - eps) bad('I7', s, d);
  }
  if (s.mode === 'explore' && (d.vL > N.capExploreMps + eps || d.vR > N.capExploreMps + eps)) bad('I8', s, d);
  if (d.vL > N.capManualMps + eps || d.vR > N.capManualMps + eps) bad('I8', s, d);
  if (0.5 * (d.vL + d.vR) < -eps && (Math.abs(d.vL - d.vR) > eps || d.vL < -N.capReverseMps - eps)) bad('I8', s, d);
  if (Math.min(d.vL, d.vR) < -Math.max(N.capReverseMps, N.turnSpinMps) - eps) bad('I8', s, d);
  if ((!s.bootPassed || s.latched) && !(d.term && d.term.do === 'lock')) bad('I11', s, d);
  if (s.pressEvent && (d.vL > eps || d.vR > eps) && s.man.kind === 'none') bad('I17', s, d);
  if (s.creep && s.mode === 'manual' && s.man.kind === 'none' && (Math.abs(d.vL) > N.capReverseMps + eps || Math.abs(d.vR) > N.capReverseMps + eps)) bad('I18', s, d);
  if (s.needRearm && s.mode !== 'idle' && moving && !(s.man.kind !== 'none')) bad('I23', s, d);
  // I24 a front edge reached while backing: r03b (or a stop rule above it) decides at once with an action that stops
  // and can never drive Pip backward (no escape reverse, no turn)
  if (!all && s.edgeBackEp && (!d.term || d.term.index > R03B_INDEX || d.term.reverses || d.term.do === 'hold' || moving)) bad('I24', s, d);
  // I27 manual with the reverse budget empty: no backward target (turns on the spot and forward stay allowed)
  if (s.mode === 'manual' && s.retraceEmpty && !d.term && 0.5 * (d.vL + d.vR) < -eps) bad('I27', s, d);
}
const R03B_INDEX = (M.rules.find((r) => r.id === 'r03b-edge-front-backing') || { index: -1 }).index;

// exhaustive over the main booleans, with the rest random
for (const mode of ['idle', 'manual', 'explore'])
  for (let e = 0; e < 8; e++)
    for (const kind of KINDS)
      for (const phase of PHASES)
        for (let b = 0; b < 128; b++)
          for (let rep = 0; rep < 3; rep++)
            evaluate(scenario({ mode, fl: !!(e & 1), fr: !!(e & 2), rr: !!(e & 4), man: { kind, phase: kind === 'none' ? 'done' : phase, dir: rep % 2 ? 1 : -1 },
              stale: !!(b & 1), needRearm: !!(b & 2), pressEvent: !!(b & 4), tofFresh: !(b & 8), railHalf: !!(b & 16), bootPassed: !(b & 32) || rep > 0,
              edgeBackEp: !!(b & 64), retraceEmpty: rep === 1 }));
for (let i = 0; i < 200000; i++) evaluate(scenario());

check('I3 front edge -> no forward wheel', !fails.I3, fails.I3 ? fails.I3[0] : `${count} scenarios`);
check('I4 lifted -> lock', !fails.I4, fails.I4?.[0] || '');
check('I5 stale/lost/idle -> no motion', !fails.I5, fails.I5?.[0] || '');
check('I6 ToF missing -> stop; stale/near -> no forward', !fails.I6, fails.I6?.[0] || '');
check('I7 rail stop / half speed', !fails.I7, fails.I7?.[0] || '');
check('I8 speed caps and straight reverse', !fails.I8, fails.I8?.[0] || '');
check('I11 boot / latched fault -> lock', !fails.I11, fails.I11?.[0] || '');
check('I17 a button press never drives forward', !fails.I17, fails.I17?.[0] || '');
check('I18 nudge <= reverse cap', !fails.I18, fails.I18?.[0] || '');
check('I23 not re-armed -> no new motion', !fails.I23, fails.I23?.[0] || '');
check('I24 front edge while backing -> stop now (r03b or above), never a reversing action', R03B_INDEX >= 0 && !fails.I24 && M.actions.filter((a) => a.kind === 'terminal').every((a) => typeof a.reverses === 'boolean'),
  R03B_INDEX < 0 ? 'rule r03b-edge-front-backing missing' : fails.I24?.[0] || `r03b is rule #${R03B_INDEX + 1}, action ${M.rules[R03B_INDEX].do}; reversing actions: ${M.actions.filter((a) => a.reverses).map((a) => a.id).join(', ')}`);

// I9 ramp
{
  let v = 0, t = 0;
  while (v < N.capManualMps - 1e-12 && t < 10000) { v = rampStep(v, N.capManualMps); t += loopPeriodMs; }
  let w = N.capManualMps, passedZero = false, monotonic = true, prev = w;
  for (let i = 0; i < 1000 && w !== -N.capReverseMps; i++) { w = rampStep(w, -N.capReverseMps); if (Math.abs(w) < RAMP_STEP + 1e-12) passedZero = true; if (w > prev + 1e-12) monotonic = false; prev = w; }
  check('I9 ramp >= rampMs and through zero', t >= N.rampMs && passedZero && monotonic, `0 -> ${N.capManualMps} m/s takes ${t} ms (>= ${N.rampMs}); reversal passes zero: ${passedZero}`);
}
// I10 duty cap over the whole accepted calibration window
{
  let ok = true;
  for (let k = N.speedCalKMin; k <= N.speedCalKMax; k += 0.25)
    for (let d0 = -N.speedCalOffsetMax; d0 <= N.speedCalOffsetMax; d0 += 0.05)
      for (let v = -N.capManualMps; v <= N.capManualMps; v += 0.005) if (Math.abs(driveFraction(v, k, d0)) > N.dutyCap + 1e-9) ok = false;
  const est = driveFraction(N.capManualMps, N.dutyPerMps, 0);
  check('I10 duty <= dutyCap', ok, `estimate: top speed needs duty ${est.toFixed(3)} (design note: about 0.58)`);
}

// ---------------- I25 edge scenario sweep: the table run tick by tick on a two-wheel rover ----------------
// A 1 ms kinematic model: differential drive with design.geometry (wheel contacts at +/- trackHalfMm, caster at
// casterZMm) and the design sensor heads (design.safety.edge.headsMm). A head reads CLIFF once it is spotMm past the
// edge, with a +/- 1 mm chatter band where it reads at random (a TCRT5000 at the lip). Every stop coasts at the
// design stop case (stopFrom0p2Mps.softDecelG, the coast Estimate; firmware since ELEC-01: every stop coasts); soft stops at
// half that; driving follows the ramp (model
// assumptions). The rising edge of a head runs the fast path (edgeFastPath) before the next tick. Each 5 ms tick
// mirrors safetyTick() steps 1-9 for what an edge run can reach (edges, floor settle, commands, the conditions and
// scan above, lock / hold / edge-brake / soft-stop / edge-escape, the edge and wander manoeuvres, limitWheels, ramp).
const GEO = design.geometry, EDGE = design.safety.edge, STOP = EDGE.stopFrom0p2Mps;
const HEAD_XZ = ['fl', 'fr', 'r'].map((k) => [EDGE.headsMm[k][0], EDGE.headsMm[k][2]]);
const SUPPORT_XZ = { wheelL: [-GEO.trackHalfMm, 0], wheelR: [GEO.trackHalfMm, 0], caster: [0, GEO.casterZMm] };
const A_STOP = STOP.softDecelG * 9.81, A_SOFT = 0.5 * A_STOP, A_DRIVE = 2.0;  // m/s^2 (A_STOP = the design coast stop case)
const SPOT_MM = STOP.spotMm, CHATTER_MM = 1;
const STOPDIST_MM = (N.capReverseMps ** 2) / (2 * A_STOP) * 1000;             // stop distance from the reverse cap
const STOP_MS = Math.ceil(N.capReverseMps / A_STOP * 1000) + loopPeriodMs + 10;  // stop time from the reverse cap + a tick + 10 ms
// A convex CCW desk polygon as edge lines [ax, az, outward nx, nz]; outside() > 0 = past the nearest edge line (mm).
const prepPoly = (poly) => poly.map((a, i) => { const b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ez = b[1] - a[1], L = Math.hypot(ex, ez); return [a[0], a[1], ez / L, -ex / L]; });
const outside = (P, px, pz) => { let w = -Infinity; for (const [ax, az, nx, nz] of P) { const d = (px - ax) * nx + (pz - az) * nz; if (d > w) w = d; } return w; };
const toWorld = (R, b) => [R.x + b[0] * Math.cos(R.psi) + b[1] * Math.sin(R.psi), R.z - b[0] * Math.sin(R.psi) + b[1] * Math.cos(R.psi)];
const spinSecondsFor = (rad) => rad * (N.trackHalfMm / 1000) / N.turnSpinMps;

function simRun({ poly, x, z, psiDeg, cmd, tEndMs, rules = M.rules, seed = 1, chatter = true }) {
  let sd = seed >>> 0;
  const sr = () => { sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0; return sd / 4294967296; };
  const rand = (lo, hi) => lo + (hi - lo) * sr();
  const rdir = () => (sr() < 0.5 ? 1 : -1);
  const R = {
    x, z, psi: psiDeg * Math.PI / 180, wL: 0, wR: 0, rampL: 0, rampR: 0, mode: 'idle', lastReqMode: 'idle', l: 0, r: 0,
    needRearm: true, exploreOff: false, stuck: false, floorSettled: true, floorSinceMs: 0,
    cliff: [false, false, false], lowRun: [0, 0, 0], irq: [false, false, false], rawPrev: [false, false, false],
    man: { kind: 'none', phase: 'done', phaseMs: 0, rev: 0, turn: 0, dir: 1, turnAfter: false, tries: 0, endMs: 0, edgeMask: 0 },
    ex: { active: false, next: 0, straightSince: 0 },
    backing: false, frontPrev: [false, false], frontFloorMs: [0, 0], frontClearMs: 0, edgeBackEp: false, retrace: 0,
  };
  const COAST = { kind: 'coast', vL: 0, vR: 0 };
  let out = COAST;
  const log = { fell: null, firstCliffMs: null, epMs: null, epPos: null, revAfterEp: 0, travelAfterEp: 0, r03b: 0, r04: 0, escapeRevMm: 0, stopMs: null, trace: [], fwdMm: 0, revMm: 0 };
  let lastId = null, lastMoveMs = 0;
  const retraceUpdate = (all, dt) => {  // mirror of body_safety.h retraceUpdate()
    const mean = 0.5 * (R.rampL + R.rampR);
    if (all || Math.abs(R.rampL - R.rampR) >= N.minDriveMps) R.retrace = 0;
    else if (mean >= N.minDriveMps) R.retrace = Math.min(N.retraceMaxMm, R.retrace + N.retraceBudgetFactor * mean * dt * 1000);
    else if (mean < 0) R.retrace = Math.max(0, R.retrace + mean * dt * 1000);  // any reverse spends it
  };
  const noteMotion = () => {  // mirror of body_safety.h noteMotion()
    const mean = 0.5 * (R.rampL + R.rampR);
    if (mean <= -N.minDriveMps) R.backing = true;
    else if (mean >= N.minDriveMps || Math.abs(R.rampL - R.rampR) >= N.minDriveMps) R.backing = false;
  };
  const edgeBackUpdate = (fl, fr, all, now) => {  // mirror of body_safety.h edgeBackUpdate()
    const cur = [fl, fr];
    const escaping = R.man.kind === 'edge' && (R.man.phase === 'stop' || R.man.phase === 'reverse');
    let newFront = false;
    for (let i = 0; i < 2; i++) {
      const sameEdge = escaping && (R.man.edgeMask & (1 << i)) !== 0;
      if (cur[i] && !R.frontPrev[i] && now - R.frontFloorMs[i] >= N.edgeNewMs && !sameEdge) newFront = true;
      if (!cur[i] && R.frontPrev[i]) R.frontFloorMs[i] = now;
      R.frontPrev[i] = cur[i];
    }
    if (fl || fr) R.frontClearMs = 0; else if (R.frontClearMs === 0) R.frontClearMs = now;
    const backingNow = R.backing || (R.man.kind !== 'none' && R.man.phase === 'reverse');
    if (all) { R.edgeBackEp = false; R.backing = false; }
    else if (newFront && backingNow) R.edgeBackEp = true;
    else if (R.edgeBackEp && R.frontClearMs !== 0 && now - R.frontClearMs >= N.floorSettleMs) R.edgeBackEp = false;
  };
  const endExplore = () => { if (R.mode === 'explore') { R.exploreOff = true; R.mode = 'idle'; } R.ex.active = false; };
  const exploreReset = (now) => { R.ex.active = true; R.ex.next = now + 1000 * rand(N.wanderEveryMinS, N.wanderEveryMaxS); R.ex.straightSince = now; };
  const manStart = (kind, now, explore, dir, turnDeg) => {  // mirror of body_motion.h manStart()
    const m = { kind, phase: 'done', phaseMs: now, rev: 0, turn: turnDeg * Math.PI / 180, dir, turnAfter: false, tries: R.man.tries, endMs: R.man.endMs, edgeMask: 0 };
    if (kind === 'edge') { m.phase = 'stop'; m.rev = N.escapeReverseMm; m.turnAfter = explore; }
    else if (kind === 'wander') { m.phase = 'turn'; m.turnAfter = true; }
    else throw new Error(`I25 model: manoeuvre ${kind} is not modelled`);
    R.man = m;
  };
  const manNextAfterStop = (m, now, rearFloor) => { m.phaseMs = now; m.phase = m.rev > 0 && rearFloor ? 'reverse' : m.turnAfter && m.turn > 0 ? 'turn' : 'done'; };
  const manStep = (now, dt, rearFloor, reverseOk) => {  // mirror of body_motion.h manStep()
    const m = R.man, age = now - m.phaseMs, o = { kind: 'coast', vL: 0, vR: 0, done: false };
    if (m.phase === 'stop') { if (age >= N.brakeHoldMs) manNextAfterStop(m, now, rearFloor); }
    else if (m.phase === 'soft') { o.kind = 'soft'; if (age >= N.softBrakeMs) { o.kind = 'coast'; manNextAfterStop(m, now, rearFloor); } }
    else if (m.phase === 'reverse') {
      m.rev -= Math.abs(0.5 * (R.rampL + R.rampR)) * dt * 1000;
      if (!reverseOk) m.rev = 0;
      o.kind = 'drive';
      if (m.rev <= 0 || age > Math.trunc(3000 * (N.escapeReverseMm / 1000 / N.escapeReverseMps)) + N.rampMs) { m.rev = 0; m.phaseMs = now; m.phase = m.turnAfter && m.turn > 0 ? 'turn' : 'done'; }
      else { o.vL = o.vR = -N.escapeReverseMps; }
    } else if (m.phase === 'turn') {
      m.turn -= Math.abs(R.rampR - R.rampL) / (2 * N.trackHalfMm / 1000) * dt;
      o.kind = 'drive';
      if (m.turn <= 0 || age > Math.trunc(3000 * spinSecondsFor(Math.PI)) + N.rampMs) { m.turn = 0; m.phaseMs = now; m.phase = 'done'; }
      else { o.vL = m.dir * N.turnSpinMps; o.vR = -m.dir * N.turnSpinMps; }
    } else { o.kind = 'drive'; if (Math.abs(R.rampL) < N.minDriveMps && Math.abs(R.rampR) < N.minDriveMps) o.done = true; }
    return o;
  };
  const onManeuverDone = (now) => {  // mirror of body_safety.h onManeuverDone()
    if (R.man.kind === 'edge') { R.man.endMs = now; if (R.mode !== 'explore') R.needRearm = true; }
    R.man.kind = 'none';
    if (R.mode === 'explore') { R.ex.straightSince = now; R.ex.next = now + 1000 * rand(N.wanderEveryMinS, N.wanderEveryMaxS); }
  };
  const startEdgeEscape = (fl, fr, now) => {  // mirror of body_safety.h startEdgeEscape()
    const same = R.man.kind === 'edge' || (R.man.endMs !== 0 && now - R.man.endMs < N.edgeEpisodeMs);
    const tries = same ? R.man.tries + 1 : 1;
    if (tries > N.escapeTries) { R.man = { kind: 'none', phase: 'done', phaseMs: now, rev: 0, turn: 0, dir: 1, turnAfter: false, tries: 0, endMs: 0, edgeMask: 0 }; R.stuck = true; R.needRearm = true; endExplore(); return; }
    manStart('edge', now, R.mode === 'explore', fl && !fr ? 1 : fr && !fl ? -1 : rdir(), rand(N.edgeTurnMinDeg, N.escapeTurnMaxDeg));
    R.man.tries = tries;
    R.man.edgeMask = (fl ? 1 : 0) | (fr ? 2 : 0);
  };
  const P = prepPoly(poly);
  const outsideBody = (b) => { const c = Math.cos(R.psi), s = Math.sin(R.psi); return outside(P, R.x + b[0] * c + b[1] * s, R.z - b[0] * s + b[1] * c); };
  const rawHeads = () => HEAD_XZ.map((h) => {
    const o = outsideBody(h);
    return chatter && Math.abs(o - SPOT_MM) < CHATTER_MM ? sr() < 0.5 : o > SPOT_MM;
  });
  R.rawPrev = rawHeads();
  for (let now = 0, nextTick = 0; now <= tEndMs; now++) {
    // sensors at 1 ms: a rising edge between ticks runs the fast path (mirror of edgeFastPath)
    const raw = rawHeads();
    for (let i = 0; i < 3; i++) {
      if (raw[i] && !R.rawPrev[i]) { R.irq[i] = true; if (now < nextTick) { noteMotion(); out = COAST; R.rampL = R.rampR = 0; } }
      R.rawPrev[i] = raw[i];
    }
    if (now >= nextTick) {
      nextTick += loopPeriodMs;
      for (let i = 0; i < 3; i++) {  // edgesSample()
        const high = raw[i] || R.irq[i]; R.irq[i] = false;
        if (high) { R.cliff[i] = true; R.lowRun[i] = 0; } else if (R.cliff[i] && ++R.lowRun[i] >= N.edgeClearSamples) { R.cliff[i] = false; R.lowRun[i] = 0; }
      }
      const [fl, fr, rr] = R.cliff, all = fl && fr && rr;
      if ((fl || fr || rr) && log.firstCliffMs === null) log.firstCliffMs = now;
      if (all) { R.floorSettled = false; R.floorSinceMs = 0; }
      else if (!fl && !fr && !rr) { if (!R.floorSinceMs) R.floorSinceMs = now || 1; if (!R.floorSettled && now - R.floorSinceMs >= N.floorSettleMs) R.floorSettled = true; }
      else R.floorSinceMs = 0;
      const c = cmd(now);  // step 4: a new command every tick (never stale)
      if (c.mode === 'explore') {
        if (R.exploreOff) R.mode = 'idle';
        else {
          if (R.mode !== 'explore' && R.lastReqMode !== 'explore') { exploreReset(now); R.needRearm = false; R.retrace = 0; R.stuck = false; }
          if (R.lastReqMode !== 'explore' || R.mode === 'explore') R.mode = 'explore';
        }
      } else if (c.mode === 'manual') {
        R.exploreOff = false; R.ex.active = false; R.mode = 'manual'; R.l = c.l; R.r = c.r;
        if (c.l === 0 && c.r === 0) { R.needRearm = false; R.stuck = false; }
      } else { R.exploreOff = false; R.ex.active = false; R.mode = 'idle'; }
      R.lastReqMode = c.mode;
      retraceUpdate(all, loopPeriodMs / 1000);  // step 7
      noteMotion();
      edgeBackUpdate(fl, fr, all, now);
      if (R.edgeBackEp && log.epMs === null) { log.epMs = now; log.epPos = [R.x, R.z]; }
      const s = { mode: R.mode, fl, fr, rr, bootPassed: true, latched: false, floorSettled: R.floorSettled, railStop: false, railHalf: false,
        tofMissing: false, tofFresh: true, tofTarget: false, tofMm: 8190, oledFault: false, pressEvent: false, button: false, linkLost: false,
        stale: false, needRearm: R.needRearm, stallEvent: false, stuck: R.stuck, exActive: R.ex.active, wanderDue: false, slow: false, creep: false,
        l: R.l, r: R.r, rampL: R.rampL, rampR: R.rampR, man: { kind: R.man.kind, phase: R.man.phase, dir: R.man.dir }, edgeBackEp: R.edgeBackEp,
        retraceEmpty: R.mode === 'manual' && R.retrace <= retraceNeedMm(Math.max(0, -0.5 * (R.rampL + R.rampR))) };
      const { C } = conditions(s);
      const { term, mods } = scan(C, R.mode, rules);
      const id = term ? term.id : R.man.kind !== 'none' ? `man-${R.man.kind}-${R.man.phase}` : 'behaviour';
      if (id !== lastId && log.trace.length < 16) log.trace.push(`${now}:${id}:${R.cliff.map((c) => (c ? 'C' : 'f')).join('')}`);
      lastId = id;
      if (term) {  // step 9, terminal
        if (term.id === 'r03b-edge-front-backing') log.r03b++;
        if (term.do === 'edge-escape') log.r04++;
        const flags = () => { if (term.needsRearm) R.needRearm = true; if (term.endsExplore) endExplore(); };
        if (term.do === 'lock' || term.do === 'hold' || term.do === 'edge-brake') { R.man.kind = 'none'; R.rampL = R.rampR = 0; out = COAST; flags(); }
        else if (term.do === 'soft-stop') { R.man.kind = 'none'; R.rampL = R.rampR = 0; out = { kind: 'soft', vL: 0, vR: 0 }; flags(); }
        else if (term.do === 'edge-escape') { startEdgeEscape(fl, fr, now); R.rampL = R.rampR = 0; out = COAST; }
        else throw new Error(`I25 model: action ${term.do} (${term.id}) is not modelled`);
      } else {  // step 9, behaviour + modifiers
        const lc = { mode: R.mode, slow: false, creep: false, half: mods.has('half-speed'), slowZone: mods.has('slow-zone'), noForward: mods.has('no-forward'), noReverse: mods.has('no-reverse'), noRetrace: mods.has('no-retrace'), tofMm: 8190 };
        let tL = 0, tR = 0, kind = 'drive', done = false;
        if (R.man.kind !== 'none') { const o = manStep(now, loopPeriodMs / 1000, !rr, !lc.noRetrace); kind = o.kind; tL = o.vL; tR = o.vR; done = o.done; }
        else if (R.mode === 'manual') { const cap = modeCap(lc); tL = R.l / 100 * cap; tR = R.r / 100 * cap; }
        else if (R.mode === 'explore') {
          if (!R.ex.active) exploreReset(now);
          if (now - R.ex.next >= 0 || now - R.ex.straightSince >= N.maxStraightS * 1000) { manStart('wander', now, true, rdir(), rand(N.wanderTurnMinDeg, N.wanderTurnMaxDeg)); }
          else tL = tR = N.exploreCruiseMps;
        } else kind = 'coast';
        if (done) onManeuverDone(now);
        if (kind === 'drive') { [tL, tR] = limitWheels(tL, tR, lc); R.rampL = rampStep(R.rampL, tL); R.rampR = rampStep(R.rampR, tR); out = { kind: 'drive', vL: R.rampL, vR: R.rampR }; }
        else { R.rampL = R.rampR = 0; out = kind === 'soft' ? { kind: 'soft', vL: 0, vR: 0 } : COAST; }
        if (R.man.kind === 'edge' && R.man.phase === 'reverse') log.escapeRevMm = Math.max(log.escapeRevMm, N.escapeReverseMm - R.man.rev);
      }
      if (log.epMs !== null && 0.5 * (R.rampL + R.rampR) < -1e-9) log.revAfterEp++;
    }
    // physics, 1 ms
    const dt = 0.001;
    const toward = (w, target, aUp, aDown) => { const d = target - w; const a = Math.abs(target) > Math.abs(w) && target * w >= 0 ? aUp : aDown; return Math.abs(d) <= a * dt ? target : w + Math.sign(d) * a * dt; };
    if (out.kind === 'drive') { R.wL = toward(R.wL, out.vL, A_DRIVE, A_STOP); R.wR = toward(R.wR, out.vR, A_DRIVE, A_STOP); }
    else { const a = out.kind === 'soft' ? A_SOFT : A_STOP; R.wL = toward(R.wL, 0, a, a); R.wR = toward(R.wR, 0, a, a); }
    const v = 0.5 * (R.wL + R.wR) * 1000, om = (R.wL - R.wR) / (2 * N.trackHalfMm / 1000);
    if (v > 0) log.fwdMm += v * dt; else log.revMm -= v * dt;  // body travel along its heading (mm)
    R.x += v * Math.sin(R.psi) * dt; R.z += v * Math.cos(R.psi) * dt; R.psi += om * dt;
    if (log.epPos) log.travelAfterEp = Math.max(log.travelAfterEp, Math.hypot(R.x - log.epPos[0], R.z - log.epPos[1]));
    for (const [part, b] of SUPPORT_LIST) if (!log.fell && outsideBody(b) > 0) log.fell = { part, atMs: now };
    if (log.fell) break;
    const still = Math.abs(R.wL) + Math.abs(R.wR) < 1e-6;
    if (log.stopMs === null && log.firstCliffMs !== null && still) log.stopMs = now;
    if (!still) lastMoveMs = now;
    else if (log.firstCliffMs !== null && now - lastMoveMs > 3000) break;  // stood still for 3 s after an edge: nothing more happens
  }
  return log;
}
const SUPPORT_LIST = Object.entries(SUPPORT_XZ);

{
  const BIG = 5000;
  const halfPlane = [[-BIG, -BIG], [BIG, -BIG], [BIG, 0], [-BIG, 0]];  // desk z < 0, edge along z = 0
  // place the rover so the nearest head or support point is `gap` mm from the edge
  const nearest = (psiDeg) => {
    const R = { x: 0, z: 0, psi: psiDeg * Math.PI / 180 };
    return Math.max(...[...HEAD_XZ, ...Object.values(SUPPORT_XZ)].map((b) => toWorld(R, b)[1]));
  };
  const at = (psiDeg, gap) => ({ x: 0, z: -gap - nearest(psiDeg), psiDeg });
  const held = (l, r) => (now) => ({ mode: 'manual', l: now < 10 ? 0 : l, r: now < 10 ? 0 : r });
  const pumped = (l, r) => (now) => ({ mode: 'manual', l: now < 10 || now % 1700 >= 1500 ? 0 : l, r: now < 10 || now % 1700 >= 1500 ? 0 : r });
  const explore = () => ({ mode: 'explore' });
  // A / B: held and pumped (re-armed every 1.7 s) manual reverse toward an edge behind, 0-89 deg from the edge normal.
  // They run on the table WITHOUT rule r21b (ELEC-03), so the reverse starts from rest and the r03b layer (ELEC-02) is
  // what they test; E-G below run the real table.
  const sweep = (cmdOf, rules, tEndMs = 15000) => {
    const rows = [];
    for (let th = 0; th <= 89; th++) {
      const psi = 180 + th;
      const log = simRun({ poly: halfPlane, ...at(psi, 15), cmd: cmdOf(), tEndMs, rules, seed: 100 + th });
      const fellClass = !log.fell ? null : log.firstCliffMs === null || log.fell.atMs <= log.firstCliffMs + STOP_MS ? 'geometry' : log.epMs !== null && log.revAfterEp > 0 ? 'reverse-after-front-edge' : 'other';
      rows.push({ th, ...log, fellClass });
    }
    return rows;
  };
  const noRetrace = M.rules.filter((r) => r.id !== 'r21b-retrace-empty');
  const noFix = noRetrace.filter((r) => r.id !== 'r03b-edge-front-backing');
  const A = sweep(() => held(-100, -100), noRetrace), B = sweep(() => pumped(-100, -100), noRetrace), A0 = sweep(() => held(-100, -100), noFix);
  const viol = (rows) => rows.filter((r) => r.epMs !== null && (r.revAfterEp > 0 || r.travelAfterEp > STOPDIST_MM + 0.5));
  const badFalls = (rows) => rows.filter((r) => r.fell && r.fellClass !== 'geometry');
  const falls = (rows) => rows.filter((r) => r.fell).map((r) => r.th);
  // C: held manual forward into an edge ahead (-80..80 deg) from 60 mm (so the reverse budget covers the escape): the
  // escape reverse still runs and nothing falls. C2: the same from 15 mm (a small budget): nothing falls, r03b never
  // fires and the escape reverse stays inside the budget.
  const C = [], C2 = [];
  for (let th = -80; th <= 80; th += 5) {
    C.push({ th, ...simRun({ poly: halfPlane, ...at(th, 60), cmd: held(100, 100), tEndMs: 6000, seed: 500 + th }) });
    C2.push({ th, ...simRun({ poly: halfPlane, ...at(th, 15), cmd: held(100, 100), tEndMs: 6000, seed: 700 + th }) });
  }
  const cBad = C.filter((r) => r.fell || r.r03b > 0 || (Math.abs(r.th) <= 60 && r.escapeRevMm < 0.75 * N.escapeReverseMm));
  const c2Bad = C2.filter((r) => r.fell || r.r03b > 0 || r.revMm > N.retraceBudgetFactor * r.fwdMm + 0.5);
  // D: explore toward a straight edge (-85..85 deg) and on a 600 x 400 mm desk (random starts)
  const D = [];
  for (let th = -85; th <= 85; th += 5) D.push({ th, ...simRun({ poly: halfPlane, ...at(th, 60), cmd: explore, tEndMs: 10000, seed: 900 + th }) });
  const desk = [[-300, -200], [300, -200], [300, 200], [-300, 200]];
  for (let k = 0; k < 12; k++) {
    let sd = 4242 + k * 7919; const sr = () => { sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0; return sd / 4294967296; };
    D.push({ desk: k, ...simRun({ poly: desk, x: -120 + 240 * sr(), z: -80 + 160 * sr(), psiDeg: 360 * sr(), cmd: explore, tEndMs: 30000, seed: 31 + k }) });
  }
  const dBad = D.filter((r) => r.fell);
  const teeth = viol(A0).length > 0 && badFalls(A0).length > 0;
  const ok = !viol(A).length && !viol(B).length && !badFalls(A).length && !badFalls(B).length && !cBad.length && !c2Bad.length && !dBad.length && teeth;
  const list = (a) => (a.length ? `[${a.join(',')}]` : 'none');
  check('I25 edge scenario sweep (front edge while backing, head-on escape, explore)', ok,
    `held reverse 0-89 deg (table without r21b): ${A.filter((r) => r.epMs !== null).length} front-edge-while-backing stops, ${viol(A).length} reversed or slid on (max ${Math.max(0, ...A.filter((r) => r.epMs !== null).map((r) => r.travelAfterEp)).toFixed(2)} mm after the stop, stop limit ${(STOPDIST_MM + 0.5).toFixed(2)} mm); ` +
    `falls ${list(falls(A))} all before or while stopping from the first CLIFF (no sensor could stop them: the reason for rule r21b, I27); ` +
    `pumped reverse: ${viol(B).length} violations, falls ${list(falls(B))}; head-on forward -80..80 deg from 60 mm: ${cBad.length} problems, r03b fired ${C.reduce((n, r) => n + r.r03b, 0)} times, ` +
    `escape reverse kept (min ${Math.min(...C.filter((r) => Math.abs(r.th) <= 60).map((r) => r.escapeRevMm)).toFixed(1)} mm); from 15 mm: ${c2Bad.length} problems (escape reverse inside the budget); explore ${D.length} runs: ${dBad.length} falls, ` +
    `${D.reduce((n, r) => n + r.r04, 0)} edge escapes, ${D.reduce((n, r) => n + r.r03b, 0)} r03b stops; ` +
    `teeth: without r03b the held reverse reverses after a front edge at ${list(viol(A0).map((r) => r.th))} and falls at ${list(badFalls(A0).map((r) => r.th))} (${teeth ? 'caught' : 'NOT caught'})`);

  // ---- I27: the real table (with r21b) on the same model ----
  // E: held reverse from rest toward an edge behind, 0-89 deg: Pip does not back up at all (no budget after boot).
  const E = sweep(() => held(-100, -100), M.rules, 6000);
  const eBad = E.filter((r) => r.fell || r.revMm >= 1);
  // F: a straight forward run away from the edge (120, 300, 700 or 1500 ms at full forward), a 300 ms stop, then a held
  // reverse back toward the edge, 0-89 deg: Pip backs up at most budgetFactor x the run (and at most maxMm), never falls.
  const thenBack = (fwdMs) => (now) => {
    const l = now < 10 ? 0 : now < 10 + fwdMs ? 100 : now < 310 + fwdMs ? 0 : -100;
    return { mode: 'manual', l, r: l };
  };
  const F = [];
  for (const fwdMs of [120, 300, 700, 1500])
    for (let th = 0; th <= 89; th++) F.push({ th, fwdMs, ...simRun({ poly: halfPlane, ...at(180 + th, 15), cmd: thenBack(fwdMs), tEndMs: fwdMs + 5000, seed: 1300 + th }) });
  const RT = design.safety.reverseRetrace;  // limits from the design itself, not from the resolved numbers
  const fBad = F.filter((r) => r.fell || r.revMm > Math.min(RT.budgetFactor * r.fwdMm, RT.maxMm) + 0.5);
  // G: forward 400 ms, a turn (one wheel forward, one back) for 300 ms, a 300 ms stop, then a held reverse: no back-up.
  const turnThenBack = (now) => {
    const [l, r] = now < 10 ? [0, 0] : now < 410 ? [100, 100] : now < 710 ? [100, -100] : now < 1010 ? [0, 0] : [-100, -100];
    return { mode: 'manual', l, r };
  };
  const G = [];
  for (let th = 0; th <= 89; th += 3) G.push({ th, ...simRun({ poly: halfPlane, ...at(180 + th, 15), cmd: turnThenBack, tEndMs: 5000, seed: 1700 + th }) });
  const gBad = G.filter((r) => r.fell || r.revMm >= 1);
  const retraceTeeth = falls(A).length > 0;  // the same placements without r21b drop a wheel
  const R21B = M.rules.find((r) => r.id === 'r21b-retrace-empty');
  const numbersOk = N.retraceBudgetFactor === RT.budgetFactor && RT.budgetFactor > 0 && RT.budgetFactor <= 1 && N.retraceMaxMm === RT.maxMm && RT.appliesTo.join() === 'manual';
  const i27ok = !!R21B && !R21B.terminal && R21B.modes === MODE_BITS.manual && numbersOk && !fails.I27 && !eBad.length && !fBad.length && !gBad.length && retraceTeeth;
  const maxBy = (rows, f) => Math.max(0, ...rows.map(f));
  check('I27 manual reverse only retraces the straight path just driven forward (rule r21b)', i27ok,
    !R21B ? 'rule r21b-retrace-empty missing' : !numbersOk ? `numbers ${N.retraceBudgetFactor} / ${N.retraceMaxMm} mm do not match design.safety.reverseRetrace (${RT.budgetFactor} / ${RT.maxMm} mm, appliesTo ${RT.appliesTo})` : fails.I27?.[0] ||
    `budget empty -> no reverse target (scenarios); held reverse from rest 0-89 deg: ${eBad.length} problems (max ${maxBy(E, (r) => r.revMm).toFixed(2)} mm back); ` +
    `after a straight run (${F.length} runs, 4 lengths, 0-89 deg): ${fBad.length} problems, back-up / run max ${maxBy(F.filter((r) => r.fwdMm > 1), (r) => r.revMm / r.fwdMm).toFixed(3)} (limit ${RT.budgetFactor}), longest back-up ${maxBy(F, (r) => r.revMm).toFixed(1)} mm (limit ${RT.maxMm} mm), falls ${list(falls(F))}; ` +
    `after a turn: ${gBad.length} problems (max ${maxBy(G, (r) => r.revMm).toFixed(2)} mm back); teeth: without r21b the same placements fall at ${list(falls(A))} (${retraceTeeth ? 'caught' : 'NOT caught'})`);
  if (process.argv.includes('--sweep')) {
    for (const [name, rows] of [['A held reverse (no r21b)', A], ['B pumped reverse (no r21b)', B], ['A0 held reverse without r03b and r21b', A0]])
      console.log(`${name}: ` + rows.filter((r) => r.fell || r.epMs !== null).map((r) => `${r.th}:${r.fell ? r.fell.part + '@' + r.fell.atMs + '/' + r.fellClass : 'ok'}${r.epMs !== null ? ' ep' + r.epMs + ' rev' + r.revAfterEp + ' slide' + r.travelAfterEp.toFixed(1) : ''}`).join(' '));
    console.log('C head-on from 60 mm: ' + C.map((r) => `${r.th}:${r.fell ? 'FELL' : 'ok'} rev${r.escapeRevMm.toFixed(0)} r03b${r.r03b}`).join(' '));
    for (const r of C.filter((x) => x.escapeRevMm < 0.75 * N.escapeReverseMm)) console.log(`  C ${r.th} deg trace: ${r.trace.join(' ')}`);
    console.log('C2 head-on from 15 mm: ' + C2.map((r) => `${r.th}:${r.fell ? 'FELL' : 'ok'} fwd${r.fwdMm.toFixed(0)} back${r.revMm.toFixed(1)} r03b${r.r03b}`).join(' '));
    console.log('D explore: ' + D.map((r) => `${r.th ?? 'desk' + r.desk}:${r.fell ? 'FELL ' + r.fell.part : 'ok'} esc${r.r04} r03b${r.r03b}`).join(' '));
    console.log('E reverse from rest: ' + (E.filter((r) => r.fell || r.revMm > 0.05).map((r) => `${r.th}:${r.fell ? 'FELL' : 'ok'} back${r.revMm.toFixed(2)}`).join(' ') || `no motion at any heading (max ${maxBy(E, (r) => r.revMm).toFixed(3)} mm)`));
    for (const fwdMs of [120, 300, 700, 1500]) {
      const rows = F.filter((r) => r.fwdMs === fwdMs);
      console.log(`F ${fwdMs} ms run: fwd ${Math.min(...rows.map((r) => r.fwdMm)).toFixed(1)}-${Math.max(...rows.map((r) => r.fwdMm)).toFixed(1)} mm, back ${Math.min(...rows.map((r) => r.revMm)).toFixed(1)}-${Math.max(...rows.map((r) => r.revMm)).toFixed(1)} mm, falls ${list(falls(rows))}`);
    }
    console.log('G after a turn: ' + G.map((r) => `${r.th}:${r.fell ? 'FELL' : 'ok'} back${r.revMm.toFixed(2)}`).join(' '));
  }
}

// ---------------- I26 motor outputs (mirrors of body_motors.h writeChannel and body_safety.h softStopOut) ----------------
function writeChannel(o) {  // -> [IN1, IN2] duty fractions
  if (o.kind === 'coast') return [0, 0];
  let s = o.x;
  if (s > N.dutyCap) s = N.dutyCap;
  if (s < -N.dutyCap) s = -N.dutyCap;
  return s >= 0 ? [Math.max(0, s), 0] : [0, -s];
}
const channelState = ([a, b]) => (a > 0 && b > 0 ? 'both' : a > 0 ? 'forward' : b > 0 ? 'reverse' : 'coast');
function softStopOut(age, startL, startR) {  // after its first tick (startL/R = driveFraction of the ramp when it began)
  if (age >= N.softBrakeMs || (startL === 0 && startR === 0)) return [{ kind: 'coast', x: 0 }, { kind: 'coast', x: 0 }];
  const k = 1 - age / N.softBrakeMs;
  return [{ kind: 'soft', x: startL * k }, { kind: 'soft', x: startR * k }];
}
{
  const problems = [];
  let n = 0;
  for (const kind of ['coast', 'soft', 'drive'])
    for (let i = -120; i <= 120; i++) {
      const x = i / 100, out = writeChannel({ kind, x }), st = channelState(out);
      n++;
      if (st === 'both') problems.push(`${kind} ${x} drives both inputs`);
      if (kind === 'coast' && st !== 'coast') problems.push(`coast is ${st}`);
      if (Math.max(...out) > N.dutyCap + 1e-9) problems.push(`${kind} ${x}: duty above the cap`);
      for (let lost = 0; lost < 2; lost++) {  // a loose motor-input jumper: that input reads LOW through its pull-down
        const o2 = [...out];
        o2[lost] = 0;
        const st2 = channelState(o2);
        if (!(st2 === 'coast' || (o2[0] === out[0] && o2[1] === out[1]))) problems.push(`${kind} ${x} with IN${lost + 1} lost: ${st2}`);
      }
    }
  for (const sL of [-0.8, -0.3, 0, 0.25, 0.8])
    for (const sR of [-0.8, 0, 0.5])
      for (let age = 0; age <= N.softBrakeMs + 20; age++) {
        const [L, R] = softStopOut(age, sL, sR);
        for (const [o, s0] of [[L, sL], [R, sR]]) {
          if (Math.abs(o.x) > Math.abs(s0) + 1e-12 || o.x * s0 < -1e-12) problems.push(`soft stop from ${s0} at ${age} ms gives ${o.x}`);
          if (age >= N.softBrakeMs && o.kind !== 'coast') problems.push(`soft stop from ${s0} is not coast after ${age} ms`);
        }
      }
  const brakeTexts = M.actions.filter((a) => /\b(full|soft|short) brake\b|IN1 = IN2 = HIGH/i.test(a.motors)).map((a) => a.id);
  if (brakeTexts.length) problems.push(`action texts promise a brake: ${brakeTexts.join(', ')}`);
  if (!/coast/.test(actById.lock.motors) || !/IN1 = IN2 = LOW/.test(actById.lock.motors)) problems.push('the lock action is not coast');
  check('I26 motor outputs: never both inputs of a channel, every stop coasts, a lost input only coasts', problems.length === 0,
    problems.slice(0, 3).join('; ') || `writeChannel mirror over ${n} outputs x 2 lost inputs, soft stop over ${15 * (N.softBrakeMs + 21)} cases; the lock action: "${actById.lock.motors.slice(0, 42)}..."`);
}

// ---------------- report ----------------
const failed = results.filter((r) => !r.ok);
if (!quiet || failed.length) for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id}${r.detail ? '  - ' + (typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail)) : ''}`);
console.log(`test-safety: ${results.length - failed.length}/${results.length} invariants hold (${count} scenarios)`);
process.exit(failed.length ? 1 : 0);
