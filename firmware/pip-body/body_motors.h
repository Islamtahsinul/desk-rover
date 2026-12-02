// body_motors.h - DRV8833 inputs on 4 LEDC channels at PIP_MOTOR_PWM_HZ.
// Truth table (DRV8833): IN1/IN2 = 0/0 coast, 1/0 forward, 0/1 reverse, 1/1 brake (NEVER used: QA finding ELEC-01).
//   drive forward, fast decay: IN1 = PWM with HIGH fraction s, IN2 = LOW   (design.safety.decay)
//   drive reverse, fast decay: IN1 = LOW, IN2 = PWM with HIGH fraction |s|
//   every stop, the locked state and reset: IN1 = IN2 = LOW = coast       (design.safety.lockedState, brakeMode)
// A motor-input jumper that works loose reads LOW through its 10k pull-down, which is the level of the input that is
// not driving (or of a stop): the channel can then only coast or run the commanded drive, never more. No state of this
// file ever drives both inputs of a channel. scripts/test-safety.mjs (I26) mirrors writeChannel(); check-firmware A17
// checks this file still holds the exact lines it mirrors. Only the safety task calls wheelsWrite().
#pragma once
#include <Arduino.h>
#include "esp32-hal-ledc.h"
#include "esp32-hal-periman.h"
#include "driver/ledc.h"
#include "pins.h"
#include "pip_config.h"
#include "pip_safety_table.h"

#define PIP_DUTY_FULL ((1u << PIP_MOTOR_PWM_BITS) - 1u)  // ledcWrite() turns the top count into 100 %

enum WheelKind : uint8_t { WHEEL_COAST = 0, WHEEL_SOFT = 1, WHEEL_DRIVE = 2 };
struct WheelOut {
  WheelKind kind;
  float x;  // SOFT and DRIVE: signed drive fraction (-PIP_DUTY_CAP..PIP_DUTY_CAP); SOFT = what is left of the drive while a soft stop ramps it to 0
};

static const uint8_t MOTOR_PINS[4] = {PIN_MOTOR_AIN1, PIN_MOTOR_AIN2, PIN_MOTOR_BIN1, PIN_MOTOR_BIN2};
static const uint8_t MOTOR_CH[4] = {PIP_LEDC_CH_MOTOR_AIN1, PIP_LEDC_CH_MOTOR_AIN2, PIP_LEDC_CH_MOTOR_BIN1, PIP_LEDC_CH_MOTOR_BIN2};
static uint32_t g_motorDuty[4] = {0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu};
static bool g_motorsAttached = false;

static inline uint32_t pipDuty(float f) {
  if (!(f > 0.0f)) return 0;
  if (f >= 1.0f) return PIP_DUTY_FULL;
  return (uint32_t)lroundf(f * (float)PIP_DUTY_FULL);
}

static inline void motorPinWrite(int i, uint32_t d) {
  if (!g_motorsAttached || g_motorDuty[i] == d) return;
  ledcWrite(MOTOR_PINS[i], d);
  g_motorDuty[i] = d;
}

// Attach before the buzzer: the first motor channel takes a free LEDC timer at PIP_MOTOR_PWM_HZ and the
// other three share it (arduino-esp32 3.3.x matches timers by frequency and resolution).
static bool motorsBegin() {
  bool ok = true;
  for (int i = 0; i < 4; i++) ok = ledcAttachChannel(MOTOR_PINS[i], PIP_MOTOR_PWM_HZ, PIP_MOTOR_PWM_BITS, MOTOR_CH[i]) && ok;
  g_motorsAttached = ok;
  for (int i = 0; i < 4; i++) motorPinWrite(i, 0);  // locked state = coast (IN1 = IN2 = LOW)
  return ok;
}

static inline int ledcTimerOfPin(uint8_t pin) {
  ledc_channel_handle_t* h = (ledc_channel_handle_t*)perimanGetPinBus(pin, ESP32_BUS_TYPE_LEDC);
  return h ? (int)h->timer_num : -1;
}

// Boot check of the LEDC plan (fault pwm-clash). The beeper retunes its timer for every tone: a motor
// channel on that timer would run at the tone frequency. Never run the motors unless all four sit on
// timers of their own at PIP_MOTOR_PWM_HZ.
static bool pwmPlanOk(char* why, size_t n) {
  const int buzT = ledcTimerOfPin(PIN_BUZZER);
  if (buzT < 0) {
    snprintf(why, n, "beeper pin %u not attached", PIN_BUZZER);
    return false;
  }
  for (int i = 0; i < 4; i++) {
    const int t = ledcTimerOfPin(MOTOR_PINS[i]);
    if (t < 0) { snprintf(why, n, "motor pin %u not attached", MOTOR_PINS[i]); return false; }
    if (t == buzT) { snprintf(why, n, "motor pin %u shares the beeper timer %d", MOTOR_PINS[i], t); return false; }
    const uint32_t f = ledc_get_freq(LEDC_LOW_SPEED_MODE, (ledc_timer_t)t);
    if (f < (uint32_t)(PIP_MOTOR_PWM_HZ * 0.95f) || f > (uint32_t)(PIP_MOTOR_PWM_HZ * 1.05f)) {
      snprintf(why, n, "motor timer %d runs at %u Hz", t, (unsigned)f);
      return false;
    }
  }
  snprintf(why, n, "motors on timer %d at %u Hz, beeper on timer %d", ledcTimerOfPin(MOTOR_PINS[0]),
           (unsigned)ledc_get_freq(LEDC_LOW_SPEED_MODE, (ledc_timer_t)ledcTimerOfPin(MOTOR_PINS[0])), buzT);
  return true;
}

static void writeChannel(int w, const WheelOut& o) {
  const int a = w * 2, b = w * 2 + 1;
  if (o.kind == WHEEL_COAST) {
    motorPinWrite(a, 0);
    motorPinWrite(b, 0);
    return;
  }
  float s = o.x;  // SOFT or DRIVE: fast decay, one input PWM, the other LOW
  if (s > PIP_DUTY_CAP) s = PIP_DUTY_CAP;
  if (s < -PIP_DUTY_CAP) s = -PIP_DUTY_CAP;
  if (s >= 0.0f) {
    motorPinWrite(b, 0);
    motorPinWrite(a, pipDuty(s));
  } else {
    motorPinWrite(a, 0);
    motorPinWrite(b, pipDuty(-s));
  }
}

// Logical left/right -> driver channel A (OUT1/OUT2) and B (OUT3/OUT4), with the Stage 4 wheel fixes.
static void wheelsWrite(WheelOut left, WheelOut right, bool invL, bool invR, bool swapLR) {
  if (left.kind != WHEEL_COAST && invL) left.x = -left.x;
  if (right.kind != WHEEL_COAST && invR) right.x = -right.x;
  writeChannel(0, swapLR ? right : left);
  writeChannel(1, swapLR ? left : right);
}

static inline void wheelsCoast() {
  WheelOut c = {WHEEL_COAST, 0.0f};
  writeChannel(0, c);
  writeChannel(1, c);
}
