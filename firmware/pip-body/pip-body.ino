// pip-body.ino - Pip (DR-1) desk rover, main firmware. Design rev C.
//
// Runs on Pip's brain: your ESP32-S3-DevKitC-1 N16R8.
//   - WPA2 access point "Pip-DR1" + the phone page (drive pad, explore, video, status, service page)
//   - 200 Hz safety task on core 1 with a 300 ms task watchdog: edges, ToF, bumper, rail, timeouts
//   - face on the OLED, beeps on the piezo, explore = reflexes + random wander (no mapping)
//   - video: the page shows the camera add-on's stream from its fixed address; with no camera
//     fitted it says "no camera" and Pip works the same. The brain never handles video.
//
// Before you upload: Arduino IDE 2 settings and libraries are in docs/IDE-Settings.md (board ESP32S3 Dev Module).
// Wi-Fi password: in this folder copy secrets.example.h to secrets.h and type your own password.
// The brownout detector stays ON. Never add code that disables it.
// Generated files (do not edit): pins.h, pip_config.h, pip_safety_table.h. Shared copies (edit in
// firmware/common/): pip_secrets_gate.h, pip_log.h, pip_i2c.h, pip_buzzer.h.

#include "pip_config.h"
#include "pins.h"
#include "pip_safety_table.h"
#include "pip_secrets_gate.h"
#include "pip_log.h"
#include "pip_i2c.h"
#include "pip_buzzer.h"
#include "body_state.h"
#include "body_motors.h"
#include "body_sense.h"
#include "body_motion.h"
#include "body_safety.h"
#include "body_face.h"
#include "body_net.h"

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: pip-body is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON (CONFIG_ESP_BROWNOUT_DET). Use the esp32 core version named in docs/IDE-Settings.md."
#endif

static void logTask(void*) {
  uint32_t lastLog = 0, lastRepeat = millis();
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(1000 / PIP_TELEMETRY_HZ));
    const uint32_t now = millis();
    if (g_web) httpd_queue_work(g_web, telWork, nullptr);
    if (now - lastLog >= PIP_LOG_PERIOD_MS) {
      lastLog = now;
      const PipTel t = telGet();
      pipLog("[%us] %-13s %-22s edges %c%c%c tof %4u%s rail %.2f V btn %d faults 0x%03x loop %u Hz wifi %u",
             (unsigned)(now / 1000), t.state ? t.state : "-", t.rule ? t.rule : "-", t.cliff[0] ? 'C' : 'f', t.cliff[1] ? 'C' : 'f',
             t.cliff[2] ? 'C' : 'f', (unsigned)t.tofMm, t.tofOk ? "" : "?", (double)t.railV, t.button ? 1 : 0, (unsigned)t.faults,
             (unsigned)t.loopHz, (unsigned)g_stations);
    }
    if (now - lastRepeat >= (uint32_t)PIP_FAULT_REPEAT_S * 1000u) {
      lastRepeat = now;
      const uint32_t f = faultsGet();
      for (int i = 0; i < PIP_FAULT_COUNT; i++)
        if (f & PIP_FAULT_INFO[i].bit) {
          if (PIP_FAULT_INFO[i].beep) pipBeepCode(PIP_FAULT_INFO[i].beep);
          pipLog("fault: %s (%s)", PIP_FAULT_INFO[i].text, PIP_FAULT_INFO[i].beep ? PIP_FAULT_INFO[i].beep : "no beep code");
          break;
        }
    }
    if (g_rebootRequest) {
      vTaskDelay(pdMS_TO_TICKS(300));
      esp_restart();
    }
  }
}

