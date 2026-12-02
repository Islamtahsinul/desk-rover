// motors.ino - bring-up test for the DRV8833 and both N20 motors (Stage 3-4 backup).
//
// Pip on a mug, wheels in the air, ARM wire on plus. This sketch REFUSES to turn a wheel unless all
// three edge sensors read CLIFF (Pip lifted, or no sensors fitted yet): on the desk it never moves.
// Type  go  in the Serial Monitor (115200 baud, Newline). Each wheel runs 1 s forward then 1 s reverse
// at the explore speed, with the 200 ms ramp. Any edge reading floor = coast at once (all inputs LOW).
// Watch which way each wheel turns: if one turns the wrong way, use "Flip wheel" on pip-body's
// service page later. Brownout detector stays ON.

#include "pip_config.h"
#include "pins.h"
#include "pip_safety_table.h"
#include "pip_log.h"

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: this bring-up sketch is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON."
#endif

static const uint8_t IN_PINS[4] = {PIN_MOTOR_AIN1, PIN_MOTOR_AIN2, PIN_MOTOR_BIN1, PIN_MOTOR_BIN2};
static const uint8_t IN_CH[4] = {PIP_LEDC_CH_MOTOR_AIN1, PIP_LEDC_CH_MOTOR_AIN2, PIP_LEDC_CH_MOTOR_BIN1, PIP_LEDC_CH_MOTOR_BIN2};
static const uint8_t EDGE[3] = {PIN_CLIFF_FL, PIN_CLIFF_FR, PIN_CLIFF_R};
static const uint32_t FULL = (1u << PIP_MOTOR_PWM_BITS) - 1u;
// Drive fraction for the test: the explore speed with the design duty estimate (no calibration here).
static const float TEST_FRACTION = PIP_CAP_EXPLORE_MPS * PIP_DUTY_PER_MPS;
static const uint32_t RAMP_MS = PIP_RAMP_MS;

static bool lifted() {
  for (uint8_t p : EDGE)
    if (digitalRead(p) == LOW) return false;  // LOW = floor seen
  return true;
}

// Every stop coasts: IN1 = IN2 = LOW on both channels, the level a loose jumper or a reset gives (QA finding ELEC-01).
static void coastAll() {
  for (uint8_t p : IN_PINS) ledcWrite(p, 0);
}

// wheel 0 = channel A (OUT1/OUT2), 1 = channel B (OUT3/OUT4); s in -1..1 (fast decay: one input PWM, the other LOW)
static void wheel(int w, float s) {
  const uint8_t a = IN_PINS[w * 2], b = IN_PINS[w * 2 + 1];
  const uint32_t pwm = (uint32_t)lroundf(fabsf(s) * FULL);
  if (s >= 0) {
    ledcWrite(b, 0);
    ledcWrite(a, pwm);
  } else {
    ledcWrite(a, 0);
    ledcWrite(b, pwm);
  }
}

// Ramp to s, hold, ramp down; returns false (and coasts) if an edge reads floor.
static bool run(int w, float s, uint32_t holdMs) {
  const uint32_t t0 = millis();
  while (millis() - t0 < RAMP_MS * 2 + holdMs) {
    if (!lifted()) {
      coastAll();
      pipLog("STOP: an edge sensor reads floor. Put Pip on a mug, wheels in the air.");
      return false;
    }
    const uint32_t t = millis() - t0;
    float k = 1.0f;
    if (t < RAMP_MS) k = (float)t / RAMP_MS;
    else if (t > RAMP_MS + holdMs) k = 1.0f - (float)(t - RAMP_MS - holdMs) / RAMP_MS;
    wheel(w, s * (k < 0 ? 0 : k));
    delay(5);
  }
  coastAll();
  delay(300);
  return true;
}

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/motors");
  for (uint8_t p : EDGE) pinMode(p, INPUT_PULLUP);
  for (int i = 0; i < 4; i++) ledcAttachChannel(IN_PINS[i], PIP_MOTOR_PWM_HZ, PIP_MOTOR_PWM_BITS, IN_CH[i]);
  coastAll();
  pipLog("Motors coasting (IN1-IN4 LOW). Type go to test (wheels in the air, ARM wire on plus).");
}

void loop() {
  static String line;
  for (int ch = pipReadChar(); ch >= 0; ch = pipReadChar()) {
    const char c = (char)ch;
    if (c == '\n' || c == '\r') {
      line.trim();
      if (line == "go") {
        if (!lifted()) {
          pipLog("Refused: an edge sensor reads floor. Lift Pip (wheels in the air) first.");
        } else {
          pipLog("LEFT wheel forward (should turn so Pip would roll forward)...");
          bool ok = run(0, TEST_FRACTION, 1000);
          if (ok) { pipLog("LEFT wheel reverse..."); ok = run(0, -TEST_FRACTION, 1000); }
          if (ok) { pipLog("RIGHT wheel forward..."); ok = run(1, TEST_FRACTION, 1000); }
          if (ok) { pipLog("RIGHT wheel reverse..."); ok = run(1, -TEST_FRACTION, 1000); }
          pipLog(ok ? "Done. Motors coasting." : "Stopped early. Motors coasting.");
        }
      } else if (line.length()) {
        pipLog("Type go");
      }
      line = "";
    } else if (line.length() < 16) {
      line += c;
    }
  }
  if (!lifted()) coastAll();
  delay(10);
}
