// body_safety.h - the safety task: 200 Hz on core PIP_LOOP_CORE, task watchdog PIP_WATCHDOG_MS with panic.
// Every tick: read sensors -> compute the conditions -> scan PIP_RULES (generated
// from data/safety.json) -> the first TERMINAL rule decides, otherwise behaviour + MODIFIER rules ->
// ramp -> motors. Phone commands only ever reach the motors through this function.
#pragma once
#include <Arduino.h>
#include "esp_task_wdt.h"
#include "pip_safety_table.h"
#include "pip_buzzer.h"
#include "body_state.h"
#include "body_motors.h"
#include "body_sense.h"
#include "body_motion.h"

struct SafetyCtx {
  EdgeFilter edge;
  RailFilter rail;
  Maneuver man;
  ExploreState ex;
  uint8_t mode;          // active PipMode
  uint8_t lastReqMode;   // mode the phone asked for last time (explore start detection)
  uint32_t lastCounter;  // last command counter seen
  bool needRearm;        // after any stop: manual needs l = r = 0, explore needs a fresh start
  bool exploreOff;       // Pip ended explore: the phone must send stop/manual before explore again
  bool bootPassed;
  bool edgeBootNoted;
  uint32_t bootMs;
  bool floorSettled;
  uint32_t floorSinceMs;
  bool railStop, railHalf;
  uint32_t railStopRecMs, railHalfRecMs;
  float rampL, rampR;
  uint32_t softStartMs;
  int lastTerm;
  uint16_t stallRefMm;
  uint32_t stallRefMs;
  uint8_t holdFace;
  uint32_t holdFaceUntil;
  uint32_t lastCmdActivityMs;
  uint32_t prevFaults;
  bool liftedPrev;
  uint32_t ticks, rateMs;
  uint16_t loopHz;
  uint32_t lastTickMs;
  // Front edge while backing (rule r03b, QA finding ELEC-02)
  bool backing;               // Pip's last move was backward (a stop keeps it; a forward move, a turn or a lift clears it)
  bool frontPrev[2];          // FL, FR on the last tick (to see a front edge appear)
  uint32_t frontFloorMs[2];   // when FL / FR last went from CLIFF to floor
  uint32_t frontClearMs;      // when FL and FR both last went to floor (0 = a front sensor reads CLIFF)
  bool edgeBackEp;            // a front edge appeared while Pip was backing: no reverse until the episode ends
  // Soft stop (QA finding ELEC-01): the signed drive fractions when it began; they ramp to 0, then coast
  float softL, softR;
  // Manual reverse budget (design.safety.reverseRetrace, QA finding ELEC-03), mm; 0 at boot
  float retraceMm;
};
static SafetyCtx S = {};

// Manual reverse budget (rule r21b). The straight forward travel since the last turn, times PIP_RETRACE_BUDGET_FACTOR,
// at most PIP_RETRACE_MAX_MM (forward counts only at PIP_MIN_DRIVE_MPS or more); any reverse, however slow, spends it;
// a turn or curve (wheels at different speeds) or a lift sets it to 0 (boot: 0; explore start: 0). From the ramp speeds
// of the last tick (the calibrated speeds the wheels were driven at) and the tick time. Mirrored in
// scripts/test-safety.mjs (I25/I27).
static inline void retraceUpdate(bool all, float dt) {
  const float mean = 0.5f * (S.rampL + S.rampR);
  if (all || fabsf(S.rampL - S.rampR) >= PIP_MIN_DRIVE_MPS) S.retraceMm = 0.0f;
  else if (mean >= PIP_MIN_DRIVE_MPS) S.retraceMm = fminf((float)PIP_RETRACE_MAX_MM, S.retraceMm + PIP_RETRACE_BUDGET_FACTOR * mean * dt * 1000.0f);
  else if (mean < 0.0f) S.retraceMm = fmaxf(0.0f, S.retraceMm + mean * dt * 1000.0f);  // any reverse spends it
}

// Motion memory for rule r03b. The ramp holds the commanded wheel speeds and every stop zeroes it, so a Pip
// that has stopped keeps the direction of its last move. Called every tick and by the edge fast path just
// before it zeroes the ramp (the brake comes before the tick that reads the edge).
static inline void noteMotion() {
  const float mean = 0.5f * (S.rampL + S.rampR);
  if (mean <= -PIP_MIN_DRIVE_MPS) S.backing = true;
  else if (mean >= PIP_MIN_DRIVE_MPS || fabsf(S.rampL - S.rampR) >= PIP_MIN_DRIVE_MPS) S.backing = false;
}

