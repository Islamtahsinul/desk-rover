// body_net.h - Pip's own WPA2 access point, the phone page and its WebSocket.
// Network security policy (design.firmware.wifiRules / forbidden):
//   access point only (WiFi.mode(WIFI_AP)), WPA2-PSK with the passphrase from secrets.h from the first
//   beacon (pipApStart), TX power PIP_AP_TX_POWER, WiFi.persistent(false); no station mode, no OTA, no
//   mDNS, no internet, no homemade login: WPA2 is the gate. One driving socket at a time; others only watch.
// Video: the brain never handles it. The page reads the camera add-on's stream straight from its fixed
// address (PIP_CAM_IP_STR); with no camera fitted the page says "no camera" and Pip works the same.
#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include "esp_http_server.h"
#include "esp_wifi.h"
#include "pip_config.h"
#include "pip_secrets_gate.h"
#include "pip_safety_table.h"
#include "pip_buzzer.h"
#include "pip_log.h"
#include "body_state.h"
#include "body_page.h"

#define PIP_CAM_STREAM_URL "http://" PIP_CAM_IP_STR ":" PIP_STR(PIP_STREAM_PORT) PIP_STREAM_PATH

static httpd_handle_t g_web = nullptr;
static volatile int g_driverFd = -1;
static volatile uint32_t g_driverLastMs = 0;
static uint32_t g_driverSeq = 0;
static volatile uint8_t g_stations = 0;
static uint8_t g_maxStations = PIP_AP_MAX_STATIONS;

// ---------------- tiny JSON readers for our own flat messages (bounded, no allocation) ----------------
static const char* jsonFind(const char* s, const char* key) {
  const size_t kl = strlen(key);
  for (const char* p = strchr(s, '"'); p; p = strchr(p + 1, '"')) {
    if (strncmp(p + 1, key, kl) == 0 && p[1 + kl] == '"') {
      const char* q = p + 2 + kl;
      while (*q == ' ') q++;
      if (*q == ':') {
        q++;
        while (*q == ' ') q++;
        return q;
      }
    }
  }
  return nullptr;
}
static bool jsonNum(const char* s, const char* key, double* out) {
  const char* v = jsonFind(s, key);
  if (!v) return false;
  char* end = nullptr;
  const double d = strtod(v, &end);
  if (end == v || !isfinite(d)) return false;
  *out = d;
  return true;
}
static bool jsonBool(const char* s, const char* key, bool def) {
  const char* v = jsonFind(s, key);
  if (!v) return def;
  if (!strncmp(v, "true", 4)) return true;
  if (!strncmp(v, "false", 5)) return false;
  return def;
}
static bool jsonStr(const char* s, const char* key, char* out, size_t n) {
  const char* v = jsonFind(s, key);
  if (!v || *v != '"') return false;
  v++;
  size_t i = 0;
  while (*v && *v != '"' && i + 1 < n) out[i++] = *v++;
  out[i] = 0;
  return *v == '"';
}

static esp_err_t wsSendText(httpd_req_t* req, const char* txt) {
  httpd_ws_frame_t f = {};
  f.type = HTTPD_WS_TYPE_TEXT;
  f.payload = (uint8_t*)txt;
  f.len = strlen(txt);
  f.final = true;
  return httpd_ws_send_frame(req, &f);
}

static void ack(httpd_req_t* req, const char* what, bool ok, const char* msg) {
  char b[200];
  snprintf(b, sizeof b, "{\"t\":\"ack\",\"what\":\"%s\",\"ok\":%s,\"msg\":\"%s\"}", what, ok ? "true" : "false", msg);
  wsSendText(req, b);
}

