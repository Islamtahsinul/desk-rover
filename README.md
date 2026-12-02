# Pip (DR-1): a budget desk rover you can build

**A small robot that drives around your desk, made from about £57 of parts.** Drive it from your phone, let it explore on its own, and watch its little OLED face react. Edge sensors stop it driving off the desk. A live camera is an optional add-on.

![Pip the desk rover in 3D: a small two-wheeled robot with an OLED face, edge sensors at the front and a power bank on top](docs/images/hero.png)

## What is it?

A complete, beginner-friendly build pack for a desk rover with an ESP32-S3 "brain" (a small Wi-Fi computer board). Everything you need is here:

- **A step-by-step build guide** (web page and printable PDF): shopping list, tools and safety, then 10 stages of one A4 page each. Every stage ends with STOP checks, so you test each step before you move on.
- **A 3D model you can spin round** in your browser. Click any part to see what it does, its price and where to buy it.
- **The shopping list** as a spreadsheet, with shop links.
- **A 1:1 cutting template** for the body. No 3D printer needed: the body is cut from 3 mm sheet.
- **The code** for the robot (Arduino sketches), plus small test programs for each part.

You don't need to have built a robot before, but you will need to do some soldering. The guide shows you how.

## Try it

**In your browser, nothing to install:** [islamtahsinul.github.io/desk-rover](https://islamtahsinul.github.io/desk-rover/)

There you can open the start page, the build guide (web or PDF) and the 3D model.

**Or on your own computer:**

1. On this page, click the green **Code** button, then **Download ZIP**, and unzip it.
2. Double-click **START-HERE.html**. It opens in your web browser (Edge or Chrome work best) and links to everything else.

## What it costs

Prices were checked on **29–30 November 2026** at AliExpress, The Pi Hut and Kitronik. **Several were sale prices, so re-check them before you order.** If the AliExpress sale has ended, the core comes to about £70.

| | Cost |
|---|---|
| Core rover parts, including delivery | about £57 |
| Camera add-on (optional) | about £12 |
| Tools to buy (soldering iron kit, side cutters, wire strippers, safety glasses) | about £34 |

### Not included in those prices (you may already have them)

Many makers already have these, so they aren't in the totals above. If you don't, here are typical UK prices (checked 2 December 2026; prices change):

| You'll also need | Typical price | Example |
|---|---|---|
| ESP32-S3-DevKitC-1 **N16R8** board (the brain) | about £15–17 | [DigiKey UK](https://www.digikey.co.uk/en/products/result?keywords=ESP32-S3-DEVKITC-1-N16R8) £16.57 (long lead time); DevKitC-1-layout boards are also sold by The Pi Hut and on AliExpress |
| 830-point breadboard (MB-102 size) | about £5 | [Kitronik](https://kitronik.co.uk/products/2444-large-prototype-board-pbu202) £4.98 |
| Jumper wires: about 65 short breadboard jumpers and 40 male-male Duponts | about £3–6 | [Kitronik 40 x M-M](https://kitronik.co.uk/products/jumper-wires-premium-mm) £3.00, plus any breadboard jumper kit |
| 1 kΩ resistors (3) and 10 kΩ resistors (6) | about £3 | [Kitronik](https://kitronik.co.uk/products/resistor-pack-of-100) £1.56 per pack of 100 |
| 6 x 6 mm tactile buttons, 4 legs (2) | about £3 | [Kitronik, pack of 25](https://kitronik.co.uk/products/3414-6mm-pcb-mount-tactile-switch-95mm-height) £2.70 |
| USB power bank: 2 outputs, at least 2 A, one USB-A, fits 145 x 72 x 26 mm | about £13 | [Toolstation](https://www.toolstation.com/wessex-electrical-power-bank/pAG184) £12.99 (140 x 65 x 13 mm) |
| Basic multimeter | about £15–20 | [Toolstation](https://www.toolstation.com/tis-258-digital-multimeter-with-temperature-probe/p87874) £19.99 |
| Craft knife, 30 cm steel ruler, junior hacksaw | about £12 | Toolstation, Hobbycraft |
| Drill with small bits (3 mm) | bits about £9 | [Toolstation bit set](https://www.toolstation.com/roktor-hss-straight-shank-metal-drill-bit-set/pAJ372) £8.99; borrow a drill |
| Small screwdrivers | about £6 | [Toolstation](https://www.toolstation.com/minotaur-precision-screwdriver-set/p57099) £5.99 |
| USB-C **data** cable (not charge-only) | about £2–5 | [Kitronik](https://kitronik.co.uk/products/4197-usb-type-c-short-sync-charge-flat-cable-20cm) £2.40 |
| A computer with Arduino IDE 2, and a phone (Android or iPhone) | — | |

These are examples only; any part that matches the description works. This project isn't connected with any shop.

## What it looks like

The 3D model: click a part to see what it is, what it costs and where to buy it.

![The 3D model with one part selected and its card showing the price, shop link and build stage](docs/images/model.png)

A stage page from the build guide, with its STOP checks:

![One A4 page of the build guide: a picture of the stage, numbered steps and red STOP check boxes](docs/images/guide-page.png)

## Safety

The build uses a soldering iron, a craft knife and a lithium power bank. Read the tools and safety pages in the guide first, wear safety glasses when soldering or cutting, and never leave the rover running unattended. You build and use it at your own risk (see `LICENSE`).

---

## Technical details

| File or folder | What |
|---|---|
| `START-HERE.html` | One-page start sheet |
| `Build-Guide.html` / `Build-Guide.pdf` | 35 A4 pages: shopping list, safety, 10 stages with STOP checks, IDE set-up, the cutting template |
| `Rover-3D.html` | Offline 3D model (one self-contained file, three.js inside) |
| `Shopping-List.csv` | Order list: part lines and tool lines with shop links |
| `templates/chassis-template.pdf` | 1:1 cutting template. Print at 100 % and measure the 100 mm bar. |
| `firmware/` | Arduino sketches: `pip-body` (the rover), `pip-bench` (bench test), `pip-cam-planc` (camera add-on), `bringup/*` (one test per part) |
| `docs/IDE-Settings.md` | Arduino IDE 2 board settings |
| `docs/Release-Note.md` | What has been checked, what hasn't, and the money summary |
| `data/` | The design data every file is built from (parts, wiring, steps, safety table) |
| `app/` | Source of the 3D model |
| `SHA256SUMS` | File fingerprints: `sha256sum -c SHA256SUMS` |

### Hardware in short

- Brain: ESP32-S3-DevKitC-1 N16R8. It runs a WPA2 Wi-Fi access point ("Pip-DR1"), the phone control page, the safety loop, the sensors, the OLED face and the motors.
- Camera add-on: an AI-Thinker ESP32-CAM that only streams video, powered from the power bank's second output.
- Edge sensors (TCRT5000), a ToF distance sensor (VL53L0X), a bumper, an SSD1306 OLED face, two small gear motors with a driver, and a buzzer.

### Firmware

1. Install Arduino IDE 2 and the board package and libraries listed in `firmware/toolchain.json` (versions are pinned).
2. Copy `firmware/secrets.example.h` to `secrets.h` in the sketch folder and set your own Wi-Fi password (8–63 characters). The build stops with an error until you do. `secrets.h` is ignored by git.
3. Board settings are in `docs/IDE-Settings.md`.

The rover only makes its own Wi-Fi network. It never joins your home Wi-Fi and has no over-the-air updates.

### Rebuild the 3D model

```
cd app
npm install --ignore-scripts
node build.mjs
npm test
```

`node build.mjs` bundles `app/src` and `data/*.json` into `app/dist/Rover-3D.html`, then copies it to the root.

### Checks you can run (Node.js 24)

```
node scripts/validate-design.mjs      # design data rules
node scripts/check-design.mjs         # independent design checks
node scripts/test-safety.mjs --quiet  # the safety table, every scenario
node scripts/check-diagrams.mjs       # wiring maps and cutting template
node guide/build-guide.mjs --check    # the guide matches the data
node scripts/install-toolchain.mjs    # once, Windows, about 5 GB: arduino-cli + ESP32 core into tools/
node scripts/check-firmware.mjs       # firmware static checks and a full compile
```

The original price research (saved shop pages and price records) isn't in this repo, so the scripts that rebuilt the basket from it aren't included. Change prices and parts in `data/parts.json` and `data/tools.json` directly.

### Checks that were run

The release checks (design rules, safety-table model over every scenario, wiring maps and template, firmware compile with `--warnings all`, 3D model tests in Chrome and Edge, PDF fit) are listed with their results in `docs/Release-Note.md`. Nothing has been built or switched on by the authors of this pack yet: your STOP checks in each stage are the real test.

## Licence

MIT, see `LICENSE`. Third-party parts: `THIRD-PARTY-NOTICES.md`.
