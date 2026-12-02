// body_face.h - Pip's face on the SSD1306 (mounted upside down: rotated 180 in software).
// Original design: round cartoon eyes with moving pupils and a sparkle, small brows and a mouth.
// The face task (core 0) draws into the RAM buffer, then sends only the 8-pixel pages that changed,
// one page per I2C lock, with a 1 ms gap so the ToF task never waits long for the shared bus.
// It never touches the motors; it only reads the telemetry snapshot.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <math.h>
#include <initializer_list>
#include "esp_random.h"
#include "pins.h"
#include "pip_config.h"
#include "pip_safety_table.h"
#include "pip_i2c.h"
#include "body_state.h"

static Adafruit_SSD1306* g_oled = nullptr;
static uint8_t g_shadow[PIP_OLED_W * PIP_OLED_H / 8];

// Presence is checked with an address probe first: Adafruit's begin() does not report a missing panel.
static bool oledBegin(uint32_t hz) {
  if (!pipI2cProbe(PIP_I2C_ADDR_OLED)) return false;
  if (!g_oled) g_oled = new Adafruit_SSD1306(PIP_OLED_W, PIP_OLED_H, &Wire, -1, hz, hz);  // same clock during and after: no bus re-clocking
  if (!g_oled) return false;
  PipI2cGuard g(500);
  if (!g.ok) return false;
  if (!g_oled->begin(SSD1306_SWITCHCAPVCC, PIP_I2C_ADDR_OLED, false, false)) return false;
  g_oled->setRotation(PIP_FACE_ROTATE180 ? 2 : 0);
  g_oled->clearDisplay();
  g_oled->display();
  memset(g_shadow, 0, sizeof g_shadow);
  return true;
}

enum PageResult : uint8_t { PAGE_OK = 0, PAGE_BUSY = 1, PAGE_ERROR = 2 };

static PageResult oledSendPage(uint8_t p) {
  const uint8_t* buf = g_oled->getBuffer() + (size_t)p * PIP_OLED_W;
  PipI2cGuard g(20);
  if (!g.ok) return PAGE_BUSY;
  g_oled->ssd1306_command(SSD1306_PAGEADDR);
  g_oled->ssd1306_command(p);
  g_oled->ssd1306_command(p);
  g_oled->ssd1306_command(SSD1306_COLUMNADDR);
  g_oled->ssd1306_command(0);
  g_oled->ssd1306_command(PIP_OLED_W - 1);
  bool ok = true;
  for (int off = 0; off < PIP_OLED_W; off += 64) {
    Wire.beginTransmission(PIP_I2C_ADDR_OLED);
    Wire.write((uint8_t)0x40);
    Wire.write(buf + off, 64);
    ok = (Wire.endTransmission() == 0) && ok;
  }
  return ok ? PAGE_OK : PAGE_ERROR;
}

// ---------------- drawing ----------------
struct FaceAnim {
  float gx, gy, gxT, gyT;
  uint32_t nextGazeMs, nextBlinkMs, blinkStartMs;
  uint8_t lastFace;
  uint32_t faceSinceMs;
};
static FaceAnim A = {0, 0, 0, 0, 0, 1500, 0, 255, 0};

static const int EYE_LX = 38, EYE_RX = 90, EYE_Y = 27, EYE_R = 18, PUPIL_R = 7, MOUTH_Y = 55;

static float frand(float lo, float hi) { return lo + (hi - lo) * (float)(esp_random() % 1001u) / 1000.0f; }

static void drawEye(Adafruit_SSD1306& d, int cx, int cy, int r, float gx, float gy, float open, int pr) {
  d.fillCircle(cx, cy, r, SSD1306_WHITE);
  const int reach = r - pr - 3;
  const int px = cx + (int)lroundf(gx * reach), py = cy + (int)lroundf(gy * reach);
  d.fillCircle(px, py, pr, SSD1306_BLACK);
  d.fillCircle(px - pr / 3, py - pr / 3, pr > 5 ? 2 : 1, SSD1306_WHITE);  // sparkle
  if (open < 1.0f) {
    const int lid = (int)lroundf((1.0f - open) * (2 * r + 2));
    d.fillRect(cx - r - 1, cy - r - 1, 2 * r + 3, lid, SSD1306_BLACK);
  }
}

