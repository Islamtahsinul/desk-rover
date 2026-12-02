// pip_secrets_gate.h - shared by every Pip sketch that uses Wi-Fi.
// Source: firmware/common/pip_secrets_gate.h (copies in the sketch folders are made by scripts/gen-pins.mjs).
// The build stops here until secrets.h exists in the sketch folder and holds an 8-63 character password.
// WPA2 is the only gate to Pip: there is no other login, so the password matters.
#pragma once
#include "pip_config.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Pip: secrets.h is missing. In this sketch folder copy secrets.example.h to secrets.h, then type your own Pip password (8-63 characters) between the quotes. See docs/IDE-Settings.md."
#endif

#ifndef PIP_AP_PASSPHRASE
#error "Pip: secrets.h must define PIP_AP_PASSPHRASE. Copy secrets.example.h to secrets.h and type your password between the quotes."
#endif

namespace pip_secret_check {
constexpr bool printable(const char* s) { return *s == 0 || (*s >= 32 && *s <= 126 && printable(s + 1)); }
constexpr bool allSame(const char* s, char c) { return *s == 0 || (*s == c && allSame(s + 1, c)); }
}  // namespace pip_secret_check

static_assert(sizeof(PIP_AP_PASSPHRASE) - 1 >= PIP_SECRET_MIN_LEN, "Pip: type your password in secrets.h - at least 8 characters (WPA2 rule).");
static_assert(sizeof(PIP_AP_PASSPHRASE) - 1 <= PIP_SECRET_MAX_LEN, "Pip: the password in secrets.h is too long - at most 63 characters (WPA2 rule).");
static_assert(pip_secret_check::printable(PIP_AP_PASSPHRASE), "Pip: use plain letters, numbers and keyboard symbols in the password.");
static_assert(sizeof(PIP_AP_PASSPHRASE) - 1 < PIP_SECRET_MIN_LEN || !pip_secret_check::allSame(PIP_AP_PASSPHRASE, PIP_AP_PASSPHRASE[0]), "Pip: the password cannot be one character repeated.");
