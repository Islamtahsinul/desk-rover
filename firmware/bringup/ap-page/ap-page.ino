// ap-page.ino - bring-up test for Pip's Wi-Fi access point and phone link (Stage 4 / 8 backup).
//
// Starts the same WPA2 access point as pip-body (same name, password from secrets.h, same power) and
// serves a small test page. The page sends a numbered message PIP_DRIVE_HZ times a second, like the
// drive page. The Serial Monitor (115200 baud) shows the message rate, and how long the link was silent
// when you lock the phone or turn its Wi-Fi off: pip-body stops Pip after PIP_COMMAND_TIMEOUT_MS of
// silence. No motors, no sensors. Wi-Fi password: copy secrets.example.h to secrets.h in this folder.

#include "pip_config.h"
#include "pins.h"
#include "pip_safety_table.h"
#include "pip_secrets_gate.h"
#include "pip_log.h"
#include <WiFi.h>
#include "esp_wifi.h"
#include "esp_http_server.h"

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: this bring-up sketch is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON."
#endif

#define APP_STR_(x) #x
#define APP_STR(x) APP_STR_(x)
#define APP_TIMEOUT_MS PIP_COMMAND_TIMEOUT_MS

static httpd_handle_t web = nullptr;
static volatile uint32_t msgs = 0, lastSeq = 0, lastMsgMs = 0, longestGapMs = 0;

