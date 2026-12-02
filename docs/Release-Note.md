# Pip (DR-1) release note - 1.0.0

Build pack 1.0.0 of 2026-11-29. Design Rev C of 2026-11-30. Release checks re-run on 2026-12-02.
Made by `node scripts/gen-release-docs.mjs`: every number here comes from the data files and the release checks.

## 1. What you get

| File | What it is |
|---|---|
| START-HERE.html | Start here. One A4 page. |
| Build-Guide.html and Build-Guide.pdf | 35 A4 pages: shopping list, tools and safety, 10 stages (one page each, 50 STOP boxes), IDE pages, the cutting template. |
| Rover-3D.html | Pip in 3D: the 61 parts on the rover (of 67 in the design), works offline. Model 0.2.0, build 06ae8186b0c4a2c5. |
| Shopping-List.csv | The order list (opens in a spreadsheet): 28 part lines and 13 tool lines. |
| firmware/ | Pip's code: 10 sketches (Arduino programs). Copy the whole folder to your computer. |
| templates/chassis-template.pdf | The 1:1 cutting template (also the last two guide pages). Print at 100 %. |
| SHA256SUMS | File fingerprints (proof each file arrived whole). In PowerShell: `Get-FileHash Build-Guide.pdf`, then compare. |
| CHANGELOG.md, docs/Release-Note.md | What changed, and this note. docs/ also holds the checks behind every number. |

## 2. Money (prices checked 29–30 Nov 2026)

**Prices were checked 29–30 Nov 2026. Re-check every line before you order:** some are sale prices, and prices change.

- Core rover: **£57.42** including delivery: £2.58 under the £60 design budget.
- Camera add-on: **£12.46**, a separate list. With it the total is £69.88, over the £60 design budget.
- Tools, outside the budget: **£34.44**, in one Kitronik order with the Kitronik parts.

