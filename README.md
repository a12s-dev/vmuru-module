<p align="center">
  <a href="https://varifocal.github.io/projects/android/a12s/kernels/">
    <img src="./.github/readme-card.svg" width="100%" alt="vmuru-module" />
  </a>
</p>

# Vmuru Tuner

KernelSU WebUI for tuning the Vmuru kernel on the Galaxy A12s and M12 (`SM-A127F` / `SM-M127F`, Exynos 850).

## What changed in 3.0

The WebUI has been completely rebuilt from scratch using authentic **AOSP Material 3 (Android 16/17 Settings & SystemUI)** components and stripped of all heavy website CSS, spinning decorative SVG blobs, morphing shapes, and JavaScript animation loops:

- **Half the code, zero idle overhead:** Replaced ~231 KB of CSS/JS (`system.css`, `app.css`, `shapes.js`, `ui.js`) with a single `aosp.css` stylesheet, pure-CSS GPU-accelerated linear meters, zero background `requestAnimationFrame` loops, zero tap-time DOM ripple injection, and tab-aware polling that pauses automatically when inactive.
- **Authentic AOSP Settings layout:** Android 16 grouped preference cards (`20px`/`4px` nested corners), calm AOSP neutral dark & light themes with a Top App Bar toggle, clean 5-tab M3 Bottom Navigation Bar (`Status`, `CPU`, `GPU`, `Memory`, `System`), and a dedicated Root Console sub-page in the Top App Bar.
- **Crisp AOSP controls:** Native M3 Switch with check thumb, thick-track AOSP sliders with `−`/`+` precision steppers and vertical touch scroll-guard, wrapping FilterChips for long governor lists, connected segmented controls for presets/profiles, and a docked unapplied-changes bar (`Discard` / `Apply` / `Save`) that never overlaps content.
- **Live Camera TDNR switch:** Reads `persist.vendor.vmuru.tdnr` directly so the System tab shows and toggles its actual state.

## Smart thermal (2.3+)

- Toggle `/sys/module/vmuru_thermal/parameters/enabled` and switch between **Cool**, **Balanced**, and **Performance** thermal profiles in the System tab.
- Live status shows the current `vmuru_thermal` stage (`Burst`, `Stock peak`, `Sustained`, `Hot`, `Thermal guard`) in the Status header.
- `service.sh` and the Eco / Balanced / Perf / Gaming presets match the Vmuru defaults (`6000 µs` schedutil down delay, `598 MHz` Mali high-speed clock at `75%` load, `delay=1`, `50 ms` autosuspend).

## Install

Zip the repository contents at the archive root and flash via **Modules → Install from storage** in KernelSU or SukiSU. On KernelSU builds with hot install (`KSU_HAS_HOT_INSTALL`), updates apply immediately with no reboot while preserving your saved `config.sh`. Tap **WebUI** to tune or **Action** to re-apply your profile live.

To preview in a desktop or phone browser without root, serve `webroot/` and open `index.html?demo`.

## Files

```
module.prop   customize.sh   apply.sh   service.sh   action.sh   README.md
webroot/
  index.html            AOSP shell and inline Material SVG symbols
  css/aosp.css          AOSP Material 3 dark/light tokens, SettingsLib groups, controls
  js/bridge.js          batched ksu.exec root bridge and demo device
  js/app.js             knob schema, scroll-guarded sliders, telemetry, apply/save logic
  fonts/                Google Sans Flex (OFL)
  img/                  module icon
```

Module code © 2026 Varifocal, AGPL-3.0-or-later.
