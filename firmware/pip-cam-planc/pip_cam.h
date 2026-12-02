// pip_cam.h - the camera add-on: OV2640 on the AI-Thinker ESP32-CAM, and its MJPEG stream server.
// Source: firmware/common/pip_cam.h (the copy in pip-cam-planc is made by scripts/gen-pins.mjs).
//
// Used only by pip-cam-planc, on the ESP32-CAM itself. The camera has its own SCCB bus (PIN_CAM_SIOD /
// PIN_CAM_SIOC) and its own XCLK on the ESP32-CAM's LEDC timer 0 / channel 0 (the esp32-camera defaults):
// nothing else runs on that board, so nothing can share them. Pip's brain never touches the camera.
#pragma once
#include <Arduino.h>
#include "esp_camera.h"
#include "esp_http_server.h"
#include "pip_cam_pins.h"
#include "pip_config.h"

static esp_err_t g_camErr = ESP_FAIL;
static bool g_camInPsram = false;
static volatile uint32_t g_camFrames = 0;
static volatile float g_camFps = 0.0f;
static volatile int g_streamClients = 0;

// Frame buffers go in PSRAM (design.firmware.camera.fbLocation). A board without working PSRAM falls
// back to one buffer in internal RAM: the stream still works, just a little slower.
static inline esp_err_t pipCamInit(bool upsideDown) {
  camera_config_t c = {};
  c.pin_pwdn = PIN_CAM_PWDN;
  c.pin_reset = PIN_CAM_RESET;
  c.pin_xclk = PIN_CAM_XCLK;
  c.pin_sccb_sda = PIN_CAM_SIOD;
  c.pin_sccb_scl = PIN_CAM_SIOC;
  c.pin_d7 = PIN_CAM_Y9;
  c.pin_d6 = PIN_CAM_Y8;
  c.pin_d5 = PIN_CAM_Y7;
  c.pin_d4 = PIN_CAM_Y6;
  c.pin_d3 = PIN_CAM_Y5;
  c.pin_d2 = PIN_CAM_Y4;
  c.pin_d1 = PIN_CAM_Y3;
  c.pin_d0 = PIN_CAM_Y2;
  c.pin_vsync = PIN_CAM_VSYNC;
  c.pin_href = PIN_CAM_HREF;
  c.pin_pclk = PIN_CAM_PCLK;
  c.xclk_freq_hz = PIP_CAM_XCLK_HZ;
  c.ledc_timer = LEDC_TIMER_0;
  c.ledc_channel = LEDC_CHANNEL_0;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = PIP_STREAM_FRAMESIZE;
  c.jpeg_quality = PIP_STREAM_JPEG_QUALITY;
  c.grab_mode = CAMERA_GRAB_LATEST;
  g_camInPsram = PIP_STREAM_FB_IN_PSRAM && psramFound();
  c.fb_count = g_camInPsram ? PIP_STREAM_FB_COUNT : 1;
  c.fb_location = g_camInPsram ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  esp_err_t e = esp_camera_init(&c);
  if (e == ESP_OK) {
    sensor_t* s = esp_camera_sensor_get();
    if (s && upsideDown) {  // turn the picture 180 degrees at the camera
      s->set_vflip(s, 1);
      s->set_hmirror(s, 1);
    }
  }
  g_camErr = e;
  return e;
}

// Plain words for the serial monitor.
static inline const char* pipCamErrWords(esp_err_t e) {
  switch (e) {
    case ESP_OK: return "camera OK";
    case ESP_ERR_NOT_FOUND: return "camera not found (ribbon not seated in the ESP32-CAM socket?)";
    case ESP_ERR_NOT_SUPPORTED: return "camera answered but is not a supported OV2640";
    case ESP_ERR_NO_MEM: return "no memory for frame buffers (board AI Thinker ESP32-CAM picked?)";
    default: return esp_err_to_name(e);
  }
}

// ---- MJPEG stream on :PIP_STREAM_PORT PIP_STREAM_PATH, at most PIP_STREAM_MAX_FPS. The handler runs for
// as long as a phone watches; the drive page stops watching when it is hidden. ----
#define PIP_PART_BOUNDARY "pipframe7d3f9a2c"
static const char* const PIP_STREAM_CT = "multipart/x-mixed-replace;boundary=" PIP_PART_BOUNDARY;
static const char* const PIP_STREAM_SEP = "\r\n--" PIP_PART_BOUNDARY "\r\n";
static const char* const PIP_STREAM_PART = "Content-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n";

static esp_err_t pipStreamHandler(httpd_req_t* req) {
  if (g_camErr != ESP_OK) {
    httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "camera not working");
    return ESP_FAIL;
  }
  httpd_resp_set_type(req, PIP_STREAM_CT);
  // Only Pip's own page (http://<Pip's IP>) may read the stream from a script (its frame counter).
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "http://" PIP_AP_IP_STR);
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  g_streamClients = g_streamClients + 1;
  TickType_t last = xTaskGetTickCount();
  const TickType_t period = pdMS_TO_TICKS(1000 / PIP_STREAM_MAX_FPS);
  uint32_t winStart = millis(), winFrames = 0;
  esp_err_t res = ESP_OK;
  char part[72];
  while (res == ESP_OK) {
    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) {
      res = ESP_FAIL;
      break;
    }
    const int hl = snprintf(part, sizeof part, PIP_STREAM_PART, (unsigned)fb->len);
    res = httpd_resp_send_chunk(req, PIP_STREAM_SEP, strlen(PIP_STREAM_SEP));
    if (res == ESP_OK) res = httpd_resp_send_chunk(req, part, hl);
    if (res == ESP_OK) res = httpd_resp_send_chunk(req, (const char*)fb->buf, fb->len);
    esp_camera_fb_return(fb);
    g_camFrames = g_camFrames + 1;
    winFrames++;
    const uint32_t now = millis();
    if (now - winStart >= 1000) {
      g_camFps = winFrames * 1000.0f / (float)(now - winStart);
      winStart = now;
      winFrames = 0;
    }
    vTaskDelayUntil(&last, period);
  }
  g_streamClients = g_streamClients - 1;
  if (g_streamClients <= 0) g_camFps = 0.0f;
  return res;
}

// The stream is the only thing this board serves: one port, one path, nothing else.
static inline httpd_handle_t pipStreamStart(BaseType_t core, UBaseType_t prio) {
  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = PIP_STREAM_PORT;  // the only server on this board: the default control port is free
  cfg.core_id = core;
  cfg.task_priority = prio;
  cfg.max_open_sockets = 2;
  cfg.max_uri_handlers = 1;
  cfg.lru_purge_enable = true;
  cfg.stack_size = 4096;
  httpd_handle_t h = nullptr;
  if (httpd_start(&h, &cfg) != ESP_OK) return nullptr;
  httpd_uri_t u = {};
  u.uri = PIP_STREAM_PATH;
  u.method = HTTP_GET;
  u.handler = pipStreamHandler;
  u.user_ctx = nullptr;
  if (httpd_register_uri_handler(h, &u) != ESP_OK) {
    httpd_stop(h);
    return nullptr;
  }
  return h;
}
