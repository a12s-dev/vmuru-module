/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Copyright (C) 2026 Varifocal. Licensed under the GNU AGPL v3.0 or later. See LICENSE.
 *
 * Design-system runtime for the Vmuru Tuner WebUI. A plain-JS port of the pieces
 * of varifocal.github.io that need script: motion schemes, spring maths, shape
 * morphing, pointer ripple + press springs, the wavy progress indicator and the
 * M3 Expressive loading indicator.
 */
(function () {
  'use strict';

  const root = document.documentElement;
  const SH = window.VM_SHAPES || { paths: {}, morph: {} };
  const NS = 'http://www.w3.org/2000/svg';
  const lite = () => root.dataset.motion === 'lite' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  /* ------------------------------------------------------------------ icons */
  function icon(name, cls, size) {
    return (
      '<svg class="icon' + (cls ? ' ' + cls : '') + '"' + (size ? ' style="--icon-size:' + size + 'px"' : '') +
      ' aria-hidden="true" focusable="false"><use href="#i-' + name + '"/></svg>'
    );
  }

  /* ----------------------------------------------------------------- springs */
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

  /* ---------------------------------------------------------- motion scheme */
  const motion = {
    order: ['expressive', 'standard', 'lite', 'auto'],
    labels: { expressive: 'Expressive', standard: 'Standard', lite: 'Lite', auto: 'Auto' },
    icons: { expressive: 'sparkle', standard: 'bolt', lite: 'motion-off', auto: 'auto' },
    pref() {
      const raw = root.dataset.motionPref;
      const p = raw === 'full' ? 'expressive' : raw;
      return motion.order.includes(p) ? p : 'expressive';
    },
    apply(pref) {
      root.dataset.motionPref = pref;
      root.dataset.motion = pref === 'auto' ? root.dataset.motionAuto || 'expressive' : pref;
      try {
        if (pref === 'expressive') localStorage.removeItem('motion');
        else localStorage.setItem('motion', pref);
      } catch (e) {}
      document.querySelectorAll('[data-motion-toggle]').forEach((b) => {
        const mode = root.dataset.motion || 'expressive';
        b.dataset.scheme = pref;
        b.classList.toggle('square', pref !== 'auto');
        const l = b.querySelector('[data-motion-label]');
        if (l) l.textContent = motion.labels[pref];
        const i = b.querySelector('[data-motion-icon]');
        if (i) i.innerHTML = '<use href="#i-' + motion.icons[pref] + '"/>';
        b.title = pref === 'auto' ? 'Picked for this device: ' + mode + ' motion' : 'M3 ' + motion.labels[pref] + ' motion scheme';
      });
      document.dispatchEvent(new CustomEvent('vm:motion', { detail: root.dataset.motion }));
    },
    init() {
      motion.apply(motion.pref());
      document.querySelectorAll('[data-motion-toggle]').forEach((b) =>
        b.addEventListener('click', () => motion.apply(motion.order[(motion.order.indexOf(motion.pref()) + 1) % motion.order.length])),
      );
      // Auto: probe frame timing once per visit and drop to lite on slow devices.
      if (motion.pref() === 'auto' && root.dataset.motionAuto === 'expressive') {
        let stored = null;
        try { stored = sessionStorage.getItem('motion-probe'); } catch (e) { stored = 'ok'; }
        if (stored) return;
        const gaps = []; let last = 0;
        const sample = (now) => {
          if (last) gaps.push(now - last);
          last = now;
          if (gaps.length < 60) return requestAnimationFrame(sample);
          gaps.sort((a, b) => a - b);
          const slow = gaps[gaps.length >> 1] > 34;
          try { sessionStorage.setItem('motion-probe', slow ? 'slow' : 'ok'); } catch (e) {}
          if (slow) { root.dataset.motionAuto = 'lite'; motion.apply('auto'); }
        };
        requestAnimationFrame(() => requestAnimationFrame(sample));
      }
    },
  };

  /* ---------------------------------------------------------- shape morphing */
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

  /** Markup for a shape icon: morphing Material shape behind an upright glyph. */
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
  /** A big decorative static shape that slowly turns. */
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
      const s = springAt(SPATIAL, (now - st.t0) / 1000);
      st.p = st.from + (st.to - st.from) * s;
      path.setAttribute('d', morphPath(pair, st.p));
      if ((now - st.t0) / 1000 < 1.4) st.raf = requestAnimationFrame(tick);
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
      hold.set(h, setTimeout(() => off(h), 900));
    }, { passive: true });
    document.addEventListener('focusin', (e) => { const h = host(e); if (h && e.target.matches && e.target.matches(':focus-visible')) on(h); });
    document.addEventListener('focusout', (e) => { const h = host(e); if (h) off(h); });
  }
  /** Fill in any shape icons that were rendered before ui.js touched them. */
  function hydrate(scope) {
    (scope || document).querySelectorAll('.shape-icon[data-morph]').forEach((s) => {
      const p = s.querySelector('.shape-bg path');
      if (p && !p.getAttribute('d') && SH.morph[s.dataset.morph]) p.setAttribute('d', cubicsPath(SH.morph[s.dataset.morph][0]));
    });
  }

  /* ---------------------------------------------------- ripple + press spring */
  const RIPPLE = '.btn, .state, .segment, .list-row, .icon-btn, .chip-btn';
  const CARDS = '.xcard, .tile, .card, .hero, .list-row, .field-card, .stat';
  const PUSH = '.btn, .segment, .icon-btn, .chip-btn, .floating-toolbar .item, .brand';
  const NUDGE = 'li, .btn, .segment, .icon-btn, .chip-btn, .list-row, .card, .tile, .stat, .brand, .item';
  const PRESS = { stiffness: 620, dampingRatio: 0.78, durationMs: 240 };
  const RELEASE = { stiffness: 520, dampingRatio: 0.56, durationMs: 480 };
  const RELEASE_STD = { stiffness: 900, dampingRatio: 0.88, durationMs: 280 };
  const ID = { x: 0, y: 0, sx: 1, sy: 1 };
  const jobs = new WeakMap();
  const holds = new WeakMap();
  const lerp = (a, b, p) => a + (b - a) * p;

  function poseAt(job, now) {
    const el = now - job.t0;
    if (el >= job.spec.durationMs) return job.to;
    const p = springAt(job.spec, el / 1000);
    return { x: lerp(job.from.x, job.to.x, p), y: lerp(job.from.y, job.to.y, p), sx: lerp(job.from.sx, job.to.sx, p), sy: lerp(job.from.sy, job.to.sy, p) };
  }
  const isId = (p) => Math.abs(p.x) < 0.01 && Math.abs(p.y) < 0.01 && Math.abs(p.sx - 1) < 0.0005 && Math.abs(p.sy - 1) < 0.0005;
  function springToPose(el, to, spec, hold) {
    const now = performance.now();
    const prev = jobs.get(el);
    const from = prev ? poseAt(prev, now) : ID;
    if (prev) prev.anim.cancel();
    const steps = 28, kf = [];
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const p = i === steps ? 1 : springAt(spec, (f * spec.durationMs) / 1000);
      const x = lerp(from.x, to.x, p), y = lerp(from.y, to.y, p), sx = lerp(from.sx, to.sx, p), sy = lerp(from.sy, to.sy, p);
      kf.push({ offset: f, transform: i === steps && isId(to) ? 'none' : 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) scale(' + sx.toFixed(4) + ',' + sy.toFixed(4) + ')' });
    }
    const anim = el.animate(kf, { duration: spec.durationMs, easing: 'linear', fill: hold ? 'forwards' : 'none' });
    const job = { from, to, spec, t0: now, anim };
    jobs.set(el, job);
    if (!hold) anim.onfinish = () => { if (jobs.get(el) === job) jobs.delete(el); };
  }
  function neighbours(origin, strength) {
    const item = origin.parentElement && origin.parentElement.tagName === 'LI' ? origin.parentElement : origin;
    const parent = item.parentElement;
    if (!parent || /^(BODY|HTML|MAIN|SECTION|ARTICLE)$/i.test(parent.tagName)) return [];
    const sibs = Array.from(parent.children).filter((c) => c !== item && !c.hidden && c.matches && c.matches(NUDGE));
    const r = item.getBoundingClientRect();
    if (!r.width || !r.height) return [];
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2, out = [];
    for (const s of sibs) {
      const sr = s.getBoundingClientRect();
      if (!sr.width || !sr.height) continue;
      const gx = Math.max(0, sr.left - r.right, r.left - sr.right), gy = Math.max(0, sr.top - r.bottom, r.top - sr.bottom);
      const dist = Math.hypot(gx, gy), sameRow = gy === 0 && gx <= 140;
      if (dist > 56 && !sameRow) continue;
      const vx = sr.left + sr.width / 2 - cx, vy = sr.top + sr.height / 2 - cy, len = Math.hypot(vx, vy);
      if (len < 1) continue;
      const push = strength * (dist <= 56 ? 1 : 0.42);
      out.push({ el: s, nx: (vx / len) * push, ny: (vy / len) * push });
    }
    return out;
  }
  function layer(host) {
    let l = host.querySelector(':scope > .vf-ripple-layer');
    if (!l) { l = document.createElement('span'); l.className = 'vf-ripple-layer'; l.setAttribute('aria-hidden', 'true'); host.prepend(l); }
    return l;
  }
  function initRipples() {
    document.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      if (lite()) return;
      const t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest('input[type=range], input[type=text], input[type=number], select, textarea, pre')) return;
      const control = t.closest(PUSH), card = t.closest(CARDS);
      const isBtn = !!control && (!card || (card.contains(control) && control !== card));
      const target = isBtn ? control : card;
      const ok = !!target && !target.disabled && target.getAttribute('aria-disabled') !== 'true';
      let rect = null, nb = [];
      if (ok) {
        rect = target.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) nb = neighbours(target, isBtn ? 7.5 : 5.5); else rect = null;
      }
      const rh = t.closest(RIPPLE);
      const rok = !!rh && !rh.disabled && rh.getAttribute('aria-disabled') !== 'true' && !rh.hasAttribute('data-no-ripple');
      const rr = rok ? rh.getBoundingClientRect() : null;
      const rel = root.dataset.motion === 'standard' ? RELEASE_STD : RELEASE;

      if (ok && target && rect) {
        clearTimeout(holds.get(target));
        const s = rect.width > 560 ? 0.985 : rect.width > 380 ? 0.975 : 0.964;
        springToPose(target, isBtn ? { x: 0, y: 0, sx: 1.045, sy: 0.955 } : { x: 0, y: 0, sx: s, sy: s }, PRESS, true);
        nb.forEach((n) => springToPose(n.el, { x: n.nx, y: n.ny, sx: 1, sy: 1 }, PRESS, true));
        const sx = ev.clientX, sy = ev.clientY, down = performance.now();
        let ended = false;
        const finish = (cancel) => {
          if (ended) return; ended = true;
          removeEventListener('pointerup', up); removeEventListener('pointercancel', cn); removeEventListener('pointermove', mv);
          const all = () => { springToPose(target, ID, rel, false); nb.forEach((n) => springToPose(n.el, ID, rel, false)); };
          const el = performance.now() - down;
          if (cancel || el >= 95) all(); else holds.set(target, setTimeout(all, 95 - el));
        };
        const up = () => finish(false), cn = () => finish(true);
        const mv = (m) => { if (Math.hypot(m.clientX - sx, m.clientY - sy) > 12) finish(true); };
        addEventListener('pointerup', up, { passive: true });
        addEventListener('pointercancel', cn, { passive: true });
        addEventListener('pointermove', mv, { passive: true });
      }
      if (rh && rr && rr.width > 0 && rr.height > 0) {
        const x = ev.clientX - rr.left, y = ev.clientY - rr.top;
        const d = Math.hypot(Math.max(x, rr.width - x), Math.max(y, rr.height - y)) * 2;
        const wave = document.createElement('span');
        wave.className = 'vf-ripple-wave';
        wave.style.cssText = 'width:' + d + 'px;height:' + d + 'px;left:' + (x - d / 2) + 'px;top:' + (y - d / 2) + 'px';
        layer(rh).append(wave);
        requestAnimationFrame(() => { wave.dataset.active = ''; });
        let released = false;
        const rel2 = () => {
          if (released) return; released = true;
          wave.dataset.fade = '';
          wave.addEventListener('transitionend', () => wave.remove(), { once: true });
          setTimeout(() => wave.remove(), 480);
          removeEventListener('pointerup', rel2); removeEventListener('pointercancel', rel2);
        };
        addEventListener('pointerup', rel2, { passive: true });
        addEventListener('pointercancel', rel2, { passive: true });
        rh.addEventListener('pointerleave', rel2, { once: true, passive: true });
      }
    }, { passive: true });
  }

  /* ----------------------------------------------------------- wavy progress */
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
    if (amp < 0.08) { parts.push('M' + x0.toFixed(2) + ' ' + CY + ' L' + x1.toFixed(2) + ' ' + CY); return; }
    const k = (Math.PI * 2) / wl, step = wl / 6;
    const yAt = (x) => CY + Math.sin((x - phase) * k) * amp;
    const dyAt = (x) => Math.cos((x - phase) * k) * amp * k;
    let x = x0, y = yAt(x), dy = dyAt(x);
    parts.push('M' + x.toFixed(2) + ' ' + y.toFixed(2));
    while (x < x1 - 0.01) {
      const nx = Math.min(x + step, x1), h = nx - x, ny = yAt(nx), ndy = dyAt(nx);
      parts.push('C' + (x + h / 3).toFixed(2) + ' ' + (y + (h / 3) * dy).toFixed(2) + ',' + (nx - h / 3).toFixed(2) + ' ' + (ny - (h / 3) * ndy).toFixed(2) + ',' + nx.toFixed(2) + ' ' + ny.toFixed(2));
      x = nx; y = ny; dy = ndy;
    }
  }
  const flat = (parts, x0, x1) => { if (x1 - x0 >= 0.5) parts.push('M' + x0.toFixed(2) + ' ' + CY + ' L' + x1.toFixed(2) + ' ' + CY); };

  function draw(b) {
    const w = b.width;
    if (w <= 4) return;
    const stroke = b.compact ? 3 : 3.8, pad = stroke / 2 + 1, left = pad, right = w - pad, span = Math.max(0, right - left);
    const gap = stroke + 5, wl = b.compact ? 36 : 40, base = b.compact ? 2.4 : 3.0;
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
        b.indet = (b.indet + dt / (l ? 3.2 : 1.85)) % 1;
        if (!l) b.phase = (b.phase + 44 * dt) % 4000;
        draw(b); go = true;
      } else {
        const diff = b.target - b.current;
        if (Math.abs(diff) > 0.0005) {
          b.current += diff * (l ? 1 : 1 - Math.exp(-14 * dt));
          if (Math.abs(b.target - b.current) <= 0.0005) b.current = b.target;
          b.dirty = true;
        }
        if (!l && b.current > 0.004 && b.current < 0.996) { b.phase = (b.phase + 22 * dt) % 4000; b.dirty = true; go = true; }
        if (b.dirty) { draw(b); go = go || Math.abs(b.target - b.current) > 0.0005; }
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

  /* ------------------------------------------------------ loading indicator */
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

  /* ------------------------------------------------------------- numbers */
  const tweens = new WeakMap();
  /** Count a number up or down to `to`, rendered through fmt. */
  function tween(el, to, fmt) {
    const prev = tweens.get(el);
    const from = prev ? prev.cur : parseFloat(el.dataset.v);
    if (isNaN(to)) { el.textContent = fmt(NaN); el.dataset.v = ''; tweens.delete(el); return; }
    if (lite() || isNaN(from) || Math.abs(from - to) < 1e-9) { el.textContent = fmt(to); el.dataset.v = to; tweens.set(el, { cur: to }); return; }
    if (prev && prev.raf) cancelAnimationFrame(prev.raf);
    const t0 = performance.now(), st = { cur: from, raf: 0 };
    tweens.set(el, st);
    const go = (now) => {
      const p = Math.min(1, (now - t0) / 520), e = 1 - Math.pow(1 - p, 3);
      st.cur = from + (to - from) * e;
      el.textContent = fmt(st.cur);
      if (p < 1) st.raf = requestAnimationFrame(go); else { st.cur = to; el.textContent = fmt(to); }
    };
    st.raf = requestAnimationFrame(go);
    el.dataset.v = to;
  }

  /* ---------------------------------------------------------------- start */
  function init() {
    motion.init();
    initMorphHosts();
    initRipples();
    hydrate(); wavyHydrate(); loadingHydrate();
  }

  window.UI = {
    icon, shapeIcon, decor, hydrate, motion, lite, springAt, SPATIAL, FAST, morphTo, setHostMorph,
    wavyMarkup, wavyHydrate, wavySet, wavyMode, loadingMarkup, loadingHydrate, tween, init,
  };
})();
