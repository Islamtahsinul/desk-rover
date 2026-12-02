// pip-bench.ino - Stage 0 bench test for Pip's brain, your ESP32-S3-DevKitC-1.
// Design rev C.
//
// Part A (DevKitC-1 alone on bank output 1): the WPA2 access point runs, so the bank sees a real load.
// Part C (DevKitC-1 on the MB-102 with the OLED and ToF on PIN_I2C_SDA / PIN_I2C_SCL): it tests the I2C
// bus at 100 kHz and then 400 kHz, shows a test pattern on the OLED and reads the ToF, and keeps Wi-Fi
// on so you can meter 3V3 after 10 minutes. Results print on the Serial Monitor (115200 baud) every 5 s,
// and on the phone page at http://<Pip IP>/ (join Pip's Wi-Fi first).
// It never drives the motor pins. The brownout detector stays ON.
// Wi-Fi password: in this folder copy secrets.example.h to secrets.h and type your own password.

#include "pip_config.h"
#include "pins.h"
#include "pip_safety_table.h"
#include "pip_secrets_gate.h"
#include "pip_log.h"
#include "pip_i2c.h"
#include "pip_buzzer.h"
#include <WiFi.h>
#include "esp_wifi.h"
#include "esp_http_server.h"
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <VL53L0X.h>

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: pip-bench is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON (CONFIG_ESP_BROWNOUT_DET)."
#endif

static Adafruit_SSD1306* oled = nullptr;
static VL53L0X tof;
static bool oledOk = false, tofOk = false;
static uint8_t found[16];
static int foundN = 0;
static volatile uint32_t busErrors = 0, fastErrors = 0, tofReads = 0;
static volatile uint16_t tofMm = 0;
static bool fastDone = false, fastPass = false;
static uint32_t benchStart = 0;
static httpd_handle_t web = nullptr;
static char lastSummary[420] = "starting";

static bool oledStart(uint32_t hz) {
  if (oled) {
    delete oled;
    oled = nullptr;
  }
  if (!pipI2cProbe(PIP_I2C_ADDR_OLED)) return false;
  oled = new Adafruit_SSD1306(PIP_OLED_W, PIP_OLED_H, &Wire, -1, hz, hz);
  PipI2cGuard g(500);
  if (!oled || !g.ok) return false;
  if (!oled->begin(SSD1306_SWITCHCAPVCC, PIP_I2C_ADDR_OLED, false, false)) return false;
  oled->setRotation(PIP_FACE_ROTATE180 ? 2 : 0);
  return true;
}

static bool oledPattern(uint32_t n) {
  if (!oled) return false;
  oled->clearDisplay();
  oled->drawRect(0, 0, PIP_OLED_W, PIP_OLED_H, SSD1306_WHITE);
  for (int y = 4; y < 24; y += 4)
    for (int x = 4 + ((y / 4) % 2) * 4; x < PIP_OLED_W - 4; x += 8) oled->fillRect(x, y, 4, 4, SSD1306_WHITE);
  oled->setTextColor(SSD1306_WHITE);
  oled->setTextSize(1);
  oled->setCursor(6, 28);
  oled->print("PIP BENCH TEST");
  oled->setCursor(6, 40);
  oled->printf("bus %luk err %lu", (unsigned long)(g_pipI2cHz / 1000), (unsigned long)(busErrors + fastErrors));
  oled->setCursor(6, 52);
  oled->printf("tof %u mm  #%lu", (unsigned)tofMm, (unsigned long)(n % 1000));
  PipI2cGuard g(300);
  if (!g.ok) return false;
  oled->display();
  // Adafruit's display() does not report I2C errors: confirm the panel still answers.
  Wire.beginTransmission(PIP_I2C_ADDR_OLED);
  return Wire.endTransmission() == 0;
}

static bool tofStart() {
  PipI2cGuard g(300);
  if (!g.ok) return false;
  tof.setBus(&Wire);
  tof.setTimeout(200);
  if (!tof.init()) return false;
  tof.startContinuous(0);
  return true;
}

static bool tofRead() {
  PipI2cGuard g(100);
  if (!g.ok) return false;
  const uint16_t mm = tof.readRangeContinuousMillimeters();
  if (tof.timeoutOccurred() || tof.last_status != 0) return false;
  tofMm = mm;
  tofReads = tofReads + 1;
  return true;
}

static bool hasAddr(uint8_t a) {
  for (int i = 0; i < foundN && i < 16; i++)
    if (found[i] == a) return true;
  return false;
}

static void summarise() {
  const uint32_t mins = (millis() - benchStart) / 60000;
  const bool devOk = hasAddr(PIP_I2C_ADDR_OLED) && hasAddr(PIP_I2C_ADDR_TOF);
  char dev[100] = "";
  size_t n = 0;
  for (int i = 0; i < foundN && i < 16; i++) n = pipAppendf(dev, sizeof dev, n, " 0x%02X", found[i]);
  snprintf(lastSummary, sizeof lastSummary,
           "T+%lu min | I2C:%s | bus errors %lu (%u kHz) | OLED %s | ToF %s %u mm | %u kHz test %s | "
           "PSRAM %lu MB | flash %lu MB | AP %s, %u device(s) | bank test: still on after %u min = pass | BUS TEST %s",
           (unsigned long)mins, foundN ? dev : " none", (unsigned long)busErrors, (unsigned)(PIP_I2C_HZ / 1000), oledOk ? "pattern OK" : "MISSING",
           tofOk ? "OK" : "MISSING", (unsigned)tofMm, (unsigned)(PIP_I2C_HZ_FAST / 1000),
           !fastDone ? "pending" : (fastPass ? "PASS (you may switch on Fast bus)" : "FAIL (keep 100 kHz)"),
           (unsigned long)(ESP.getPsramSize() / (1024 * 1024)), (unsigned long)(ESP.getFlashChipSize() / (1024 * 1024)), PIP_AP_SSID,
           (unsigned)WiFi.softAPgetStationNum(), (unsigned)PIP_BENCH_STAYS_ON_MIN, (devOk && busErrors == 0) ? "PASS" : "FAIL");
}