static void sendHello(httpd_req_t* req) {
  const PipSettings s = settingsGet();
  char dev[128] = "";
  size_t n = 0;
  for (int i = 0; i < g_i2cFoundN && i < 16; i++) n = pipAppendf(dev, sizeof dev, n, "%s\"0x%02X\"", i ? "," : "", g_i2cFound[i]);
  char b[900];
  snprintf(b, sizeof b,
           "{\"t\":\"hello\",\"fw\":\"%s\",\"name\":\"%s\",\"rev\":\"%s\",\"camIp\":\"%s\",\"stream\":\"%s\",\"dev\":[%s],"
           "\"oled\":%d,\"tof\":%d,\"i2cHz\":%u,\"i2cFast\":%s,\"railCal\":%.4f,\"k\":%.3f,\"d0\":%.3f,"
           "\"invL\":%s,\"invR\":%s,\"swap\":%s,\"beepHz\":%u,\"resets\":%u,\"reset\":\"%s\",\"capM\":%.3f,\"capE\":%.3f,\"capR\":%.3f,"
           "\"slowMm\":%d,\"stopMm\":%d,\"timeoutMs\":%d,\"driveHz\":%d,\"maxSta\":%u}",
           PIP_FW_VERSION, PIP_NAME, PIP_DESIGN_REV, PIP_CAM_IP_STR, PIP_CAM_STREAM_URL, dev, g_oledPresent ? 1 : 0,
           g_tofPresentBoot ? 1 : 0, (unsigned)g_i2cHzUsed,
           s.i2cFast ? "true" : "false", s.railCal, s.speedK, s.speedD0, s.invL ? "true" : "false", s.invR ? "true" : "false",
           s.swapLR ? "true" : "false", (unsigned)s.beepHz, (unsigned)s.resets, resetReasonWord(g_resetReason), PIP_CAP_MANUAL_MPS,
           PIP_CAP_EXPLORE_MPS, PIP_CAP_REVERSE_MPS, PIP_TOF_SLOW_MM, PIP_TOF_STOP_MM, PIP_COMMAND_TIMEOUT_MS, PIP_DRIVE_HZ,
           (unsigned)g_maxStations);
  wsSendText(req, b);
}

