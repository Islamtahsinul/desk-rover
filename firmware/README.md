# Pip (DR-1) firmware

Pip (DR-1) desk rover, design **rev C**, 2026-11-30. An ESP32-S3-DevKitC-1 N16R8 is Pip's brain in every stage; the camera add-on is an AI-Thinker ESP32-CAM on its ESP32-CAM-MB board (video only, its own bank output, never wired to the rover). This page is the technical reference for the firmware. For step-by-step setup of Arduino IDE 2 on your computer, see `docs/IDE-Settings.md`.

**Compile status (release 1.0.0, 2026-11-30, after the fixes ELEC-01, ELEC-02, ELEC-03 and ELEC-10): all 10 sketches must compile**, each for its own board, with the pinned toolchain in `tools/arduino-cli/` and `--warnings all`, with no warning in Pip's own files. Run `node scripts/check-firmware.mjs` (it must exit 0): it writes `BUILD-REPORT.md` with the flash and RAM use per sketch. At release 1.0.0 nothing had run on real boards yet: the first hardware tests are Stage 0 part C (pip-bench) and Stage 8 s8-video (the camera add-on).

## Before you flash: set your Wi-Fi password

Pip makes its own Wi-Fi network, protected by a password that you choose. The password is never stored in this repository.

1. In each Wi-Fi sketch folder (`pip-bench`, `pip-body`, `pip-cam-planc` and `bringup/ap-page`), make a copy of `secrets.example.h` and name the copy `secrets.h`.
2. Open `secrets.h` and type your own password between the two quote marks: 8 to 63 characters. Do not use your home Wi-Fi password.
3. Use the **same** password in every folder: the camera add-on joins Pip's Wi-Fi with it.

Until you do this, the build stops with `Pip: secrets.h is missing`. Leave `secrets.example.h` as it is (empty quotes). `secrets.h` is ignored by git (`firmware/.gitignore`): never share, upload or e-mail it. Step by step in Arduino IDE 2: `docs/IDE-Settings.md` part 5.

## 1. Two boards to flash

| Board | Sketches | Compile target (FQBN) | When |
|---|---|---|---|
| the DevKitC-1 (the brain) | `pip-bench`, `pip-body`, `bringup/*` | `design.firmware.board.fqbn` (ESP32S3 Dev Module, CDC on boot, OPI PSRAM, 16 MB, QIO, 3 MB app) | Stage 0, then Stage 4 onwards |
| the camera add-on (AI-Thinker ESP32-CAM on its MB board) | `pip-cam-planc` | `design.firmware.camera.fqbn` = `esp32:esp32:esp32cam` (board defaults: Huge APP, QIO, 80 MHz flash, 240 MHz CPU; checked against the installed `boards.txt`) | Stage 8, only if bought |

Every sketch stops with a plain-words `#error` if the wrong board is picked (`CONFIG_IDF_TARGET_ESP32S3` / `CONFIG_IDF_TARGET_ESP32`), and if the brownout detector is off.

## 2. Sketches (folder name = sketch name, as Arduino requires)

| Sketch | Board | Stage | What it does |
|---|---|---|---|
| `pip-body/` | brain | 4-9 | WPA2 access point + phone page + WebSocket + 200 Hz safety task + face + beeps + bumper + explore. The page shows the camera add-on's stream straight from its fixed IP and says "no camera" (Pip works the same) when none answers. The brain never handles video. |
| `pip-bench/` | brain on the MB-102 | 0 | Access point on (bank load test); I2C scan; OLED test pattern; ToF readings; bus test at 100 kHz then 400 kHz; PSRAM/flash check; PASS/FAIL line every 5 s on the serial monitor and on a status page for the 10-minute 3V3 test. Never drives the motor pins. |
| `pip-cam-planc/` | camera add-on | 8 | Joins only Pip's AP (WPA2 minimum) at the fixed IP; MJPEG stream only; flash LED held off; 11 dBm (all from data). The name is the design's (`design.firmware.camera.sketch`: the Rev B Plan C camera path, now the add-on). |
| `bringup/motors` | brain | 3-4 | Spins each wheel 1 s each way, ramped, only while all three edges read CLIFF (wheels in the air). |
| `bringup/railmon` | brain | 4 | Node mV, 5 V row estimate, button PRESSED. |
| `bringup/ap-page` | brain | 4/8 | Same AP; a page sends numbered messages at the drive rate; shows the silence when the phone locks (rehearses s8-hidden without motors). |
| `bringup/edges` | brain | 5 | Live FLOOR/CLIFF for the three D0 lines + flips per second (trimpot knife-edge finder). |
| `bringup/oled` | brain | 6 | Upright arrow (rotation check) + blinking eyes. |
| `bringup/tof` | brain | 6 | Distance with SLOW/STOP zones and the s6-tof window. |
| `bringup/buzzer` | brain | 6 | Every design beep code with its meaning, then a pitch sweep. |