static void drawBrow(Adafruit_SSD1306& d, int x0, int y0, int x1, int y1) {
  d.drawLine(x0, y0, x1, y1, SSD1306_WHITE);
  d.drawLine(x0, y0 + 1, x1, y1 + 1, SSD1306_WHITE);
}

static void drawSpiral(Adafruit_SSD1306& d, int cx, int cy, int r, float phase) {
  d.drawCircle(cx, cy, r, SSD1306_WHITE);
  float px = (float)cx, py = (float)cy;
  for (int i = 1; i <= 48; i++) {
    const float a = phase + i * 0.35f, rr = (float)r * i / 52.0f;
    const float x = cx + rr * cosf(a), y = cy + rr * sinf(a);
    d.drawLine((int)px, (int)py, (int)x, (int)y, SSD1306_WHITE);
    px = x;
    py = y;
  }
}

static void drawMouth(Adafruit_SSD1306& d, char kind, uint32_t now) {
  switch (kind) {
    case 'S':  // small smile
      d.drawCircleHelper(64, MOUTH_Y - 4, 6, 0x4 | 0x8, SSD1306_WHITE);
      break;
    case 'B':  // big smile
      d.drawCircleHelper(64, MOUTH_Y - 6, 9, 0x4 | 0x8, SSD1306_WHITE);
      d.drawCircleHelper(64, MOUTH_Y - 6, 8, 0x4 | 0x8, SSD1306_WHITE);
      break;
    case 'F':  // frown
      d.drawCircleHelper(64, MOUTH_Y + 3, 6, 0x1 | 0x2, SSD1306_WHITE);
      break;
    case 'O':  // surprised
      d.drawCircle(64, MOUTH_Y, 4, SSD1306_WHITE);
      break;
    case 'W': {  // wobbly, worried
      const int k = (now / 120) % 2;
      for (int i = 0; i < 4; i++) d.drawLine(52 + i * 6, MOUTH_Y + ((i + k) % 2) * 3, 58 + i * 6, MOUTH_Y + ((i + k + 1) % 2) * 3, SSD1306_WHITE);
      break;
    }
    default:  // flat
      d.drawFastHLine(58, MOUTH_Y, 13, SSD1306_WHITE);
      break;
  }
}