// ---------------- service commands: driver only, motors stopped only ----------------
static void handleService(httpd_req_t* req, const char* t, const char* msg) {
  char what[16] = "";
  jsonStr(msg, "what", what, sizeof what);
  const PipTel tel = telGet();
  if (!tel.stopped && strcmp(what, "beepTest") != 0) {
    ack(req, what, false, "stop Pip first (IDLE)");
    return;
  }
  PipSettings s = settingsGet();
  double v = 0;
  if (!strcmp(t, "cal") && !strcmp(what, "rail")) {
    if (!jsonNum(msg, "v", &v) || !tel.railValid || tel.railRawV < 1.0f) { ack(req, "rail", false, "type the meter reading in volts; rail must be on"); return; }
    const float cal = (float)v / tel.railRawV;
    if (!(cal >= PIP_RAIL_CAL_MIN && cal <= PIP_RAIL_CAL_MAX)) { ack(req, "rail", false, "reading too far from the page value: check the meter and the 10k resistors"); return; }
    s.railCal = cal;
    ack(req, "rail", settingsSave(s), "rail calibration stored");
  } else if (!strcmp(t, "cal") && !strcmp(what, "speed")) {
    double ts = 0, tf = 0;
    jsonNum(msg, "slowS", &ts);
    jsonNum(msg, "fullS", &tf);
    const bool hs = ts >= PIP_SPEED_CAL_MIN_S && ts <= PIP_SPEED_CAL_MAX_S, hf = tf >= PIP_SPEED_CAL_MIN_S && tf <= PIP_SPEED_CAL_MAX_S;
    if (!hs && !hf) { ack(req, "speed", false, "type the seconds for 1 m (one or both)"); return; }
    const float vS = PIP_CAP_EXPLORE_MPS, vM = PIP_CAP_MANUAL_MPS;
    const float dS = fminf(PIP_DUTY_CAP, s.speedD0 + s.speedK * vS), dM = fminf(PIP_DUTY_CAP, s.speedD0 + s.speedK * vM);
    float k = s.speedK, d0 = s.speedD0;
    if (hs && hf) {
      const float mS = 1.0f / (float)ts, mM = 1.0f / (float)tf;
      if (mM <= mS + 0.01f) { ack(req, "speed", false, "top speed must be faster than explore speed: time both again"); return; }
      k = (dM - dS) / (mM - mS);
      d0 = dS - k * mS;
    } else if (hs) {
      k = (dS - d0) / (1.0f / (float)ts);
    } else {
      k = (dM - d0) / (1.0f / (float)tf);
    }
    if (!(k >= PIP_SPEED_CAL_KMIN && k <= PIP_SPEED_CAL_KMAX) || !(d0 >= -PIP_SPEED_CAL_OFFSET_MAX && d0 <= PIP_SPEED_CAL_OFFSET_MAX)) {
      ack(req, "speed", false, "result out of range: time the runs again");
      return;
    }
    s.speedK = k;
    s.speedD0 = d0;
    ack(req, "speed", settingsSave(s), "speeds stored: time 1 m again to check");
  } else if (!strcmp(t, "svc") && !strcmp(what, "wheels")) {
    s.invL = jsonBool(msg, "invL", s.invL);
    s.invR = jsonBool(msg, "invR", s.invR);
    s.swapLR = jsonBool(msg, "swap", s.swapLR);
    ack(req, "wheels", settingsSave(s), "wheel settings stored");
  } else if (!strcmp(t, "svc") && (!strcmp(what, "beep") || !strcmp(what, "beepTest"))) {
    if (!jsonNum(msg, "hz", &v) || v < 1500 || v > 6500) { ack(req, "beep", false, "1500 to 6500 Hz"); return; }
    g_beepHz = (uint16_t)v;
    pipBeepOne(PIP_BEEP_LONG_MS);
    if (!strcmp(what, "beep")) {
      s.beepHz = (uint16_t)v;
      ack(req, "beep", settingsSave(s), "pitch stored");
    }
  } else if (!strcmp(t, "svc") && !strcmp(what, "i2c")) {
    s.i2cFast = jsonBool(msg, "on", false);
    ack(req, "i2c", settingsSave(s), "restart Pip to use it");
  } else if (!strcmp(t, "svc") && !strcmp(what, "resets")) {
    s.resets = 0;
    ack(req, "resets", settingsSave(s), "reset counter cleared");
  } else if (!strcmp(t, "svc") && !strcmp(what, "reboot")) {
    ack(req, "reboot", true, "restarting");
    g_rebootRequest = true;
  } else {
    ack(req, what, false, "unknown request");
  }
}

static void handleMessage(httpd_req_t* req, int fd, const char* msg) {
  char t[8] = "";
  if (!jsonStr(msg, "t", t, sizeof t)) return;
  const uint32_t now = millis();
  if (!strcmp(t, "hello")) {
    sendHello(req);
    return;
  }
  if (!strcmp(t, "drive")) {
    if (g_driverFd != fd) {
      const bool slotFree = g_driverFd < 0 || (now - g_driverLastMs) > PIP_DRIVER_TAKEOVER_MS;
      if (!slotFree) return;  // view only
      g_driverFd = fd;
      g_driverSeq = 0;
    }
    double seq = 0;
    if (!jsonNum(msg, "seq", &seq) || seq < 1 || seq > 4.0e9) return;
    const uint32_t sq = (uint32_t)seq;
    if (sq <= g_driverSeq) return;  // sequence numbers must rise
    g_driverSeq = sq;
    g_driverLastMs = now;
    double l = 0, r = 0;
    jsonNum(msg, "l", &l);
    jsonNum(msg, "r", &r);
    char m[10] = "";
    jsonStr(msg, "mode", m, sizeof m);
    PipCmd c;
    portENTER_CRITICAL(&g_cmdMux);
    c = g_cmd;
    portEXIT_CRITICAL(&g_cmdMux);
    c.counter++;
    c.rxMs = now;
    c.l = (int8_t)constrain((int)lround(l), -100, 100);
    c.r = (int8_t)constrain((int)lround(r), -100, 100);
    c.mode = !strcmp(m, "manual") ? PIP_MODE_MANUAL : (!strcmp(m, "explore") ? PIP_MODE_EXPLORE : PIP_MODE_IDLE);
    c.slow = jsonBool(msg, "slow", false);
    c.creep = jsonBool(msg, "creep", false);
    c.hidden = jsonBool(msg, "hidden", false);
    if (c.hidden) c.mode = PIP_MODE_IDLE;
    portENTER_CRITICAL(&g_cmdMux);
    g_cmd = c;
    portEXIT_CRITICAL(&g_cmdMux);
    return;
  }
  if ((!strcmp(t, "cal") || !strcmp(t, "svc")) && fd == g_driverFd) handleService(req, t, msg);
}

