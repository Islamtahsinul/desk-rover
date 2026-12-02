// body_motion.h - speed caps, ramp, speed->duty mapping, reflex manoeuvres and explore.
// limitWheels(), rampStep(), retraceNeedMm(), manStart() and manStep() are mirrored line for line in
// scripts/test-safety.mjs (keep them in step).
#pragma once
#include <Arduino.h>
#include <math.h>
#include "esp_random.h"
#include "pip_safety_table.h"
#include "body_state.h"
#include "body_motors.h"

static inline float clampf(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }

// ---------------- Modifiers (design.safety.speedCapsMps, dutyCap, rampMs; data/safety.json actions) ----------------
struct LimitCtx {
  uint8_t mode;      // PipMode
  bool slow;         // manual capped at the explore speed
  bool creep;        // Nudge: capped at the reverse speed
  bool half;         // rail below PIP_RAIL_HALF_V
  bool slowZone;     // ToF nearer than PIP_TOF_SLOW_MM
  bool noForward;    // ToF stale or obstacle nearer than PIP_TOF_STOP_MM
  bool noReverse;    // rear edge reads CLIFF
  bool noRetrace;    // manual: the reverse budget (design.safety.reverseRetrace) cannot cover more reverse (QA finding ELEC-03)
  float tofMm;
};

static inline float modeCap(const LimitCtx& c) {
  if (c.mode == PIP_MODE_EXPLORE) return PIP_CAP_EXPLORE_MPS;
  if (c.creep) return PIP_CAP_REVERSE_MPS;
  if (c.slow) return PIP_CAP_EXPLORE_MPS;
  return PIP_CAP_MANUAL_MPS;
}

static void limitWheels(float& vL, float& vR, const LimitCtx& c) {
  float cap = modeCap(c), rev = PIP_CAP_REVERSE_MPS, spin = PIP_TURN_SPIN_MPS;
  if (c.half) {
    cap *= 0.5f;
    rev *= 0.5f;
    spin *= 0.5f;
  }
  const float mean = 0.5f * (vL + vR);
  if (mean < 0.0f) {  // reversing: straight only, slow (design.safety.manualReverse)
    const float v = fmaxf(mean, -rev);
    vL = v;
    vR = v;
  } else {  // forward arcs and turns on the spot: the backward wheel is limited to the spin speed
    vL = clampf(vL, -spin, cap);
    vR = clampf(vR, -spin, cap);
  }
  if (c.slowZone) {
    float f = cap * (c.tofMm - (float)PIP_TOF_STOP_MM) / (float)(PIP_TOF_SLOW_MM - PIP_TOF_STOP_MM);
    f = fmaxf(fminf(rev, cap), fminf(cap, f));
    vL = fminf(vL, f);
    vR = fminf(vR, f);
  }
  if (c.noForward && c.noReverse) {  // forward blocked and a turn needs a backward wheel: no motion at all
    vL = 0.0f;
    vR = 0.0f;
    return;
  }
  if (c.noForward) {
    const float m = 0.5f * (vL + vR);
    if (m > 0.0f) {
      vL -= m;
      vR -= m;
    }
    if (m >= 0.0f) {
      vL = clampf(vL, -spin, spin);
      vR = clampf(vR, -spin, spin);
    }
  }
  if (c.noReverse) {
    vL = fmaxf(vL, 0.0f);
    vR = fmaxf(vR, 0.0f);
  }
  if (c.noRetrace && 0.5f * (vL + vR) < 0.0f) {  // a straight reverse with no budget left: nothing (turns stay allowed)
    vL = 0.0f;
    vR = 0.0f;
  }
}

// Ramp: 0 -> PIP_CAP_MANUAL_MPS takes PIP_RAMP_MS; reversing passes through zero.
static const float RAMP_STEP = PIP_CAP_MANUAL_MPS * (float)PIP_LOOP_PERIOD_MS / (float)PIP_RAMP_MS;
static inline float rampStep(float cur, float target) {
  if (target > cur + RAMP_STEP) return cur + RAMP_STEP;
  if (target < cur - RAMP_STEP) return cur - RAMP_STEP;
  return target;
}

