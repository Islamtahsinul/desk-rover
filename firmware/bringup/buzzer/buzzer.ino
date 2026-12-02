// buzzer.ino - bring-up test for the bare piezo beeper (Stage 6 backup).
//
// Plays every beep code Pip uses, with its meaning on the Serial Monitor (115200 baud), then sweeps the
// pitch in steps so you can hear where it is loudest. Type a number (e.g. 3800) + Enter to hear that
// pitch; type codes to hear the codes again. Put your loudest pitch into pip-body's service page
// (Beeper). A piezo has no DC path, so the pin idles LOW safely.

#include "pip_config.h"
#include "pins.h"
#include "pip_safety_table.h"
#include "pip_log.h"
#include "pip_buzzer.h"

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: this bring-up sketch is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON."
#endif

static void playCodes() {
  for (int i = 0; i < PIP_BEEP_CODE_COUNT; i++) {
    pipLog("%-15s = %s", PIP_BEEP_CODES[i].code, PIP_BEEP_CODES[i].meaning);
    pipBeepPattern(PIP_BEEP_CODES[i].pattern);
    delay(3000);
  }
}

static void sweep() {
  for (uint16_t hz = 2000; hz <= 6000; hz += 250) {
    g_beepHz = hz;
    pipLog("pitch %u Hz", (unsigned)hz);
    pipBeepOne(PIP_BEEP_LONG_MS);
    delay(900);
  }
  g_beepHz = PIP_TONE_HZ;
}

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/buzzer");
  if (!pipBeepBegin(4, 0)) pipLog("beeper: LEDC attach failed");
  pipLog("Beeper on GPIO %d. Default pitch %d Hz.", PIN_BUZZER, PIP_TONE_HZ);
  playCodes();
  sweep();
  pipLog("Type a pitch in Hz (1500-6500) or the word codes.");
}

void loop() {
  static String line;
  for (int ch = pipReadChar(); ch >= 0; ch = pipReadChar()) {
    const char c = (char)ch;
    if (c == '\n' || c == '\r') {
      line.trim();
      if (line == "codes") {
        playCodes();
      } else if (line.length()) {
        const long hz = line.toInt();
        if (hz >= 1500 && hz <= 6500) {
          g_beepHz = (uint16_t)hz;
          pipLog("pitch %ld Hz", hz);
          pipBeepOne(PIP_BEEP_LONG_MS);
        } else {
          pipLog("Type 1500 to 6500, or codes");
        }
      }
      line = "";
    } else if (line.length() < 16) {
      line += c;
    }
  }
  delay(10);
}
