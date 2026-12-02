// railmon.ino - bring-up test for the rail monitor and the pat / bump buttons (Stage 4 backup).
//
// GPIO1 reads the 5 V row through the 10k/10k divider (row voltage / 2). The pat button and the bump
// button pull the same node to 0 V when pressed. Serial Monitor (115200 baud), 5 lines a second:
//   node 2512 mV | row 5.02 V (not calibrated) | button -
// Compare "row" with your meter on the 5 V row: within PIP_RAIL_PAGE_ERROR_V is normal before calibration
// (pip-body's service page then trims it). Pressing either button shows PRESSED. Motors untouched.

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

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/railmon");
  analogReadMilliVolts(PIN_RAILMON);
  pipLog("Before calibration the row reading should be within %.2f V of your meter.", (double)PIP_RAIL_PAGE_ERROR_V);
  pipLog("Rail limits in pip-body: half speed below %.1f V, stop below %.1f V, boot window %.1f-%.1f V.", (double)PIP_RAIL_HALF_V,
         (double)PIP_RAIL_STOP_V, (double)PIP_RAIL_BOOT_MIN_V, (double)PIP_RAIL_BOOT_MAX_V);
}

void loop() {
  static uint32_t sum = 0, n = 0, lastPrint = 0;
  static uint8_t low = 0;
  static bool pressed = false;
  const uint32_t mv = analogReadMilliVolts(PIN_RAILMON);
  const uint32_t thr = (uint32_t)(PIP_BUTTON_BELOW_NODE_V * 1000.0f);
  if (mv < thr) {
    if (low < 255) low++;
  } else {
    low = 0;
  }
  pressed = low >= PIP_BUTTON_SAMPLES;
  if (mv >= thr) {
    sum += mv;
    n++;
  }
  if (millis() - lastPrint >= 200) {
    lastPrint = millis();
    const float node = n ? (float)sum / n : 0.0f;
    pipLog("node %4.0f mV | row %.2f V (not calibrated) | button %s", (double)node, (double)(node / 1000.0f / PIP_RAIL_DIVIDER_RATIO),
           pressed ? "PRESSED" : "-");
    sum = 0;
    n = 0;
  }
  delay(PIP_LOOP_PERIOD_MS);
}