// Manual reverse budget (design.safety.reverseRetrace, QA finding ELEC-03). The reverse distance (mm) that one more
// ramp step from the reverse speed revMps (m/s, >= 0) would still travel: this tick, then the ramp down to 0.
// The budget must stay above it, so a reverse always ends inside the straight path Pip has just driven forward.
static const float RAMP_MPS2 = PIP_CAP_MANUAL_MPS * 1000.0f / (float)PIP_RAMP_MS;
static inline float retraceNeedMm(float revMps) {
  const float v = revMps + RAMP_STEP;
  return v * (float)PIP_LOOP_PERIOD_MS + v * v / (2.0f * RAMP_MPS2) * 1000.0f;
}

// Speed (m/s) -> signed drive fraction, from the Stage 7 calibration (duty = d0 + k * speed).
static inline float driveFraction(float v, const PipSettings& s) {
  const float a = fabsf(v);
  if (a < PIP_MIN_DRIVE_MPS) return 0.0f;
  float d = s.speedD0 + s.speedK * a;
  d = clampf(d, 0.0f, PIP_DUTY_CAP);
  return v < 0.0f ? -d : d;
}

static inline float randRange(float lo, float hi) { return lo + (hi - lo) * (float)(esp_random() % 10001u) / 10000.0f; }
static inline int8_t randDir() { return (esp_random() & 1u) ? 1 : -1; }
static inline float degToRad(float d) { return d * (float)M_PI / 180.0f; }

// ---------------- Reflex manoeuvres (design.safety.escape, design.safety.stall, explore turns) ----------------
enum ManKind : uint8_t { MAN_NONE = 0, MAN_EDGE, MAN_BUMP, MAN_STALL, MAN_OBSTACLE, MAN_WANDER };
// PH_STOP = coast (IN1 = IN2 = LOW) for PIP_BRAKE_HOLD_MS; PH_SOFT = the drive ramps to 0 over PIP_SOFT_BRAKE_MS, then coast.
enum ManPhase : uint8_t { PH_STOP = 0, PH_SOFT, PH_REVERSE, PH_TURN, PH_DONE };
static const char* const MAN_NAMES[] = {"none", "edge", "bump", "stall", "obstacle", "wander"};

struct Maneuver {
  ManKind kind;
  ManPhase phase;
  uint32_t phaseMs;      // millis() when the phase began
  float reverseLeftMm;   // straight reverse still to do
  float turnLeftRad;     // turn still to do
  int8_t turnDir;        // +1 = turn right (clockwise seen from above), -1 = left
  bool turnAfter;        // explore turns after the reverse; manual does not
  uint8_t tries;         // edge escape tries in this episode
  uint32_t endMs;        // when the last edge manoeuvre ended (episode window)
  uint8_t edgeMask;      // MAN_EDGE: the front sensors that started it (bit 0 FL, bit 1 FR); their lip flicker is not a new edge
  float softL, softR;    // PH_SOFT: the signed drive fractions when the soft stop began (they ramp to 0)
};

static inline float spinSecondsFor(float rad) {
  // wheels at +/- PIP_TURN_SPIN_MPS turn the body at spin / trackHalf rad/s
  return rad * ((float)PIP_TRACK_HALF_MM / 1000.0f) / PIP_TURN_SPIN_MPS;
}

static void manStart(Maneuver& m, ManKind kind, uint32_t now, bool explore, int8_t dir, float turnDeg) {
  const uint8_t tries = m.tries;
  const uint32_t endMs = m.endMs;
  m = Maneuver{};
  m.kind = kind;
  m.tries = tries;
  m.endMs = endMs;
  m.phaseMs = now;
  m.turnDir = dir;
  m.turnLeftRad = degToRad(turnDeg);
  switch (kind) {
    case MAN_EDGE:
      m.phase = PH_STOP;  // coast at once (no ramp, no drive), then reverse if the rear reads floor
      m.reverseLeftMm = PIP_ESCAPE_REVERSE_MM;
      m.turnAfter = explore;
      break;
    case MAN_BUMP:
    case MAN_STALL:
      m.phase = PH_SOFT;
      m.reverseLeftMm = PIP_ESCAPE_REVERSE_MM;
      m.turnAfter = explore;
      break;
    case MAN_OBSTACLE:
      m.phase = PH_SOFT;
      m.reverseLeftMm = 0.0f;
      m.turnAfter = true;
      break;
    case MAN_WANDER:
      m.phase = PH_TURN;
      m.reverseLeftMm = 0.0f;
      m.turnAfter = true;
      break;
    default:
      m.kind = MAN_NONE;
      break;
  }
}

