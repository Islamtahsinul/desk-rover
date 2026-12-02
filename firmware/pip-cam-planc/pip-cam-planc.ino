// pip-cam-planc.ino - Pip's camera add-on: video only. Design rev C.
//
// Runs on the AI-Thinker ESP32-CAM (OV2640) plugged onto its ESP32-CAM-MB USB board, powered from the
// power bank's second output. Board in Arduino IDE 2: AI Thinker ESP32-CAM (docs/IDE-Settings.md).
//   - joins ONLY Pip's access point (same name and password as pip-body, WPA2 minimum), never any other
//     network; fixed address PIP_CAM_IP_STR, outside the access point's DHCP pool
//   - serves the MJPEG stream on :PIP_STREAM_PORT PIP_STREAM_PATH (QVGA, quality PIP_STREAM_JPEG_QUALITY,
//     at most PIP_STREAM_MAX_FPS) and nothing else: no page, no OTA, no mDNS, no other ports
//   - keeps the white flash LED off and its Wi-Fi power at PIP_CAM_TX_POWER
// It is never wired to the rover. If it resets, only the video drops: Pip's safety never depends on it.
// The brownout detector stays ON.
// Wi-Fi password: in this folder copy secrets.example.h to secrets.h and type the SAME password as pip-body.

#include "pip_config.h"
#include "pip_cam_pins.h"
#include "pip_secrets_gate.h"
#include "pip_log.h"
#include "pip_cam.h"
#include <WiFi.h>

#if !CONFIG_IDF_TARGET_ESP32
#error "Pip: pip-cam-planc is for the camera add-on. In Arduino IDE 2 pick Tools > Board > esp32 > AI Thinker ESP32-CAM (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON (CONFIG_ESP_BROWNOUT_DET)."
#endif

// Picture upside down on every phone? Change 0 to 1 and upload again (turns it 180 degrees at the camera).
// For one phone only, use the switch on Pip's service page instead.
#define PIP_CAM_UPSIDE_DOWN 0

static httpd_handle_t streamSrv = nullptr;

static void joinPipAp() {
  WiFi.persistent(false);  // never store Wi-Fi settings in flash
  WiFi.mode(WIFI_STA);
  for (int i = 0; i < 100 && !WiFi.STA.started(); i++) delay(10);  // the radio starts in the background
  WiFi.setTxPower(PIP_CAM_TX_POWER);        // before the first join: no full-power burst on this board's supply
  WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);  // refuse an open or WEP network with the same name
  WiFi.setSleep(false);                     // steady video; this board has a bank output of its own
  WiFi.setAutoReconnect(true);
  WiFi.config(IPAddress(PIP_CAM_IP), IPAddress(PIP_AP_IP), IPAddress(PIP_AP_NETMASK));
  WiFi.begin(PIP_AP_SSID, PIP_AP_PASSPHRASE, PIP_AP_CHANNEL);  // Pip's access point only
  WiFi.setTxPower(PIP_CAM_TX_POWER);
}

void setup() {
  pinMode(PIN_CAM_FLASH_LED, OUTPUT);  // the white flash LED stays off
  digitalWrite(PIN_CAM_FLASH_LED, LOW);
  pipLogBegin();
  delay(300);
  pipBanner("pip-cam-planc");
  const esp_err_t e = pipCamInit(PIP_CAM_UPSIDE_DOWN != 0);
  pipLog("camera: %s; frame buffers in %s", pipCamErrWords(e), g_camInPsram ? "PSRAM" : "internal RAM (no PSRAM found)");
  digitalWrite(PIN_CAM_FLASH_LED, LOW);
  joinPipAp();
  pipLog("Wi-Fi: joining \"%s\" as %s (WPA2 minimum), %d dBm", PIP_AP_SSID, PIP_CAM_IP_STR, (int)PIP_CAM_TX_POWER_DBM);
  if (e == ESP_OK) streamSrv = pipStreamStart(1, 5);
  pipLog("stream: http://%s:%d%s %s", PIP_CAM_IP_STR, PIP_STREAM_PORT, PIP_STREAM_PATH, streamSrv ? "ready" : "NOT started");
}

void loop() {
  static uint32_t last = 0, lostSince = 0;
  const uint32_t now = millis();
  if (now - last >= 5000) {
    last = now;
    const bool up = WiFi.status() == WL_CONNECTED;
    pipLog("Wi-Fi %s, stream clients %d, %.1f fps, frames %lu", up ? "connected to Pip" : "looking for Pip", (int)g_streamClients,
           (double)g_camFps, (unsigned long)g_camFrames);
    if (up) {
      lostSince = 0;
    } else {
      if (!lostSince) lostSince = now;
      if (now - lostSince >= 15000) {  // Pip switched off or restarted: join Pip's access point again
        lostSince = now;
        WiFi.reconnect();
      }
    }
  }
  delay(100);
}