// Rule r03b episode (data/safety.json condition edge-front-backing). A front sensor that goes CLIFF while Pip
// is backing (its last move was backward, or an escape, bump or stall reverse is running) means the edge is
// beside or behind Pip: any reverse goes toward it. A front edge counts as new only after that sensor has read
// floor for PIP_EDGE_NEW_MS, and never for the sensor that started the edge escape now braking or backing away
// (it flickers at the lip of that same edge). The episode ends when both front sensors have read floor for
// PIP_FLOOR_SETTLE_MS, or when Pip is lifted; r03b holds the brake for the whole episode.
static inline void edgeBackUpdate(bool fl, bool fr, bool all, uint32_t now) {
  const bool cur[2] = {fl, fr};
  const bool escaping = S.man.kind == MAN_EDGE && (S.man.phase == PH_STOP || S.man.phase == PH_REVERSE);
  bool newFront = false;
  for (int i = 0; i < 2; i++) {
    const bool sameEdge = escaping && (S.man.edgeMask & (1u << i)) != 0;
    if (cur[i] && !S.frontPrev[i] && now - S.frontFloorMs[i] >= (uint32_t)PIP_EDGE_NEW_MS && !sameEdge) newFront = true;
    if (!cur[i] && S.frontPrev[i]) S.frontFloorMs[i] = now;
    S.frontPrev[i] = cur[i];
  }
  if (fl || fr) S.frontClearMs = 0;
  else if (S.frontClearMs == 0) S.frontClearMs = now;
  const bool backingNow = S.backing || (S.man.kind != MAN_NONE && S.man.phase == PH_REVERSE);
  if (all) {
    S.edgeBackEp = false;  // lifted: a new start
    S.backing = false;
  } else if (newFront && backingNow) {
    S.edgeBackEp = true;
  } else if (S.edgeBackEp && S.frontClearMs != 0 && now - S.frontClearMs >= (uint32_t)PIP_FLOOR_SETTLE_MS) {
    S.edgeBackEp = false;
  }
}

static inline uint8_t modeBit(uint8_t m) {
  return m == PIP_MODE_EXPLORE ? PIP_MODEBIT_EXPLORE : (m == PIP_MODE_MANUAL ? PIP_MODEBIT_MANUAL : PIP_MODEBIT_IDLE);
}

static inline void endExplore() {
  if (S.mode == PIP_MODE_EXPLORE) {
    S.exploreOff = true;
    S.mode = PIP_MODE_IDLE;
  }
  S.ex.active = false;
}

static inline void applyStopFlags(const PipRule& r) {
  if (r.needsRearm) S.needRearm = true;
  if (r.endsExplore) endExplore();
}

static inline void holdFace(uint8_t face, uint32_t now, uint32_t ms) {
  S.holdFace = face;
  S.holdFaceUntil = now + ms;
}

static const char* ruleState(const PipRule& r, const char** why) {
  const char* id = r.id;
  if (!strcmp(id, "r01-fault-latched")) { *why = "fault: restart Pip after fixing it"; return "FAULT"; }
  if (!strcmp(id, "r02-boot")) { *why = "self-test not passed yet"; return "MOTORS LOCKED"; }
  if (!strcmp(id, "r03-lifted")) { *why = "all three edges read CLIFF"; return "LIFTED"; }
  if (!strcmp(id, "r03b-edge-front-backing")) { *why = "front edge while backing: lift Pip back onto the desk"; return "STUCK"; }
  if (!strcmp(id, "r04-edge-front")) { *why = "front edge: stop and back off"; return "EDGE"; }
  if (!strcmp(id, "r05-edge-rear-backing")) { *why = "rear edge while reversing"; return "EDGE"; }
  if (!strcmp(id, "r06-floor-unsettled")) { *why = "waiting for the floor (1 s)"; return "MOTORS LOCKED"; }
  if (!strcmp(id, "r07-rail-stop")) { *why = "rail below 4.3 V: charge the bank"; return "RAIL LOW"; }
  if (!strcmp(id, "r08-tof-missing")) { *why = "distance sensor not answering"; return "SENSOR FAULT"; }
  if (!strcmp(id, "r09-i2c-fault")) { *why = "OLED not answering (I2C bus)"; return "SENSOR FAULT"; }
  if (!strcmp(id, "r10-bump")) { *why = "bumper hit: backing off"; return "BUMP"; }
  if (!strcmp(id, "r11-pat")) { *why = "pat button"; return "PAT"; }
  if (!strcmp(id, "r12-button-held")) { *why = "button held"; return "PAT"; }
  if (!strcmp(id, "r13-link-lost")) { *why = "phone connection closed"; return "STOPPED"; }
  if (!strcmp(id, "r14-cmd-stale")) { *why = "no commands for 300 ms"; return "STOPPED"; }
  if (!strcmp(id, "r15-cmd-stop")) { *why = "idle"; return "IDLE"; }
  if (!strcmp(id, "r16-not-rearmed")) { *why = "release the pad (or tap EXPLORE) to go"; return "READY"; }
  if (!strcmp(id, "r17-stall")) { *why = "stuck: backing off"; return "STALL"; }
  if (!strcmp(id, "r18-obstacle-explore")) { *why = "something in front: turning away"; return "OBSTACLE"; }
  *why = "";
  return "LOCKED";
}

