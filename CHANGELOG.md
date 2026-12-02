# Changelog

Pip (DR-1) desk rover. Made by `node scripts/gen-release-docs.mjs` from the data and the release checks.

## 1.0.0 - 2026-11-29

First public release (build pack 1.0.0). Design Rev C of 2026-11-30; release checks re-run on 2026-12-02.

### In this release

- START-HERE.html, Build-Guide.html and Build-Guide.pdf (35 A4 pages, 10 stages), Rover-3D.html (3D model 0.2.0), Shopping-List.csv.
- firmware/: 10 sketches for Arduino IDE 2 (pip-body for Pip's brain, pip-cam-planc for the camera add-on, pip-bench and the bring-up sketches).
- templates/chassis-template.pdf (1:1), docs/Release-Note.md, SHA256SUMS.

### Design decisions (Rev C, 2026-11-30)

- Parts design budget £60 including delivery for the core rover; the Verified 3-shop basket kept (AliExpress, Kitronik, The Pi Hut). Core £57.42.
- Brain: an ESP32-S3-DevKitC-1 (not included in the price) in every stage.
- Camera add-on: AI-Thinker ESP32-CAM on its MB board, video only, on the bank's second port: a separate list (£12.46).
- Soldering kit: fixed 30 W UK-plug iron with a stand (Kitronik starter kit), or any fixed-temperature 25-40 W iron with a stand from a UK seller.

### Fixed before release

Testing found 57 issues: 4 blocker, 19 major, 34 minor. Status at release:
- blocker: 3 fixed, 1 fixed with a follow-up open, 0 partly fixed, 0 deferred.
- major: 16 fixed, 3 fixed with a follow-up open, 0 partly fixed, 0 deferred.
- minor: 30 fixed, 2 fixed with a follow-up open, 1 partly fixed, 1 deferred.

As first reported, with the figures of the day they were found (today's figures are in docs/Release-Note.md).

Blockers:
- ELEC-01: One loose motor-input jumper turns 'brake' into full power on that wheel, and nothing in firmware can stop it.
- ELEC-02: A front edge seen while reversing starts an escape that reverses Pip further over the edge.
- ELEC-03: Manual reverse 15-25 deg off parallel to an edge drops a wheel before any sensor reads CLIFF.
- USER-01: You cannot order yet: the list is a draft with the caster on hold, while the price needs the sale.

Majors:
- ELEC-04: Stage 3 joins the brain's 3V3 pin to the + rail before the first powered check, so a misplaced 5 V pigtail can destroy the DevKitC-1.
- ELEC-05: No step sets or checks the wheel directions before the first drive, but the edge logic depends on them.
- USER-02: ToF tilt instruction points Pip's nose down, not up.
- USER-03: After Stage 3 the guide never tells you to move the ARM wire to ARMED.
- USER-04: 'Switch ON' steps never say to plug the power lead back into the bank.
- USER-05: Pigtails are on the parts lists but never explained.
- USER-06: Three STOP boxes need three or four hands, and 'meter the star' has no probe point.
- USER-07: Stage 9 balance test cannot be done as written, and the 'front spacer' does not exist.
- USER-08: Pip runs on the desk at Stage 7, before the phone fail-safes and the safety checklist are tested.
- USER-09: 'Pins pointing UP' solders the ToF header on the wrong side.
- USER-10: No spare plywood: one cutting mistake means a new order with GBP 9.36 delivery.
- USER-11: START-HERE's GBP 56.03 hides two conditions: sale prices and the Kitronik tools order.
- USER-12: Shopping-List.csv is full of internal engineering notes and confusing totals.
- USER-13: 'Changes you agreed' says the builder agreed to the bigger, heavier rover.
- USER-14: Stage 0 bank check has no branch for a USB-C second output or a shared 2 A.
- APP-001: OLED pins are mirrored in X, so the 3D model wires the OLED the wrong way round for the bought module.
- APP-002: No draft / wait notice in the 3D model while parts.json is a draft (START-HERE says wait before you pay).
- BUY-01: Sale prices: if the AliExpress sale ends before the frozen list, the core is about GBP 68.78, GBP 8.78 over the GBP 60 cap.
- BUY-02: Caster pihut-013 (critical, on order hold) shows 'Only 3 units left' at The Pi Hut; its backup needs new design data.

Minors: 34.

### Release work

- R1: the firmware coasts on every stop and drives in fast decay (ELEC-01); manual reverse only retraces the straight path just driven (ELEC-03).
- R2: one design generator of record; reader-facing texts without internal record ids; the front-edge-while-backing rule in the design data.
- R3: START-HERE adds the sale warning, the one-Kitronik-order rule, what to copy to your computer, the from-home items and where to get help.
- R4: the guide's hero figure is no longer over-zoomed.
- R5: guide words for the coast stop, the reverse rule and STUCK.
- R6: the order page no longer shows a fixed AliExpress arrival date.
- R7: a security sweep of firmware/ and app/ (scripts/check-security.mjs).

### Known limits

- No hardware test yet; Estimates are labelled. See docs/Release-Note.md, sections 4 and 5.

