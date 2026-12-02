// pip_buzzer.h - bare passive piezo on PIN_BUZZER (LEDC channel PIP_LEDC_CH_BUZZER).
// Source: firmware/common/pip_buzzer.h (copies in the sketch folders are made by scripts/gen-pins.mjs).
// A small task plays queued tone lists so no other task ever waits for a beep.
// Idle = duty 0 (pin LOW). A piezo is a capacitor: no DC path, so no idle level draws current.
// Attach the buzzer AFTER the motors: arduino-esp32 3.3.x picks the LEDC timer itself and shares a
// timer between channels with the same frequency and resolution. The beeper starts at PIP_TONE_HZ (not
// the motors' 20 kHz), so it gets a timer of its own; ledcWriteTone() then retunes only that timer.
// pip-body checks this at boot (fault pwm-clash).
#pragma once
#include <Arduino.h>
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "pins.h"
#include "pip_config.h"
#include "pip_safety_table.h"

#define PIP_BEEP_MAX_TONES 24
static_assert(PIP_TONE_HZ != PIP_MOTOR_PWM_HZ, "the beeper must not start at the motor PWM frequency (it would share the motor timer)");

struct PipTone {
  uint16_t hz;  // 0 = silence
  uint16_t ms;
};
struct PipBeepMsg {
  uint8_t n;
  PipTone t[PIP_BEEP_MAX_TONES];
};

static QueueHandle_t g_beepQ = nullptr;
static bool g_beepOk = false;
static volatile uint16_t g_beepHz = PIP_TONE_HZ;  // pitch for codes (service page can change it)

static void pipBeepTask(void*) {
  PipBeepMsg m;
  for (;;) {
    if (xQueueReceive(g_beepQ, &m, portMAX_DELAY) != pdTRUE) continue;
    for (uint8_t i = 0; i < m.n; i++) {
      if (m.t[i].hz) ledcWriteTone(PIN_BUZZER, m.t[i].hz);
      else ledcWrite(PIN_BUZZER, 0);
      vTaskDelay(pdMS_TO_TICKS(m.t[i].ms));
    }
    ledcWrite(PIN_BUZZER, 0);
  }
}

static inline bool pipBeepBegin(UBaseType_t prio, BaseType_t core) {
  g_beepOk = ledcAttachChannel(PIN_BUZZER, PIP_TONE_HZ, PIP_MOTOR_PWM_BITS, PIP_LEDC_CH_BUZZER);
  if (g_beepOk) ledcWrite(PIN_BUZZER, 0);
  g_beepQ = xQueueCreate(4, sizeof(PipBeepMsg));
  if (!g_beepQ) return false;
  return xTaskCreatePinnedToCore(pipBeepTask, "pip-beep", 3072, nullptr, prio, nullptr, core) == pdPASS && g_beepOk;
}

static inline void pipBeepSend(const PipBeepMsg& m) {
  if (g_beepQ && m.n) xQueueSend(g_beepQ, &m, 0);
}

// Pattern letters: S = short, L = long, F = fast (fast triple).
static inline void pipBeepPattern(const char* pattern) {
  PipBeepMsg m{};
  for (const char* p = pattern; *p && m.n + 2 <= PIP_BEEP_MAX_TONES; p++) {
    uint16_t on = (*p == 'L') ? PIP_BEEP_LONG_MS : (*p == 'F') ? PIP_BEEP_FAST_MS : PIP_BEEP_SHORT_MS;
    uint16_t off = (*p == 'F') ? PIP_BEEP_FAST_MS : PIP_BEEP_GAP_MS;
    m.t[m.n++] = {g_beepHz, on};
    m.t[m.n++] = {0, off};
  }
  pipBeepSend(m);
}

// Beep a design code by its text, e.g. "2 short" (design.safety.beepCodes).
static inline bool pipBeepCode(const char* code) {
  if (!code) return false;
  for (int i = 0; i < PIP_BEEP_CODE_COUNT; i++) {
    if (strcmp(PIP_BEEP_CODES[i].code, code) == 0) {
      pipBeepPattern(PIP_BEEP_CODES[i].pattern);
      return true;
    }
  }
  return false;
}

// Rising three-note chirp for a pat (happy squint).
static inline void pipChirp() {
  PipBeepMsg m{};
  const uint16_t base = g_beepHz;
  m.t[m.n++] = {(uint16_t)(base * 3 / 4), 60};
  m.t[m.n++] = {base, 60};
  m.t[m.n++] = {(uint16_t)(base * 5 / 4), 90};
  pipBeepSend(m);
}

static inline void pipBeepOne(uint16_t ms) {
  PipBeepMsg m{};
  m.t[m.n++] = {g_beepHz, ms};
  pipBeepSend(m);
}