void setup() {
  // Until the motor channels are attached, the 10k pull-downs hold IN1-IN4 LOW (coast).
  pipLogBegin();
  delay(300);  // give the serial monitor a moment to attach
  g_resetReason = esp_reset_reason();
  pipBanner("pip-body");
  pipLog("watchdog %d ms (panic reset) on the safety task; safety loop %d Hz on core %d", PIP_WATCHDOG_MS, PIP_LOOP_HZ, PIP_LOOP_CORE);
  pipLog("reset reason: %s", resetReasonWord(g_resetReason));

  settingsLoad();
  PipSettings s = settingsGet();
  if (resetWasUnexpected(g_resetReason)) {
    s.resets++;
    settingsSave(s);
  }
  pipLog("unexpected resets since the last clear: %u", (unsigned)s.resets);
  g_beepHz = s.beepHz;

  edgesBegin();
  railBegin();

  g_i2cHzUsed = s.i2cFast ? PIP_I2C_HZ_FAST : PIP_I2C_HZ;
  if (!pipI2cBegin(g_i2cHzUsed)) pipLog("I2C: Wire.begin failed");

  // 1. Motors (locked = coast: IN1 = IN2 = LOW), then 2. the beeper, then check that they got separate timers.
  if (!motorsBegin()) pipLog("motors: LEDC attach failed");
  wheelsCoast();
  if (!pipBeepBegin(4, 0)) pipLog("beeper: LEDC attach failed");
  g_pwmOk = pwmPlanOk(g_pwmWhy, sizeof g_pwmWhy) && g_motorsAttached;
  pipLog("PWM plan: %s (%s)", g_pwmOk ? "OK" : "CLASH - motors stay locked", g_pwmWhy);
  if (!g_pwmOk) faultSet(FAULT_PWM_CLASH);

  // 3. The I2C bus: OLED and ToF.
  g_i2cFoundN = pipI2cScan(g_i2cFound, 16);
  char found[100] = "";
  size_t n = 0;
  for (int i = 0; i < g_i2cFoundN && i < 16; i++) n = pipAppendf(found, sizeof found, n, " 0x%02X", g_i2cFound[i]);
  pipLog("I2C %u Hz:%s", (unsigned)g_i2cHzUsed, g_i2cFoundN ? found : " no devices");
  g_oledPresent = oledBegin(g_i2cHzUsed);
  if (!g_oledPresent) faultSet(FAULT_OLED);
  {
    PipI2cGuard g(500);
    g_tofPresentBoot = g.ok && pipI2cProbe(PIP_I2C_ADDR_TOF) && tofInitLocked();
  }
  if (!g_tofPresentBoot) faultSet(FAULT_TOF);
  pipLog("OLED 0x%02X %s, ToF 0x%02X %s", PIP_I2C_ADDR_OLED, g_oledPresent ? "OK" : "MISSING", PIP_I2C_ADDR_TOF, g_tofPresentBoot ? "OK" : "MISSING");

  // 4. Safety first, then the helpers, then Wi-Fi.
  if (!watchdogBegin()) pipLog("watchdog: configuration failed");
  xTaskCreatePinnedToCore(safetyTask, "pip-safety", 6144, nullptr, 20, &g_safetyTask, PIP_LOOP_CORE);
  edgesAttachInterrupts();
  xTaskCreatePinnedToCore(tofTask, "pip-tof", 4096, nullptr, 15, nullptr, PIP_LOOP_CORE);
  xTaskCreatePinnedToCore(faceTask, "pip-face", 4096, nullptr, 3, nullptr, 0);
  if (netBegin()) {
    pipLog("Wi-Fi: access point \"%s\" (WPA2 from the first beacon), channel %d, up to %u devices, %d dBm. Open http://%s/", PIP_AP_SSID, PIP_AP_CHANNEL,
           (unsigned)g_maxStations, (int)PIP_AP_TX_POWER_DBM, PIP_AP_IP_STR);
    pipLog("video: the page reads the camera add-on at %s (none fitted = \"no camera\")", PIP_CAM_STREAM_URL);
  } else {
    pipLog("Wi-Fi: the access point did not start");
  }
  xTaskCreatePinnedToCore(logTask, "pip-log", 4096, nullptr, 2, nullptr, 0);
}

void loop() {
  vTaskDelay(pdMS_TO_TICKS(1000));  // all work runs in the tasks above
}
