<p align="center">
  <a href="https://varifocal.github.io/projects/android/a12s/kernels/">
    <img src="./.github/readme-card.svg" width="100%" alt="Vmuru Tuner Module" />
  </a>
</p>

# Vmuru Tuner (KernelSU module)

Material 3 Expressive WebUI for tuning the Vmuru kernel on the Galaxy A12s
(`a12s` / Exynos 850 / SM-A127F). Design system, springs, shapes, ripples, wavy
progress and loading indicator are taken from [varifocal.github.io](https://varifocal.github.io).

## What's in 2.1
- Six tabs behind a floating toolbar: **Live, CPU, GPU, Memory, System, Console**. Built for phones first.
- Live status: thermal hero, 4 temperature tiles with wavy meters, 4 clock tiles with sparklines, RAM and swap.
- Profiles (Eco / Balanced / Perf / Gaming) that apply instantly and highlight themselves; "Custom" when values deviate.
- Dual-handle range sliders for CPU, GPU, MIF and INT bounds, expressive sliders, switch, chip groups.
- Unsaved-change dock: **Discard / Apply / Save**. Every write is verified by reading the value back.
- Boot profile card (save, view, delete). Double-tap the header to save.
- Device info dialog (tap the logo). Motion scheme toggle: Expressive / Standard / Lite / Auto.
- Inline SVG icons and Material shapes. No icon font, no `clip-path: shape()`, runs on older WebViews.

## Fixed from 2.0
- `$$` was never defined, so profiles, the raw console and double-tap save never worked.
- No Save button existed. Added, with a persisted boot profile.
- Min/max frequency writes failed when the new min was above the old max (and vice versa). Now written max, min, max.
- GPU clocks listed in MHz were written into a kHz node. Units are detected and scaled.
- ~60 separate root spawns on load and 8 every 2 s. Now one batched read, one batched write, one stats script.
- Missing sysfs nodes (for example schedutil limits under another governor) are shown as unavailable instead of silently empty.
- Controls no longer sit under the sticky bar; safe-area and KernelSU window insets are respected.

## Install
Zip with contents at the root, then **Modules → Install from storage** in KernelSU / SukiSU, reboot.
The **WebUI** button appears on the module card.

## Preview in a browser
Serve `webroot/` and open `index.html?demo` for simulated data.

## Layout
```
module.prop   service.sh   README.md
webroot/
  index.html            shell + SVG icon sprite
  css/system.css        tokens, base, components (from varifocal.github.io)
  css/app.css           tuner layout and controls
  js/ui.js              springs, shape morphs, ripple, wavy, loading indicator
  js/bridge.js          ksu.exec bridge (batched) + demo device
  js/app.js             knob schema, panels, apply/save logic
  js/shapes.js          Material shape data (Apache-2.0, material-shapes-ts)
  fonts/                Google Sans Flex (OFL)
```

Module code © 2026 Varifocal, AGPL-3.0-or-later.