static const char PAGE[] = R"PIPAP(<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Pip link test</title>
<style>body{margin:0;background:#15110e;color:#f7efe4;font:18px/1.4 system-ui,sans-serif;padding:16px}
h1{font-size:26px;margin:0 0 10px}h1 i{color:#ff6b1a;font-style:normal}b{font-size:28px}</style></head><body>
<h1>P<i>i</i>p link test</h1><p>Messages sent: <b id="n">0</b></p><p>Link: <b id="s">connecting</b></p>
<p>Lock the phone or turn its Wi-Fi off: the Serial Monitor shows how long the link was silent.</p>
<script>let ws,seq=0;const n=document.getElementById("n"),s=document.getElementById("s");
function go(){ws=new WebSocket("ws://"+location.host+"/ws");ws.onopen=()=>s.textContent="online";ws.onclose=()=>{s.textContent="offline";setTimeout(go,1000);};}
setInterval(()=>{if(!document.hidden&&ws&&ws.readyState===1){ws.send(JSON.stringify({t:"drive",seq:++seq,l:0,r:0,mode:"stop"}));n.textContent=seq;}},1000/)PIPAP" APP_STR(PIP_DRIVE_HZ) R"PIPAP();
go();</script></body></html>)PIPAP";

static esp_err_t pageHandler(httpd_req_t* req) {
  httpd_resp_set_type(req, "text/html; charset=utf-8");
  httpd_resp_set_hdr(req, "Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' ws://" PIP_AP_IP_STR);
  return httpd_resp_send(req, PAGE, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t wsHandler(httpd_req_t* req) {
  if (req->method == HTTP_GET) return ESP_OK;
  httpd_ws_frame_t f = {};
  esp_err_t e = httpd_ws_recv_frame(req, &f, 0);
  if (e != ESP_OK || f.len > 200) return ESP_FAIL;
  uint8_t buf[201];
  f.payload = buf;
  if (f.len && httpd_ws_recv_frame(req, &f, f.len) != ESP_OK) return ESP_FAIL;
  buf[f.len] = 0;
  const uint32_t now = millis();
  if (lastMsgMs && now - lastMsgMs > longestGapMs) longestGapMs = now - lastMsgMs;
  lastMsgMs = now;
  msgs = msgs + 1;
  const char* p = strstr((const char*)buf, "\"seq\":");
  if (p) lastSeq = (uint32_t)strtoul(p + 6, nullptr, 10);
  return ESP_OK;
}

// The esp32 core's own Wi-Fi start-up (libraries/WiFi/src/WiFiGeneric.cpp in arduino-esp32 3.3.13): esp_wifi_init
// with RAM-only storage, radio still off. Espressif's WiFiProv and RainMaker libraries declare it the same way.
bool wifiLowLevelInit(bool persistent);

// Pip's access point is WPA2 from its first beacon (QA finding ELEC-10). WiFi.mode(WIFI_AP) on its own starts the
// radio with the chip's default access point (open, or what an old sketch left in flash) until softAP() applies WPA2.
// So the WPA2 settings go in while the radio is off; WiFi.mode() then starts it; the running settings are read back
// and checked; softAP() finds them already set. On any failure the radio goes off. Same function in pip-body
// (body_net.h), pip-bench and ap-page: check A15 compares the copies.
static bool pipApStart(uint8_t maxStations) {
  static_assert(sizeof(PIP_AP_SSID) >= 2 && sizeof(PIP_AP_SSID) - 1 <= 32, "Pip: the access point name must be 1-32 characters");
  WiFi.persistent(false);  // never store Wi-Fi settings in flash
  wifi_config_t want;
  memset(&want, 0, sizeof want);  // the fields WiFi.softAP() sets (arduino-esp32 AP.cpp), so softAP() finds nothing to change
  memcpy(want.ap.ssid, PIP_AP_SSID, sizeof(PIP_AP_SSID) - 1);
  want.ap.ssid_len = (uint8_t)(sizeof(PIP_AP_SSID) - 1);
  memcpy(want.ap.password, PIP_AP_PASSPHRASE, sizeof(PIP_AP_PASSPHRASE) - 1);  // 8-63 characters (pip_secrets_gate.h)
  want.ap.channel = PIP_AP_CHANNEL;
  want.ap.authmode = WIFI_AUTH_WPA2_PSK;
  want.ap.pairwise_cipher = WIFI_CIPHER_TYPE_CCMP;
  want.ap.ssid_hidden = PIP_AP_HIDDEN;
  want.ap.max_connection = maxStations;
  want.ap.beacon_interval = 100;
  bool ok = wifiLowLevelInit(false) && esp_wifi_set_mode(WIFI_MODE_AP) == ESP_OK && esp_wifi_set_config(WIFI_IF_AP, &want) == ESP_OK;
  ok = ok && WiFi.mode(WIFI_AP);  // access point only, no station mode: the radio starts here, already WPA2
  wifi_config_t running;
  memset(&running, 0, sizeof running);
  ok = ok && esp_wifi_get_config(WIFI_IF_AP, &running) == ESP_OK && running.ap.authmode == WIFI_AUTH_WPA2_PSK &&
       running.ap.ssid_len == want.ap.ssid_len && memcmp(running.ap.ssid, want.ap.ssid, want.ap.ssid_len) == 0;
  ok = ok && WiFi.softAP(PIP_AP_SSID, PIP_AP_PASSPHRASE, PIP_AP_CHANNEL, PIP_AP_HIDDEN, maxStations, false, WIFI_AUTH_WPA2_PSK, WIFI_CIPHER_TYPE_CCMP) &&
       WiFi.softAPConfig(IPAddress(PIP_AP_IP), IPAddress(PIP_AP_IP), IPAddress(PIP_AP_NETMASK));
  if (!ok) {
    WiFi.mode(WIFI_OFF);
    return false;
  }
  WiFi.setTxPower(PIP_AP_TX_POWER);
  return true;
}

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/ap-page");
  const bool ok = pipApStart(PIP_AP_MAX_STATIONS);  // WPA2 from the first beacon; radio off on failure
  pipLog("Access point \"%s\" (WPA2 from the first beacon) %s, %d dBm. Join it, then open http://%s/", PIP_AP_SSID, ok ? "ON" : "FAILED", (int)PIP_AP_TX_POWER_DBM, PIP_AP_IP_STR);
  if (!ok) return;
  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = PIP_HTTP_PORT;
  cfg.max_open_sockets = 3;
  cfg.lru_purge_enable = true;
  if (httpd_start(&web, &cfg) == ESP_OK) {
    httpd_uri_t p = {};
    p.uri = "/";
    p.method = HTTP_GET;
    p.handler = pageHandler;
    httpd_register_uri_handler(web, &p);
    httpd_uri_t w = {};
    w.uri = PIP_WS_PATH;
    w.method = HTTP_GET;
    w.handler = wsHandler;
    w.is_websocket = true;
    httpd_register_uri_handler(web, &w);
  }
}

void loop() {
  static uint32_t lastPrint = 0, lastMsgs = 0;
  if (millis() - lastPrint >= 1000) {
    lastPrint = millis();
    const uint32_t rate = msgs - lastMsgs;
    lastMsgs = msgs;
    const uint32_t silent = lastMsgMs ? millis() - lastMsgMs : 0;
    pipLog("stations %u | messages/s %lu | last seq %lu | silent %lu ms%s | longest gap %lu ms", (unsigned)WiFi.softAPgetStationNum(),
           (unsigned long)rate, (unsigned long)lastSeq, (unsigned long)silent, silent > APP_TIMEOUT_MS ? " (pip-body would have stopped)" : "",
           (unsigned long)longestGapMs);
  }
  delay(20);
}