static void startEdgeEscape(bool fl, bool fr, uint32_t now) {
  const bool sameEpisode = S.man.kind == MAN_EDGE || (S.man.endMs != 0 && now - S.man.endMs < PIP_EDGE_EPISODE_MS);
  const uint8_t tries = sameEpisode ? (uint8_t)(S.man.tries + 1) : 1;
  if (tries > PIP_ESCAPE_TRIES) {  // max tries: sad face and stop (design.safety.escape.note)
    S.man.kind = MAN_NONE;
    S.man.tries = 0;
    S.man.endMs = 0;
    faultSet(FAULT_STUCK);
    S.needRearm = true;
    endExplore();
    return;
  }
  const int8_t dir = (fl && !fr) ? 1 : ((fr && !fl) ? -1 : randDir());  // turn away from the triggered side
  manStart(S.man, MAN_EDGE, now, S.mode == PIP_MODE_EXPLORE, dir, randRange(PIP_EDGE_TURN_MIN_DEG, PIP_ESCAPE_TURN_MAX_DEG));
  S.man.tries = tries;
  S.man.edgeMask = (uint8_t)((fl ? 1u : 0u) | (fr ? 2u : 0u));  // rule r03b: this edge's own lip flicker is not a new edge
}

static void onManeuverDone(uint32_t now) {
  switch (S.man.kind) {
    case MAN_EDGE:
      S.man.endMs = now;
      if (S.mode != PIP_MODE_EXPLORE) S.needRearm = true;
      break;
    case MAN_BUMP:  // pat button and bumper are one input: any press ends with Pip stopped
      S.needRearm = true;
      endExplore();
      break;
    case MAN_STALL:
      if (S.mode != PIP_MODE_EXPLORE) S.needRearm = true;
      break;
    default:
      break;
  }
  S.man.kind = MAN_NONE;
  if (S.mode == PIP_MODE_EXPLORE) {
    S.ex.straightSinceMs = now;
    S.ex.nextWanderMs = now + (uint32_t)(1000.0f * randRange(PIP_WANDER_EVERY_MIN_S, PIP_WANDER_EVERY_MAX_S));
  }
}

// PH_SOFT of a bump, stall or obstacle manoeuvre starts from the drive the wheels have now (call before the ramp is zeroed).
static inline void manSoftFrom(const PipSettings& set) {
  S.man.softL = driveFraction(S.rampL, set);
  S.man.softR = driveFraction(S.rampR, set);
}

// Soft stop (design.safety.brakeMode, QA finding ELEC-01): the drive the wheels had when the stop began ramps down to
// 0 over PIP_SOFT_BRAKE_MS, then coast. With fast decay the off part of each PWM period is coast, so a soft stop never
// brakes (IN1 = IN2 = HIGH) and never drives harder than it already did. The ramp is zeroed at once (Pip is stopping).
// Mirrored in scripts/test-safety.mjs (I26).
static void softStopOut(uint32_t now, WheelOut& L, WheelOut& R, const PipSettings& set) {
  if (S.softStartMs == 0) {
    S.softStartMs = now;
    S.softL = driveFraction(S.rampL, set);
    S.softR = driveFraction(S.rampR, set);
  }
  const uint32_t age = now - S.softStartMs;
  if (age >= PIP_SOFT_BRAKE_MS || (S.softL == 0.0f && S.softR == 0.0f)) {
    L = R = WheelOut{WHEEL_COAST, 0.0f};
  } else {
    const float k = 1.0f - (float)age / (float)PIP_SOFT_BRAKE_MS;
    L = WheelOut{WHEEL_SOFT, S.softL * k};
    R = WheelOut{WHEEL_SOFT, S.softR * k};
  }
  S.rampL = S.rampR = 0.0f;
}

static void railLimits(bool valid, float v, uint32_t now) {
  if (!valid) return;
  if (!S.railStop && v < PIP_RAIL_STOP_V) {
    S.railStop = true;
    S.railStopRecMs = 0;
  } else if (S.railStop) {
    if (v > PIP_RAIL_STOP_V + PIP_RAIL_HYSTERESIS_V) {
      if (!S.railStopRecMs) S.railStopRecMs = now;
      if (now - S.railStopRecMs >= PIP_RAIL_RECOVER_MS) S.railStop = false;
    } else {
      S.railStopRecMs = 0;
    }
  }
  if (!S.railHalf && v < PIP_RAIL_HALF_V) {
    S.railHalf = true;
    S.railHalfRecMs = 0;
  } else if (S.railHalf) {
    if (v > PIP_RAIL_HALF_V + PIP_RAIL_HYSTERESIS_V) {
      if (!S.railHalfRecMs) S.railHalfRecMs = now;
      if (now - S.railHalfRecMs >= PIP_RAIL_RECOVER_MS) S.railHalf = false;
    } else {
      S.railHalfRecMs = 0;
    }
  }
}

