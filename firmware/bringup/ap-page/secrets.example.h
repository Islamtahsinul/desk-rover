// secrets.example.h - Pip (DR-1) Wi-Fi password template.
//
// How to set your Pip password (once per sketch folder that has this file):
//   1. In the sketch folder, make a COPY of this file and name the copy:  secrets.h
//   2. Open secrets.h and type your own Pip password between the two quote marks below.
//      8 to 63 characters. Letters, numbers and simple symbols. Not your home Wi-Fi password.
//   3. Use the SAME password in every sketch folder (pip-body, pip-bench, pip-cam-planc, ap-page):
//      the camera add-on (pip-cam-planc) joins Pip's Wi-Fi with it.
//
// secrets.h is ignored by git (firmware/.gitignore). Never share, upload or e-mail it.
// Keep THIS file as it is: with the quotes empty the build stops and tells you to make secrets.h.
#pragma once

#define PIP_AP_PASSPHRASE ""
