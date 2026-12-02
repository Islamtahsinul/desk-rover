// edges.ino - bring-up test for the three TCRT5000 edge sensors (Stage 5 backup).
//
// Live readout on the Serial Monitor (115200 baud), 5 lines a second:
//   FL floor | FR CLIFF | R floor | flips/s 0 4 0
// Pip's edge sensors are digital (D0): floor = LOW, cliff = HIGH. "flips/s" counts changes per second:
// it must be 0 when the sensor sits still. Flipping while still = the trimpot is on the knife edge:
// turn it a little further past the point where the module LED comes on (design calibration steps).
// A broken VCC, GND or D0 wire must read CLIFF (pull-ups). The motors are not driven by this sketch.

#include "pip_config.h"
#include "pins.h"
#include "pip_log.h"

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: this bring-up sketch is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON."
#endif

static const uint8_t EDGE[3] = {PIN_CLIFF_FL, PIN_CLIFF_FR, PIN_CLIFF_R};
static const char* const NAME[3] = {"FL", "FR", "R "};
static bool last[3];
static uint32_t flips[3];

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/edges");
  for (int i = 0; i < 3; i++) {
    pinMode(EDGE[i], INPUT_PULLUP);
    last[i] = digitalRead(EDGE[i]);
  }
  pipLog("Edge pins GPIO %d / %d / %d. Hold each sensor over your desk at %d mm (floor), then lift it to %d mm (CLIFF).", PIN_CLIFF_FL, PIN_CLIFF_FR, PIN_CLIFF_R, PIP_EDGE_HEIGHT_MM, PIP_LIFT_TEST_MM);
}

void loop() {
  static uint32_t lastPrint = 0, winStart = 0;
  static uint32_t rate[3];
  for (int i = 0; i < 3; i++) {  // sample at 1 kHz so short flickers are counted
    const bool v = digitalRead(EDGE[i]);
    if (v != last[i]) {
      flips[i]++;
      last[i] = v;
    }
  }
  const uint32_t now = millis();
  if (now - winStart >= 1000) {
    for (int i = 0; i < 3; i++) {
      rate[i] = flips[i];
      flips[i] = 0;
    }
    winStart = now;
  }
  if (now - lastPrint >= 200) {
    lastPrint = now;
    pipLog("%s %s | %s %s | %s %s | flips/s %lu %lu %lu%s", NAME[0], last[0] ? "CLIFF" : "floor", NAME[1], last[1] ? "CLIFF" : "floor", NAME[2],
           last[2] ? "CLIFF" : "floor", (unsigned long)rate[0], (unsigned long)rate[1], (unsigned long)rate[2],
           (last[0] && last[1] && last[2]) ? "  (all CLIFF = LIFTED)" : "");
  }
  delayMicroseconds(1000);
}