static void safetyTick() {
  const uint32_t now = millis();
  float dt = (S.lastTickMs ? (float)(now - S.lastTickMs) : (float)PIP_LOOP_PERIOD_MS) / 1000.0f;
  if (dt > 0.05f) dt = 0.05f;
  S.lastTickMs = now;
  const PipSettings set = settingsGet();

  // ---- 1. sensors (no I2C here: the safety task never waits for the bus) ----
  edgesSample(S.edge);
  railSample(S.rail);
  PipTof tof;
  portENTER_CRITICAL(&g_tofMux);
  tof = g_tof;
  portEXIT_CRITICAL(&g_tofMux);
  PipCmd cmd;
  portENTER_CRITICAL(&g_cmdMux);
  cmd = g_cmd;
  portEXIT_CRITICAL(&g_cmdMux);
  const bool linkLost = g_linkLost;
  if (linkLost) g_linkLost = false;
  const bool fl = S.edge.cliff[0], fr = S.edge.cliff[1], rr = S.edge.cliff[2];
  const bool all = fl && fr && rr;

  // ---- 2. rail (200 ms average, calibrated) and its limits ----
  const bool rValid = railValid(S.rail);
  const float rawV = railRawV(S.rail);
  const float railV = rawV * set.railCal;
  railLimits(rValid, railV, now);

  // ---- 3. floor settle: all three floor for PIP_FLOOR_SETTLE_MS after boot or a lift ----
  if (all) {
    S.floorSettled = false;
    S.floorSinceMs = 0;
  } else if (!fl && !fr && !rr) {
    if (!S.floorSinceMs) S.floorSinceMs = now;
    if (!S.floorSettled && now - S.floorSinceMs >= PIP_FLOOR_SETTLE_MS) {
      S.floorSettled = true;
      faultClear(FAULT_EDGE_BOOT);
    }
  } else {
    S.floorSinceMs = 0;
  }
  if (all && !S.liftedPrev) pipBeepCode("fast triple");
  S.liftedPrev = all;

  // ---- 4. a new phone command: modes and re-arming ----
  if (cmd.counter != S.lastCounter) {
    S.lastCounter = cmd.counter;
    const uint8_t req = cmd.mode;
    // "sleepy after no command for 60 s" counts motion requests, not the page's idle keep-alives
    if (req == PIP_MODE_EXPLORE || (req == PIP_MODE_MANUAL && (cmd.l != 0 || cmd.r != 0)) || req != S.lastReqMode) S.lastCmdActivityMs = now;
    if (req == PIP_MODE_EXPLORE) {
      if (S.exploreOff) {
        S.mode = PIP_MODE_IDLE;  // Pip ended explore: stop/manual first, then explore again
      } else {
        if (S.mode != PIP_MODE_EXPLORE && S.lastReqMode != PIP_MODE_EXPLORE) {  // explore start
          exploreReset(S.ex, now);
          S.needRearm = false;
          S.retraceMm = 0.0f;  // design.safety.reverseRetrace.resetOn "explore start"
          faultClear(FAULT_STUCK);
        }
        if (S.lastReqMode != PIP_MODE_EXPLORE || S.mode == PIP_MODE_EXPLORE) S.mode = PIP_MODE_EXPLORE;
      }
    } else if (req == PIP_MODE_MANUAL) {
      S.exploreOff = false;
      S.ex.active = false;
      S.mode = PIP_MODE_MANUAL;
      if (cmd.l == 0 && cmd.r == 0) {
        S.needRearm = false;  // neutral pad = a fresh start
        faultClear(FAULT_STUCK);
      }
    } else {
      S.exploreOff = false;
      S.ex.active = false;
      S.mode = PIP_MODE_IDLE;
    }
    S.lastReqMode = req;
  }
  const bool stale = cmd.counter == 0 || (now - cmd.rxMs) > PIP_COMMAND_TIMEOUT_MS;

  // ---- 5. stall detector (design.safety.stall) ----
  bool stallEvent = false;
  const float rampMean = 0.5f * (S.rampL + S.rampR);
  const bool drivingFwd = S.man.kind == MAN_NONE && rampMean >= PIP_STALL_MIN_MPS && S.rampL >= 0.0f && S.rampR >= 0.0f;
  const bool tofFresh = tof.tMs != 0 && (now - tof.tMs) <= PIP_TOF_STALE_MS;
  if (!drivingFwd || !tofFresh || !tof.rangeValid || tof.mm > PIP_STALL_MAX_RANGE_MM) {
    S.stallRefMs = 0;
  } else if (S.stallRefMs == 0) {
    S.stallRefMm = tof.mm;
    S.stallRefMs = now;
  } else {
    const float tol = fmaxf((float)PIP_STALL_MIN_CHANGE_MM, (float)S.stallRefMm * PIP_STALL_MIN_CHANGE_PCT / 100.0f);
    if (fabsf((float)tof.mm - (float)S.stallRefMm) >= tol) {
      S.stallRefMm = tof.mm;
      S.stallRefMs = now;
    } else if (now - S.stallRefMs >= PIP_STALL_WINDOW_MS) {
      stallEvent = true;
      S.stallRefMs = 0;
    }
  }

  // ---- 6. boot self-test (design.safety.boot) ----
  const bool tofMissing = tof.tMs == 0 ? (now - S.bootMs > PIP_TOF_MISSING_MS) : (now - tof.tMs) > PIP_TOF_MISSING_MS;
  if (S.bootPassed) {
    if (tofMissing) faultSet(FAULT_TOF);
    else faultClear(FAULT_TOF);
    if (S.railStop) faultSet(FAULT_RAIL_LOW);
    else faultClear(FAULT_RAIL_LOW);
  } else if (now - S.bootMs >= (uint32_t)PIP_RAIL_FILTER_MS + 100u) {
    bool ok = true;
    uint32_t fSet = 0, fClr = 0;
    if (!rValid || railV < PIP_RAIL_BOOT_MIN_V || railV > PIP_RAIL_BOOT_MAX_V) { ok = false; fSet |= FAULT_RAIL_WINDOW; } else fClr |= FAULT_RAIL_WINDOW;
    if (S.rail.button) { ok = false; fSet |= FAULT_BUTTON_BOOT; } else fClr |= FAULT_BUTTON_BOOT;
    if (tofMissing) { ok = false; fSet |= FAULT_TOF; } else fClr |= FAULT_TOF;
    if (!g_oledPresent) { ok = false; fSet |= FAULT_OLED; }
    if (!g_pwmOk) ok = false;  // the camera add-on is not part of the self-test (design.safety.cameraIndependent)
    if ((fl || fr || rr) && !S.edgeBootNoted) { fSet |= FAULT_EDGE_BOOT; S.edgeBootNoted = true; }
    faultSet(fSet);
    faultClear(fClr);
    if (ok) {
      S.bootPassed = true;
      pipBeepCode("1 short");
    }
  }
  const uint32_t faults = faultsGet();
  const uint32_t newFaults = faults & ~S.prevFaults;
  if (newFaults) {
    for (int i = 0; i < PIP_FAULT_COUNT; i++) {
      if ((newFaults & PIP_FAULT_INFO[i].bit) && PIP_FAULT_INFO[i].beep) {
        pipBeepCode(PIP_FAULT_INFO[i].beep);
        break;  // one code at a time; the log task repeats active codes
      }
    }
  }
  S.prevFaults = faults;

  // ---- 7. conditions (data/safety.json "conditions") ----
  retraceUpdate(all, dt);
  noteMotion();
  edgeBackUpdate(fl, fr, all, now);
  bool C[COND__COUNT] = {};
  const bool stuck = (faults & FAULT_STUCK) != 0;
  const bool escBacking = S.man.kind == MAN_EDGE && (S.man.phase == PH_STOP || S.man.phase == PH_REVERSE);
  const bool reversing = (S.man.kind != MAN_NONE && S.man.phase == PH_REVERSE) || rampMean < -PIP_MIN_DRIVE_MPS;
  const bool fwdActive = S.man.kind == MAN_NONE && rampMean > PIP_MIN_DRIVE_MPS &&
                         ((S.mode == PIP_MODE_MANUAL && !stale && (cmd.l + cmd.r) > 0) || (S.mode == PIP_MODE_EXPLORE && S.ex.active));
  const bool near = tofFresh && tof.target && tof.mm < PIP_TOF_STOP_MM;
  C[COND_FAULT_LATCHED] = (faults & PIP_FAULTS_LATCHED) != 0;
  C[COND_BOOT_PENDING] = !S.bootPassed;
  C[COND_LIFTED] = all;
  C[COND_EDGE_FRONT_BACKING] = !all && S.edgeBackEp;  // the whole episode: no reverse, no turn, even if a sensor flickers to floor
  C[COND_EDGE_FRONT] = !all && (fl || fr) && !escBacking && !stuck;
  C[COND_EDGE_REAR_BACKING] = !all && rr && reversing;
  C[COND_FLOOR_UNSETTLED] = !S.floorSettled;
  C[COND_RAIL_STOP] = S.railStop;
  C[COND_TOF_MISSING] = tofMissing;
  C[COND_I2C_FAULT] = (faults & FAULT_OLED) != 0;
  C[COND_BUTTON_BUMP] = S.rail.pressEvent && fwdActive;
  C[COND_BUTTON_PAT] = S.rail.pressEvent && !fwdActive;
  C[COND_BUTTON_HELD_IDLE] = S.rail.button && S.man.kind == MAN_NONE;
  C[COND_LINK_LOST] = linkLost;
  C[COND_CMD_STALE] = stale;
  C[COND_CMD_STOP] = S.mode == PIP_MODE_IDLE;
  C[COND_NOT_REARMED] = S.needRearm;
  C[COND_STALL] = stallEvent;
  C[COND_OBSTACLE_STOP_EXPLORE] = S.mode == PIP_MODE_EXPLORE && S.man.kind == MAN_NONE && near;
  C[COND_OBSTACLE_STOP] = near;
  C[COND_TOF_STALE] = !tofFresh;
  C[COND_EDGE_REAR] = !all && rr;
  C[COND_RETRACE_EMPTY] = S.mode == PIP_MODE_MANUAL && S.retraceMm <= retraceNeedMm(fmaxf(0.0f, -rampMean));
  C[COND_OBSTACLE_SLOW] = tofFresh && tof.target && tof.mm < PIP_TOF_SLOW_MM;
  C[COND_RAIL_HALF] = S.railHalf;
  C[COND_ALWAYS] = true;

  // ---- 8. scan the table ----
  const uint8_t mbit = modeBit(S.mode);
  int term = -1;
  uint32_t mods = 0;
  for (int i = 0; i < PIP_RULE_COUNT; i++) {
    const PipRule& r = PIP_RULES[i];
    if (!(r.modes & mbit) || !C[r.cond]) continue;
    if (r.terminal) {
      term = i;
      break;
    }
    mods |= 1u << r.act;
  }

  // ---- 9. act ----
  WheelOut L = {WHEEL_COAST, 0.0f}, R = {WHEEL_COAST, 0.0f};  // every stop coasts (design.safety.brakeMode)
  const char* rule = "behaviour";
  const char* state = "IDLE";
  const char* why = "";
  bool locked = true;
  if (term >= 0) {
    const PipRule& r = PIP_RULES[term];
    rule = r.id;
    state = ruleState(r, &why);
    const bool entered = term != S.lastTerm;
    const bool softContinues = r.act == ACT_SOFT_STOP && S.lastTerm >= 0 && PIP_RULES[S.lastTerm].act == ACT_SOFT_STOP;
    if (r.act != ACT_SOFT_STOP || (entered && !softContinues)) S.softStartMs = 0;
    if (entered) {
      if (r.act == ACT_EDGE_ESCAPE || r.act == ACT_EDGE_BRAKE) { pipBeepOne(PIP_BEEP_SHORT_MS); holdFace(FACE_EDGE, now, 800); }
      if (r.cond == COND_BUTTON_PAT || r.cond == COND_BUTTON_HELD_IDLE) { if (S.rail.pressEvent) pipChirp(); holdFace(FACE_PAT, now, 1500); }
      if (r.act == ACT_BUMP) { pipBeepOne(PIP_BEEP_SHORT_MS); holdFace(FACE_BUMP, now, 1200); }
      if (r.act == ACT_STALL_ESCAPE) holdFace(FACE_EDGE, now, 1200);
    }
    switch (r.act) {
      case ACT_LOCK:
      case ACT_HOLD:
        S.man.kind = MAN_NONE;
        S.rampL = S.rampR = 0.0f;
        applyStopFlags(r);
        break;
      case ACT_EDGE_BRAKE:
        S.man.kind = MAN_NONE;
        S.rampL = S.rampR = 0.0f;
        applyStopFlags(r);
        break;
      case ACT_SOFT_STOP:
        S.man.kind = MAN_NONE;
        softStopOut(now, L, R, set);
        applyStopFlags(r);
        break;
      case ACT_EDGE_ESCAPE:  // coast now; the escape runs as behaviour from the next tick
        startEdgeEscape(fl, fr, now);
        S.rampL = S.rampR = 0.0f;
        locked = false;
        break;
      case ACT_BUMP:  // flags are applied when the manoeuvre ends (onManeuverDone)
        manStart(S.man, MAN_BUMP, now, S.mode == PIP_MODE_EXPLORE, randDir(), randRange(PIP_OBSTACLE_TURN_MIN_DEG, PIP_OBSTACLE_TURN_MAX_DEG));
        manSoftFrom(set);
        L = WheelOut{WHEEL_SOFT, S.man.softL};
        R = WheelOut{WHEEL_SOFT, S.man.softR};
        S.rampL = S.rampR = 0.0f;
        locked = false;
        break;
      case ACT_STALL_ESCAPE:
        manStart(S.man, MAN_STALL, now, S.mode == PIP_MODE_EXPLORE, randDir(), randRange(PIP_OBSTACLE_TURN_MIN_DEG, PIP_OBSTACLE_TURN_MAX_DEG));
        manSoftFrom(set);
        L = WheelOut{WHEEL_SOFT, S.man.softL};
        R = WheelOut{WHEEL_SOFT, S.man.softR};
        S.rampL = S.rampR = 0.0f;
        locked = false;
        break;
      case ACT_OBSTACLE_TURN:
        manStart(S.man, MAN_OBSTACLE, now, true, randDir(), randRange(PIP_OBSTACLE_TURN_MIN_DEG, PIP_OBSTACLE_TURN_MAX_DEG));
        manSoftFrom(set);
        L = WheelOut{WHEEL_SOFT, S.man.softL};
        R = WheelOut{WHEEL_SOFT, S.man.softR};
        S.rampL = S.rampR = 0.0f;
        locked = false;
        break;
      default:
        break;
    }
    S.lastTerm = term;
  } else {
    S.lastTerm = -1;
    S.softStartMs = 0;
    locked = false;
    LimitCtx lc = {};
    lc.mode = S.mode;
    lc.slow = cmd.slow;
    lc.creep = cmd.creep;
    lc.half = (mods & (1u << ACT_HALF_SPEED)) != 0;
    lc.slowZone = (mods & (1u << ACT_SLOW_ZONE)) != 0;
    lc.noForward = (mods & (1u << ACT_NO_FORWARD)) != 0;
    lc.noReverse = (mods & (1u << ACT_NO_REVERSE)) != 0;
    lc.noRetrace = (mods & (1u << ACT_NO_RETRACE)) != 0;
    lc.tofMm = (float)tof.mm;
    float tL = 0.0f, tR = 0.0f, softL = 0.0f, softR = 0.0f;
    WheelKind kind = WHEEL_DRIVE;
    bool manDone = false, wantsBack = false;
    if (S.man.kind != MAN_NONE) {
      const ManOut o = manStep(S.man, now, dt, S.rampL, S.rampR, !rr, !lc.noRetrace);
      kind = o.kind;
      softL = o.softL;
      softR = o.softR;
      tL = o.vL;
      tR = o.vR;
      manDone = o.done;
      state = S.man.kind == MAN_EDGE ? "EDGE" : (S.man.kind == MAN_BUMP ? "BUMP" : (S.man.kind == MAN_STALL ? "STALL" : (S.man.kind == MAN_OBSTACLE ? "OBSTACLE" : "EXPLORING")));
      why = S.man.phase == PH_REVERSE ? "backing off" : (S.man.phase == PH_TURN ? "turning" : "braking");
    } else if (S.mode == PIP_MODE_MANUAL) {
      const float cap = modeCap(lc);
      tL = (float)cmd.l / 100.0f * cap;
      tR = (float)cmd.r / 100.0f * cap;
      wantsBack = tL + tR < 0.0f;
      state = "DRIVING";
    } else if (S.mode == PIP_MODE_EXPLORE) {
      if (!S.ex.active) exploreReset(S.ex, now);
      if ((int32_t)(now - S.ex.nextWanderMs) >= 0 || now - S.ex.straightSinceMs >= (uint32_t)PIP_MAX_STRAIGHT_S * 1000u) {
        manStart(S.man, MAN_WANDER, now, true, randDir(), randRange(PIP_WANDER_TURN_MIN_DEG, PIP_WANDER_TURN_MAX_DEG));
        tL = tR = 0.0f;
      } else {
        tL = tR = PIP_EXPLORE_CRUISE_MPS;
      }
      state = "EXPLORING";
    } else {
      kind = WHEEL_COAST;
      locked = true;
    }
    if (manDone) onManeuverDone(now);
    if (kind == WHEEL_DRIVE) {
      limitWheels(tL, tR, lc);
      S.rampL = rampStep(S.rampL, tL);
      S.rampR = rampStep(S.rampR, tR);
      L = WheelOut{WHEEL_DRIVE, driveFraction(S.rampL, set)};
      R = WheelOut{WHEEL_DRIVE, driveFraction(S.rampR, set)};
      if (lc.slowZone && state[0] == 'D') why = "slowing: something ahead";
      if (wantsBack && lc.noRetrace) why = "drive forward first";  // design.safety.reverseRetrace.rule
    } else if (kind == WHEEL_SOFT) {
      L = WheelOut{WHEEL_SOFT, softL};
      R = WheelOut{WHEEL_SOFT, softR};
      S.rampL = S.rampR = 0.0f;
    } else {
      L = R = WheelOut{WHEEL_COAST, 0.0f};
      S.rampL = S.rampR = 0.0f;
    }
  }
  wheelsWrite(L, R, set.invL, set.invR, set.swapLR);

  // ---- 10. face and telemetry snapshot ----
  const bool moving = fabsf(S.rampL) >= PIP_MIN_DRIVE_MPS || fabsf(S.rampR) >= PIP_MIN_DRIVE_MPS;
  uint8_t face = term >= 0 ? (uint8_t)PIP_RULES[term].face : (uint8_t)(moving ? FACE_DRIVING : FACE_IDLE);
  if (S.man.kind == MAN_EDGE || S.man.kind == MAN_STALL) face = FACE_EDGE;
  if (S.man.kind == MAN_BUMP) face = FACE_BUMP;
  if ((int32_t)(S.holdFaceUntil - now) > 0) face = S.holdFace;
  if (stuck) face = FACE_FAULT;
  if (face == FACE_IDLE && S.mode == PIP_MODE_IDLE && now - S.lastCmdActivityMs > (uint32_t)PIP_SLEEPY_AFTER_S * 1000u) face = FACE_SLEEPY;

  S.ticks++;
  if (now - S.rateMs >= 1000) {
    S.loopHz = (uint16_t)(S.ticks * 1000u / (now - S.rateMs));
    S.ticks = 0;
    S.rateMs = now;
  }

  PipTel t = {};
  t.ms = now;
  t.mode = S.mode;
  t.state = stuck ? "STUCK" : state;
  t.why = stuck ? "edge escape failed 3 times: move Pip by hand" : why;
  t.rule = rule;
  t.face = face;
  t.cliff[0] = fl;
  t.cliff[1] = fr;
  t.cliff[2] = rr;
  t.lifted = all;
  t.floorSettled = S.floorSettled;
  t.tofMm = tof.mm;
  t.tofOk = tofFresh;
  t.tofTarget = tof.target;
  t.zone = !tofFresh ? "" : (near ? "STOP" : ((tof.target && tof.mm < PIP_TOF_SLOW_MM) ? "SLOW" : ""));
  t.railV = railV;
  t.railRawV = rawV;
  t.railValid = rValid;
  t.button = S.rail.button;
  t.bump = S.man.kind == MAN_BUMP;
  t.faults = faults;
  t.locked = locked;
  t.stopped = !moving && (locked || S.mode == PIP_MODE_IDLE);
  t.exploreOff = S.exploreOff;
  t.needRearm = S.needRearm;
  t.vL = S.rampL;
  t.vR = S.rampR;
  t.turn = clampf((S.rampL - S.rampR) / (2.0f * PIP_TURN_SPIN_MPS), -1.0f, 1.0f);
  t.loopHz = S.loopHz;
  t.cmdAgeMs = cmd.counter ? now - cmd.rxMs : 0xFFFFFFFFu;
  t.tries = S.man.tries;
  portENTER_CRITICAL(&g_telMux);
  g_tel = t;
  portEXIT_CRITICAL(&g_telMux);
}

