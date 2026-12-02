// pip_i2c.h - the brain's one I2C bus (PIN_I2C_SDA / PIN_I2C_SCL): OLED 0x3C and ToF 0x29 only.
// Source: firmware/common/pip_i2c.h (copies in the sketch folders are made by scripts/gen-pins.mjs).
//
// Every I2C user takes ONE recursive FreeRTOS mutex (design.firmware.i2c.busLock): the face task's OLED
// page writes and the ToF task's reads, so their multi-byte sequences never interleave. The safety task
// never uses I2C. Design Rev C: the camera add-on is a separate board with its own bus, so Wire is the
// only I2C driver on the brain (FW-1 closed by the design change; check-firmware still checks the ELF).
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "pins.h"
#include "pip_config.h"

static SemaphoreHandle_t g_pipI2cLock = nullptr;
static uint32_t g_pipI2cHz = PIP_I2C_HZ;
static volatile uint32_t g_pipI2cErrors = 0;

static inline bool pipI2cBegin(uint32_t hz) {
  if (!g_pipI2cLock) g_pipI2cLock = xSemaphoreCreateRecursiveMutex();
  g_pipI2cHz = hz;
  return Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, hz);
}

// RAII guard: PipI2cGuard g(20); if (!g.ok) { ...bus busy... }
struct PipI2cGuard {
  bool ok;
  explicit PipI2cGuard(uint32_t waitMs) {
    ok = g_pipI2cLock != nullptr && xSemaphoreTakeRecursive(g_pipI2cLock, pdMS_TO_TICKS(waitMs)) == pdTRUE;
  }
  ~PipI2cGuard() {
    if (ok) xSemaphoreGiveRecursive(g_pipI2cLock);
  }
  PipI2cGuard(const PipI2cGuard&) = delete;
  PipI2cGuard& operator=(const PipI2cGuard&) = delete;
};

// Address-only probe (Wire uses i2c_master_probe for a zero-length write: no data reaches the device).
static inline bool pipI2cProbe(uint8_t addr) {
  PipI2cGuard g(100);
  if (!g.ok) return false;
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

// Full scan 0x08..0x77. Takes about 30 ms at 100 kHz: boot and bench only.
static inline int pipI2cScan(uint8_t* found, int maxFound) {
  int n = 0;
  for (uint8_t a = 0x08; a <= 0x77; a++) {
    if (pipI2cProbe(a)) {
      if (n < maxFound) found[n] = a;
      n++;
    }
  }
  return n;
}