| Shop | Core lines | Core parts | Core delivery | Camera add-on lines | Delivery days (shop's own, Unverified) |
|---|---|---|---|---|---|
| AliExpress | 9 | £21.98 | £3.90 (Unverified) | 1: £9.26 + £1.00 delivery | 4-7 days on Choice cards; seller-shipped often slower |
| The Pi Hut | 5 | £12.10 | £3.90 (Verified) | 1: £2.20 + £0.00 delivery | 1-2 days after dispatch |
| Kitronik | 5 | £11.82 | £3.72 (Verified) | - | 1-3 days (same-day dispatch before 3pm) |

- Core: parts £45.90 + delivery £11.52 = **£57.42**. Camera add-on: £11.46 + £1.00 = **£12.46** (or £16.36 later, on its own delivery).
- Price labels: Verified = price seen on the shop's own page on the check date; Unverified = a search result or an allowance. Every bought part line is Verified: £57.36 Verified, £0.00 Unverified. Tools: 4 of 4 Verified. Delivery: AliExpress is an allowance (Unverified): Choice parcel allowance GBP 3.90 (Unverified: the free-delivery minimum was not shown on any page checked) + GBP 1.00 allowance per seller-shipped line without a free-shipping tag (1 line, Unverified).
- **Sale prices:** 7 of the 9 AliExpress core lines are sale prices. If the sale ends before you order, the core is about **£70.05**, over the £60 design budget. Leaving out the spare sheet (plan B) gives £68.73, still over. Then do not pay yet: re-check the prices on the day, or swap a part for one on the Build Guide's UK-only alternatives page.
- **One Kitronik order:** the tools and the Kitronik parts together. On their own, the parts would pay £5.64 more delivery.
- UK shops only (backup): core £92.74; no Verified UK source for: TCRT5000 edge sensor module, Heat-shrink tube assortment.
- Not included in the price: 7 part lines and 9 tools (price 0, "Not included"): you may already have them. Typical UK prices: see README. Tools to buy: Soldering iron starter kit, Side cutters, Wire strippers, Safety glasses.

## 3. What is verified

Run on 2026-12-02, from the project folder. Exit 0 = passed. One headless browser at a time, each closed after its run.

| Check | Command | Result | Exit |
|---|---|---|---|
| Design check (independent) | `node scripts/check-design.mjs` | SUMMARY: 36 checks, 36 PASS, 0 FAIL -> exit 0 | 0 |
| Design data schema and rules | `node scripts/validate-design.mjs` | PASS: 67 parts, 99 connections (38 M-F jumpers), 28 bom lines, 10 stages, 53 checks. | 0 |
| Wiring maps and cutting template | `node scripts/check-diagrams.mjs` | check-diagrams: 21/21 checks passed | 0 |
| Safety table model (every scenario) | `node scripts/test-safety.mjs --quiet` | test-safety: 26/26 invariants hold (476480 scenarios) | 0 |
| pins.h current | `node scripts/gen-pins.mjs --check` | gen-pins --check: up to date | 0 |
| Safety table header current | `node scripts/gen-safety.mjs --check` | gen-safety --check: up to date | 0 |
| START-HERE current | `node scripts/gen-start-here.mjs --check` | gen-start-here --check: up to date | 0 |
| Build guide current | `node guide/build-guide.mjs --check` | RESULT: PASS with 3 warnings | 0 |
| Build guide, figures strict | `node guide/build-guide.mjs --check --strict-figures` | RESULT: PASS with 3 warnings | 0 |
| 3D model unit tests | `cd app && npm test` | ℹ tests 112; ℹ pass 112; ℹ fail 0 | 0 |
| 3D model rebuild (same file) | `cd app && node build.mjs` | Built app/dist/Rover-3D.html (1142 KB, sha256 06ae8186b0c4a2c5, data rev C) and copied it to Rover-3D.html | 0 |
| Security sweep (firmware/ and app/) | `node scripts/check-security.mjs --quiet` | check-security: 165 files, 621 hits, 0 unexplained; asserts 9/9 -> exit 0 (qa/security-sweep.json) | 0 |
| Every hand-over file = the data | `node scripts/check-consistency.mjs` | check-consistency: 20/20 checks passed -> exit 0 (qa/consistency.json) | 0 |
| Firmware: static checks and full compile | `node scripts/check-firmware.mjs` | check-firmware: 28/28 checks pass; compile PASS | 0 |
| 3D model smoke test, Chrome | `cd app && CHROME_PATH=chrome node test/browser/smoke.mjs` | 57 passed, 0 failed. Results: qa/app-smoke-result-chrome.json, screenshots: qa/shots/app-smoke-chrome-*.png | 0 |
| 3D model smoke test, Edge | `cd app && CHROME_PATH=edge node test/browser/smoke.mjs` | 57 passed, 0 failed. Results: qa/app-smoke-result-edge.json, screenshots: qa/shots/app-smoke-edge-*.png | 0 |
| 3D model UI test, Chrome | `cd app && CHROME_PATH=chrome node test/browser/ui.mjs` | chrome: 141 passed, 0 failed | 0 |
| 3D model UI test, Edge | `cd app && CHROME_PATH=edge node test/browser/ui.mjs` | edge: 141 passed, 0 failed | 0 |
| PDF print and fit checks | `node scripts/print-pdfs.mjs` | print-pdfs: 16/16 checks passed -> exit 0 | 0 |
| Guide figures from the 3D model | `node scripts/render-figures.mjs` | render-figures: 11/11 figures rendered in chrome -> exit 0 | 0 |

- 20 of 20 checks passed (exit 0).
- Firmware compiled with arduino-cli 1.6.0 and the ESP32 core 3.3.13 (ESP-IDF 5.5.6), `--warnings all`: 10 of 10 sketches built with no warning in the pack's own files. Flash and RAM per sketch: firmware/BUILD-REPORT.md.
  - pip-body (brain): compiled yes; flash 1037362 B (32 % of 3145728), RAM 50016 B (15 %).
  - pip-bench (brain): compiled yes; flash 971190 B (30 % of 3145728), RAM 47936 B (14 %).
  - pip-cam-planc (camera add-on): compiled yes; flash 1044422 B (33 % of 3145728), RAM 58560 B (17 %).
- Prices: on 2026-11-29 and 2026-11-30 each bought line was checked against a saved copy of the shop's own page, and the basket was rebuilt from those price records. That research data is not part of the public repo, so those two checks are not in the table above.
- Every hand-over file was rebuilt from the data and compared with it (check-consistency): totals, links, pins, stages, figures, maps, PDF and CSV.
- Design check: 36 checks, 36 PASS, 0 FAIL -> exit 0.
- Security sweep (`node scripts/check-security.mjs`): 165 files (85 in firmware/, 79 in app/, and the built Rover-3D.html); 0 unexplained hits; asserts 9/9.
- Security policy kept: Pip makes its own WPA2 Wi-Fi (Pip-DR1); the brain never joins another network; the camera add-on joins only Pip's; no OTA, no internet, no mDNS, no extra login (WPA2 is the gate). Your password lives only in secrets.h (8 to 63 characters), which the build needs and git ignores.

## 4. What is not verified yet

- **No hardware yet.** No part has been bought, built or powered, and no sketch has run on a board. The safety logic is checked in a model (test-safety) and by reading the code.
- **Coast stop.** Pip coasts to a stop (no brake). Stop from top speed about 17.6 mm, with 22.4 mm of the front lead to spare (Estimates, at about 0.15 g; design note: "coast stop (no brake): 0.15 g Estimate from the N20 gearbox friction; the Stage 5 book test proves it"). It is not yet tested on a real rover: the Stage 5 book test and the Stage 7 edge turn-aways check it.
- **Wi-Fi start.** WPA2 from the first beacon is compile-checked only. At start-up your phone should list only Pip-DR1, with a padlock (password needed). An open network named ESP_ plus letters: stop, switch Pip off and do not use it until the firmware is fixed.
- **Sizes.** Many sizes are Estimates. Your power bank is not measured yet: the design allows up to 72 x 26 x 145 mm and 260 g; Stage 0 measures it.
- **Delivery.** Delivery times are the shops' own (Unverified). The AliExpress delivery is an allowance (Unverified).
- **Stock.** The caster may sell out (The Pi Hut showed 3 left on 2026-11-30). If it has, use fallback f6-caster.
- **Camera set.** Seller risk: 2 sold in about a year, no rating, store not named on the card. The camera is not critical: Pip is finished without it, so a slow or failed parcel only delays the video. Clone board: the module is marked "DM ESP32-S" (Ai-Thinker layout, Ai-Thinker FCC ID printed) and the USB chip is CH340C, not the CH340G of the title. Same pin map and the same CH340 driver: no design change.

## 5. Known limits

- Manual reverse only backs Pip along the straight line it just drove, at most 100 mm. Just after a turn the page says drive forward first. This closes the reverse band (65-75 deg off an edge) where no sensor sees the edge before a wheel.
- A front sensor that sees an edge while Pip backs up stops Pip at once (sad face, STUCK). A dark mark or a black cable under a front sensor does the same: lift Pip back onto the desk.
- Explore escapes still back up straight after a front edge, only while the rear sensor sees floor (model: no falls).
- With a sensor flickering right at the lip, a head-on escape may back up less than its full distance. It errs on the stopping side.
- The M3 kit has only M3 x 6 screws: bracket ear + 3 mm plate + nut may be too long for them. Check on arrival (Stage 2 step 3): if the nut will not start, fix the bracket with an M-F standoff from the kit as a nut on top, or buy longer M3 screws (a few pence).
- Guide pages: stage 0 may not fit one A4 page (about 6 mm over at the densest layout); stage 3 may not fit one A4 page (about 7 mm over at the densest layout); pages close to full (estimate): stage-0 98 %, stage-3 98 %. The print check confirms each stage fits one A4 page.
- The PDF pages are 594.96 x 841.92 pt (A4 is 595.28 x 841.89 pt). Print the template at 100 % / Actual size and measure its 100 mm bar.
- File sizes: Build-Guide.html 18.7 MB and Build-Guide.pdf 10.4 MB (the 3D figures). Both open offline.
- A USB-C second output (one USB-A + one USB-C): the core list is unchanged; for the camera add-on buy a USB-C to micro-USB lead (at least 50 cm, data lines) instead of cam-lead. No such lead is in the checked records yet: check that the listing states data lines and at least 50 cm before you order it.
- Fallback f5 (for "Stage 3: the bank switches itself off when Pip is switched on (inrush into the two 1000 uF caps)") uses a 470 uF pack whose listing has not been checked yet: check its rating against the listing before you buy it.
- Minor wording: the map names the beeper holes (f13, f11) but has no "BUZZ" row label; the goods-in line does not say the beeper fits either way round.