**No `firmware/_alt/`.** After the Rev C rewrite no sketch fits only the dropped ESP32-S3 camera board: `pip-body` and `pip-bench` hold no camera code, and `pip-cam-planc` now targets the AI-Thinker board. The Rev B S3-CAM code (camera sharing the Wire bus, the XCLK timer reservation, the ESP32S3_EYE pin map, the stream server on the brain) was removed rather than parked, so there is no sketch for a board that is not on the parts list.

## 3. Toolchain (pinned in `firmware/toolchain.json`)

| Item | Version | Notes |
|---|---|---|
| arduino-cli | 1.6.0 (2026-11-10) | Windows 64-bit zip from the official GitHub release; SHA-256 `2769b9b2...6cdc9d8` checked against both `1.6.0-checksums.txt` and the pinned asset digest before extraction. |
| esp32:esp32 | 3.3.13 (2026-11-17, ESP-IDF 5.5.6) | latest stable 3.x; 4.0.0 (ESP-IDF 6.1) is not used. One core for both boards. |
| Adafruit BusIO | 1.17.4 | GFX dependency |
| Adafruit GFX Library | 1.12.6 | 2.0.0 (2026-11-23) is a new major with breaking changes |
| Adafruit SSD1306 | 2.5.17 | 2.5.18 only adds Arduino UNO Q support |
| VL53L0X (Pololu) | 1.3.1 | |

`node scripts/install-toolchain.mjs` puts everything in `tools/arduino-cli/` (about 5.5 GB: `data/` core and tools, `staging/` download cache, `user/` libraries, `cache/` build cache). `arduino-cli.yaml` uses relative directories and the scripts always run arduino-cli with `--config-file` and the working directory in `tools/arduino-cli/`, so nothing goes to `AppData\Local\Arduino15`, `.arduino15` or `Documents\Arduino`. To remove the toolchain, delete `tools/arduino-cli/` and `tools/downloads/`. In Arduino IDE 2, install the same versions (`docs/IDE-Settings.md` parts 1-2).

## 4. Generated and shared files

- `firmware/common/pins.h` (brain), `pip_cam_pins.h` (camera add-on), `pip_config.h` (both boards): `node scripts/gen-pins.mjs` from `data/design.json` (pinMap, i2c, forbiddenGpio, firmware incl. `firmware.camera`, cameraBoard, checks), `data/wiring.json` (every `brain.GPIO*` jumper, net and tag) and `data/bom-spec.json` (OLED 128 x 64). Never hand-edit.
- `pip_cam_pins.h` is the pin map for the AI-Thinker ESP32-CAM, as published in Espressif's arduino-esp32 CameraWebServer example (`camera_pins.h`, block `CAMERA_MODEL_AI_THINKER`). It is checked against `design.cameraBoard.reservedGpio` and against that example in the installed esp32 core.
- `firmware/common/pip_safety_table.h`: `node scripts/gen-safety.mjs` from `data/safety.json` (rev C after fix ELEC-02: 25 rules, 25 conditions, 13 actions, 8 faults) with every number resolved from `data/design.json`.
- Shared hand-written headers: `pip_secrets_gate.h`, `pip_log.h`, `pip_i2c.h`, `pip_buzzer.h` (brain) and `pip_cam.h` (camera add-on); the master password template is `firmware/secrets.example.h`. Arduino IDE 2 only compiles inside a sketch folder, so `gen-pins.mjs` copies each needed file into each sketch folder (byte-identical; check A2) and removes copies a sketch no longer needs. Edit only the `common/` file.

## 5. Safety architecture (pip-body)

| Task | Core | Prio | Job |
|---|---|---|---|
| pip-safety | 1 | 20 | every 5 ms (200 Hz) + early wake on an edge interrupt; task watchdog 300 ms with panic; reads edges + rail ADC, snapshots command/ToF, scans `PIP_RULES`, ramps, writes the motor PWM. No I2C, no logging, no blocking. |
| pip-tof | 1 | 15 | VL53L0X back-to-back ranging; one short data-ready read per 10 ms under the I2C lock; re-init after a loss. |
| pip-face | 0 | 3 | draws the face; sends only changed OLED pages, one page per lock, 1 ms gap. |
| pip-beep | 0 | 4 | plays queued tones (nobody waits for a beep). |
| httpd :80 | 0 | 5 | page + WebSocket (no stream server on the brain in Rev C). |
| pip-log | 0 | 2 | telemetry at 10 Hz (queued into httpd), serial line 1 Hz, fault repeat 30 s. |

