// pip_log.h - serial logging for every Pip sketch.
// Source: firmware/common/pip_log.h (copies in the sketch folders are made by scripts/gen-pins.mjs).
// With "USB CDC On Boot: Enabled", Serial is the board's native USB port; Serial0 is the
// USB-to-serial chip port. Pip prints to both, so the Serial Monitor works on either USB socket
// (115200 baud). Never call pipLog() from the safety task: printing can block.
#pragma once
#include <Arduino.h>
#include <stdarg.h>

#define PIP_LOG_BAUD 115200

static inline void pipLogBegin() {
  Serial.begin(PIP_LOG_BAUD);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial0.begin(PIP_LOG_BAUD);
#endif
}

static inline void pipLog(const char* fmt, ...) {
  char buf[512];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  Serial.println(buf);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial0.println(buf);
#endif
}

// Bounded append: writes at buf[n..cap-1], always NUL-terminated, returns the new length (never > cap-1).
static inline size_t pipAppendf(char* buf, size_t cap, size_t n, const char* fmt, ...) {
  if (cap == 0 || n >= cap - 1) return n;
  va_list ap;
  va_start(ap, fmt);
  const int w = vsnprintf(buf + n, cap - n, fmt, ap);
  va_end(ap);
  if (w < 0) return n;
  const size_t m = n + (size_t)w;
  return m >= cap - 1 ? cap - 1 : m;
}

// One character typed in the Serial Monitor on either USB port (-1 = none).
static inline int pipReadChar() {
  if (Serial.available()) return Serial.read();
#if ARDUINO_USB_CDC_ON_BOOT
  if (Serial0.available()) return Serial0.read();
#endif
  return -1;
}

// The banner every sketch prints first. Stage 4 STOP box s4-banner looks for "brownout ON" and
// "watchdog 300 ms" (the body prints the real watchdog number from pip_safety_table.h).
static inline void pipBanner(const char* sketch) {
  pipLog("");
  pipLog("=== %s %s | %s | design rev %s ===", PIP_NAME, sketch, PIP_FW_VERSION, PIP_DESIGN_REV);
#if CONFIG_ESP_BROWNOUT_DET
  pipLog("brownout ON (detector level %d, never disabled)", (int)CONFIG_ESP_BROWNOUT_DET_LVL);
#endif
}
