// oled.ino - bring-up test for the SSD1306 OLED, Pip's eyes (Stage 6 backup).
//
// Shows a border, an arrow and the word "UP", rotated 180 degrees like pip-body does, because the OLED
// is mounted upside down on the head (header at the bottom). With the OLED on the head the arrow must
// point to the sky. Then it blinks a pair of round eyes. Serial Monitor (115200 baud) reports the bus.

#include "pip_config.h"
#include "pins.h"
#include "pip_log.h"
#include "pip_i2c.h"
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <initializer_list>

#if !CONFIG_IDF_TARGET_ESP32S3
#error "Pip: this bring-up sketch is for your ESP32-S3-DevKitC-1. In Arduino IDE 2 pick Tools > Board > esp32 > ESP32S3 Dev Module (docs/IDE-Settings.md)."
#endif
#if !CONFIG_ESP_BROWNOUT_DET
#error "Pip: the brownout detector must be ON."
#endif

static Adafruit_SSD1306 oled(PIP_OLED_W, PIP_OLED_H, &Wire, -1, PIP_I2C_HZ, PIP_I2C_HZ);
static bool ok = false;

static void show(bool eyes, bool blink) {
  oled.clearDisplay();
  if (!eyes) {
    oled.drawRect(0, 0, PIP_OLED_W, PIP_OLED_H, SSD1306_WHITE);
    oled.fillTriangle(64, 6, 52, 24, 76, 24, SSD1306_WHITE);
    oled.fillRect(60, 24, 8, 16, SSD1306_WHITE);
    oled.setTextColor(SSD1306_WHITE);
    oled.setTextSize(2);
    oled.setCursor(52, 44);
    oled.print("UP");
  } else {
    const int r = 18;
    for (int cx : {38, 90}) {
      oled.fillCircle(cx, 27, r, SSD1306_WHITE);
      oled.fillCircle(cx, 27, 7, SSD1306_BLACK);
      if (blink) oled.fillRect(cx - r - 1, 8, 2 * r + 3, 2 * r + 2, SSD1306_BLACK);
    }
  }
  PipI2cGuard g(300);
  oled.display();
}

void setup() {
  pipLogBegin();
  delay(300);
  pipBanner("bringup/oled");
  pipI2cBegin(PIP_I2C_HZ);
  ok = pipI2cProbe(PIP_I2C_ADDR_OLED) && oled.begin(SSD1306_SWITCHCAPVCC, PIP_I2C_ADDR_OLED, false, false);
  pipLog("OLED 0x%02X: %s", PIP_I2C_ADDR_OLED, ok ? "OK" : "MISSING (check VCC/GND order on its label, then SDA/SCL)");
  if (ok) {
    oled.setRotation(PIP_FACE_ROTATE180 ? 2 : 0);
    show(false, false);
  }
}

void loop() {
  static uint32_t t0 = millis();
  if (!ok) {
    delay(1000);
    ok = pipI2cProbe(PIP_I2C_ADDR_OLED) && oled.begin(SSD1306_SWITCHCAPVCC, PIP_I2C_ADDR_OLED, false, false);
    if (ok) oled.setRotation(PIP_FACE_ROTATE180 ? 2 : 0);
    pipLog(ok ? "OLED found" : "OLED MISSING");
    return;
  }
  const uint32_t t = (millis() - t0) % 6000;
  show(t >= 3000, t >= 3000 && (t % 1500) < 150);
  if (!pipI2cProbe(PIP_I2C_ADDR_OLED)) {
    ok = false;
    pipLog("OLED stopped answering");
  }
  delay(50);
}
