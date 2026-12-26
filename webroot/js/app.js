/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Copyright (C) 2026 Varifocal. Licensed under the GNU AGPL v3.0 or later. See LICENSE.
 *
 * Vmuru Tuner 3.0 — AOSP Material 3 WebUI.
 * Schema-driven controls, batched KernelSU sysfs reads/writes, read-back
 * verification, scroll-guarded sliders, zero idle RAF overhead.
 */
(function () {
  'use strict';

  const B = window.Bridge;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const root = document.documentElement;
  const VERSION = '3.0';

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => { const n = parseFloat(v); return isNaN(n) ? NaN : n; };
  const icon = (name, cls) => '<svg class="ic' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

  /* sysfs paths */
  const CL = (n) => '/sys/devices/system/cpu/cpufreq/policy' + n;
  const MALI = '/sys/devices/platform/11500000.mali';
  const GPU = '/sys/kernel/gpu';
  const MIF = '/sys/class/devfreq/17000010.devfreq_mif';
  const INT = '/sys/class/devfreq/17000020.devfreq_int';
  const BOOST = '/sys/class/input_booster';
  const BLK = '/sys/block/mmcblk0/queue';
  const VTH = '/sys/module/vmuru_thermal/parameters';
  const MODDIR = '/data/adb/modules/vmuru-ui';
  const CONFIG = MODDIR + '/config.sh';

  /* knob schema */
  const K = {};
  const knob = (id, path, o) => { K[id] = Object.assign({ id, path, kind: 'num', group: 2 }, o); };
  for (const n of [0, 4]) {
    knob('gov' + n, CL(n) + '/scaling_governor', { kind: 'enum', optsPath: CL(n) + '/scaling_available_governors', group: 0 });
    knob('min' + n, CL(n) + '/scaling_min_freq', { kind: 'freq', optsPath: CL(n) + '/scaling_available_frequencies', group: 1 });
    knob('max' + n, CL(n) + '/scaling_max_freq', { kind: 'freq', optsPath: CL(n) + '/scaling_available_frequencies', group: 1 });
    knob('sup' + n, CL(n) + '/schedutil/up_rate_limit_us');
    knob('sdn' + n, CL(n) + '/schedutil/down_rate_limit_us');
  }
  knob('ggov', GPU + '/gpu_governor', { kind: 'enum', optsPath: GPU + '/gpu_available_governor', group: 0 });
  knob('ghs', MALI + '/highspeed_clock', { kind: 'freq', optsPath: GPU + '/gpu_freq_table', group: 2 });
  knob('ghsl', MALI + '/highspeed_load');
  knob('ghsd', MALI + '/highspeed_delay');
  knob('gpoll', MALI + '/polling_speed');
  knob('gpoff', MALI + '/power/autosuspend_delay_ms');
  knob('gmin', GPU + '/gpu_min_clock', { kind: 'freq', optsPath: GPU + '/gpu_freq_table', group: 1 });
  knob('gmax', GPU + '/gpu_max_clock', { kind: 'freq', optsPath: GPU + '/gpu_freq_table', group: 1 });
  knob('mifmin', MIF + '/min_freq', { kind: 'freq', optsPath: MIF + '/available_frequencies', group: 1 });
  knob('mifmax', MIF + '/max_freq', { kind: 'freq', optsPath: MIF + '/available_frequencies', group: 1 });
  knob('intmin', INT + '/min_freq', { kind: 'freq', optsPath: INT + '/available_frequencies', group: 1 });
  knob('intmax', INT + '/max_freq', { kind: 'freq', optsPath: INT + '/available_frequencies', group: 1 });
  knob('iosched', BLK + '/scheduler', { kind: 'enum', optsPath: BLK + '/scheduler', sched: true, group: 0 });
  knob('ra', BLK + '/read_ahead_kb');
  knob('nrq', BLK + '/nr_requests');
  knob('swappiness', '/proc/sys/vm/swappiness');
  knob('vfscache', '/proc/sys/vm/vfs_cache_pressure');
  knob('dirty', '/proc/sys/vm/dirty_ratio');
  knob('tcpcc', '/proc/sys/net/ipv4/tcp_congestion_control', { kind: 'enum', optsPath: '/proc/sys/net/ipv4/tcp_available_congestion_control', group: 0 });
  knob('micgain', '/sys/module/aud3004x/parameters/mic_gain_boost_db');
  knob('spkgain', '/sys/module/sma1303/parameters/spk_gain_boost_db');
  knob('ibEn', BOOST + '/enable_event', { kind: 'bool' });
  knob('ibHead', BOOST + '/touch/head', { kind: 'text' });
  knob('ibTail', BOOST + '/touch/tail', { kind: 'text' });
  knob('vthEn', VTH + '/enabled', { kind: 'bool', group: 0 });
  knob('vthProf', VTH + '/profile', { kind: 'enum', opts: ['0', '1', '2'], labels: { '0': 'Cool', '1': 'Balanced', '2': 'Performance' }, group: 1 });

  /* Min/max pairs written max -> min -> max so both raising and lowering succeed */
  const RANGES = {
    cpu0: { min: 'min0', max: 'max0' },
    cpu4: { min: 'min4', max: 'max4' },
    gpuR: { min: 'gmin', max: 'gmax' },
    mifR: { min: 'mifmin', max: 'mifmax' },
    intR: { min: 'intmin', max: 'intmax' },
  };
  const rangeOf = {};
  Object.keys(RANGES).forEach((r) => { rangeOf[RANGES[r].min] = r; rangeOf[RANGES[r].max] = r; });

  const S = { val: {}, base: {}, ok: {}, opts: {}, kernel: '', model: '', amp: 'sma1303', tdnr: '0', cfg: { exists: false }, preset: null };

  const PRESETS = {
    eco: { name: 'Eco', icon: 'leaf', sup: 2000, sdn: 4000, ghs: 520000, ghsl: 82, ghsd: 2, gpoll: 24, gpoff: 40, vthEn: '1', vthProf: '0', note: 'Cooler thermal ceiling, slower ramp and quick drop-down for longer battery life.' },
    balanced: { name: 'Balanced', icon: 'balance', sup: 1500, sdn: 6000, ghs: 598000, ghsl: 75, ghsd: 1, gpoll: 16, gpoff: 50, vthEn: '1', vthProf: '1', note: 'Vmuru defaults: balanced thermal guard with fast drop-down and clean Mali ramp.' },
    performance: { name: 'Perf', icon: 'bolt', sup: 500, sdn: 10000, ghs: 754000, ghsl: 68, ghsd: 1, gpoll: 16, gpoff: 100, vthEn: '1', vthProf: '2', note: 'Higher thermal headroom, faster CPU ramp and earlier GPU boost.' },
    gaming: { name: 'Gaming', icon: 'gamepad', sup: 500, sdn: 12000, ghs: 754000, ghsl: 65, ghsd: 0, gpoll: 16, gpoff: 120, vthEn: '1', vthProf: '1', note: 'Sustained gaming profile: snappy GPU ramp with Balanced thermal guard.' },
  };
  const presetValues = (p) => ({ sup0: p.sup, sup4: p.sup, sdn0: p.sdn, sdn4: p.sdn, ghs: p.ghs, ghsl: p.ghsl, ghsd: p.ghsd, gpoll: p.gpoll, gpoff: p.gpoff, vthEn: p.vthEn, vthProf: p.vthProf });

  /* format helpers */
  const mhzOf = (v) => { const n = +v; return n >= 1e8 ? n / 1e6 : n >= 1e4 ? n / 1e3 : n; };
  const fmtF = (v) => { const m = mhzOf(v); if (isNaN(m)) return '–'; return m >= 1000 ? (m / 1000).toFixed(2) + ' GHz' : Math.round(m) + ' MHz'; };
  const fmtBytes = (kb) => (kb >= 1048576 ? (kb / 1048576).toFixed(1) + ' GB' : Math.round(kb / 1024) + ' MB');
  const norm = (v) => { const s = String(v == null ? '' : v).trim(); const n = +s; return s !== '' && !isNaN(n) ? String(n) : s; };
  const nearest = (list, v) => list.reduce((a, b) => (Math.abs(+b - v) < Math.abs(+a - v) ? b : a), list[0]);
  const ago = (ms) => {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  };
  const uptime = (s) => { s = Math.round(s); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return (d ? d + 'd ' : '') + h + 'h ' + m + 'm'; };

  /* theme */
  function setTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    root.dataset.theme = t;
    try { localStorage.setItem('vmuru-theme', t); } catch (e) {}
    const meta = $('#meta-theme');
    if (meta) meta.content = t === 'light' ? '#f6f7fc' : '#111318';
    const ic = $('#ic-theme use');
    if (ic) ic.setAttribute('href', t === 'light' ? '#i-moon' : '#i-sun');
  }
  function initTheme() {
    let saved = '';
    try { saved = localStorage.getItem('vmuru-theme') || ''; } catch (e) {}
    setTheme(saved || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  }

  /* snackbar & busy indicator */
  let toastT;
  function toast(msg, tone) {
    const t = $('#toast');
    $('#toast-text').textContent = msg;
    t.dataset.tone = tone || '';
    t.setAttribute('data-show', '');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.removeAttribute('data-show'), tone === 'bad' ? 3400 : 2200);
  }
  let busyN = 0;
  function busy(on) {
    busyN = Math.max(0, busyN + (on ? 1 : -1));
    root.toggleAttribute('data-busy', busyN > 0);
  }

  /* console log */
  const logLines = [];
  function logLine(l) {
    const row = document.createElement('div');
    const t = document.createElement('span'); t.className = 'dim'; t.textContent = l.t + '  ';
    const m = document.createElement('span'); if (l.cls) m.className = l.cls; m.textContent = l.msg;
    row.append(t, m);
    return row;
  }
  function log(msg, cls) {
    const d = new Date();
    const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
    logLines.push({ t, msg, cls });
    if (logLines.length > 300) logLines.shift();
    const c = $('#console');
    if (c) { c.appendChild(logLine(logLines[logLines.length - 1])); c.scrollTop = c.scrollHeight; }
  }

  /* sysfs read & sync */
  function parseTokens(txt, sched) {
    if (!txt) return [];
    if (sched) return txt.replace(/[\[\]]/g, '').split(/\s+/).filter(Boolean);
    return txt.split(/[\s,]+/).map((s) => s.replace(/[\[\]]/g, '')).filter((s) => /^[A-Za-z_][\w-]*$/.test(s) && !/^current$/i.test(s));
  }

  async function readAll() {
    const paths = new Set(['/proc/sys/kernel/osrelease']);
    Object.values(K).forEach((k) => { paths.add(k.path); if (k.optsPath) paths.add(k.optsPath); });
    const raw = await B.readMany(Array.from(paths));
    S.kernel = raw['/proc/sys/kernel/osrelease'] || '';
    for (const k of Object.values(K)) {
      const v = raw[k.path];
      S.ok[k.id] = v !== null && v !== undefined;
      let val = v == null ? '' : v;
      if (k.sched) { const m = /\[([^\]]+)\]/.exec(val); val = m ? m[1].trim() : val.split(/\s+/)[0] || ''; }
      if (k.kind === 'text') val = val.replace(/\s+/g, ' ').trim();
      S.base[k.id] = val;
    }
    for (const k of Object.values(K)) {
      if (k.opts) { S.opts[k.id] = k.opts.slice(); continue; }
      if (!k.optsPath) continue;
      const t = raw[k.optsPath];
      let list = k.kind === 'enum' ? parseTokens(t, k.sched) : (t || '').split(/\s+/).filter((x) => x && x !== '0');
      if (k.kind === 'freq') {
        const cur = num(S.base[k.id]);
        const mx = Math.max.apply(null, list.map(Number).concat([0]));
        if (cur >= 1e4 && mx > 0 && mx < 1e4) list = list.map((x) => String(Number(x) * 1000));
        list = Array.from(new Set(list)).sort((a, b) => a - b);
      }
      if (k.kind === 'enum' && S.base[k.id] && !list.includes(S.base[k.id])) list.unshift(S.base[k.id]);
      S.opts[k.id] = list;
      if ((k.kind === 'enum' || k.kind === 'freq') && !list.length) S.ok[k.id] = false;
    }
    S.val = Object.assign({}, S.base);
  }

  async function refresh(keepEdits) {
    const prev = Object.assign({}, S.val), prevBase = Object.assign({}, S.base);
    await readAll();
    if (keepEdits) Object.keys(prev).forEach((id) => { if (norm(prev[id]) !== norm(prevBase[id])) S.val[id] = prev[id]; });
    syncAll();
  }

  /* dirty tracking */
  const isDirty = (id) => S.ok[id] && norm(S.val[id]) !== norm(S.base[id]);
  const dirtyIds = () => Object.keys(K).filter(isDirty);

  function refreshDirty() {
    const ids = dirtyIds();
    $$('[data-field]').forEach((f) => {
      const id = f.dataset.field, r = RANGES[id];
      f.toggleAttribute('data-dirty', r ? isDirty(r.min) || isDirty(r.max) : isDirty(id));
    });
    const bar = $('#action-bar');
    const n = ids.length;
    if (n) {
      $('#dock-count').textContent = n + (n === 1 ? ' change' : ' changes');
      $('#dock-sub').textContent = 'Unapplied';
    }
    bar.toggleAttribute('data-show', n > 0);
    root.toggleAttribute('data-dirty', n > 0);
    detectPreset();
  }

  /* batched writes + read-back verification */
  function buildWrites(ids) {
    const done = new Set(), out = [];
    const sorted = ids.slice().sort((a, b) => K[a].group - K[b].group);
    for (const id of sorted) {
      const r = rangeOf[id];
      if (r) {
        if (done.has(r)) continue;
        done.add(r);
        const R = RANGES[r], mn = K[R.min], mx = K[R.max];
        out.push({ id: R.max, path: mx.path, val: S.val[R.max], soft: true });
        out.push({ id: R.min, path: mn.path, val: S.val[R.min] });
        out.push({ id: R.max, path: mx.path, val: S.val[R.max] });
        continue;
      }
      const k = K[id];
      out.push({ id, path: k.path, val: k.kind === 'bool' ? (S.val[id] === '1' || S.val[id] === true ? '1' : '0') : S.val[id] });
    }
    return out;
  }

  async function apply(opts) {
    opts = opts || {};
    const ids = dirtyIds();
    if (!ids.length) return { ok: 0, fail: 0 };
    const btn = $('#btn-apply');
    btn.disabled = true; busy(true);
    $('#dock-sub').textContent = 'Applying…';
    const writes = buildWrites(ids);
    const res = await B.writeMany(writes);
    const paths = Array.from(new Set(writes.map((w) => w.path)));
    const back = await B.readMany(paths);
    let ok = 0, fail = 0;
    for (const id of ids) {
      const k = K[id];
      let got = back[k.path];
      if (k.sched && got) { const m = /\[([^\]]+)\]/.exec(got); got = m ? m[1].trim() : got.split(/\s+/)[0]; }
      if (k.kind === 'text' && got) got = got.replace(/\s+/g, ' ').trim();
      const want = k.kind === 'bool' ? (S.val[id] === '1' ? '1' : '0') : S.val[id];
      const idx = writes.findIndex((w, i) => w.id === id && !w.soft && res[i] !== undefined);
      const wrote = idx >= 0 && res[idx];
      if (got != null && norm(got) === norm(want)) { ok++; S.base[id] = want; log(id + ' <- ' + want, 'ok'); }
      else {
        fail++;
        if (got != null) { S.base[id] = got; S.val[id] = got; log(id + ': wanted ' + want + ', kernel kept ' + got + (wrote ? '' : ' (write rejected)'), 'bad'); }
        else log(id + ': write failed (' + k.path + ')', 'bad');
      }
    }
    if (ids.some((i) => /^gov/.test(i))) await refresh(true);
    syncAll();
    btn.disabled = false; busy(false);
    if (!opts.silent) toast(fail ? 'Applied ' + ok + ' · ' + fail + ' rejected' : ok + (ok === 1 ? ' change applied' : ' changes applied'), fail ? 'bad' : '');
    return { ok, fail };
  }

  function configText() {
    const L = [
      '#!/system/bin/sh',
      '# Vmuru Tuner saved profile (generated ' + new Date().toISOString() + ')',
      '# Sourced by service.sh about 20 s after boot.',
      'setv() { [ -e "$1" ] && echo "$2" > "$1" 2>/dev/null; }',
      '',
    ];
    const put = (path, v) => { if (path && v !== undefined && v !== null && String(v) !== '') L.push('setv ' + B.q(path) + ' ' + B.q(v)); };
    const ids = Object.keys(K).filter((id) => S.ok[id]);
    const done = new Set();
    ids.sort((a, b) => K[a].group - K[b].group).forEach((id) => {
      const r = rangeOf[id];
      if (r) {
        if (done.has(r)) return;
        done.add(r);
        const R = RANGES[r];
        put(K[R.max].path, S.val[R.max]); put(K[R.min].path, S.val[R.min]); put(K[R.max].path, S.val[R.max]);
        return;
      }
      put(K[id].path, K[id].kind === 'bool' ? (S.val[id] === '1' ? '1' : '0') : S.val[id]);
    });
    return L.join('\n') + '\n';
  }

  async function save() {
    const btn = $('#btn-save');
    if (btn) btn.disabled = true;
    busy(true);
    const r = await apply({ silent: true });
    const ok = await B.saveFile(CONFIG, configText());
    S.cfg = await B.fileInfo(CONFIG);
    if (btn) btn.disabled = false;
    busy(false);
    renderBootSection();
    if (ok) {
      log('saved profile -> ' + CONFIG, 'ok');
      toast(r.fail ? 'Saved · ' + r.fail + ' value(s) not accepted' : 'Boot profile saved', r.fail ? 'bad' : '');
    } else {
      log('save failed: ' + CONFIG, 'bad');
      toast('Could not save profile', 'bad');
    }
    refreshDirty();
  }

  function discard() {
    Object.keys(K).forEach((id) => { S.val[id] = S.base[id]; });
    syncAll();
    toast('Changes discarded');
  }

  /* presets */
  function setPreset(name) {
    const p = PRESETS[name]; if (!p) return;
    const vals = presetValues(p);
    for (const id of Object.keys(vals)) {
      if (!S.ok[id]) continue;
      let v = String(vals[id]);
      if (id === 'ghs' && S.opts.ghs && S.opts.ghs.length) v = nearest(S.opts.ghs, vals[id]);
      S.val[id] = v;
    }
    S.preset = name;
    syncAll();
    return apply({ silent: true }).then((r) =>
      toast(p.name + ' applied' + (r.fail ? ' (' + r.fail + ' rejected)' : ' · Save to keep after reboot'), r.fail ? 'bad' : '')
    );
  }

  function detectPreset() {
    let found = null;
    for (const [name, p] of Object.entries(PRESETS)) {
      const vals = presetValues(p);
      const match = Object.keys(vals).every((id) => {
        if (!S.ok[id]) return true;
        const want = id === 'ghs' && S.opts.ghs && S.opts.ghs.length ? nearest(S.opts.ghs, vals[id]) : vals[id];
        return norm(S.val[id]) === norm(want);
      });
      if (match) { found = name; break; }
    }
    S.preset = found;
    $$('input[name="profile"]').forEach((r) => { r.checked = r.value === found; });
    const note = $('#profile-note');
    if (note) {
      note.innerHTML = found
        ? icon('check') + '<span>' + esc(PRESETS[found].note) + '</span>'
        : icon('tune') + '<span>Custom tuning active. Pick a preset above to switch instantly.</span>';
    }
    const chip = $('#hero-profile');
    if (chip) chip.textContent = found ? PRESETS[found].name : 'Custom';
  }

  /* AOSP preference row builders */
  function idxOf(list, v) {
    if (!list.length) return 0;
    const i = list.findIndex((x) => norm(x) === norm(v));
    return i >= 0 ? i : list.indexOf(nearest(list, num(v) || 0));
  }

  function sec(title, content, pillHtml) {
    return '<section class="sec"><div class="sec-bar"><span class="sec-title">' + title + '</span>' + (pillHtml || '') + '</div>' + content + '</section>';
  }

  function prefGroup(rows) {
    return '<div class="pref-group">' + rows + '</div>';
  }

  function prefRow(id, o, body, right) {
    const un = o.unsupported !== undefined ? o.unsupported : !S.ok[id];
    const hint = un ? (o.na || 'Not available on this kernel') : (o.hint || '');
    return '<div class="pref-row" data-field="' + id + '"' + (un ? ' data-unsupported' : '') + '>' +
      '<div class="pref-head"><div class="pref-text"><span class="pref-label">' + esc(o.label) + '</span>' +
      (hint ? '<span class="pref-hint">' + esc(hint) + '</span>' : '') + '</div>' + (right || '') + '</div>' +
      (body || '') + '</div>';
  }

  function fNum(id, o) {
    const un = !S.ok[id], v = S.val[id] === '' ? 0 : S.val[id];
    const max = Math.max(o.max, num(v) || 0);
    const w = Math.max(3, String(max).length) + 0.5;
    const ro = '<label class="readout"><input type="number" inputmode="numeric" data-n="' + id + '" value="' + esc(v) + '" min="' + o.min + '" step="' + o.step + '"' +
      (un ? ' disabled' : '') + ' style="inline-size:' + w + 'ch" aria-label="' + esc(o.label) + ' value">' +
      (o.unit ? '<small>' + esc(o.unit) + '</small>' : '') + '</label>';
    const sl = '<div class="slider-row">' +
      '<button class="step-btn" type="button" data-step-k="' + id + '" data-step-dir="-1" data-step-amt="' + o.step + '" data-step-min="' + o.min + '" data-step-max="' + max + '"' + (un ? ' disabled' : '') + ' aria-label="Decrease ' + esc(o.label) + '">' + icon('minus') + '</button>' +
      '<div class="slider-wrap"><input class="slider" type="range" data-k="' + id + '" min="' + o.min + '" max="' + max + '" step="' + o.step + '" value="' + esc(v) + '"' + (un ? ' disabled' : '') + ' aria-label="' + esc(o.label) + '"></div>' +
      '<button class="step-btn" type="button" data-step-k="' + id + '" data-step-dir="1" data-step-amt="' + o.step + '" data-step-min="' + o.min + '" data-step-max="' + max + '"' + (un ? ' disabled' : '') + ' aria-label="Increase ' + esc(o.label) + '">' + icon('plus') + '</button></div>';
    return prefRow(id, o, sl, ro);
  }

  function fEnum(id, o) {
    const k = K[id], opts = S.opts[id] || [], name = 'e-' + id, labels = (o && o.labels) || (k && k.labels) || {};
    const un = !S.ok[id];
    const useChips = opts.length > 4;
    const cls = useChips ? 'chip-group' : 'seg-group';
    const itemCls = useChips ? 'chip-opt' : 'seg-item';
    const g = '<div class="' + cls + '" role="radiogroup" aria-label="' + esc(o.label) + '">' + opts.map((v) =>
      '<label class="' + itemCls + '"><input type="radio" name="' + name + '" value="' + esc(v) + '" data-k="' + id + '"' +
      (norm(v) === norm(S.val[id]) ? ' checked' : '') + (un ? ' disabled' : '') + '>' +
      icon('check', 'chk') + '<span>' + esc(labels[v] || v) + '</span></label>'
    ).join('') + '</div>';
    return prefRow(id, o, g);
  }

  function fFreq(id, o) {
    const opts = S.opts[id] || [], un = !S.ok[id] || !opts.length;
    const i = idxOf(opts, S.val[id]);
    const sl = '<div class="slider-row">' +
      '<button class="step-btn" type="button" data-step-f="' + id + '" data-step-dir="-1"' + (un ? ' disabled' : '') + ' aria-label="Lower ' + esc(o.label) + '">' + icon('minus') + '</button>' +
      '<div class="slider-wrap"><input class="slider" type="range" data-f="' + id + '" min="0" max="' + Math.max(0, opts.length - 1) + '" step="1" value="' + i + '"' + (un ? ' disabled' : '') + ' aria-label="' + esc(o.label) + '"></div>' +
      '<button class="step-btn" type="button" data-step-f="' + id + '" data-step-dir="1"' + (un ? ' disabled' : '') + ' aria-label="Raise ' + esc(o.label) + '">' + icon('plus') + '</button></div>';
    return prefRow(id, o, sl, '<span class="readout" data-ro="' + id + '">' + (opts.length ? fmtF(opts[i]) : '–') + '</span>');
  }

  function fRange(rid, o) {
    const R = RANGES[rid], opts = S.opts[R.min] || [], un = !S.ok[R.min] || !S.ok[R.max] || opts.length < 2;
    const a = idxOf(opts, S.val[R.min]), b = idxOf(opts, S.val[R.max]), n = Math.max(1, opts.length - 1);
    const ctl = '<div class="freq-bounds" data-dual="' + rid + '" style="--a:' + a / n + ';--b:' + b / n + '">' +
      '<div class="freq-bar"><div class="freq-fill"></div></div>' +
      '<div class="bound-grid">' +
        '<div class="bound-box"><div class="bound-meta"><span class="bound-tag">Min</span><span class="bound-val" data-bval="' + rid + '-min">' + (opts.length ? fmtF(opts[a]) : '–') + '</span></div>' +
          '<div class="bound-btns">' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="min" data-dir="-1"' + (un || a <= 0 ? ' disabled' : '') + ' aria-label="Lower minimum frequency">' + icon('minus') + '</button>' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="min" data-dir="1"' + (un || a >= b ? ' disabled' : '') + ' aria-label="Raise minimum frequency">' + icon('plus') + '</button>' +
          '</div></div>' +
        '<div class="bound-box"><div class="bound-meta"><span class="bound-tag">Max</span><span class="bound-val" data-bval="' + rid + '-max">' + (opts.length ? fmtF(opts[b]) : '–') + '</span></div>' +
          '<div class="bound-btns">' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="max" data-dir="-1"' + (un || b <= a ? ' disabled' : '') + ' aria-label="Lower maximum frequency">' + icon('minus') + '</button>' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="max" data-dir="1"' + (un || b >= n ? ' disabled' : '') + ' aria-label="Raise maximum frequency">' + icon('plus') + '</button>' +
          '</div></div>' +
      '</div></div>';
    return prefRow(rid, Object.assign({ unsupported: un }, o), ctl);
  }

  function fBool(id, o) {
    const on = S.val[id] === '1';
    const sw = '<label class="aosp-switch"><input type="checkbox" data-k="' + id + '"' + (on ? ' checked' : '') + (S.ok[id] ? '' : ' disabled') + ' aria-label="' + esc(o.label) + '"><span class="track"><span class="thumb">' + icon('check') + '</span></span></label>';
    return prefRow(id, o, '', sw);
  }

  function fText(id, o) {
    const inp = '<input class="aosp-input mono" type="text" data-k="' + id + '" value="' + esc(S.val[id]) + '" autocomplete="off" autocapitalize="off" spellcheck="false"' + (S.ok[id] ? '' : ' disabled') + ' aria-label="' + esc(o.label) + '">';
    return prefRow(id, o, inp);
  }

  /* panels */
  const NAV_TABS = [
    { id: 'live', label: 'Status', icon: 'pulse' },
    { id: 'cpu', label: 'CPU', icon: 'chip' },
    { id: 'gpu', label: 'GPU', icon: 'gpu' },
    { id: 'memory', label: 'Memory', icon: 'ram' },
    { id: 'system', label: 'System', icon: 'tune' },
  ];

  function tempTile(id, label, sub) {
    return '<div class="metric" id="tile-' + id + '" data-tone="cool">' +
      '<div class="metric-head"><div><div class="metric-name">' + label + '</div><div class="metric-sub" id="sub-' + id + '">' + sub + '</div></div>' +
      '<span class="tone-pill" id="badge-' + id + '">–</span></div>' +
      '<div class="metric-val"><strong id="v-' + id + '">–</strong><small>°C</small></div>' +
      '<div class="meter"><i id="m-' + id + '"></i></div></div>';
  }

  function clkTile(id, label, sub) {
    return '<div class="metric" id="tile-' + id + '">' +
      '<div class="metric-head"><div><div class="metric-name">' + label + '</div><div class="metric-sub">' + sub + '</div></div></div>' +
      '<div class="metric-val"><strong id="v-' + id + '">–</strong><small>MHz</small></div>' +
      '<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path class="area" id="sa-' + id + '"/><path class="line" id="sl-' + id + '"/></svg></div>';
  }

  function memTile(id, label) {
    return '<div class="metric">' +
      '<div class="metric-head"><div><div class="metric-name">' + label + '</div><div class="metric-sub" id="sub-' + id + '">–</div></div></div>' +
      '<div class="metric-val"><strong id="v-' + id + '">–</strong><small>%</small></div>' +
      '<div class="meter"><i id="m-' + id + '"></i></div></div>';
  }

  function buildLive() {
    const profiles = '<div class="seg-group" role="radiogroup" aria-label="Performance profile">' + Object.entries(PRESETS).map(([k, p]) =>
      '<label class="seg-item"><input type="radio" name="profile" value="' + k + '">' + icon(p.icon) + '<span>' + p.name + '</span></label>'
    ).join('') + '</div>';

    return '<section class="hero" id="hero" data-state="cool">' +
        '<div class="hero-top"><div class="hero-badge">' + icon('thermo') + '</div>' +
        '<div class="hero-info"><h1 class="hero-title" id="hero-title">Reading sensors</h1><p class="hero-sub" id="hero-sub">Live telemetry refreshes every 2 s</p></div></div>' +
        '<div class="chip-row">' +
          '<span class="info-chip">' + icon('balance') + '<span id="hero-profile">–</span></span>' +
          '<span class="info-chip" id="hero-vth-wrap" hidden>' + icon('thermo') + '<span id="hero-vth">–</span></span>' +
          '<span class="info-chip">' + icon('save') + '<span id="hero-boot">–</span></span>' +
          '<span class="info-chip">' + icon('speed') + '<span id="hero-load">Load –</span></span>' +
        '</div></section>' +
      sec('Quick profile', prefGroup('<div class="pref-row">' + profiles + '<div class="profile-note" id="profile-note"></div></div>')) +
      sec('Temperatures', '<div class="metric-grid cols-4">' +
        tempTile('l0', 'LITTLE0', 'CPU 0–3') +
        tempTile('l1', 'LITTLE1', 'CPU 4–7') +
        tempTile('g3d', 'GPU', 'Mali-G52') +
        tempTile('batt', 'Battery', '–') + '</div>') +
      sec('Live clocks', '<div class="metric-grid cols-4">' +
        clkTile('cpu0', 'CPU 0–3', 'Efficiency') +
        clkTile('cpu4', 'CPU 4–7', 'Performance') +
        clkTile('gpu', 'GPU', 'Mali-G52') +
        clkTile('mif', 'MIF Bus', 'Memory') + '</div>');
  }

  function cpuSection(n, title, cores) {
    const r = 'cpu' + n;
    return sec(title + ' (Cores ' + cores + ')', prefGroup(
      fEnum('gov' + n, { label: 'Governor', hint: 'Controls how quickly clocks respond to load' }) +
      fRange(r, { label: 'Frequency bounds', hint: 'Minimum and maximum scaling clocks' }) +
      '<div class="pref-subhead">schedutil rate limits</div>' +
      fNum('sup' + n, { label: 'Up delay', hint: 'Lower boosts faster on load spikes', min: 0, max: 20000, step: 100, unit: 'µs', na: 'Requires schedutil governor' }) +
      fNum('sdn' + n, { label: 'Down delay', hint: 'Lower drops clocks faster when idle', min: 0, max: 40000, step: 500, unit: 'µs', na: 'Requires schedutil governor' })
    ), '<span class="sec-pill" id="cur-' + r + '">–</span>');
  }

  function buildCpu() {
    return cpuSection(0, 'Efficiency cluster', '0–3') + cpuSection(4, 'Performance cluster', '4–7');
  }

  function buildGpu() {
    return sec('Mali-G52 governor & boost', prefGroup(
      fEnum('ggov', { label: 'Governor', hint: 'How the GPU scales clocks under load' }) +
      fFreq('ghs', { label: 'High-speed clock', hint: 'Target jump clock under sustained load' }) +
      fNum('ghsl', { label: 'High-speed load', hint: 'GPU load threshold to trigger boost', min: 0, max: 100, step: 1, unit: '%' }) +
      fNum('ghsd', { label: 'High-speed delay', hint: 'Consecutive high-load samples before jumping', min: 0, max: 20, step: 1, unit: '' })
    ), '<span class="sec-pill" id="cur-gpu">–</span>') +
    sec('Timing & clock range', prefGroup(
      fNum('gpoll', { label: 'DVFS polling', hint: 'Interval between GPU load checks', min: 4, max: 100, step: 2, unit: 'ms' }) +
      fNum('gpoff', { label: 'Autosuspend delay', hint: 'Time GPU stays awake after a frame', min: 0, max: 500, step: 10, unit: 'ms' }) +
      fRange('gpuR', { label: 'Clock lock', hint: 'Cap minimum and maximum GPU clock' })
    ));
  }

  function buildMemory() {
    return sec('Live usage', '<div class="metric-grid">' + memTile('ram', 'RAM used') + memTile('swap', 'Swap used') + '</div>') +
      sec('Bus frequencies', prefGroup(
        fRange('mifR', { label: 'MIF bus (memory interface)', hint: 'Higher minimum uses more battery' }) +
        fRange('intR', { label: 'INT bus (interconnect)', hint: 'Caps internal interconnect frequency' })
      ), '<span class="sec-pill" id="cur-mif">–</span>') +
      sec('Storage I/O & virtual memory', prefGroup(
        fEnum('iosched', { label: 'I/O scheduler', hint: 'Request ordering for eMMC storage' }) +
        fNum('ra', { label: 'Read-ahead', hint: 'Sequential prefetch size', min: 0, max: 2048, step: 32, unit: 'KB' }) +
        fNum('nrq', { label: 'Queue depth', hint: 'Block queue nr_requests', min: 4, max: 512, step: 4, unit: '' }) +
        fNum('swappiness', { label: 'vm.swappiness', hint: 'Higher swaps earlier (90 default for LZ4 zRAM)', min: 0, max: 200, step: 1, unit: '' }) +
        fNum('vfscache', { label: 'VFS cache pressure', hint: 'Lower keeps directory & inode cache longer', min: 10, max: 200, step: 5, unit: '' }) +
        fNum('dirty', { label: 'Dirty ratio', hint: 'Max dirty page % before sync writeback', min: 5, max: 60, step: 1, unit: '%' })
      )) +
      sec('Network', prefGroup(
        fEnum('tcpcc', { label: 'TCP congestion control', hint: 'BBR improves throughput on weak Wi-Fi / LTE' })
      ));
  }

  function buildSystem() {
    const spkMeta = S.amp === 'aw8896'
      ? { label: 'Speaker loudness', hint: 'AW8896 digital boost (0–8 dB)', na: 'AW8896 SmartPA active — speaker boost not exposed', min: 0, max: 8, step: 1, unit: 'dB' }
      : { label: 'Speaker loudness', hint: 'SMA1303 digital boost (0–8 dB)', na: 'SMA1303 speaker boost unavailable on this kernel', min: 0, max: 8, step: 1, unit: 'dB' };

    return sec('Smart thermal', prefGroup(
        fBool('vthEn', { label: 'Adaptive thermal guard', hint: 'Smoothly steps CPU/GPU ceilings before overheating' }) +
        fEnum('vthProf', { label: 'Thermal profile', hint: 'Cool (−4 °C), Balanced (default), or Performance (+4 °C)' })
      ), '<span class="sec-pill" id="cur-vth">–</span>') +
      sec('Input booster', prefGroup(
        fBool('ibEn', { label: 'Touch boost', hint: 'Boost CPU clocks briefly on touch events' }) +
        fText('ibHead', { label: 'Head parameters', hint: 'Release delay · frequencies' }) +
        fText('ibTail', { label: 'Tail parameters', hint: 'Release delay · frequencies' })
      )) +
      sec('Audio gain', prefGroup(
        fNum('spkgain', spkMeta) +
        fNum('micgain', { label: 'Mic ADC gain', hint: 'AUD3004X recording boost (0–12 dB)', min: 0, max: 12, step: 1, unit: 'dB' })
      )) +
      sec('Utilities', prefGroup(
        '<div class="pref-row"><div class="pref-head"><div class="pref-text"><span class="pref-label">Drop page & inode caches</span><span class="pref-hint">Syncs storage and reclaims reclaimable RAM immediately</span></div>' +
        '<button class="btn btn-tonal" type="button" data-act="dropcache">' + icon('db') + 'Drop</button></div></div>' +
        '<div class="pref-row"><div class="pref-head"><div class="pref-text"><span class="pref-label">Camera TDNR</span><span class="pref-hint" id="tdnr-hint">Off by default for sharp, ghost-free photos</span></div>' +
        '<label class="aosp-switch"><input type="checkbox" id="sw-tdnr"' + (S.tdnr === '1' ? ' checked' : '') + ' aria-label="Camera TDNR"><span class="track"><span class="thumb">' + icon('check') + '</span></span></label></div></div>'
      )) +
      '<div id="boot-sec"></div>' +
      sec('Thermal zones', '<div class="pref-group" id="thermal-list"></div>', '<span class="sec-pill" id="zone-count">–</span>');
  }

  function renderBootSection() {
    const el = $('#boot-sec'); if (!el) return;
    const c = S.cfg;
    const sub = c.exists
      ? 'Saved ' + (c.mtime ? ago(c.mtime) : '') + (c.size ? ' · ' + (c.size / 1024).toFixed(1) + ' KB' : '') + ' · applied 20 s after boot'
      : 'No boot profile saved yet. Changes reset after reboot.';
    el.innerHTML = sec('Boot profile', prefGroup(
      '<div class="pref-row"><div class="pref-head"><div class="pref-text"><span class="pref-label">Apply settings at boot</span><span class="pref-hint">' + esc(sub) + '</span></div>' +
      '<span class="tone-pill" data-tone="' + (c.exists ? 'cool' : '') + '">' + (c.exists ? 'Saved' : 'Off') + '</span></div>' +
      '<div class="btn-row">' +
        '<button class="btn btn-filled" type="button" data-act="save">' + icon('save') + 'Save now</button>' +
        '<button class="btn btn-outlined" type="button" data-act="viewcfg"' + (c.exists ? '' : ' disabled') + '>' + icon('file') + 'View</button>' +
        '<button class="btn btn-text" type="button" data-act="delcfg"' + (c.exists ? '' : ' disabled') + '>' + icon('trash') + 'Delete</button>' +
      '</div></div>'
    ));
    const hb = $('#hero-boot');
    if (hb) hb.textContent = c.exists ? 'Boot profile saved' : 'No boot profile';
  }

  function buildConsole() {
    const quick = [
      [VTH + '/active_stage', 'thermal stage'],
      [CL(0) + '/scaling_cur_freq', 'cpu0 clock'],
      [CL(4) + '/scaling_cur_freq', 'cpu4 clock'],
      [GPU + '/gpu_clock', 'gpu clock'],
      [MIF + '/cur_freq', 'mif clock'],
      ['/proc/sys/vm/swappiness', 'swappiness'],
      [CONFIG, 'saved config'],
    ];
    return sec('Raw sysfs access (root)', prefGroup(
      '<div class="pref-row"><div class="path-chips" aria-label="Quick paths">' +
        quick.map((q) => '<button class="path-chip" type="button" data-path="' + esc(q[0]) + '">' + esc(q[1]) + '</button>').join('') +
      '</div></div>' +
      '<div class="pref-row"><div class="pref-text"><span class="pref-label">Path</span></div>' +
        '<input class="aosp-input mono" id="raw-path" type="text" placeholder="/sys/…" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="pref-row"><div class="pref-text"><span class="pref-label">Value</span><span class="pref-hint">Only needed when writing</span></div>' +
        '<input class="aosp-input mono" id="raw-val" type="text" placeholder="value" autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '<div class="btn-row">' +
          '<button class="btn btn-tonal" type="button" id="raw-read">' + icon('search') + 'Read</button>' +
          '<button class="btn btn-filled" type="button" id="raw-write">' + icon('check') + 'Write</button>' +
          '<span style="flex:1"></span>' +
          '<button class="icon-btn" type="button" id="raw-copy" aria-label="Copy log" title="Copy log">' + icon('copy') + '</button>' +
          '<button class="icon-btn" type="button" id="raw-clear" aria-label="Clear log" title="Clear log">' + icon('close') + '</button>' +
        '</div>' +
        '<pre class="console-out" id="console" aria-live="polite"></pre></div>'
    ));
  }

  /* UI sync */
  function setPf(sl) {
    const mn = +sl.min, mx = +sl.max;
    sl.style.setProperty('--pf', mx > mn ? (sl.value - mn) / (mx - mn) : 0);
  }

  function syncAll() {
    for (const id of Object.keys(K)) syncField(id);
    $$('[data-dual]').forEach((d) => syncDual(d.dataset.dual));
    refreshDirty();
    const g0 = $('#cur-cpu0'), g4 = $('#cur-cpu4'), gg = $('#cur-gpu');
    if (g0) g0.textContent = S.base.gov0 || '–';
    if (g4) g4.textContent = S.base.gov4 || '–';
    if (gg) gg.textContent = S.base.ggov || '–';
  }

  function syncField(id) {
    const k = K[id], v = S.val[id], un = !S.ok[id];
    const f = $('[data-field="' + id + '"]'); if (!f) return;
    f.toggleAttribute('data-unsupported', un && !rangeOf[id]);
    if (k.kind === 'num') {
      const sl = $('[data-k="' + id + '"]', f), n = $('[data-n="' + id + '"]', f);
      if (sl) { if (num(v) > +sl.max) sl.max = v; sl.value = v; sl.disabled = un; setPf(sl); }
      if (n && document.activeElement !== n) { n.value = v; n.disabled = un; }
      $$('.step-btn', f).forEach((b) => { b.disabled = un; });
    } else if (k.kind === 'enum') {
      $$('input[data-k="' + id + '"]', f).forEach((r) => { r.checked = norm(r.value) === norm(v); r.disabled = un; });
    } else if (k.kind === 'bool') {
      const c = $('input[data-k="' + id + '"]', f); if (c) { c.checked = v === '1'; c.disabled = un; }
    } else if (k.kind === 'text') {
      const t = $('input[data-k="' + id + '"]', f); if (t && document.activeElement !== t) { t.value = v; t.disabled = un; }
    } else if (k.kind === 'freq' && !rangeOf[id]) {
      const sl = $('[data-f="' + id + '"]', f), opts = S.opts[id] || [];
      const fUn = un || !opts.length;
      if (sl && opts.length) { sl.value = idxOf(opts, v); sl.disabled = fUn; setPf(sl); const ro = $('[data-ro="' + id + '"]', f); if (ro) ro.textContent = fmtF(opts[+sl.value]); }
      $$('.step-btn', f).forEach((b) => { b.disabled = fUn; });
    }
  }

  function syncDual(rid) {
    const R = RANGES[rid], d = $('[data-dual="' + rid + '"]'); if (!d) return;
    const opts = S.opts[R.min] || []; if (opts.length < 2) return;
    const a = idxOf(opts, S.val[R.min]), b = idxOf(opts, S.val[R.max]), n = opts.length - 1;
    const un = !S.ok[R.min] || !S.ok[R.max];
    d.style.setProperty('--a', a / n); d.style.setProperty('--b', b / n);
    const vmin = $('[data-bval="' + rid + '-min"]', d), vmax = $('[data-bval="' + rid + '-max"]', d);
    if (vmin) vmin.textContent = fmtF(opts[a]);
    if (vmax) vmax.textContent = fmtF(opts[b]);
    $$('[data-bound="' + rid + '"]', d).forEach((btn) => {
      const end = btn.dataset.end, dir = +btn.dataset.dir;
      btn.disabled = un || (end === 'min' ? (dir < 0 ? a <= 0 : a >= b) : (dir < 0 ? b <= a : b >= n));
    });
    const f = d.closest('.pref-row'); if (f) f.toggleAttribute('data-unsupported', un);
  }

  function syncTdnrUi() {
    const sw = $('#sw-tdnr'), hint = $('#tdnr-hint');
    if (sw) sw.checked = S.tdnr === '1';
    if (hint) hint.textContent = S.tdnr === '1' ? 'Enabled (restart camera app to apply)' : 'Off by default for sharp, ghost-free photos';
  }

  /* input & click handlers */
  function onInput(e) {
    const t = e.target;
    if (t.matches('input.slider[data-k]')) {
      const id = t.dataset.k; S.val[id] = t.value; setPf(t);
      const n = $('[data-n="' + id + '"]'); if (n) n.value = t.value;
      refreshDirty();
    } else if (t.matches('input[data-n]')) {
      const id = t.dataset.n; if (t.value === '') return;
      S.val[id] = String(Math.max(0, Math.round(+t.value)));
      const sl = $('input.slider[data-k="' + id + '"]'); if (sl) { if (+t.value > +sl.max) sl.max = t.value; sl.value = t.value; setPf(sl); }
      refreshDirty();
    } else if (t.matches('input[data-f]')) {
      const id = t.dataset.f, opts = S.opts[id]; S.val[id] = opts[+t.value]; setPf(t);
      const ro = $('[data-ro="' + id + '"]'); if (ro) ro.textContent = fmtF(opts[+t.value]);
      refreshDirty();
    } else if (t.matches('input.aosp-input[data-k]')) {
      S.val[t.dataset.k] = t.value; refreshDirty();
    }
  }

  function onChange(e) {
    const t = e.target;
    if (t.id === 'sw-tdnr') { setTdnr(t.checked ? '1' : '0'); return; }
    if (t.matches('input[name="profile"]')) { setPreset(t.value); return; }
    if (t.matches('input[type="radio"][data-k]')) { S.val[t.dataset.k] = t.value; refreshDirty(); }
    else if (t.matches('input[type="checkbox"][data-k]')) { S.val[t.dataset.k] = t.checked ? '1' : '0'; refreshDirty(); }
  }

  function onClick(e) {
    const sk = e.target.closest('[data-step-k]');
    if (sk) {
      const id = sk.dataset.stepK, dir = +sk.dataset.stepDir, amt = +sk.dataset.stepAmt || 1;
      const mn = +sk.dataset.stepMin, mx = +sk.dataset.stepMax;
      const cur = num(S.val[id]);
      S.val[id] = String(Math.round(Math.max(mn, Math.min(mx, (isNaN(cur) ? mn : cur) + dir * amt))));
      syncField(id); refreshDirty();
      return;
    }
    const sf = e.target.closest('[data-step-f]');
    if (sf) {
      const id = sf.dataset.stepF, dir = +sf.dataset.stepDir, opts = S.opts[id] || [];
      if (!opts.length) return;
      S.val[id] = opts[Math.max(0, Math.min(opts.length - 1, idxOf(opts, S.val[id]) + dir))];
      syncField(id); refreshDirty();
      return;
    }
    const sb = e.target.closest('[data-bound]');
    if (sb) {
      const rid = sb.dataset.bound, end = sb.dataset.end, dir = +sb.dataset.dir;
      const R = RANGES[rid], opts = S.opts[R.min] || [];
      if (opts.length < 2) return;
      let a = idxOf(opts, S.val[R.min]), b = idxOf(opts, S.val[R.max]);
      if (end === 'min') a = Math.max(0, Math.min(b, a + dir));
      else b = Math.max(a, Math.min(opts.length - 1, b + dir));
      S.val[R.min] = opts[a]; S.val[R.max] = opts[b];
      syncDual(rid); refreshDirty();
      return;
    }
    const a = e.target.closest('[data-act]');
    if (a) {
      const act = a.dataset.act;
      if (act === 'reload') reload(a);
      else if (act === 'dropcache') dropCache();
      else if (act === 'save') save();
      else if (act === 'viewcfg') { go('console'); $('#raw-path').value = CONFIG; rawRead(); }
      else if (act === 'delcfg') confirmDelete();
      return;
    }
    const p = e.target.closest('[data-path]');
    if (p) { $('#raw-path').value = p.dataset.path; rawRead(); }
  }

  async function dropCache() {
    busy(true);
    await B.run('sync && echo 3 > /proc/sys/vm/drop_caches');
    busy(false);
    log('dropped page/dentry/inode caches', 'ok');
    toast('Memory caches cleared');
    poll();
  }

  async function setTdnr(next) {
    busy(true);
    await B.run('setprop persist.vendor.vmuru.tdnr ' + next);
    S.tdnr = next;
    syncTdnrUi();
    busy(false);
    log('persist.vendor.vmuru.tdnr -> ' + next, 'ok');
    toast('Camera TDNR ' + (next === '1' ? 'enabled (restart camera)' : 'disabled (sharp mode)'));
  }

  async function reload(btn) {
    if (btn) btn.setAttribute('data-busy', '');
    busy(true);
    await refresh(false);
    S.cfg = await B.fileInfo(CONFIG);
    renderBootSection();
    await poll();
    if (btn) btn.removeAttribute('data-busy');
    busy(false);
    toast('Reloaded from device');
  }

  function confirmDelete() {
    const d = $('#dlg-confirm');
    $('#dlg-confirm-sum').textContent = 'Your saved values will no longer be re-applied at boot. Current live values stay active until reboot.';
    if (!d.open) d.showModal();
    $('#dlg-confirm-ok').onclick = async () => {
      d.close();
      const ok = await B.deleteFile(CONFIG);
      S.cfg = await B.fileInfo(CONFIG);
      renderBootSection();
      log(ok ? 'deleted ' + CONFIG : 'could not delete ' + CONFIG, ok ? 'ok' : 'bad');
      toast(ok ? 'Boot profile deleted' : 'Could not delete', ok ? '' : 'bad');
    };
  }

  /* raw console */
  async function rawRead() {
    const p = $('#raw-path').value.trim();
    if (!p) { toast('Enter a path first', 'bad'); return; }
    busy(true);
    const r = await B.readMany([p]);
    busy(false);
    const v = r[p];
    if (v === null || v === undefined) log(p + ': not found', 'bad');
    else if (v.indexOf('\n') >= 0) { log(p); log(v); }
    else log(p + ' = ' + (v || '(empty)'));
  }

  async function rawWrite() {
    const p = $('#raw-path').value.trim(), v = $('#raw-val').value;
    if (!p) { toast('Enter a path first', 'bad'); return; }
    busy(true);
    const res = await B.writeMany([{ path: p, val: v }]);
    const back = await B.readMany([p]);
    busy(false);
    if (res[0]) log('wrote ' + p + ' = ' + v + (back[p] != null && norm(back[p]) !== norm(v) ? ' (reads back ' + back[p] + ')' : ''), 'ok');
    else log('write failed: ' + p, 'bad');
    setTimeout(() => poll(), 200);
  }

  /* live telemetry */
  const HIST = { cpu0: [], cpu4: [], gpu: [], mif: [] };
  const HISTN = 28;
  const TEMPS = { l0: ['LITTLE0'], l1: ['LITTLE1'], g3d: ['G3D'], batt: ['battery', 'Battery', 'batt'] };
  const tone = (t, batt) => (batt ? (t >= 43 ? 'hot' : t >= 38 ? 'warm' : 'cool') : t >= 62 ? 'hot' : t >= 48 ? 'warm' : 'cool');
  const TONE_LABEL = { cool: 'Cool', warm: 'Warm', hot: 'Hot' };
  const VTH_STAGES = ['Burst', 'Stock peak', 'Sustained', 'Hot', 'Thermal guard'];
  let zoneNames = null, polling = false;

  const STATS = [
    'for z in /sys/class/thermal/thermal_zone*; do echo "Z|$(cat $z/type 2>/dev/null)|$(cat $z/temp 2>/dev/null)"; done',
    'echo "C0|$(cat ' + CL(0) + '/scaling_cur_freq 2>/dev/null)"',
    'echo "C4|$(cat ' + CL(4) + '/scaling_cur_freq 2>/dev/null)"',
    'echo "G|$(cat ' + GPU + '/gpu_clock 2>/dev/null)"',
    'echo "M|$(cat ' + MIF + '/cur_freq 2>/dev/null)"',
    'echo "B|$(cat /sys/class/power_supply/battery/capacity 2>/dev/null)|$(cat /sys/class/power_supply/battery/status 2>/dev/null)"',
    "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo | sed 's/^/R|/'",
    'echo "L|$(cat /proc/loadavg 2>/dev/null)"',
    'echo "VT|$(cat ' + VTH + '/active_stage 2>/dev/null)|$(cat ' + VTH + '/enabled 2>/dev/null)"',
  ].join('\n');

  function parseStats(txt) {
    const o = { zones: {}, mem: {}, load: null, batt: null };
    for (const line of txt.split('\n')) {
      const p = line.split('|');
      if (p[0] === 'Z' && p[1]) { const v = parseInt(p[2], 10); if (!isNaN(v)) o.zones[p[1]] = Math.abs(v) >= 1000 ? v / 1000 : v; }
      else if (p[0] === 'C0') o.c0 = parseInt(p[1], 10);
      else if (p[0] === 'C4') o.c4 = parseInt(p[1], 10);
      else if (p[0] === 'G') o.g = parseInt(p[1], 10);
      else if (p[0] === 'M') o.m = parseInt(p[1], 10);
      else if (p[0] === 'B') o.batt = { pct: parseInt(p[1], 10), status: p[2] || '' };
      else if (p[0] === 'R') { const m = /^(\w+):\s+(\d+)/.exec(p[1] || ''); if (m) o.mem[m[1]] = +m[2]; }
      else if (p[0] === 'L') o.load = parseFloat(p[1]);
      else if (p[0] === 'VT') o.vth = { stage: parseInt(p[1], 10), en: p[2] ? p[2].trim() : '' };
    }
    return o;
  }

  function findZone(zones, names) {
    for (const n of names) if (zones[n] !== undefined) return [n, zones[n]];
    const key = Object.keys(zones).find((k) => names.some((n) => k.toLowerCase() === n.toLowerCase()));
    return key ? [key, zones[key]] : [null, NaN];
  }

  function spark(id, arr, lo, hi) {
    const w = 100, h = 30, n = arr.length;
    if (n < 2) return;
    lo = Math.min(lo, Math.min.apply(null, arr));
    hi = Math.max(hi, Math.max.apply(null, arr));
    if (hi - lo < 1) hi = lo + 1;
    const x0 = ((HISTN - n) / (HISTN - 1)) * w;
    const pts = arr.map((v, i) => [x0 + (i / (n - 1)) * (w - x0), h - 3 - ((v - lo) / (hi - lo)) * (h - 6)]);
    let d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i - 1][0] + pts[i][0]) / 2;
      d += 'C' + mx.toFixed(1) + ' ' + pts[i - 1][1].toFixed(1) + ',' + mx.toFixed(1) + ' ' + pts[i][1].toFixed(1) + ',' + pts[i][0].toFixed(1) + ' ' + pts[i][1].toFixed(1);
    }
    const sl = $('#sl-' + id), sa = $('#sa-' + id);
    if (sl) sl.setAttribute('d', d);
    if (sa) sa.setAttribute('d', d + 'L' + pts[pts.length - 1][0].toFixed(1) + ' ' + h + 'L' + pts[0][0].toFixed(1) + ' ' + h + 'Z');
  }

  function setMeter(id, frac) {
    const m = $('#m-' + id);
    if (m) m.style.setProperty('--p', Math.max(0, Math.min(1, isNaN(frac) ? 0 : frac)).toFixed(3));
  }

  function paintStats(st) {
    let hottest = { t: -1, name: '' };
    for (const id of Object.keys(TEMPS)) {
      const [name, t] = findZone(st.zones, TEMPS[id]);
      const tile = $('#tile-' + id); if (!tile) continue;
      const vEl = $('#v-' + id); if (vEl) vEl.textContent = isNaN(t) ? '–' : t.toFixed(1);
      const tn = isNaN(t) ? 'cool' : tone(t, id === 'batt');
      tile.dataset.tone = tn;
      const b = $('#badge-' + id);
      if (b) { b.textContent = isNaN(t) ? 'n/a' : TONE_LABEL[tn]; b.dataset.tone = isNaN(t) ? '' : tn; }
      setMeter(id, isNaN(t) ? 0 : (t - 25) / 50);
      if (id === 'batt' && st.batt && !isNaN(st.batt.pct)) {
        const sub = $('#sub-batt');
        if (sub) sub.textContent = st.batt.pct + '% · ' + (st.batt.status || '').toLowerCase();
      }
      if (id !== 'batt' && !isNaN(t) && t > hottest.t) hottest = { t, name: name || id };
    }
    const hero = $('#hero');
    if (hero && hottest.t > 0) {
      const tn = tone(hottest.t);
      hero.dataset.state = tn;
      $('#hero-title').textContent = tn === 'cool' ? 'Running cool' : tn === 'warm' ? 'Getting warm' : 'Running hot';
      $('#hero-sub').textContent = 'Hottest sensor: ' + hottest.name + ' at ' + hottest.t.toFixed(1) + ' °C';
    }
    const hl = $('#hero-load');
    if (hl && st.load != null && !isNaN(st.load)) hl.textContent = 'Load ' + st.load.toFixed(2);
    const vthWrap = $('#hero-vth-wrap'), vthEl = $('#hero-vth'), curVth = $('#cur-vth');
    if (st.vth && !isNaN(st.vth.stage)) {
      const stg = st.vth.en === '0' ? 'Guard off' : (VTH_STAGES[st.vth.stage] || ('Stage ' + st.vth.stage));
      if (vthWrap) vthWrap.hidden = false;
      if (vthEl) vthEl.textContent = stg;
      if (curVth) curVth.textContent = stg;
    } else if (curVth) {
      curVth.textContent = S.ok.vthEn ? (S.val.vthEn === '1' ? 'Active' : 'Off') : 'n/a';
    }

    const clk = [['cpu0', st.c0, S.opts.max0], ['cpu4', st.c4, S.opts.max4], ['gpu', st.g, S.opts.gmax], ['mif', st.m, S.opts.mifmax]];
    for (const [id, raw, opts] of clk) {
      const m = mhzOf(raw);
      const el = $('#v-' + id);
      if (el) el.textContent = isNaN(m) ? '–' : String(Math.round(m));
      if (!isNaN(m)) {
        const h = HIST[id]; h.push(m); if (h.length > HISTN) h.shift();
        const lo = opts && opts.length ? mhzOf(opts[0]) : 0;
        const hi = opts && opts.length ? mhzOf(opts[opts.length - 1]) : m;
        spark(id, h, lo, hi);
      }
    }
    const cm = $('#cur-mif');
    if (cm && !isNaN(st.m)) cm.textContent = fmtF(st.m);

    const M = st.mem;
    if (M.MemTotal) {
      const used = M.MemTotal - (M.MemAvailable || 0), pct = (used / M.MemTotal) * 100;
      const er = $('#v-ram');
      if (er) { er.textContent = Math.round(pct); $('#sub-ram').textContent = fmtBytes(used) + ' / ' + fmtBytes(M.MemTotal); setMeter('ram', pct / 100); }
      const swapUsed = M.SwapTotal ? (M.SwapTotal - (M.SwapFree || 0)) : 0;
      const sp = M.SwapTotal ? (swapUsed / M.SwapTotal) * 100 : 0;
      const es = $('#v-swap');
      if (es) { es.textContent = Math.round(sp); $('#sub-swap').textContent = M.SwapTotal ? fmtBytes(swapUsed) + ' / ' + fmtBytes(M.SwapTotal) : 'No swap'; setMeter('swap', sp / 100); }
    }
    paintZones(st.zones);
  }

  function paintZones(zones) {
    const host = $('#thermal-list'); if (!host) return;
    const names = Object.keys(zones);
    if (!zoneNames || zoneNames.join() !== names.join()) {
      zoneNames = names;
      host.innerHTML = names.map((n) =>
        '<div class="pref-row zone-row" data-zone="' + esc(n) + '">' +
          '<div class="pref-text"><span class="pref-label">' + esc(n) + '</span><span class="pref-hint" data-zs>–</span></div>' +
          '<span class="tone-pill" data-zb>–</span></div>'
      ).join('');
      const zc = $('#zone-count');
      if (zc) zc.textContent = names.length + ' zones';
    }
    names.forEach((n) => {
      const row = host.querySelector('[data-zone="' + CSS.escape(n) + '"]'); if (!row) return;
      const t = zones[n], tn = tone(t, /batt/i.test(n));
      const zb = row.querySelector('[data-zb]');
      zb.textContent = t.toFixed(1) + ' °C';
      zb.dataset.tone = tn;
      row.querySelector('[data-zs]').textContent = TONE_LABEL[tn];
    });
  }

  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const txt = await B.run(STATS);
      paintStats(parseStats(txt));
    } catch (e) { /* keep polling loop resilient */ }
    polling = false;
  }

  let pollT = 0;
  function schedule() {
    clearTimeout(pollT);
    if (document.hidden) return;
    const interval = current === 'live' ? 2000 : (current === 'memory' || current === 'system') ? 4500 : 0;
    if (!interval) return;
    pollT = setTimeout(async () => { await poll(); schedule(); }, interval);
  }

  /* navigation */
  let current = 'live', prevTab = 'live';
  const ALL_IDS = ['live', 'cpu', 'gpu', 'memory', 'system', 'console'];

  function renderNav() {
    $('#nav-list').innerHTML = NAV_TABS.map((p) => {
      const active = p.id === current;
      return '<li><button class="nav-btn' + (active ? ' active' : '') + '" type="button" data-nav="' + p.id + '"' + (active ? ' aria-current="page"' : '') + '>' +
        '<span class="nav-pill">' + icon(p.icon) + '</span><span class="nav-label">' + p.label + '</span></button></li>';
    }).join('');
  }

  function updateHeader() {
    const isCon = current === 'console';
    $('#btn-back').hidden = !isCon;
    const logo = $('.brand-logo');
    if (logo) logo.hidden = isCon;
    $('#btn-console').setAttribute('aria-pressed', isCon ? 'true' : 'false');
    $('#bar-title').textContent = isCon ? 'Root Console' : 'Vmuru Tuner';
    const sub = (S.model ? S.model + ' · ' : '') + (S.kernel || 'vmuru') + (B.mode === 'demo' ? ' · demo' : '');
    $('#bar-sub').textContent = isCon ? 'Direct sysfs read/write' : sub;
  }

  function go(id, noPush) {
    if (!ALL_IDS.includes(id)) id = 'live';
    if (id !== 'console') prevTab = id;
    current = id;
    $$('.panel').forEach((p) => { p.hidden = p.dataset.panel !== id; });
    renderNav();
    updateHeader();
    window.scrollTo(0, 0);
    if (!noPush && location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    schedule();
    if (id === 'live' || id === 'memory' || id === 'system') poll();
  }

  /* device info dialog */
  async function showInfo() {
    const d = $('#dlg-info');
    if (!d.open) d.showModal();
    const body = $('#dlg-info-body');
    body.innerHTML = '<div style="display:grid;place-items:center;padding:24px"><div class="spinner"></div></div>';
    const txt = await B.run([
      'echo "model|$(getprop ro.product.model)"',
      'echo "android|$(getprop ro.build.version.release)"',
      'echo "kernel|$(uname -r)"',
      'echo "selinux|$(getenforce 2>/dev/null)"',
      'echo "up|$(cut -d. -f1 /proc/uptime)"',
      'echo "soc|$(getprop ro.board.platform)"',
    ].join('\n'));
    const m = {};
    txt.split('\n').forEach((l) => { const i = l.indexOf('|'); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1).trim(); });
    const prop = (await B.readMany([MODDIR + '/module.prop']))[MODDIR + '/module.prop'] || '';
    const ver = (/^version=(.*)$/m.exec(prop) || [])[1] || VERSION;
    $('#dlg-info-sum').textContent = 'Version ' + ver + (B.mode === 'demo' ? ' · demo mode' : '');
    const rows = [
      ['Device', m.model || S.model || '–'],
      ['Android', m.android || '–'],
      ['Kernel', m.kernel || S.kernel || '–'],
      ['SoC', m.soc || '–'],
      ['Audio amp', S.amp.toUpperCase()],
      ['SELinux', m.selinux || '–'],
      ['Uptime', m.up ? uptime(+m.up) : '–'],
    ];
    body.innerHTML = '<div class="kv-list">' + rows.map((r) => '<div class="kv-row"><span>' + r[0] + '</span><span>' + esc(r[1]) + '</span></div>').join('') + '</div>' +
      '<div class="dlg-note">Changes apply immediately at runtime. Press Save to write config.sh so service.sh re-applies them ~20 s after boot.</div>';
  }

  /* chrome & lifecycle */
  function setupChrome() {
    initTheme();
    const bar = $('#top-bar');
    const onScroll = () => bar.toggleAttribute('data-lifted', window.scrollY > 4);
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    let kbT;
    document.addEventListener('focusin', (e) => {
      if (e.target.matches('input[type=text], input[type=number]')) { clearTimeout(kbT); root.setAttribute('data-kb', ''); }
    });
    document.addEventListener('focusout', () => { kbT = setTimeout(() => root.removeAttribute('data-kb'), 120); });

    $$('dialog').forEach((d) => {
      d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    });

    $('#brand').addEventListener('click', showInfo);
    $('#btn-back').addEventListener('click', () => go(prevTab || 'live'));
    $('#btn-console').addEventListener('click', () => go(current === 'console' ? (prevTab || 'live') : 'console'));
    $('#btn-theme').addEventListener('click', () => setTheme(root.dataset.theme === 'light' ? 'dark' : 'light'));

    /* double-tap empty header area for quick save */
    let lastTap = 0;
    bar.addEventListener('pointerup', (e) => {
      if (e.target.closest('button, a')) return;
      const now = Date.now();
      if (now - lastTap < 350) { lastTap = 0; save(); }
      else lastTap = now;
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearTimeout(pollT);
      else { if (current === 'live' || current === 'memory' || current === 'system') poll(); schedule(); }
    });
    addEventListener('hashchange', () => go(location.hash.slice(1), true));
  }

  async function start() {
    setupChrome();
    if (!B.available) {
      $('#boot').hidden = true;
      $('#nosu').hidden = false;
      $('#bar-sub').textContent = 'No root bridge';
      return;
    }

    busy(true);
    const probe = await B.run([
      'echo "model|$(getprop ro.product.model)"',
      'echo "sku|$(getprop ro.boot.product.vendor.sku)"',
      'echo "bl|$(getprop ro.boot.bootloader)"',
      'echo "tdnr|$(getprop persist.vendor.vmuru.tdnr)"',
      'if [ -e /sys/module/aw8896/parameters/spk_gain_boost_db ]; then echo "awparam|/sys/module/aw8896/parameters/spk_gain_boost_db"; elif [ -e /sys/module/aw8896_smartpa/parameters/spk_gain_boost_db ]; then echo "awparam|/sys/module/aw8896_smartpa/parameters/spk_gain_boost_db"; fi',
      'for d in /sys/bus/i2c/drivers/aw8896*/[0-9]*; do [ -e "$d" ] && echo "amp|aw8896" && break; done',
      'for d in /sys/bus/i2c/drivers/sma1303*/[0-9]*; do [ -e "$d" ] && echo "amp|sma1303" && break; done',
    ].join('\n'));

    const info = {};
    probe.split('\n').forEach((l) => { const i = l.indexOf('|'); if (i > 0) info[l.slice(0, i)] = l.slice(i + 1).trim(); });
    S.model = info.model || '';
    S.tdnr = info.tdnr === '1' ? '1' : '0';

    if (info.amp === 'aw8896' || info.awparam || (!info.amp && (info.sku === 'm12' || info.sku === 'f12' || /(M127|F127)/i.test((info.model || '') + ' ' + (info.bl || ''))))) {
      S.amp = 'aw8896';
      K.spkgain.path = info.awparam || '/sys/module/aw8896/parameters/spk_gain_boost_db';
    } else {
      S.amp = 'sma1303';
      K.spkgain.path = '/sys/module/sma1303/parameters/spk_gain_boost_db';
    }

    await readAll();
    S.cfg = await B.fileInfo(CONFIG);
    busy(false);

    const builders = { live: buildLive, cpu: buildCpu, gpu: buildGpu, memory: buildMemory, system: buildSystem, console: buildConsole };
    const host = $('#panels');
    host.innerHTML = ALL_IDS.map((id) => '<div class="panel" data-panel="' + id + '" hidden>' + builders[id]() + '</div>').join('');
    host.hidden = false;
    $('#boot').hidden = true;
    $('#nav-bar').hidden = false;
    $('#action-bar').hidden = false;

    renderBootSection();
    syncTdnrUi();

    const con = $('#console');
    logLines.forEach((l) => con.appendChild(logLine(l)));

    /* Touch scroll-guard: vertical swipes over a slider restore its pre-touch value */
    let slGuard = null;
    host.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || !e.target.matches('input.slider')) return;
      const t = e.target, id = t.dataset.k || t.dataset.f;
      slGuard = { el: t, id, prevVal: S.val[id], prevIdx: t.value, x: e.clientX, y: e.clientY, locked: null };
    }, { passive: true });
    host.addEventListener('pointermove', (e) => {
      if (!slGuard || slGuard.locked) return;
      const dx = Math.abs(e.clientX - slGuard.x), dy = Math.abs(e.clientY - slGuard.y);
      if (dy > 8 && dy > dx * 1.2) {
        slGuard.locked = 'scroll';
        S.val[slGuard.id] = slGuard.prevVal;
        slGuard.el.value = slGuard.prevIdx;
        syncField(slGuard.id);
        refreshDirty();
      } else if (dx > 8) {
        slGuard.locked = 'drag';
      }
    }, { passive: true });
    const clearGuard = () => { slGuard = null; };
    addEventListener('pointerup', clearGuard, { passive: true });
    addEventListener('pointercancel', clearGuard, { passive: true });

    host.addEventListener('input', (e) => {
      if (slGuard && slGuard.el === e.target && slGuard.locked === 'scroll') {
        slGuard.el.value = slGuard.prevIdx;
        return;
      }
      onInput(e);
    });
    host.addEventListener('change', onChange);
    document.addEventListener('click', (e) => {
      onClick(e);
      const n = e.target.closest('[data-nav]');
      if (n) go(n.dataset.nav);
    });

    $('#btn-apply').addEventListener('click', () => apply());
    $('#btn-save').addEventListener('click', save);
    $('#btn-discard').addEventListener('click', discard);
    $('#raw-read').addEventListener('click', rawRead);
    $('#raw-write').addEventListener('click', rawWrite);
    $('#raw-clear').addEventListener('click', () => { logLines.length = 0; $('#console').textContent = ''; });
    $('#raw-copy').addEventListener('click', async () => {
      const t = logLines.map((l) => l.t + '  ' + l.msg).join('\n');
      try { await navigator.clipboard.writeText(t); toast('Log copied'); }
      catch (e) {
        const r = document.createRange(); r.selectNodeContents($('#console'));
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        toast('Log selected');
      }
    });
    $('#raw-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rawRead(); } });
    $('#raw-val').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rawWrite(); } });

    log('connected · kernel ' + (S.kernel || 'unknown') + ' · ' + (B.mode === 'demo' ? 'demo mode' : 'KernelSU'), 'ok');
    syncAll();
    go(location.hash.slice(1) || 'live', true);
    await poll();
    schedule();
  }

  document.addEventListener('DOMContentLoaded', start);
})();