- **Decision table** (`data/safety.json`): first true TERMINAL rule decides (lock, edge escape, edge stop (action id `edge-brake`, kept from Rev B: it coasts), soft stop, bump, stall escape, obstacle turn, hold), else MODIFIERS limit the motion (no forward, no reverse, no retrace, slow zone, half speed, caps). `scripts/test-safety.mjs` mirrors the C conditions, scan, limiter, motor outputs and reverse budget and checks 26 invariants over 476,480 scenarios; its I25 sweep runs the table tick by tick on a 1 ms two-wheel model (held and pumped manual reverse toward an edge at 0-89 deg, head-on forward at -80..80 deg, explore toward an edge and on a 600 x 400 mm desk, with sensor chatter at the lip) and I27 runs the reverse budget on the same model. Rules added since Rev B: r03b (fix ELEC-02) and r21b (fix ELEC-03), below.
- **Rev C safety data changes:** fault `camera` removed (no camera on the brain; `design.safety.cameraIndependent`: a camera fault only drops the video); the stop item is now `I2C fault (OLED or ToF)` (rules r09 + r08); fault bits renumbered 0-7; `pwm-clash` has no beep code (see 7).
- **Edges:** D0 digital, INPUT_PULLUP + external 1k (broken wire = CLIFF); one HIGH sample or the one-shot interrupt stops the drive (coast), 3 LOW samples clear. All three = LIFTED: lock until floor for 1000 ms and a fresh command. Front edge: coast at once, 150 ms hold, straight reverse up to 40 mm only if the rear reads floor (in manual only inside the reverse budget, r21b), explore turns away; after 3 tries: STUCK (sad face, stop). Rear edge while reversing: coast and stop.
- **Motor states (fix ELEC-01):** every stop coasts (IN1 = IN2 = LOW, the level a loose motor-input jumper or a reset gives through the 10k pull-downs) and drive is fast decay (forward IN1 = PWM, IN2 = LOW; reverse IN1 = LOW, IN2 = PWM). No state drives both inputs, so a lost input can only let its wheel coast or keep the commanded drive. Lock, hold, edge stop, edge escape and the edge fast path coast at once; a soft stop (timeout, link loss, stop, pat, obstacle, bump, stall) ramps the drive it had down to 0 over 100 ms, then coasts. `writeChannel()` and `softStopOut()` are mirrored in test-safety I26 and pinned by check-firmware A17. The coast stop distance (0.15 g, Estimate) is proved only by the Stage 5 book test and the Stage 7/9 stop tests. With fast decay the speed per duty differs from Rev B: the Stage 7 speed calibration sets it.
- **Manual reverse budget (rule r21b, fix ELEC-03):** reversing 63-77 deg from the normal of an edge behind Pip, a wheel can reach the edge before any sensor sees it. In manual mode Pip therefore only backs up along the straight path it has just driven forward: the budget is 0.8 x the straight forward travel since the last turn (ramped speeds x tick time, at most 100 mm); any reverse spends it; a turn or curve, a lift, a boot or an explore start sets it to 0. A reverse step is allowed only while the budget covers that step plus the ramp down from it, so the back-up always ends inside the path just driven. With no budget a reverse command does nothing and the page says "drive forward first"; in manual the edge, bump and stall escape reverses stop at the budget too. Explore escapes keep the rear-sensor rule. test-safety I27: from rest or after a turn a held reverse moves 0 mm; after straight runs of 15-300 mm it backs up at most 0.8 x the run and 100 mm, at every heading 0-89 deg, with no fall (without r21b the same placements fall at 66-74 deg).
- **Front edge while backing (rule r03b, fix ELEC-02):** a front sensor that sees a NEW edge while Pip is backing means the edge is beside or behind Pip, so the r04 escape reverse would back further over it. Backing = Pip's last move was backward (the ramp is the memory; the edge fast path notes it before it zeroes the ramp; a forward move, a turn on the spot or a lift clears it) or an edge, bump or stall escape reverse is running. New = that sensor read floor for `PIP_EDGE_NEW_MS` (150 ms), and it is not the sensor that started the edge escape now braking or backing away (its own lip flicker). r03b (above r04) then holds the stop (coast) with the sad face ("STUCK: front edge while backing: lift Pip back onto the desk") for the whole episode: no reverse, no turn, explore ends, then a fresh command. The episode ends only when both front sensors have read floor for 1000 ms, or Pip is lifted. The I25 sweep (with the design stop case) shows: held or pumped reverse at 75-89 deg stops within 2.2 mm and never reverses again, where without r03b it falls at 75-83 deg; head-on escapes keep their full reverse; explore 0 falls. Falls at 66-74 deg (no sensor can see the edge first) are what rule r21b removes: the I25 rows run the table without r21b on purpose; I27 runs it with r21b.
- **Pat button and bumper share the rail-monitor pin (`PIN_RAILMON`):** a new press while a forward command is active = bump (soft stop, back off, explore turns away), then Pip stops (explore ends). Any other press = pat (stop, happy squint, chirp).
- **Commands:** WebSocket `{t:"drive",seq,l,r,mode,slow,creep}` at 20 Hz; `seq` must rise; no new command for 300 ms = soft stop; page hidden / pagehide = explicit stop then silence; socket loss = stop. One driver at a time. The AP takes 2 stations (`design.firmware.ap.maxStations`: your phone + the camera add-on), so with the camera fitted a second phone cannot join; without it, a second phone joins view-only.
- **Boot:** brownout ON; banner "brownout ON" + "watchdog 300 ms"; reset reason + counter of unexpected resets in NVS; self-test: rail window, buttons released, OLED + ToF present, PWM plan OK. The camera add-on is not part of the self-test.
- **Access point start (pip-body, pip-bench, ap-page; fix ELEC-10):** WPA2 from the first beacon. In arduino-esp32 3.3.13 (`WiFiGeneric.cpp`, `AP.cpp`) `WiFi.mode(WIFI_AP)` runs `esp_wifi_init` then `esp_wifi_start`, so the radio used to beacon the chip's default access point (open `ESP_xxxxxx`, or what an old sketch left in NVS) until `softAP()` applied WPA2. `pipApStart()` now calls the core's own `wifiLowLevelInit(false)` (declared as Espressif's WiFiProv and RainMaker libraries do; RAM-only storage, radio off), `esp_wifi_set_mode(WIFI_MODE_AP)` and `esp_wifi_set_config(WIFI_IF_AP)` with the same fields `softAP()` writes; only then `WiFi.mode(WIFI_AP)` starts the radio. It reads the running settings back (WPA2 and Pip's name, else the radio goes off), then `softAP()` finds nothing to change, then `softAPConfig()` and TX power; any failure switches Wi-Fi off. The three copies are identical (check A15). Compile-checked only: check it with your phone at start-up (`docs/IDE-Settings.md` part 6).

