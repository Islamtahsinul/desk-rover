# Pip 3D model (app/) - changelog

Newest first. The top entry's version must equal package.json, the lockfile and APP_VERSION in src/core/index.js
(test/core/release.test.js checks it).

## 0.2.0
- 2026-11-30, Fix: 3D app. The Rev C release: the real UI panels and the procedural part models
  (both 2026-11-30, app/CONTRACTS.md change log), plus these app fixes:
  - APP-002: while parts.json or tools.json is a draft (meta.status not "frozen") the cost panel opens with a "Wait"
    box in START-HERE's words, naming the lines on hold, and every shop link in a card has a "Wait: draft list"
    note next to it. Both come from the data and disappear once the list is frozen.
  - APP-003: without WebGL the keyboard still reaches the UI shortcuts (0-9, [ ], ?, Esc): core/input.js
    `routeKeys` is installed on the no-3D page too.
  - APP-004: hover follows a resting pointer: after a drawn frame in which the camera or the scene changed (view
    keys, Show me, stage, explode, isolate, X-ray, wheel zoom) the part under the pointer is picked again; after a
    drag it is picked where the button was let go.
  - APP-005: the card shows the price, its Verified/Unverified label, the date checked, the shop and the shop link
    straight under the part name; "What it does" and "Key spec" follow.
  - APP-006: presets frame Pip from their own side (views/camera-math.js `presetOrbit` fits every drawn part's box
    in perspective and centres it), so Pip fills about 74 % of the 3D view in its tighter direction (was 25-42 %).
  - APP-007: no text under 12 px at 1366 x 768 (cost-rule numbers 12.5 px, find numbers, tags, stage chips and
    the brand line 12 px; rule labels every 20 pounds on a long rule); long names wrap to two lines in the list.
  - APP-008: version 0.2.0 (this entry). test/browser/ui.mjs has 10 new checks for the fixes above.

## 0.1.0
- 2026-11-29: scaffold. Build (single-file Rover-3D.html with strict CSP and offline checks,
  data/*.json bundled at build time), node test harness, core modules (bus, state, data, coords, renderer, scene
  assembly, input, orbit view, test API window.__deskRover), app/CONTRACTS.md for the geometry and UI code, and a
  placeholder scene (each on-rover part drawn as a box at its design.json position; one placeholder tube per wire).
- The data frame (+X right, +Y up, +Z forward) is left-handed; core draws it under a root mirrored in X so Pip is
  not shown as a mirror image (CONTRACTS.md section 1.2).
