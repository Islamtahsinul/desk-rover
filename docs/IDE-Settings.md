# Pip: Arduino IDE 2 settings (one page)

Pip (DR-1) desk rover. Design Rev C. For your computer.
Do parts 1 and 2 once. Then flash each sketch when its stage says so.
You flash **two boards**: your **DevKitC-1** (Pip's brain) and, if you buy it, the **camera add-on** (the ESP32-CAM).

## 1. Board package (covers both boards)
1. **File > Preferences > Additional boards manager URLs** (a list of extra board sources). Add:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. **Tools > Board > Boards Manager**. Search **esp32** (by Espressif Systems). Pick version **3.3.13**. Install.
3. Do not update it later. Version 4.x is a different, newer line.

## 2. Libraries (Library Manager, exact versions, in this order)
| Library | Author | Version |
|---|---|---|
| Adafruit BusIO | Adafruit | 1.17.4 |
| Adafruit GFX Library | Adafruit | 1.12.6 |
| Adafruit SSD1306 | Adafruit | 2.5.17 |
| VL53L0X | Pololu | 1.3.1 |

Pick each version in its drop-down list. If the IDE offers "Install all", choose **Install without dependencies**. Ignore "updates available". The camera sketch needs none of these.

## 3. Board settings: your DevKitC-1 (Pip's brain)
PSRAM means the board's extra memory chip. Partition Scheme means the flash memory layout.

| Tools menu | Setting |
|---|---|
| Board | **ESP32S3 Dev Module** |
| USB CDC On Boot | **Enabled** |
| PSRAM | **OPI PSRAM** |
| Flash Size | **16MB (128Mb)** |
| Flash Mode | **QIO 80MHz** |
| Partition Scheme | **16M Flash (3MB APP/9.9MB FATFS)** |
| USB Mode | Hardware CDC and JTAG (the default) |
| Erase All Flash Before Sketch Upload | **Enabled** for the FIRST flash (clears any old home Wi-Fi). Then **Disabled**. |

## 4. Board settings: the camera add-on (ESP32-CAM on its MB board)
| Tools menu | Setting |
|---|---|
| Board | **AI Thinker ESP32-CAM** |
| Partition Scheme | Huge APP (3MB No OTA/1MB SPIFFS) (the default) |
| Erase All Flash Before Sketch Upload | **Enabled** for the FIRST flash (clears the seller's demo and its Wi-Fi). Then **Disabled**. |

Leave every other setting at its default. Plug the ESP32-CAM onto its MB board (all 16 pins fully in) before you connect it.

## 5. Your Pip Wi-Fi password
Each Wi-Fi sketch stops with a clear message until it has your password.
1. Open the sketch. Click the **...** at the right of the tabs > **New Tab**. Name it `secrets.h`.
2. Copy the lines from the `secrets.example.h` tab into it.
3. Type your own password between the quotes: **8 to 63 characters**, not your home Wi-Fi password.
4. Use the **same** password in every Wi-Fi sketch folder: `pip-bench`, `pip-body`, `pip-cam-planc` (so the camera can join Pip's Wi-Fi), `ap-page`.

Never share, upload or e-mail `secrets.h`. It is kept out of version control.

## 6. Flash a sketch
> **STOP.** On Pip: switch OFF and pull the red LINK socket off the brain 5V pin before any PC cable (Stage 4 STOP box). On the bench (Stage 0) the board is not on Pip yet.

1. **File > Open** the sketch's `.ino` file (one folder per sketch). Pick the board for it (part 3 or 4).
2. Plug in a **data** cable: USB-C into the DevKitC-1, or the camera lead into the MB board. **Tools > Port**: pick the new COM port (the board's USB connection).
3. Click **Upload**. Will not connect? DevKitC-1: hold **BOOT**, tap **RST**, let go of **BOOT**. Camera: hold **IO0** on the MB board, tap **RST** on the camera board, let go of **IO0**. Then Upload again.
4. **Tools > Serial Monitor** (Pip's text messages) at **115200** baud (the text speed). Camera: tap its **RST** to see its start-up lines.

| Sketch | Board | When |
|---|---|---|
| `pip-bench` | your DevKitC-1 | Stage 0 |
| `pip-body` | your DevKitC-1 (Pip's brain) | Stage 4. Banner must show "brownout ON" and "watchdog 300 ms". |
| `pip-cam-planc` | the camera add-on (ESP32-CAM) | Stage 8, only if you bought it |
| `bringup/...` | your DevKitC-1 | only if a stage check fails (one module each) |

Wi-Fi check (`pip-bench` and `pip-body`): open your phone's Wi-Fi list while the board starts. Pip shows only as **Pip-DR1**, with a padlock (password needed). An open network named ESP_ plus letters: stop, switch the board off and do not use it until the firmware is fixed.

## 7. No COM port, or a red error?
- Try the other USB-C socket, or another cable (many cables only charge).
- A **CH340/CH343** USB chip (USB-to-serial chip: on the DevKitC-1's UART socket and on the MB board) needs its driver. Windows 11 usually installs it by itself. If not, get it only from the chip maker, WCH (wch-ic.com).
- The DevKitC-1's other socket (its own USB) needs no driver.
- "Pip: ... pick Tools > Board > ..." means the wrong board is picked. Pick the one it names.
- "Pip: secrets.h is missing" means part 5 is not done for that folder.