## 6. The camera add-on (pip-cam-planc)

- AI-Thinker pin map from `design.firmware.camera.pins` (generated `pip_cam_pins.h`); OV2640 on its own SCCB pins; XCLK 20 MHz on the ESP32-CAM's LEDC timer 0 / channel 0 (nothing else runs on that board).
- Wi-Fi: station only, `WiFi.persistent(false)`, `setMinSecurity(WPA2_PSK)`, one `WiFi.begin(PIP_AP_SSID, PIP_AP_PASSPHRASE, channel)`, fixed IP `192.168.4.200` with Pip as gateway. It waits (up to 1 s) for the radio to start and sets 11 dBm **before** the first join, so this board never makes a full-power burst on its supply (the classic ESP32-CAM brownout trigger). The soft-AP DHCP pool of 3.3.13 is AP+1 to AP+11 (`.2` to `.12`; read in `libraries/Network/src/NetworkInterface.cpp`), so the fixed IP never clashes with a phone. TX power 11 dBm, Wi-Fi sleep off (steady video), re-join after 15 s without Pip.
- Stream: MJPEG on `:81/stream`, QVGA, quality 12, at most 10 fps, 2 frame buffers in PSRAM (falls back to 1 buffer in internal RAM if PSRAM is missing). `Access-Control-Allow-Origin` is only `http://192.168.4.1`, so only Pip's own page can read it from a script.
- White flash LED (`PIN_CAM_FLASH_LED`, from `firmware.camera.flashLedGpio`) held LOW from the first line of `setup()`. `PIP_CAM_UPSIDE_DOWN` (top of the sketch) turns the picture at the camera; the page's switch turns it for one phone only.
- The page: reads the stream with `fetch` (frame counter for s8-video), shows "no camera" until the first frame, drops a silent stream after 6 s and looks again every 3 s; its Content-Security-Policy allows only `ws://192.168.4.1` and `http://192.168.4.200:81` (check A13 rebuilds the header and compares it with the data).

