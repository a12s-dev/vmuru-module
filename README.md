<p align="center">
  <a href="https://varifocal.github.io/projects/android/a12s/kernels/">
    <img src="./.github/readme-card.svg" width="100%" alt="vmuru-module" />
  </a>
</p>

# Vmuru Tuner (KernelSU module)

Material 3 Expressive WebUI for tuning the Vmuru kernel on the Galaxy A12s and M12 (`SM-A127F` / `SM-M127F`, Exynos 850). Design tokens, springs, shapes, ripples, wavy progress, and loading indicators come from [varifocal.github.io](https://varifocal.github.io).

## What's new in 2.3
- **Smart thermal guard**: toggle `/sys/module/vmuru_thermal/parameters/enabled` and switch between **Cool**, **Balanced**, and **Performance** thermal profiles directly from the System tab.
- **Live thermal stage**: the Live hero shows the active `vmuru_thermal` stage (`Burst`, `Stock peak`, `Sustained`, `Hot`, `Thermal guard`) alongside sensor temperatures and clocks.
- **Rebalanced presets & boot defaults**: `service.sh` and the Eco / Balanced / Perf / Gaming presets now match the updated Vmuru schedutil drop-down cadence (`6000 µs`), Mali-G52 high-speed ramp (`598 MHz @ 75%`, delay `1`, autosuspend `50 ms`), and adaptive thermal ceilings so sustained gaming holds steady clocks without overheating.

## Features
- Six tabs behind a floating toolbar: **Live, CPU, GPU, Memory, System, Console**.
- Live status: thermal hero, 4 temperature tiles with wavy meters, 4 clock tiles with sparklines, RAM and swap.
- Profiles (Eco / Balanced / Perf / Gaming) that apply immediately and highlight themselves; shows "Custom" when values deviate.
- Dual-handle range sliders for CPU, GPU, MIF, and INT bounds, expressive sliders, switches, and chip groups.
- Unsaved-change dock (**Discard / Apply / Save**) with read-back verification on every write.
- Boot profile card (save, view, delete). Double-tap the header to save.
- Auto-detected speaker amp gain (`SMA1303` on A12s, `AW8896` on M12), mic ADC gain (`AUD3004X`), and camera TDNR toggle.

## Install
Zip with contents at the root, then **Modules → Install from storage** in KernelSU / SukiSU and reboot. The **WebUI** button appears on the module card.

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
