// body_state.h - pip-body shared state.
// Who writes what:
//   web task (core 0)    -> g_cmd, g_linkLost, settings (only while the motors are stopped)
//   ToF task (core 1)    -> g_tof
//   safety task (core 1) -> g_tel (snapshot every tick), faults
//   face/log tasks       -> read only
// Small structs are copied under a spinlock (portMUX) so no task ever sees half an update.
#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include "freertos/FreeRTOS.h"
#include "esp_system.h"
#include "pip_config.h"
#include "pip_safety_table.h"

#define PIP_STR_(x) #x
#define PIP_STR(x) PIP_STR_(x)

// ---------------- Settings kept in NVS (namespace "pip") ----------------
struct PipSettings {
  float railCal;    // multiply the divider reading by this (Stage 4 rail calibration)
  float speedK;     // drive duty per m/s (Stage 7 speed calibration)
  float speedD0;    // drive duty offset at zero speed
  bool invL;        // left wheel turns the wrong way: flip it
  bool invR;        // right wheel turns the wrong way: flip it
  bool swapLR;      // the motor on OUT1/OUT2 is really the right one
  bool i2cFast;     // use PIP_I2C_HZ_FAST (only after the pip-bench 400 kHz test passed)
  uint16_t beepHz;  // beeper pitch (tune by ear for the loudest beep)
  uint32_t resets;  // unexpected resets (brownout, watchdog, panic) since the last clear
};

static PipSettings g_set = {1.0f, PIP_DUTY_PER_MPS, 0.0f, false, false, false, false, (uint16_t)PIP_TONE_HZ, 0};
static portMUX_TYPE g_setMux = portMUX_INITIALIZER_UNLOCKED;
static Preferences g_prefs;

static inline PipSettings settingsGet() {
  portENTER_CRITICAL(&g_setMux);
  PipSettings s = g_set;
  portEXIT_CRITICAL(&g_setMux);
  return s;
}

static inline void settingsPut(const PipSettings& s) {
  portENTER_CRITICAL(&g_setMux);
  g_set = s;
  portEXIT_CRITICAL(&g_setMux);
}

static void settingsSanitise(PipSettings& s) {
  if (!(s.railCal >= PIP_RAIL_CAL_MIN && s.railCal <= PIP_RAIL_CAL_MAX)) s.railCal = 1.0f;
  if (!(s.speedK >= PIP_SPEED_CAL_KMIN && s.speedK <= PIP_SPEED_CAL_KMAX)) s.speedK = PIP_DUTY_PER_MPS;
  if (!(s.speedD0 >= -PIP_SPEED_CAL_OFFSET_MAX && s.speedD0 <= PIP_SPEED_CAL_OFFSET_MAX)) s.speedD0 = 0.0f;
  if (s.beepHz < 1500 || s.beepHz > 6500) s.beepHz = (uint16_t)PIP_TONE_HZ;
}

static void settingsLoad() {
  PipSettings s = g_set;
  if (g_prefs.begin("pip", true)) {
    s.railCal = g_prefs.getFloat("railCal", s.railCal);
    s.speedK = g_prefs.getFloat("speedK", s.speedK);
    s.speedD0 = g_prefs.getFloat("speedD0", s.speedD0);
    s.invL = g_prefs.getBool("invL", s.invL);
    s.invR = g_prefs.getBool("invR", s.invR);
    s.swapLR = g_prefs.getBool("swapLR", s.swapLR);
    s.i2cFast = g_prefs.getBool("i2cFast", s.i2cFast);
    s.beepHz = g_prefs.getUShort("beepHz", s.beepHz);
    s.resets = g_prefs.getUInt("resets", s.resets);
    g_prefs.end();
  }
  settingsSanitise(s);
  settingsPut(s);
}

// Flash write: call only while the motors are stopped (it pauses both cores for a few ms).
static bool settingsSave(const PipSettings& in) {
  PipSettings s = in;
  settingsSanitise(s);
  if (!g_prefs.begin("pip", false)) return false;
  g_prefs.putFloat("railCal", s.railCal);
  g_prefs.putFloat("speedK", s.speedK);
  g_prefs.putFloat("speedD0", s.speedD0);
  g_prefs.putBool("invL", s.invL);
  g_prefs.putBool("invR", s.invR);
  g_prefs.putBool("swapLR", s.swapLR);
  g_prefs.putBool("i2cFast", s.i2cFast);
  g_prefs.putUShort("beepHz", s.beepHz);
  g_prefs.putUInt("resets", s.resets);
  g_prefs.end();
  settingsPut(s);
  return true;
}