struct ManOut {
  WheelKind kind;       // COAST / SOFT / DRIVE
  float softL, softR;   // SOFT: what is left of the drive fractions (signed)
  float vL, vR;         // targets for DRIVE (m/s)
  bool done;            // the manoeuvre just finished this tick
};

static void manNextAfterStop(Maneuver& m, uint32_t now, bool rearFloor) {
  m.phaseMs = now;
  if (m.reverseLeftMm > 0.0f && rearFloor) m.phase = PH_REVERSE;
  else if (m.turnAfter && m.turnLeftRad > 0.0f) m.phase = PH_TURN;
  else m.phase = PH_DONE;
}

// One tick of the running manoeuvre. vLnow/vRnow are the ramped wheel speeds (m/s); dt in s. reverseOk = false
// (manual, no reverse budget left: rule r21b) ends a reverse phase at once.
static ManOut manStep(Maneuver& m, uint32_t now, float dt, float vLnow, float vRnow, bool rearFloor, bool reverseOk) {
  ManOut o = {WHEEL_COAST, 0.0f, 0.0f, 0.0f, 0.0f, false};
  const uint32_t age = now - m.phaseMs;
  switch (m.phase) {
    case PH_STOP:
      o.kind = WHEEL_COAST;
      if (age >= PIP_BRAKE_HOLD_MS) manNextAfterStop(m, now, rearFloor);
      break;
    case PH_SOFT: {
      const float k = 1.0f - clampf((float)age / (float)PIP_SOFT_BRAKE_MS, 0.0f, 1.0f);
      o.kind = WHEEL_SOFT;
      o.softL = m.softL * k;
      o.softR = m.softR * k;
      if (age >= PIP_SOFT_BRAKE_MS) {
        o.kind = WHEEL_COAST;
        manNextAfterStop(m, now, rearFloor);
      }
      break;
    }
    case PH_REVERSE: {
      m.reverseLeftMm -= fabsf(0.5f * (vLnow + vRnow)) * dt * 1000.0f;
      if (!reverseOk) m.reverseLeftMm = 0.0f;
      const float expectS = PIP_ESCAPE_REVERSE_MM / 1000.0f / PIP_ESCAPE_REVERSE_MPS;
      if (m.reverseLeftMm <= 0.0f || age > (uint32_t)(3000.0f * expectS) + PIP_RAMP_MS) {
        m.reverseLeftMm = 0.0f;
        m.phaseMs = now;
        m.phase = (m.turnAfter && m.turnLeftRad > 0.0f) ? PH_TURN : PH_DONE;
        o.kind = WHEEL_DRIVE;  // ramp down through zero
        break;
      }
      o.kind = WHEEL_DRIVE;
      o.vL = o.vR = -PIP_ESCAPE_REVERSE_MPS;
      break;
    }
    case PH_TURN: {
      m.turnLeftRad -= fabsf(vRnow - vLnow) / (2.0f * (float)PIP_TRACK_HALF_MM / 1000.0f) * dt;
      if (m.turnLeftRad <= 0.0f || age > (uint32_t)(3000.0f * spinSecondsFor(degToRad(180.0f))) + PIP_RAMP_MS) {
        m.turnLeftRad = 0.0f;
        m.phaseMs = now;
        m.phase = PH_DONE;
        o.kind = WHEEL_DRIVE;
        break;
      }
      o.kind = WHEEL_DRIVE;
      o.vL = (float)m.turnDir * PIP_TURN_SPIN_MPS;
      o.vR = -(float)m.turnDir * PIP_TURN_SPIN_MPS;
      break;
    }
    case PH_DONE:
    default:
      o.kind = WHEEL_DRIVE;  // targets 0: the ramp brings the wheels to rest
      if (fabsf(vLnow) < PIP_MIN_DRIVE_MPS && fabsf(vRnow) < PIP_MIN_DRIVE_MPS) o.done = true;
      break;
  }
  return o;
}

// ---------------- Explore: reflexes first (safety table), then random wander (no mapping) ----------------
struct ExploreState {
  bool active;
  uint32_t nextWanderMs;
  uint32_t straightSinceMs;
};

static inline void exploreReset(ExploreState& e, uint32_t now) {
  e.active = true;
  e.nextWanderMs = now + (uint32_t)(1000.0f * randRange(PIP_WANDER_EVERY_MIN_S, PIP_WANDER_EVERY_MAX_S));
  e.straightSinceMs = now;
}