## 7. FW-1 and FW-2 in Rev C

- **FW-1 (oi-5) closed by the design change:** the brain runs no camera driver, so Wire (the new I2C master driver in 3.3.13) is the only I2C user. The compile step still checks each linked ELF with `nm` for two driver generations.
- **FW-2 (LEDC timers):** `ledcAttachChannel()` in 3.3.13 reuses a timer with the same frequency and resolution, else takes the first free timer. On the brain the four motor channels therefore share one 20 kHz timer (timer 0, in phase) and the beeper gets timer 1; `ledcWriteTone()` retunes only the beeper's timer. `pwmPlanOk()` checks this at boot and latches `pwm-clash` (motors stay locked) if a motor channel shares the beeper's timer or runs off-frequency. **Note:** `design.firmware.ledc` still says motor timers `[1,1,2,2]`, beeper timer 3 and "timer 0 stays unused"; with 3.3.13 the real numbers are motors 0, beeper 1. Only the channels (2-5, 6) are used by the firmware.
- `design.safety.beepCodes` no longer has "4 short", so `pwm-clash` beeps nothing: the sad face shows "pwm-clash", the page lists it and the serial monitor prints it. It can only appear with a different esp32 core than the pinned one.

## 8. Checks

- `node scripts/check-firmware.mjs [--static]`: 17 static checks (A1 generated files, A2 copies and stray copies, A3 pins vs wiring and camera pins vs data, A4 network policy per role, A5 secrets gate, A6 brownout, A7 timeouts/watchdog, A8 credentials, A9 OTA/mDNS/network clients/external files, A10 hand-typed GPIO, A11 structure and the brain/camera split, A12 page scripts parse, A13 board guards and the page CSP, A14 `docs/IDE-Settings.md` vs data, `boards.txt` and pinned versions, A15 WPA2 from the first beacon in every access-point sketch, A16 rule r03b in the C matches what test-safety mirrors, A17 coast stops, fast decay and the manual reverse budget in the C match what test-safety I26/I27 mirror), compile (B, one row per sketch), safety tests (C). Writes `BUILD-REPORT.md` and one compile log per sketch.
- `node scripts/test-safety.mjs [--sweep]`: 26 invariants (I24 front edge while backing = stop, never a reversing action; I25 the edge sweep, which must also FAIL with r03b removed; I26 motor outputs: never both inputs, every stop coasts, a lost input only coasts; I27 the manual reverse budget, which must also FAIL with r21b removed). `--sweep` prints every sweep row.
- The checks themselves were tested by injecting known violations one at a time (that script is not in this repository): 25 for Rev C (incl. camera joins another network, camera AP, no fixed IP, flash LED on, CSP wildcard, camera code on the brain, IDE doc drift), plus the ELEC-02/ELEC-10 cases (r03b removed, radio started before WPA2, read-back dropped, second radio start, open auth, escape mask removed in the C only, fast path without the motion memory, Wi-Fi check names another network). Each one made the named check fail.

## 9. Notes on the build guide

- Stage 0 flashes `pip-bench` before Stage 4 makes `secrets.h`: the bench AP needs it too (IDE-Settings part 5).
- The bench wiring has no piezo: pip-bench beep codes are silent there; the serial line and its page name every result in words.
- Stage 7 "run explore along it and time it": explore wanders, so use the service page's HOLD straight runs (explore speed, top speed) and type both times.
- Stage 6 step 10 says "worried face" when the ToF SDA jumper is pulled; the design face table gives the sad fault face for a missing ToF (rule r08, face `fault`), plus 2 short beeps.
- Stage 8: the page shows "no camera" in the video corner and in the frame-rate cell until the camera's first frame; the service page's Video section lists the camera add-on (streaming / not found) and its address, which is what s8-video's fail text asks you to look at.
- Wheels that turn the wrong way are fixed on the service page (flip left/right, swap), not by re-soldering.
- The fast bus (400 kHz) is a service-page switch, only after pip-bench prints its fast-bus PASS.
- ELEC-02 (r03b): if a front sensor sees an edge while Pip is backing up, Pip stops at once with a sad face and the page says STUCK. Lift it back onto the desk. (`design.safety.escape.afterFront` describes only the head-on escape.)
- Closed at the 1.0.0 release (2026-11-30): ELEC-01 (coast stops, fast decay) and ELEC-03 (manual reverse budget, rule r21b) are in the firmware, data/safety.json, test-safety (I26, I27) and check-firmware (A17).