static esp_err_t wsHandler(httpd_req_t* req) {
  if (req->method == HTTP_GET) return ESP_OK;  // handshake
  httpd_ws_frame_t f = {};
  f.type = HTTPD_WS_TYPE_TEXT;
  esp_err_t e = httpd_ws_recv_frame(req, &f, 0);
  if (e != ESP_OK) return e;
  if (f.len > 255) return ESP_FAIL;  // our messages are small: drop the socket
  uint8_t buf[256];
  f.payload = buf;
  if (f.len) {
    e = httpd_ws_recv_frame(req, &f, f.len);
    if (e != ESP_OK) return e;
  }
  buf[f.len] = 0;
  if (f.type == HTTPD_WS_TYPE_TEXT) handleMessage(req, httpd_req_to_sockfd(req), (const char*)buf);
  return ESP_OK;
}

static esp_err_t pageHandler(httpd_req_t* req) {
  httpd_resp_set_type(req, "text/html; charset=utf-8");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  // Nothing outside Pip: only this page, its socket and the camera add-on's stream.
  httpd_resp_set_hdr(req, "Content-Security-Policy",
                     "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                     "connect-src 'self' ws://" PIP_AP_IP_STR " http://" PIP_CAM_IP_STR ":" PIP_STR(PIP_STREAM_PORT) "; "
                     "img-src 'self' blob: http://" PIP_CAM_IP_STR ":" PIP_STR(PIP_STREAM_PORT) "; "
                     "base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  return httpd_resp_send(req, PIP_PAGE_HTML, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t notFoundHandler(httpd_req_t* req, httpd_err_code_t) {
  httpd_resp_set_status(req, "404 Not Found");
  httpd_resp_set_type(req, "text/plain");
  return httpd_resp_send(req, "Pip: open http://" PIP_AP_IP_STR "/", HTTPD_RESP_USE_STRLEN);
}

// ---------------- telemetry: queued into the web server's own task at PIP_TELEMETRY_HZ ----------------
static void telWork(void*) {
  httpd_handle_t hd = g_web;
  if (!hd) return;
  const int drv = g_driverFd;
  if (drv >= 0 && httpd_ws_get_fd_info(hd, drv) != HTTPD_WS_CLIENT_WEBSOCKET) {
    g_driverFd = -1;
    g_linkLost = true;  // the driving socket closed: the safety task stops Pip (rule r13)
  }
  const PipTel t = telGet();
  char fl[200] = "";
  size_t n = 0;
  for (int i = 0; i < PIP_FAULT_COUNT; i++)
    if (t.faults & PIP_FAULT_INFO[i].bit) n = pipAppendf(fl, sizeof fl, n, "%s\"%s\"", n ? "," : "", PIP_FAULT_INFO[i].id);
  const char* md = t.mode == PIP_MODE_EXPLORE ? "explore" : (t.mode == PIP_MODE_MANUAL ? "manual" : "idle");
  char b[700];
  size_t fds = 8;
  int list[8];
  if (httpd_get_client_list(hd, &fds, list) != ESP_OK) return;
  for (size_t i = 0; i < fds; i++) {
    if (httpd_ws_get_fd_info(hd, list[i]) != HTTPD_WS_CLIENT_WEBSOCKET) continue;
    const bool isDrv = list[i] == g_driverFd;
    const int len = snprintf(b, sizeof b,
                             "{\"t\":\"tel\",\"st\":\"%s\",\"why\":\"%s\",\"rule\":\"%s\",\"mode\":\"%s\",\"e\":[%d,%d,%d],\"lift\":%d,"
                             "\"tof\":%u,\"tofOk\":%d,\"tgt\":%d,\"zone\":\"%s\",\"rail\":%.2f,\"raw\":%.3f,\"railOk\":%d,\"btn\":%d,\"bump\":%d,"
                             "\"f\":%u,\"flist\":[%s],\"lock\":%d,\"stop\":%d,\"xoff\":%d,\"rearm\":%d,\"drv\":%d,\"view\":%d,\"hz\":%u,"
                             "\"age\":%u,\"try\":%u,\"sta\":%u}",
                             t.state ? t.state : "", t.why ? t.why : "", t.rule ? t.rule : "", md, t.cliff[0], t.cliff[1], t.cliff[2], t.lifted,
                             (unsigned)t.tofMm, t.tofOk, t.tofTarget, t.zone ? t.zone : "", t.railV, t.railRawV, t.railValid, t.button, t.bump,
                             (unsigned)t.faults, fl, t.locked, t.stopped, t.exploreOff, t.needRearm, isDrv ? 1 : 0, (g_driverFd >= 0 && !isDrv) ? 1 : 0,
                             (unsigned)t.loopHz, (unsigned)(t.cmdAgeMs > 99999999u ? 99999999u : t.cmdAgeMs),
                             (unsigned)t.tries, (unsigned)g_stations);
    if (len <= 0 || len >= (int)sizeof b) continue;
    httpd_ws_frame_t f = {};
    f.type = HTTPD_WS_TYPE_TEXT;
    f.payload = (uint8_t*)b;
    f.len = (size_t)len;
    f.final = true;
    if (httpd_ws_send_frame_async(hd, list[i], &f) != ESP_OK && isDrv) {
      g_driverFd = -1;
      g_linkLost = true;
    }
  }
}

static void onWifiEvent(arduino_event_id_t event, arduino_event_info_t) {
  if (event == ARDUINO_EVENT_WIFI_AP_STACONNECTED) g_stations = (uint8_t)(g_stations + 1);
  if (event == ARDUINO_EVENT_WIFI_AP_STADISCONNECTED && g_stations > 0) g_stations = (uint8_t)(g_stations - 1);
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

static bool netBegin() {
  g_maxStations = PIP_AP_MAX_STATIONS;  // your phone + the camera add-on (design.firmware.ap.maxStations)
  // WPA2 from the first beacon; nothing is served until the web server starts below.
  if (!pipApStart(g_maxStations)) return false;
  WiFi.onEvent(onWifiEvent);

  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = PIP_HTTP_PORT;
  cfg.core_id = 0;
  cfg.task_priority = 5;
  cfg.max_open_sockets = 4;
  cfg.lru_purge_enable = true;
  cfg.stack_size = 6144;
  if (httpd_start(&g_web, &cfg) != ESP_OK) return false;
  httpd_uri_t page = {};
  page.uri = "/";
  page.method = HTTP_GET;
  page.handler = pageHandler;
  httpd_register_uri_handler(g_web, &page);
  httpd_uri_t ws = {};
  ws.uri = PIP_WS_PATH;
  ws.method = HTTP_GET;
  ws.handler = wsHandler;
  ws.is_websocket = true;
  ws.handle_ws_control_frames = false;
  httpd_register_uri_handler(g_web, &ws);
  httpd_register_err_handler(g_web, HTTPD_404_NOT_FOUND, notFoundHandler);
  return true;
}
