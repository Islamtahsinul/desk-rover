// tof.ino - bring-up test for the VL53L0X distance sensor (Stage 6 backup).
//
// Scans the I2C bus, then prints the distance 10 times a second (Serial Monitor, 115200 baud):
//   152 mm  SLOW      (nearer than the slow-down distance)
//    85 mm  STOP      (nearer than the stop distance)
// Hold a book at the slow-down distance: the reading should fall inside the s6-tof window.
// "no target" = nothing in range. Unplug the SDA jumper: it says MISSING. Motors untouched.

#include "pip_config.h"
#include "pins.h"
#include "pip_safety_table.h"
#include "pip_log.h"
#include "pip_i2c.h"
#include <VL53L0X.h>

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: this bring-up sketch is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON."
#endif

static VL53L0X tof;
static bool ok = false;

static bool start() {
  PipI2cGuard g(300);
  if (!g.ok) return false;
  tof.setBus(&Wire);
  tof.setTimeout(200);
  if (!tof.init()) return false;
  tof.startContinuous(0);
  return true;
}

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/tof");
  pipI2cBegin(PIP_I2C_HZ);
  uint8_t found[16];
  const int n = pipI2cScan(found, 16);
  char list[80] = "";
  size_t k = 0;
  for (int i = 0; i < n && i < 16; i++) k = pipAppendf(list, sizeof list, k, " 0x%02X", found[i]);
  pipLog("I2C scan:%s", n ? list : " nothing (check the 4 jumpers)");
  ok = start();
  pipLog("ToF 0x%02X: %s. Slow-down %d mm, stop %d mm; a book at %d mm should read %d to %d mm.", PIP_I2C_ADDR_TOF, ok ? "OK" : "MISSING",
         PIP_TOF_SLOW_MM, PIP_TOF_STOP_MM, PIP_TOF_SLOW_MM, PIP_TOF_CHECK_MIN_MM, PIP_TOF_CHECK_MAX_MM);
}

void loop() {
  static uint32_t lastTry = 0;
  if (!ok) {
    if (millis() - lastTry > 1000) {
      lastTry = millis();
      ok = start();
      pipLog(ok ? "ToF found again" : "ToF MISSING");
    }
    delay(50);
    return;
  }
  uint16_t mm;
  bool timeout;
  {
    PipI2cGuard g(200);
    mm = tof.readRangeContinuousMillimeters();
    timeout = tof.timeoutOccurred() || tof.last_status != 0;
  }
  if (timeout) {
    ok = false;
    pipLog("ToF MISSING (no answer)");
  } else if (mm >= PIP_TOF_NO_TARGET_MM) {
    pipLog("no target");
  } else {
    pipLog("%4u mm  %s", (unsigned)mm, mm < PIP_TOF_STOP_MM ? "STOP" : (mm < PIP_TOF_SLOW_MM ? "SLOW" : ""));
  }
  delay(100);
}