// Woken early by an edge interrupt: coast at once (no drive); the next tick handles the escape.
static inline void edgeFastPath() {
  if (edgesAnyHighNow()) {
    noteMotion();  // remember which way Pip was moving before the ramp is zeroed (rule r03b)
    wheelsCoast();
    S.rampL = S.rampR = 0.0f;
  }
}

static void safetyTask(void*) {
  esp_task_wdt_add(nullptr);  // the watchdog watches this task only (design.safety.watchdogMs)
  S.bootMs = millis();
  S.lastTerm = -1;
  S.mode = PIP_MODE_IDLE;
  S.lastReqMode = PIP_MODE_IDLE;
  S.needRearm = true;
  S.rateMs = S.bootMs;
  const TickType_t period = pdMS_TO_TICKS(PIP_LOOP_PERIOD_MS);
  TickType_t next = xTaskGetTickCount() + period;
  for (;;) {
    const TickType_t nowT = xTaskGetTickCount();
    const TickType_t wait = ((int32_t)(next - nowT) > 0) ? (next - nowT) : 0;
    if (ulTaskNotifyTake(pdTRUE, wait) > 0 && (int32_t)(next - xTaskGetTickCount()) > 0) {
      edgeFastPath();
      continue;
    }
    next += period;
    if ((int32_t)(xTaskGetTickCount() - next) > (int32_t)pdMS_TO_TICKS(50)) next = xTaskGetTickCount() + period;
    esp_task_wdt_reset();
    safetyTick();
  }
}

static bool watchdogBegin() {
  esp_task_wdt_config_t cfg = {};
  cfg.timeout_ms = PIP_WATCHDOG_MS;
  cfg.idle_core_mask = 0;  // watch the safety task only
  cfg.trigger_panic = PIP_WATCHDOG_PANIC != 0;
  esp_err_t e = esp_task_wdt_reconfigure(&cfg);
  if (e == ESP_ERR_INVALID_STATE) e = esp_task_wdt_init(&cfg);
  return e == ESP_OK;
}