static void drawFace(const PipTel& t, uint32_t now, uint32_t upMs, uint32_t resets) {
  Adafruit_SSD1306& d = *g_oled;
  d.clearDisplay();
  if (upMs < 1500) {  // splash with the reset counter
    d.setTextColor(SSD1306_WHITE);
    d.setTextSize(3);
    d.setCursor(37, 10);
    d.print("Pip");
    d.setTextSize(1);
    d.setCursor(19, 44);
    d.print("DR-1 desk rover");
    d.setCursor(28, 55);
    d.printf("resets: %u", (unsigned)resets);
    return;
  }
  const uint8_t face = t.face < FACE__COUNT ? t.face : (uint8_t)FACE_IDLE;
  if (face != A.lastFace) {
    A.lastFace = face;
    A.faceSinceMs = now;
  }
  const uint32_t age = now - A.faceSinceMs;
  // gaze: idle wanders, driving looks toward the turn
  if (face == FACE_IDLE && (int32_t)(now - A.nextGazeMs) >= 0) {
    A.gxT = frand(-0.8f, 0.8f);
    A.gyT = frand(-0.5f, 0.5f);
    A.nextGazeMs = now + (uint32_t)frand(1500, 4000);
  }
  if (face == FACE_DRIVING) {
    A.gxT = t.turn;
    A.gyT = 0.1f;
  }
  if (face == FACE_SLEEPY || face == FACE_FAULT || face == FACE_EDGE) {
    A.gxT = 0.0f;
    A.gyT = 0.6f;
  }
  if (face == FACE_BUMP && age > 500) {
    A.gxT = (t.turn >= 0.0f) ? -0.9f : 0.9f;
    A.gyT = 0.0f;
  }
  A.gx += (A.gxT - A.gx) * 0.3f;
  A.gy += (A.gyT - A.gy) * 0.3f;
  // blink every 2.5-6 s (150 ms)
  float open = 1.0f;
  if ((int32_t)(now - A.nextBlinkMs) >= 0) {
    A.blinkStartMs = now;
    A.nextBlinkMs = now + (uint32_t)frand(2500, 6000);
  }
  const uint32_t b = now - A.blinkStartMs;
  if (b < 150) open = fabsf((float)b - 75.0f) / 75.0f;

  switch (face) {
    case FACE_PAT:  // happy squint ^ ^
      for (int cx : {EYE_LX, EYE_RX}) {
        d.fillCircle(cx, EYE_Y + 6, EYE_R - 3, SSD1306_WHITE);
        d.fillCircle(cx, EYE_Y + 14, EYE_R - 3, SSD1306_BLACK);
      }
      d.fillCircle(EYE_LX - 16, MOUTH_Y - 6, 2, SSD1306_WHITE);  // cheeks
      d.fillCircle(EYE_RX + 16, MOUTH_Y - 6, 2, SSD1306_WHITE);
      drawMouth(d, 'B', now);
      break;
    case FACE_BUMP:
      if (age <= 500) {  // surprised
        drawEye(d, EYE_LX, EYE_Y, EYE_R + 2, 0, 0, 1.0f, 4);
        drawEye(d, EYE_RX, EYE_Y, EYE_R + 2, 0, 0, 1.0f, 4);
        drawMouth(d, 'O', now);
      } else {  // then look away
        drawEye(d, EYE_LX, EYE_Y, EYE_R, A.gx, A.gy, open, PUPIL_R);
        drawEye(d, EYE_RX, EYE_Y, EYE_R, A.gx, A.gy, open, PUPIL_R);
        drawMouth(d, '-', now);
      }
      break;
    case FACE_EDGE:  // wide and worried
      drawEye(d, EYE_LX, EYE_Y + 1, EYE_R + 2, A.gx, A.gy, 1.0f, 5);
      drawEye(d, EYE_RX, EYE_Y + 1, EYE_R + 2, A.gx, A.gy, 1.0f, 5);
      drawBrow(d, EYE_LX - 14, 6, EYE_LX + 10, 1);
      drawBrow(d, EYE_RX - 10, 1, EYE_RX + 14, 6);
      drawMouth(d, 'W', now);
      break;
    case FACE_LIFTED:  // dizzy spirals
      drawSpiral(d, EYE_LX, EYE_Y, EYE_R, now / 90.0f);
      drawSpiral(d, EYE_RX, EYE_Y, EYE_R, now / 90.0f);
      drawMouth(d, 'W', now);
      break;
    case FACE_SLEEPY: {
      drawEye(d, EYE_LX, EYE_Y, EYE_R, A.gx, A.gy, 0.4f, PUPIL_R);
      drawEye(d, EYE_RX, EYE_Y, EYE_R, A.gx, A.gy, 0.4f, PUPIL_R);
      drawMouth(d, '-', now);
      d.setTextSize(1);
      d.setTextColor(SSD1306_WHITE);
      const int zy = 14 - (int)((now / 200) % 10);
      d.setCursor(112, zy);
      d.print("z");
      d.setCursor(118, zy - 6);
      d.print("Z");
      break;
    }
    case FACE_FAULT: {  // sad, with the fault word
      drawEye(d, EYE_LX, EYE_Y, EYE_R, A.gx, A.gy, 1.0f, PUPIL_R);
      drawEye(d, EYE_RX, EYE_Y, EYE_R, A.gx, A.gy, 1.0f, PUPIL_R);
      d.fillTriangle(EYE_LX - EYE_R - 1, EYE_Y - EYE_R - 1, EYE_LX + EYE_R + 1, EYE_Y - EYE_R - 1, EYE_LX - EYE_R - 1, EYE_Y + 2, SSD1306_BLACK);
      d.fillTriangle(EYE_RX + EYE_R + 1, EYE_Y - EYE_R - 1, EYE_RX - EYE_R - 1, EYE_Y - EYE_R - 1, EYE_RX + EYE_R + 1, EYE_Y + 2, SSD1306_BLACK);
      drawMouth(d, 'F', now);
      const char* word = nullptr;
      for (int i = 0; i < PIP_FAULT_COUNT && !word; i++)
        if (t.faults & PIP_FAULT_INFO[i].bit) word = PIP_FAULT_INFO[i].id;
      if (word) {
        d.setTextSize(1);
        d.setTextColor(SSD1306_WHITE);
        d.setCursor(0, 0);
        d.print(word);
      }
      break;
    }
    case FACE_DRIVING:
      drawEye(d, EYE_LX, EYE_Y, EYE_R, A.gx, A.gy, open, PUPIL_R);
      drawEye(d, EYE_RX, EYE_Y, EYE_R, A.gx, A.gy, open, PUPIL_R);
      drawMouth(d, '-', now);
      break;
    case FACE_IDLE:
    default:
      drawEye(d, EYE_LX, EYE_Y, EYE_R, A.gx, A.gy, open, PUPIL_R);
      drawEye(d, EYE_RX, EYE_Y, EYE_R, A.gx, A.gy, open, PUPIL_R);
      drawMouth(d, 'S', now);
      break;
  }
  if (resets > 0 && face != FACE_FAULT) {  // reset counter (unexpected resets since the last clear)
    d.setTextSize(1);
    d.setTextColor(SSD1306_WHITE);
    d.setCursor(0, 0);
    d.printf("R%u", (unsigned)resets);
  }
}