static esp_err_t statusHandler(httpd_req_t* req) {
  httpd_resp_set_type(req, "text/plain; charset=utf-8");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, lastSummary, HTTPD_RESP_USE_STRLEN);
}

static const char BENCH_PAGE[] = R"PIPBENCH(<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Pip bench</title>
<style>body{margin:0;background:#15110e;color:#f7efe4;font:16px/1.4 system-ui,sans-serif;padding:14px}
h1{margin:0 0 8px;font-size:26px}h1 i{color:#ff6b1a;font-style:normal}
p{color:#a99c8d;font-size:14px}
pre{white-space:pre-wrap;background:#221c17;padding:12px;border-radius:12px;font-size:15px}</style></head><body>
<h1>P<i>i</i>p bench test</h1><p>Keep this page open for the 10-minute 3V3 check. Results refresh every second.</p><pre id="s">loading</pre>
<script>const s=document.getElementById("s");
setInterval(()=>{if(document.hidden)return;fetch("/status",{cache:"no-store"}).then(r=>r.text()).then(t=>{s.textContent=t.split(" | ").join("\n");}).catch(()=>{});},1000);
</script></body></html>)PIPBENCH";

static esp_err_t pageHandler(httpd_req_t* req) {
  httpd_resp_set_type(req, "text/html; charset=utf-8");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  httpd_resp_set_hdr(req, "Content-Security-Policy",
                     "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; "
                     "base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return httpd_resp_send(req, BENCH_PAGE, HTTPD_RESP_USE_STRLEN);
}

static void webStart() {
  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = PIP_HTTP_PORT;
  cfg.core_id = 0;
  cfg.max_open_sockets = 3;
  cfg.lru_purge_enable = true;
  if (httpd_start(&web, &cfg) != ESP_OK) return;
  httpd_uri_t p = {};
  p.uri = "/";
  p.method = HTTP_GET;
  p.handler = pageHandler;
  httpd_register_uri_handler(web, &p);
  httpd_uri_t st = {};
  st.uri = "/status";
  st.method = HTTP_GET;
  st.handler = statusHandler;
  httpd_register_uri_handler(web, &st);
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

static void runFastBusTest() {
  pipLog("%u kHz test: 5 s of OLED and ToF traffic...", (unsigned)(PIP_I2C_HZ_FAST / 1000));
  Wire.setClock(PIP_I2C_HZ_FAST);
  g_pipI2cHz = PIP_I2C_HZ_FAST;
  if (oledOk && !oledStart(PIP_I2C_HZ_FAST)) fastErrors = fastErrors + 1;
  const uint32_t t0 = millis();
  uint32_t n = 0;
  while (millis() - t0 < 5000) {
    if (oledOk && !oledPattern(n++)) fastErrors = fastErrors + 1;
    if (tofOk && !tofRead()) fastErrors = fastErrors + 1;
    delay(20);
  }
  Wire.setClock(PIP_I2C_HZ);
  g_pipI2cHz = PIP_I2C_HZ;
  if (oledOk) oledStart(PIP_I2C_HZ);
  fastDone = true;
  fastPass = fastErrors == 0 && oledOk && tofOk;
  pipLog("%u kHz test: %s (%lu errors)", (unsigned)(PIP_I2C_HZ_FAST / 1000), fastPass ? "PASS" : "FAIL", (unsigned long)fastErrors);
}

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("pip-bench");
  pipLog("Stage 0 bench test. It never drives the motor pins.");
  benchStart = millis();

  pipI2cBegin(PIP_I2C_HZ);
  pipBeepBegin(4, 0);  // silent on the bench (no piezo fitted yet): results are printed in words

  foundN = pipI2cScan(found, 16);
  oledOk = oledStart(PIP_I2C_HZ);
  tofOk = tofStart();
  pipLog("I2C scan: %d device(s); OLED %s; ToF %s", foundN, oledOk ? "OK" : "MISSING", tofOk ? "OK" : "MISSING");
  pipLog("PSRAM %lu bytes (needs OPI PSRAM in the board menu), flash %lu bytes", (unsigned long)ESP.getPsramSize(), (unsigned long)ESP.getFlashChipSize());

  const bool ap = pipApStart(PIP_AP_MAX_STATIONS);  // WPA2 from the first beacon; radio off on failure
  pipLog("Wi-Fi: access point \"%s\" (WPA2 from the first beacon) %s, %d dBm. Phone page: http://%s/", PIP_AP_SSID, ap ? "ON" : "FAILED", (int)PIP_AP_TX_POWER_DBM, PIP_AP_IP_STR);
  if (ap) webStart();

  if (!tofOk) pipBeepCode("2 short");
  else if (!oledOk) pipBeepCode("3 short");
  else pipBeepCode("1 short");
}

void loop() {
  static uint32_t n = 0, lastPrint = 0;
  if (oledOk && !oledPattern(n++)) busErrors = busErrors + 1;
  if (tofOk && !tofRead()) busErrors = busErrors + 1;
  if (!fastDone && millis() - benchStart > 15000) runFastBusTest();
  if (millis() - lastPrint >= 5000) {
    lastPrint = millis();
    summarise();
    pipLog("%s", lastSummary);
  }
  delay(100);
}
