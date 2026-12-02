// body_sense.h - edge sensors, rail monitor + pat/bump node, ToF task.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <VL53L0X.h>
#include "driver/gpio.h"
#include "pins.h"
#include "pip_config.h"
#include "pip_safety_table.h"
#include "pip_i2c.h"
#include "body_state.h"

// ---------------- Edge sensors: TCRT5000 D0, floor LOW, cliff HIGH ----------------
// INPUT_PULLUP plus the external 1k pull-ups: any broken VCC, GND or D0 wire reads HIGH = cliff.
// One-shot rising-edge interrupt per pin (design.safety.edge.interrupt): the ISR wakes the safety
// task at once and disarms itself; the next safety tick reads the pin and re-arms it.
static const uint8_t EDGE_PINS[3] = {PIN_CLIFF_FL, PIN_CLIFF_FR, PIN_CLIFF_R};
static const char* const EDGE_NAMES[3] = {"front-left", "front-right", "rear"};
static volatile bool g_edgeIrq[3] = {false, false, false};
static volatile uint32_t g_edgeIrqCount[3] = {0, 0, 0};

static void ARDUINO_ISR_ATTR edgeIsr(void* arg) {
  const int i = (int)(intptr_t)arg;
  gpio_intr_disable((gpio_num_t)EDGE_PINS[i]);
  g_edgeIrq[i] = true;
  g_edgeIrqCount[i] = g_edgeIrqCount[i] + 1;
  BaseType_t woken = pdFALSE;
  if (g_safetyTask) vTaskNotifyGiveFromISR(g_safetyTask, &woken);
  if (woken == pdTRUE) portYIELD_FROM_ISR();
}

static void edgesBegin() {
  for (int i = 0; i < 3; i++) pinMode(EDGE_PINS[i], INPUT_PULLUP);
}

static void edgesAttachInterrupts() {
  for (int i = 0; i < 3; i++) attachInterruptArg(EDGE_PINS[i], edgeIsr, (void*)(intptr_t)i, RISING);
}

struct EdgeFilter {
  bool cliff[3];
  uint8_t lowRun[3];
};

// Fast to stop, slow to go: one HIGH sample (or an interrupt since the last tick) = cliff;
// PIP_EDGE_CLEAR_SAMPLES LOW samples in a row clear it.
static void edgesSample(EdgeFilter& f) {
  for (int i = 0; i < 3; i++) {
    const bool irq = g_edgeIrq[i];
    const bool high = digitalRead(EDGE_PINS[i]) == HIGH || irq;
    if (irq) {
      g_edgeIrq[i] = false;
      gpio_intr_enable((gpio_num_t)EDGE_PINS[i]);  // re-arm the one-shot
    }
    if (high) {
      f.cliff[i] = true;
      f.lowRun[i] = 0;
    } else if (f.cliff[i]) {
      if (++f.lowRun[i] >= PIP_EDGE_CLEAR_SAMPLES) {
        f.cliff[i] = false;
        f.lowRun[i] = 0;
      }
    }
  }
}

// Raw read for the fast path (edge interrupt between ticks): no filtering, any HIGH counts.
static inline bool edgesAnyHighNow() {
  for (int i = 0; i < 3; i++)
    if (digitalRead(EDGE_PINS[i]) == HIGH || g_edgeIrq[i]) return true;
  return false;
}

// ---------------- Rail monitor (GPIO1, 5 V row / 2) + pat/bump buttons on the same node ----------------
#define RAIL_RING (PIP_RAIL_FILTER_MS / PIP_LOOP_PERIOD_MS)
struct RailFilter {
  uint16_t ring[RAIL_RING];
  uint8_t n, idx;
  uint32_t sum;
  uint8_t lowRun, highRun;
  bool button;         // node below PIP_BUTTON_BELOW_NODE_V for PIP_BUTTON_SAMPLES samples
  bool pressEvent;     // a new press this tick
  uint16_t lastMv;
};

static void railBegin() {
  analogReadMilliVolts(PIN_RAILMON);  // first call sets up the ADC channel (keep it out of the safety task)
}