static void faceTask(void*) {
  const TickType_t period = pdMS_TO_TICKS(1000 / PIP_FACE_FPS);
  TickType_t last = xTaskGetTickCount();
  uint8_t errors = 0;
  uint32_t lastRetry = 0, lastFull = 0;
  const uint32_t start = millis();
  for (;;) {
    vTaskDelayUntil(&last, period);
    const uint32_t now = millis();
    if (!g_oledPresent) {
      if (now - lastRetry >= 2000) {
        lastRetry = now;
        if (oledBegin(g_i2cHzUsed)) {
          g_oledPresent = true;
          errors = 0;
          faultClear(FAULT_OLED);
        }
      }
      continue;
    }
    const PipTel t = telGet();
    drawFace(t, now, now - start, settingsGet().resets);
    const bool full = now - lastFull > 2000;
    if (full) lastFull = now;
    const uint8_t* buf = g_oled->getBuffer();
    for (uint8_t p = 0; p < PIP_OLED_H / 8; p++) {
      const uint8_t* pg = buf + (size_t)p * PIP_OLED_W;
      uint8_t* sh = g_shadow + (size_t)p * PIP_OLED_W;
      if (!full && memcmp(pg, sh, PIP_OLED_W) == 0) continue;
      const PageResult r = oledSendPage(p);
      if (r == PAGE_OK) {
        memcpy(sh, pg, PIP_OLED_W);
        errors = 0;
      } else if (r == PAGE_ERROR && ++errors >= 6) {
        g_oledPresent = false;  // silent OLED = shared-bus trouble: the safety task stops Pip (rule r09)
        faultSet(FAULT_OLED);
        break;
      }
      vTaskDelay(1);
    }
  }
}