// ---------------- Phone command (web task -> safety task) ----------------
struct PipCmd {
  uint32_t counter;  // +1 for every accepted command (any driver)
  uint32_t rxMs;     // millis() when it arrived
  int8_t l, r;       // -100..100 (tank mix from the drive pad)
  uint8_t mode;      // PipMode requested
  bool slow;         // cap manual at the explore speed
  bool creep;        // Nudge: cap at the reverse speed
  bool hidden;       // the page said it is hidden
};
static PipCmd g_cmd = {};
static portMUX_TYPE g_cmdMux = portMUX_INITIALIZER_UNLOCKED;
static volatile bool g_linkLost = false;  // web task: the driving socket closed

// ---------------- ToF sample (ToF task -> safety task) ----------------
struct PipTof {
  uint16_t mm;      // last distance (mm)
  bool rangeValid;  // VL53L0X range status 11 (feeds the stall rule)
  bool target;      // mm < PIP_TOF_NO_TARGET_MM (anything nearer counts as an obstacle)
  uint32_t tMs;     // millis() of the last good sample (0 = none yet)
  bool present;
  uint32_t errors;
};
static PipTof g_tof = {};
static portMUX_TYPE g_tofMux = portMUX_INITIALIZER_UNLOCKED;

// ---------------- Telemetry snapshot (safety task -> everyone) ----------------
struct PipTel {
  uint32_t ms;
  uint8_t mode;         // active PipMode
  const char* state;    // short word for the page: LOCKED, LIFTED, EDGE, PAT, BUMP, ...
  const char* why;      // plain words
  const char* rule;     // id of the deciding rule (or "behaviour")
  uint8_t face;         // PipFace
  bool cliff[3];        // FL, FR, R
  bool lifted;
  bool floorSettled;
  uint16_t tofMm;
  bool tofOk;           // fresh sample
  bool tofTarget;
  const char* zone;     // "", "SLOW", "STOP"
  float railV;
  float railRawV;       // before calibration
  bool railValid;
  bool button;
  bool bump;            // a bump manoeuvre is running
  uint32_t faults;
  bool locked;          // both wheels coasting, inputs LOW (locked state)
  bool stopped;         // wheels at zero: safe to save settings
  bool exploreOff;      // explore ended by Pip: tap Explore again
  bool needRearm;
  float vL, vR;         // ramped wheel speeds (m/s)
  float turn;           // -1..1 for the face gaze
  uint16_t loopHz;
  uint32_t cmdAgeMs;
  uint8_t tries;        // edge escape tries
};
static PipTel g_tel = {};
static portMUX_TYPE g_telMux = portMUX_INITIALIZER_UNLOCKED;

static inline PipTel telGet() {
  portENTER_CRITICAL(&g_telMux);
  PipTel t = g_tel;
  portEXIT_CRITICAL(&g_telMux);
  return t;
}

// ---------------- Faults ----------------
static uint32_t g_faults = 0;
static portMUX_TYPE g_faultMux = portMUX_INITIALIZER_UNLOCKED;

static inline uint32_t faultsGet() {
  portENTER_CRITICAL(&g_faultMux);
  uint32_t f = g_faults;
  portEXIT_CRITICAL(&g_faultMux);
  return f;
}
static inline void faultSet(uint32_t f) {
  portENTER_CRITICAL(&g_faultMux);
  g_faults |= f;
  portEXIT_CRITICAL(&g_faultMux);
}
static inline void faultClear(uint32_t f) {
  portENTER_CRITICAL(&g_faultMux);
  g_faults &= ~(f & ~PIP_FAULTS_LATCHED);  // latched faults only clear with a reset
  portEXIT_CRITICAL(&g_faultMux);
}

// ---------------- Boot facts ----------------
static bool g_oledPresent = false;
static bool g_tofPresentBoot = false;
static bool g_pwmOk = false;
static char g_pwmWhy[96] = "";
static uint8_t g_i2cFound[16];
static int g_i2cFoundN = 0;
static uint32_t g_i2cHzUsed = PIP_I2C_HZ;
static esp_reset_reason_t g_resetReason = ESP_RST_UNKNOWN;
static TaskHandle_t g_safetyTask = nullptr;
static volatile bool g_rebootRequest = false;

static inline const char* resetReasonWord(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON: return "power on";
    case ESP_RST_SW: return "software restart";
    case ESP_RST_PANIC: return "crash (panic)";
    case ESP_RST_INT_WDT: return "interrupt watchdog";
    case ESP_RST_TASK_WDT: return "task watchdog";
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "brownout (supply dipped)";
    case ESP_RST_EXT: return "reset button";
    case ESP_RST_USB: return "USB reset (flashing)";
    default: return "other";
  }
}

static inline bool resetWasUnexpected(esp_reset_reason_t r) {
  return r == ESP_RST_PANIC || r == ESP_RST_INT_WDT || r == ESP_RST_TASK_WDT || r == ESP_RST_WDT || r == ESP_RST_BROWNOUT;
}