static void railSample(RailFilter& r) {
  const uint16_t mv = (uint16_t)analogReadMilliVolts(PIN_RAILMON);
  const uint16_t thr = (uint16_t)(PIP_BUTTON_BELOW_NODE_V * 1000.0f);
  r.lastMv = mv;
  r.pressEvent = false;
  if (mv < thr) {
    r.highRun = 0;
    if (r.lowRun < 255) r.lowRun++;
    if (!r.button && r.lowRun >= PIP_BUTTON_SAMPLES) {
      r.button = true;
      r.pressEvent = true;
    }
  } else {
    r.lowRun = 0;
    if (r.highRun < 255) r.highRun++;
    if (r.button && r.highRun >= PIP_BUTTON_SAMPLES) r.button = false;
  }
  // Rail level = 200 ms average of the readings, button samples excluded (design.safety.rail.note).
  if (!r.button && mv >= thr) {
    if (r.n < RAIL_RING) {
      r.ring[r.idx] = mv;
      r.sum += mv;
      r.n++;
    } else {
      r.sum -= r.ring[r.idx];
      r.ring[r.idx] = mv;
      r.sum += mv;
    }
    r.idx = (uint8_t)((r.idx + 1) % RAIL_RING);
  }
}

static inline bool railValid(const RailFilter& r) { return r.n >= RAIL_RING; }
static inline float railRawV(const RailFilter& r) { return r.n ? (r.sum / (float)r.n) / 1000.0f / PIP_RAIL_DIVIDER_RATIO : 0.0f; }

// ---------------- ToF (VL53L0X, the nose) ----------------
// Continuous back-to-back ranging. The task checks "data ready" with one short read under the bus
// lock every PIP_TOF_POLL_MS, so it never holds the bus while the sensor measures.
static VL53L0X g_tofDev;

static bool tofInitLocked() {  // caller holds the I2C lock
  g_tofDev.setBus(&Wire);
  g_tofDev.setTimeout(100);
  if (!g_tofDev.init()) return false;
  g_tofDev.startContinuous(0);
  return true;
}

static void tofPublish(bool present, bool sample, uint16_t mm, bool rangeValid, uint32_t now, uint32_t errors) {
  portENTER_CRITICAL(&g_tofMux);
  g_tof.present = present;
  g_tof.errors = errors;
  if (sample) {
    g_tof.mm = mm;
    g_tof.rangeValid = rangeValid;
    g_tof.target = mm < PIP_TOF_NO_TARGET_MM;
    g_tof.tMs = now;
  }
  portEXIT_CRITICAL(&g_tofMux);
}

static void tofTask(void*) {
  bool present = g_tofPresentBoot;
  uint32_t lastOk = millis(), lastTry = 0, errors = 0;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(PIP_TOF_POLL_MS));
    const uint32_t now = millis();
    if (!present) {
      if (now - lastTry >= PIP_TOF_RETRY_MS) {
        lastTry = now;
        PipI2cGuard g(50);
        if (g.ok) {
          Wire.beginTransmission(PIP_I2C_ADDR_TOF);
          if (Wire.endTransmission() == 0) present = tofInitLocked();
        }
        if (present) lastOk = millis();
      }
      tofPublish(present, false, 0, false, now, errors);
      continue;
    }
    bool got = false, err = false;
    uint16_t mm = 0;
    uint8_t status = 0;
    {
      PipI2cGuard g(30);
      if (!g.ok) continue;  // bus busy: try again next poll
      const uint8_t irq = g_tofDev.readReg(VL53L0X::RESULT_INTERRUPT_STATUS);
      if (g_tofDev.last_status != 0) {
        err = true;
      } else if (irq & 0x07) {
        status = g_tofDev.readReg(VL53L0X::RESULT_RANGE_STATUS);
        err = err || g_tofDev.last_status != 0;
        mm = g_tofDev.readReg16Bit(VL53L0X::RESULT_RANGE_STATUS + 10);
        err = err || g_tofDev.last_status != 0;
        g_tofDev.writeReg(VL53L0X::SYSTEM_INTERRUPT_CLEAR, 0x01);
        err = err || g_tofDev.last_status != 0;
        got = !err;
      }
    }
    if (err) {
      errors++;
      if (now - lastOk > PIP_TOF_MISSING_MS) present = false;
      tofPublish(present, false, 0, false, now, errors);
      continue;
    }
    if (got) {
      lastOk = now;
      const bool rangeValid = ((status >> 3) & 0x0F) == 11;  // VL53L0X "range valid"
      tofPublish(true, true, mm, rangeValid, now, errors);
    }
  }
}
