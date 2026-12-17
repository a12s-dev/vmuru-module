/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Copyright (C) 2026 Varifocal. Licensed under the GNU AGPL v3.0 or later. See LICENSE.
 *
 * Lightweight Material 3 Expressive runtime.
 * Keeps idle CPU near zero on Exynos 850 WebViews by delegating button
 * expand-and-push springs to GPU-composited CSS transitions and redrawing
 * wavy meters only when values change.
 */
(function () {
  'use strict';

  const root = document.documentElement;
  const SH = window.VM_SHAPES || { paths: {}, morph: {} };
  const lite = () => root.dataset.motion === 'lite' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  /* icons */
  function icon(name, cls, size) {
    return (
      '<svg class="icon' + (cls ? ' ' + cls : '') + '"' + (size ? ' style="--icon-size:' + size + 'px"' : '') +
      ' aria-hidden="true" focusable="false"><use href="#i-' + name + '"/></svg>'
    );
  }

  /* springs */
  function springAt(sp, t) {
    const z = sp.dampingRatio, w0 = Math.sqrt(sp.stiffness);
    if (t <= 0) return 0;
    if (z < 1) {
      const wd = w0 * Math.sqrt(1 - z * z);
      return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
    }
    return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  }
  const SPATIAL = { stiffness: 380, dampingRatio: 0.8 };
  const FAST = { stiffness: 800, dampingRatio: 0.6 };

  /* motion scheme */
  const motion = {
    order: ['expressive', 'standard', 'lite'],
    labels: { expressive: 'Expressive', standard: 'Standard', lite: 'Off' },
    icons: { expressive: 'sparkle', standard: 'bolt', lite: 'motion-off' },
    pref() {
      const raw = root.dataset.motionPref;
      const p = raw === 'full' ? 'expressive' : raw;
      return motion.order.includes(p) ? p : 'expressive';
    },
    apply(pref) {
      root.dataset.motionPref = pref;
      root.dataset.motion = pref;
      try { localStorage.setItem('motion', pref); } catch (e) {}
      document.querySelectorAll('[data-motion-toggle]').forEach((b) => {
        b.dataset.scheme = pref;
        b.classList.toggle('square', pref === 'lite');
        b.setAttribute('aria-pressed', pref !== 'lite' ? 'true' : 'false');
        const l = b.querySelector('[data-motion-label]');
        if (l) l.textContent = motion.labels[pref];
        const i = b.querySelector('[data-motion-icon]');
        if (i) i.innerHTML = '<use href="#i-' + motion.icons[pref] + '"/>';
        b.title = 'Motion: ' + motion.labels[pref] + ' (tap to switch)';
      });
      document.dispatchEvent(new CustomEvent('vm:motion', { detail: root.dataset.motion }));
    },
    init() {
      motion.apply(motion.pref());
      document.querySelectorAll('[data-motion-toggle]').forEach((b) =>
        b.addEventListener('click', () => motion.apply(motion.order[(motion.order.indexOf(motion.pref()) + 1) % motion.order.length])),
      );
    },
  };

  /* shape morphing */
  function cubicsPath(c) {
    let d = 'M' + c[0] / 1000 + ' ' + c[1] / 1000;
    for (let i = 0; i < c.length; i += 8) {
      d += 'C' + c[i + 2] / 1000 + ' ' + c[i + 3] / 1000 + ' ' + c[i + 4] / 1000 + ' ' + c[i + 5] / 1000 + ' ' + c[i + 6] / 1000 + ' ' + c[i + 7] / 1000;
    }
    return d + 'Z';
  }
  const r4 = (n) => Math.round(n * 10000) / 10000;
  function morphPath(pair, p) {
    const m = SH.morph[pair];
    if (!m) return '';
    const a = m[0], b = m[1];
    let d = 'M' + r4((a[0] + (b[0] - a[0]) * p) / 1000) + ' ' + r4((a[1] + (b[1] - a[1]) * p) / 1000);
    for (let i = 0; i < a.length; i += 8) {
      d += 'C';
      for (let k = 2; k < 8; k++) d += r4((a[i + k] + (b[i + k] - a[i + k]) * p) / 1000) + (k < 7 ? ' ' : '');
    }
    return d + 'Z';
  }

  function shapeIcon(pair, glyph, opts) {
    opts = opts || {};
    const start = SH.morph[pair] ? cubicsPath(SH.morph[pair][0]) : '';
    return (
      '<span class="shape-icon' + (opts.cls ? ' ' + opts.cls : '') + '" data-morph="' + pair + '" style="' +
      (opts.size ? '--shape-icon-size:' + opts.size + 'px;' : '') + (opts.spin ? '--spin:' + opts.spin + 's;' : '') +
      '--i:' + (opts.i || 0) + '"' + (opts.alive ? ' data-alive' : '') + ' aria-hidden="true">' +
      '<svg class="shape-bg" viewBox="0 0 1 1"><path d="' + start + '"/></svg>' + (glyph ? icon(glyph) : '') + '</span>'
    );
  }
  function decor(name, cls) {
    return '<svg class="decor ' + (cls || '') + '" viewBox="0 0 1 1" aria-hidden="true"><path d="' + (SH.paths[name] || '') + '"/></svg>';
  }

  const morphState = new WeakMap();
  function morphTo(shapeEl, target) {
    const path = shapeEl.querySelector('.shape-bg path');
    const pair = shapeEl.dataset.morph;
    if (!path || !SH.morph[pair]) return;
    let st = morphState.get(shapeEl);
    if (!st) { st = { p: 0, from: 0, to: 0, t0: 0, raf: 0 }; morphState.set(shapeEl, st); }
    if (st.to === target) return;
    if (lite()) { st.p = st.to = target; path.setAttribute('d', morphPath(pair, target)); return; }
    st.from = st.p; st.to = target; st.t0 = performance.now();
    if (st.raf) return;
    const tick = (now) => {
      const elapsed = (now - st.t0) / 1000;
      const s = springAt(SPATIAL, elapsed);
      st.p = st.from + (st.to - st.from) * s;
      path.setAttribute('d', morphPath(pair, st.p));
      if (elapsed < 0.55) st.raf = requestAnimationFrame(tick);
      else { st.raf = 0; st.p = st.to; path.setAttribute('d', morphPath(pair, st.p)); }
    };
    st.raf = requestAnimationFrame(tick);
  }
  function setHostMorph(host, on) {
    host.toggleAttribute('data-open', on);
    host.querySelectorAll('.shape-icon[data-morph]').forEach((s) => morphTo(s, on ? 1 : 0));
  }
  function initMorphHosts() {
    const hold = new WeakMap();
    const host = (e) => (e.target.closest ? e.target.closest('.morph-host') : null);
    const on = (h) => { clearTimeout(hold.get(h)); h.querySelectorAll('.shape-icon[data-morph]').forEach((s) => morphTo(s, 1)); };
    const off = (h) => { if (h.hasAttribute('data-open')) return; h.querySelectorAll('.shape-icon[data-morph]').forEach((s) => morphTo(s, 0)); };
    document.addEventListener('pointerover', (e) => { const h = host(e); if (h && e.pointerType === 'mouse') on(h); }, { passive: true });
    document.addEventListener('pointerout', (e) => { const h = host(e); if (h && e.pointerType === 'mouse' && !h.contains(e.relatedTarget)) off(h); }, { passive: true });
    document.addEventListener('pointerdown', (e) => {
      const h = host(e); if (!h || e.pointerType === 'mouse') return;
      on(h);
      hold.set(h, setTimeout(() => off(h), 600));
    }, { passive: true });
  }
  function hydrate(scope) {
    (scope || document).querySelectorAll('.shape-icon[data-morph]').forEach((s) => {
      const p = s.querySelector('.shape-bg path');
      if (p && !p.getAttribute('d') && SH.morph[s.dataset.morph]) p.setAttribute('d', cubicsPath(SH.morph[s.dataset.morph][0]));
    });
  }

  /* lightweight pointer-origin ripple + touch press-hold state for CSS expand-and-push */
  const RIPPLE = '.btn, .state, .segment, .list-row, .icon-btn, .chip-btn, .step-btn, .floating-toolbar .item';
  function layer(host) {
    let l = host.querySelector(':scope > .vf-ripple-layer');
    if (!l) { l = document.createElement('span'); l.className = 'vf-ripple-layer'; l.setAttribute('aria-hidden', 'true'); host.prepend(l); }
    return l;
  }
  function initRipples() {
    document.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      const t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest('input[type=range], input[type=text], input[type=number], select, textarea, pre')) return;
      const rh = t.closest(RIPPLE);
      if (!rh || rh.disabled || rh.getAttribute('aria-disabled') === 'true') return;

      // Mark pressed state briefly so quick taps still show the full M3E expand-and-push spring.
      const downAt = performance.now();
      rh.setAttribute('data-pressed', '');
      const clearPress = () => {
        removeEventListener('pointerup', clearPress);
        removeEventListener('pointercancel', clearPress);
        const rem = Math.max(0, 110 - (performance.now() - downAt));
        if (rem) setTimeout(() => rh.removeAttribute('data-pressed'), rem);
        else rh.removeAttribute('data-pressed');
      };
      addEventListener('pointerup', clearPress, { passive: true });
      addEventListener('pointercancel', clearPress, { passive: true });

      if (lite() || rh.hasAttribute('data-no-ripple')) return;
      const rr = rh.getBoundingClientRect();
      if (rr.width <= 0 || rr.height <= 0) return;
      const x = ev.clientX - rr.left, y = ev.clientY - rr.top;
      const d = Math.hypot(Math.max(x, rr.width - x), Math.max(y, rr.height - y)) * 2;
      const wave = document.createElement('span');
      wave.className = 'vf-ripple-wave';
      wave.style.cssText = 'width:' + d + 'px;height:' + d + 'px;left:' + (x - d / 2) + 'px;top:' + (y - d / 2) + 'px';
      layer(rh).append(wave);
      requestAnimationFrame(() => { wave.dataset.active = ''; });
      let released = false;
      const rel = () => {
        if (released) return; released = true;
        wave.dataset.fade = '';
        wave.addEventListener('transitionend', () => wave.remove(), { once: true });
        setTimeout(() => wave.remove(), 420);
        removeEventListener('pointerup', rel); removeEventListener('pointercancel', rel);
      };
      addEventListener('pointerup', rel, { passive: true });
      addEventListener('pointercancel', rel, { passive: true });
      rh.addEventListener('pointerleave', rel, { once: true, passive: true });
    }, { passive: true });
  }

  /* wavy progress (on-demand redraws, zero idle 60fps burn) */
  const H = 12, CY = H / 2;
  const bars = new Set();
  let wraf = 0, wlast = 0;
  const smooth = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
  const easeInOut = (t) => { const u = clamp01(t); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };
  const easeOut = (t) => 1 - Math.pow(1 - clamp01(t), 3);
  const win = (t, a, b) => clamp01((t - a) / (b - a));

  function wave(parts, x0, x1, amp, wl, phase) {
    const len = x1 - x0;
    if (len < 0.5) return;
    if (amp < 0.08) { parts.push('M' + x0.toFixed(1) + ' ' + CY + ' L' + x1.toFixed(1) + ' ' + CY); return; }
    const k = (Math.PI * 2) / wl, step = wl / 4;
    const yAt = (x) => CY + Math.sin((x - phase) * k) * amp;
    const dyAt = (x) => Math.cos((x - phase) * k) * amp * k;
    let x = x0, y = yAt(x), dy = dyAt(x);
    parts.push('M' + x.toFixed(1) + ' ' + y.toFixed(1));
    while (x < x1 - 0.01) {
      const nx = Math.min(x + step, x1), h = nx - x, ny = yAt(nx), ndy = dyAt(nx);
      parts.push('C' + (x + h / 3).toFixed(1) + ' ' + (y + (h / 3) * dy).toFixed(1) + ',' + (nx - h / 3).toFixed(1) + ' ' + (ny - (h / 3) * ndy).toFixed(1) + ',' + nx.toFixed(1) + ' ' + ny.toFixed(1));
      x = nx; y = ny; dy = ndy;
    }
  }
  const flat = (parts, x0, x1) => { if (x1 - x0 >= 0.5) parts.push('M' + x0.toFixed(1) + ' ' + CY + ' L' + x1.toFixed(1) + ' ' + CY); };

  function draw(b) {
    const w = b.width;
    if (w <= 4) return;
    const stroke = b.compact ? 3 : 3.8, pad = stroke / 2 + 1, left = pad, right = w - pad, span = Math.max(0, right - left);
    const gap = stroke + 5, wl = b.compact ? 34 : 38, base = b.compact ? 2.4 : 3.0;
    const act = [], trk = [];
    if (b.mode === 'indeterminate') {
      const t = b.indet, segs = [];
      const h1 = easeOut(win(t, 0, 0.56)), t1 = easeInOut(win(t, 0.16, 0.74));
      if (h1 - t1 > 0.01) segs.push([left + t1 * span, left + h1 * span]);
      const h2 = easeOut(win(t, 0.52, 0.94)), t2 = easeInOut(win(t, 0.66, 1));
      if (h2 - t2 > 0.01) segs.push([left + t2 * span, left + h2 * span]);
      segs.sort((a, c) => a[0] - c[0]);
      let cur = left;
      for (const s of segs) {
        if (s[0] - gap > cur) flat(trk, cur, s[0] - gap);
        wave(act, s[0], s[1], base * smooth(0, 26, s[1] - s[0]), wl, b.phase);
        cur = Math.max(cur, s[1] + gap);
      }
      if (right > cur) flat(trk, cur, right);
    } else {
      const p = clamp01(b.current), end = left + p * span;
      const amp = base * smooth(0, 0.07, p) * (1 - smooth(0.93, 1, p));
      if (p > 0.002) {
        wave(act, left, end, amp, wl, b.phase);
        if (right > end + gap) flat(trk, end + gap, right);
      } else flat(trk, left, right);
    }
    b.track.setAttribute('d', trk.join(' '));
    b.active.setAttribute('d', act.join(' '));
    b.dirty = false;
  }
  function rendered(el) { return el.isConnected && !el.closest('[hidden]') && el.getClientRects().length > 0; }
  function wavyStep(ts) {
    wraf = 0;
    if (document.visibilityState === 'hidden') { wlast = 0; return; }
    const dt = wlast ? Math.min(0.05, (ts - wlast) / 1000) : 1 / 60;
    wlast = ts;
    const l = lite();
    let go = false;
    for (const b of bars) {
      if (!b.el.isConnected) { bars.delete(b); continue; }
      if (!b.visible || !rendered(b.el)) continue;
      if (b.width <= 4) {
        const r = b.el.getBoundingClientRect();
        if (r.width > 4) { b.width = r.width; b.svg.setAttribute('viewBox', '0 0 ' + r.width.toFixed(1) + ' ' + H); } else continue;
      }
      if (b.mode === 'indeterminate') {
        if (!root.hasAttribute('data-busy')) continue;
        b.indet = (b.indet + dt / (l ? 3.0 : 1.75)) % 1;
        if (!l) b.phase = (b.phase + 40 * dt) % 4000;
        draw(b); go = true;
      } else {
        const diff = b.target - b.current;
        if (Math.abs(diff) > 0.001) {
          b.current += diff * (l ? 1 : 1 - Math.exp(-16 * dt));
          if (Math.abs(b.target - b.current) <= 0.001) b.current = b.target;
          b.phase = (b.phase + 18 * dt) % 4000;
          b.dirty = true;
        }
        if (b.dirty) { draw(b); go = go || Math.abs(b.target - b.current) > 0.001; }
      }
    }
    if (go) wraf = requestAnimationFrame(wavyStep);
  }
  function wakeWavy() { if (!wraf) { wlast = 0; wraf = requestAnimationFrame(wavyStep); } }
  const wobs = 'IntersectionObserver' in window ? new IntersectionObserver((es) => {
    es.forEach((e) => { const b = e.target.__wavy; if (b) { b.visible = e.isIntersecting; if (b.visible) { b.dirty = true; wakeWavy(); } } });
  }) : null;

  function wavyMarkup(mode, compact, label) {
    return '<div class="wavy-progress wavy-linear' + (compact ? ' compact' : '') + '" role="progressbar" aria-label="' + (label || 'Progress') + '" data-wavy="' + (mode || 'determinate') + '">' +
      '<svg class="wavy-canvas" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true"><path class="wavy-track"/><path class="wavy-active"/></svg></div>';
  }
  function wavyInit(el) {
    if (el.__wavy) return el.__wavy;
    const svg = el.querySelector('svg');
    const b = {
      el, svg, track: el.querySelector('.wavy-track'), active: el.querySelector('.wavy-active'),
      mode: el.dataset.wavy || 'determinate', compact: el.classList.contains('compact'),
      width: 0, visible: !wobs, target: 0, current: 0, phase: Math.random() * 40, indet: Math.random(), dirty: true,
    };
    el.__wavy = b; bars.add(b);
    if (wobs) wobs.observe(el);
    wakeWavy();
    return b;
  }
  function wavySet(el, v) {
    const b = wavyInit(el);
    b.target = clamp01(v);
    if (lite() || b.width <= 4) b.current = b.target;
    b.dirty = true;
    el.setAttribute('aria-valuenow', String(Math.round(b.target * 100)));
    wakeWavy();
  }
  function wavyMode(el, mode) { const b = wavyInit(el); b.mode = mode; el.dataset.wavy = mode; b.dirty = true; wakeWavy(); }
  const wro = new ResizeObserver((es) => es.forEach((e) => { const b = e.target.__wavy; if (b) { b.width = 0; b.dirty = true; wakeWavy(); } }));
  function wavyHydrate(scope) { (scope || document).querySelectorAll('[data-wavy]').forEach((el) => { wavyInit(el); wro.observe(el); }); }

  /* loading indicator */
  const SEQ = ['SoftBurst>Cookie9Sided', 'Cookie9Sided>Pentagon', 'Pentagon>Pill', 'Pill>Sunny', 'Sunny>Cookie4Sided', 'Cookie4Sided>Oval', 'Oval>SoftBurst'];
  const MORPH_EVERY = 650, SPIN = 4666, MSPRING = { stiffness: 200, dampingRatio: 0.6 };
  const live = new Map();
  let lraf = 0;
  function loadingMarkup(contained, label) {
    return '<div class="loading-indicator' + (contained ? ' contained' : '') + '" role="progressbar" aria-label="' + (label || 'Loading') + '" data-loading-indicator><svg viewBox="0 0 1 1" aria-hidden="true"><path d="' + (SH.morph[SEQ[0]] ? cubicsPath(SH.morph[SEQ[0]][0]) : '') + '"/></svg></div>';
  }
  function ltick(now) {
    if (document.visibilityState === 'hidden' || !live.size) { lraf = 0; return; }
    for (const l of live.values()) {
      const el = now - l.start, step = Math.floor(el / MORPH_EVERY), p = springAt(MSPRING, (el - step * MORPH_EVERY) / 1000);
      l.path.setAttribute('d', morphPath(SEQ[step % SEQ.length], p));
      l.svg.style.rotate = (((step + p) * 90 + (el / SPIN) * 360) % 360) + 'deg';
    }
    lraf = requestAnimationFrame(ltick);
  }
  const lobs = 'IntersectionObserver' in window ? new IntersectionObserver((es) => {
    es.forEach((e) => {
      const el = e.target;
      if (e.isIntersecting && !lite()) {
        const svg = el.querySelector('svg'), path = el.querySelector('path');
        if (svg && path) { el.dataset.live = ''; live.set(el, { svg, path, start: performance.now() }); if (!lraf) lraf = requestAnimationFrame(ltick); }
      } else live.delete(el);
    });
  }) : null;
  function loadingHydrate(scope) {
    (scope || document).querySelectorAll('[data-loading-indicator]').forEach((el) => {
      const p = el.querySelector('path');
      if (p && !p.getAttribute('d') && SH.morph[SEQ[0]]) p.setAttribute('d', cubicsPath(SH.morph[SEQ[0]][0]));
      if (lobs) lobs.observe(el);
    });
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && live.size && !lraf) lraf = requestAnimationFrame(ltick); });

  /* fast tabular number updates without 60fps per-tile RAF storms */
  function tween(el, to, fmt) {
    if (!el) return;
    if (isNaN(to)) { el.textContent = fmt(NaN); el.dataset.v = ''; return; }
    el.textContent = fmt(to);
    el.dataset.v = to;
  }

  function init() {
    motion.init();
    initMorphHosts();
    initRipples();
    hydrate(); wavyHydrate(); loadingHydrate();
  }

  window.UI = {
    icon, shapeIcon, decor, hydrate, motion, lite, springAt, SPATIAL, FAST, morphTo, setHostMorph,
    wavyMarkup, wavyHydrate, wavySet, wavyMode, wakeWavy, loadingMarkup, loadingHydrate, tween, init,
  };
})();
