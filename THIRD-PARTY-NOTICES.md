# Third-party notices

Pip's own files (guide, data, firmware, 3D model source, templates) are under the MIT licence in `LICENSE`.
These pieces come from other people:

## three.js (bundled inside `Rover-3D.html`)

- Version 0.187.0, https://threejs.org/
- Licence: MIT (`Rover-3D.html` keeps its copyright line at the end of the script):

```
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## ESP32-CAM pin map (`firmware/common/pip_cam_pins.h` and its copies)

- The AI-Thinker ESP32-CAM pin numbers match Espressif's `camera_pins.h` from the
  arduino-esp32 CameraWebServer example: https://github.com/espressif/arduino-esp32
  (pin assignments are hardware facts; credit to Espressif).

## Arduino libraries (not included; installed by you)

`firmware/toolchain.json` lists the Arduino core and libraries the sketches are built with. They are
downloaded by Arduino IDE / arduino-cli under their own licences and are not part of this repository.

## Shops and products

Shop names, product names and links in the shopping list are there so you can find the parts. They
belong to their owners; this project isn't connected with any shop. Prices were checked on
29-30 November 2026 and will change.
