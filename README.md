<p align="center">
  <a href="https://varifocal.github.io/projects/android/a12s/kernels/">
    <img src="./.github/readme-card.svg" width="100%" alt="vmuru-module" />
  </a>
</p>

# Vmuru Tuner

KernelSU WebUI for tuning the Vmuru kernel on the Galaxy A12s and M12 (`SM-A127F` / `SM-M127F`, Exynos 850).

## What changed in 2.4

The WebUI now runs in Expressive motion by default without burning CPU while idle. Previous builds kept four wavy SVG meters redrawing every frame in JavaScript and ran `getBoundingClientRect()` loops on every tap, which felt sluggish on Cortex-A55 cores. Motion now relies on CSS spring transitions, and wavy meters only redraw when a value changes.

All button groups, connected segments, quick chips, dock actions, and bottom navigation tabs expand on hover or press and push adjacent items aside on the spatial spring.

Sliders are much harder to misclick on a phone:
- Every numeric and frequency slider has flanking `−` and `+` buttons for single-step taps.
- Vertical touch scrolling over a slider restores its pre-touch value instead of jumping the handle.
- Frequency bounds replace the old overlapping dual-thumb slider with a visual range bar and separate Min/Max steppers.

Color roles were split out of the old single-hue dark-red wash onto a neutral dark surface (`#111318`) with separate accents per subsystem: coral for primary actions, indigo for CPU and navigation, mint-teal for GPU and cool thermals, amber for warm states and memory bus, and violet for Smart Thermal.

## Smart thermal (2.3+)

- Toggle `/sys/module/vmuru_thermal/parameters/enabled` and switch between **Cool**, **Balanced**, and **Performance** thermal profiles in the System tab.
- Live status shows the current `vmuru_thermal` stage (`Burst`, `Stock peak`, `Sustained`, `Hot`, `Thermal guard`) in the hero header.
- `service.sh` and the Eco / Balanced / Perf / Gaming presets match the updated Vmuru defaults (`6000 µs` schedutil down delay, `598 MHz` Mali high-speed clock at `75%` load, `delay=1`, `50 ms` autosuspend).

## Install

Zip the repository contents at the archive root and flash via **Modules → Install from storage** in KernelSU or SukiSU. On KernelSU builds with hot install (`KSU_HAS_HOT_INSTALL`), updates apply immediately with no reboot while preserving your saved `config.sh`. Tap **WebUI** to tune or **Action** to re-apply your profile live.

To preview in a desktop or phone browser without root, serve `webroot/` and open `index.html?demo`.

## Files

```
module.prop   customize.sh   apply.sh   service.sh   action.sh   README.md
webroot/
  index.html            shell and inline SVG icons
  css/system.css        M3 Expressive tokens, springs, and button groups
  css/app.css           tuner layout, steppers, frequency bounds, and toolbar
  js/ui.js              motion toggle, ripples, shape morphs, on-demand wavy meters
  js/bridge.js          batched ksu.exec root bridge and demo device
  js/app.js             knob schema, scroll-guarded sliders, apply/save logic
  js/shapes.js          Material shape paths (Apache-2.0, material-shapes-ts)
  fonts/                Google Sans Flex (OFL)
```

Module code © 2026 Varifocal, AGPL-3.0-or-later.
