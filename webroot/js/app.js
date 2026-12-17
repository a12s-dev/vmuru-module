/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Copyright (C) 2026 Varifocal. Licensed under the GNU AGPL v3.0 or later. See LICENSE.
 *
 * Vmuru Tuner WebUI. Renders every control from one knob schema, batches all
 * sysfs access through Bridge, tracks unsaved changes, and verifies every write
 * by reading the value back.
 */
(function () {
  'use strict';

  const B = window.Bridge, UI = window.UI, SH = window.VM_SHAPES || { paths: {} };
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const root = document.documentElement;
  const icon = UI.icon;
  const VERSION = '2.4';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => { const n = parseFloat(v); return isNaN(n) ? NaN : n; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* paths */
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

  /* schema */
  const K = {};
  const knob = (id, path, o) => { K[id] = Object.assign({ id, path, kind: 'num' }, o); };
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

  /** Min/max pairs, written max -> min -> max so raising or lowering both work. */
  const RANGES = {
    cpu0: { min: 'min0', max: 'max0', label: 'Frequency bounds' },
    cpu4: { min: 'min4', max: 'max4', label: 'Frequency bounds' },
    gpuR: { min: 'gmin', max: 'gmax', label: 'Clock lock (min – max)' },
    mifR: { min: 'mifmin', max: 'mifmax', label: 'Frequency bounds' },
    intR: { min: 'intmin', max: 'intmax', label: 'Frequency bounds' },
  };
  const rangeOf = {};
  Object.keys(RANGES).forEach((r) => { rangeOf[RANGES[r].min] = r; rangeOf[RANGES[r].max] = r; });

  const S = { val: {}, base: {}, ok: {}, opts: {}, cpuCur: {}, kernel: '', amp: 'sma1303', cfg: { exists: false }, preset: null };

  /* profiles */
  const PRESETS = {
    eco: { name: 'Eco', icon: 'leaf', sup: 2000, sdn: 4000, ghs: 520000, ghsl: 82, ghsd: 2, gpoll: 24, gpoff: 40, vthEn: '1', vthProf: '0', note: 'Cooler thermal ceiling, slower ramp and quick drop-down. Best for battery life.' },
    balanced: { name: 'Balanced', icon: 'balance', sup: 1500, sdn: 6000, ghs: 598000, ghsl: 75, ghsd: 1, gpoll: 16, gpoff: 50, vthEn: '1', vthProf: '1', note: 'Vmuru defaults. Balanced thermal guard with fast drop-down and clean Mali ramp.' },
    performance: { name: 'Perf', icon: 'bolt', sup: 500, sdn: 10000, ghs: 754000, ghsl: 68, ghsd: 1, gpoll: 16, gpoff: 100, vthEn: '1', vthProf: '2', note: 'Higher thermal headroom, faster CPU ramp and earlier GPU boost.' },
    gaming: { name: 'Gaming', icon: 'gamepad', sup: 500, sdn: 12000, ghs: 754000, ghsl: 65, ghsd: 0, gpoll: 16, gpoff: 120, vthEn: '1', vthProf: '1', note: 'Sustained gaming profile. Snappy GPU ramp with Balanced thermal guard to avoid overheating.' },
  };
  const presetValues = (p) => ({ sup0: p.sup, sup4: p.sup, sdn0: p.sdn, sdn4: p.sdn, ghs: p.ghs, ghsl: p.ghsl, ghsd: p.ghsd, gpoll: p.gpoll, gpoff: p.gpoff, vthEn: p.vthEn, vthProf: p.vthProf });

  /* format */
  const mhzOf = (v) => { const n = +v; return n >= 1e8 ? n / 1e6 : n >= 1e4 ? n / 1e3 : n; };
  const fmtF = (v) => { const m = mhzOf(v); if (isNaN(m)) return '–'; return m >= 1000 ? (m / 1000).toFixed(2) + ' GHz' : Math.round(m) + ' MHz'; };
  const fmtBytes = (kb) => (kb >= 1048576 ? (kb / 1048576).toFixed(1) + ' GB' : Math.round(kb / 1024) + ' MB');
  const norm = (v) => { const s = String(v == null ? '' : v).trim(); const n = +s; return s !== '' && !isNaN(n) ? String(n) : s; };
  const ago = (ms) => {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  };
  const uptime = (s) => { s = Math.round(s); const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return (d ? d + 'd ' : '') + h + 'h ' + m + 'm'; };

  /* toast */
  let toastT;
  function toast(msg, tone) {
    const t = $('#toast');
    $('#toast-text').textContent = msg;
    t.dataset.tone = tone || '';
    t.setAttribute('data-show', '');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.removeAttribute('data-show'), tone === 'bad' ? 3600 : 2400);
  }
  let busyN = 0;
  function busy(on) { busyN = Math.max(0, busyN + (on ? 1 : -1)); if (busyN) { root.setAttribute('data-busy', ''); if (UI.wakeWavy) UI.wakeWavy(); } else root.removeAttribute('data-busy'); }

  /* console */
  const logLines = [];
  function log(msg, cls) {
    const d = new Date(), t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
    logLines.push({ t, msg, cls });
    if (logLines.length > 300) logLines.shift();
    const c = $('#console');
    if (c) { c.appendChild(logLine(logLines[logLines.length - 1])); c.scrollTop = c.scrollHeight; }
  }
  function logLine(l) {
    const row = document.createElement('div');
    const t = document.createElement('span'); t.className = 'dim'; t.textContent = l.t + '  ';
    const m = document.createElement('span'); if (l.cls) m.className = l.cls; m.textContent = l.msg;
    row.append(t, m);
    return row;
  }

  /* data */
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
        // Some kernels list GPU clocks in MHz but accept kHz in the sysfs node: scale the list to the node's unit.
        const mx = Math.max.apply(null, list.map(Number).concat([0]));
        if (cur >= 1e4 && mx > 0 && mx < 1e4) list = list.map((x) => String(Number(x) * 1000));
        list = Array.from(new Set(list)).sort((a, b) => a - b);
      }
      if (k.kind === 'enum' && S.base[k.id] && !list.includes(S.base[k.id])) list.unshift(S.base[k.id]);
      S.opts[k.id] = list;
      if (k.kind === 'enum' && !list.length) S.ok[k.id] = false;
      if (k.kind === 'freq' && !list.length) S.ok[k.id] = false;
    }
    // Presets are defined in the node's own unit, so snap the GPU boost clock to the nearest listed step.
    S.val = Object.assign({}, S.base);
  }

  /** Re-read the device and update base (and untouched values) without rebuilding the DOM. */
  async function refresh(keepEdits) {
    const prev = Object.assign({}, S.val), prevBase = Object.assign({}, S.base);
    await readAll();
    if (keepEdits) Object.keys(prev).forEach((id) => { if (norm(prev[id]) !== norm(prevBase[id])) S.val[id] = prev[id]; });
    syncAll();
  }

  /* dirty */
  const isDirty = (id) => S.ok[id] && norm(S.val[id]) !== norm(S.base[id]);
  const dirtyIds = () => Object.keys(K).filter(isDirty);

  function refreshDirty() {
    const ids = dirtyIds();
    $$('[data-field]').forEach((f) => {
      const id = f.dataset.field;
      const r = RANGES[id];
      f.toggleAttribute('data-dirty', r ? isDirty(r.min) || isDirty(r.max) : isDirty(id));
    });
    const dock = $('#dock');
    const n = ids.length;
    if (n) {
      $('#dock-count').textContent = n + (n === 1 ? ' change' : ' changes');
      $('#dock-sub').textContent = 'Unapplied';
    }
    dock.toggleAttribute('data-show', n > 0);
    detectPreset();
  }

  /* writes */
  function buildWrites(ids) {
    const done = new Set(), out = [];
    const sorted = ids.slice().sort((a, b) => K[a].group - K[b].group || 0);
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

  /** Apply every pending change, verify by read-back. Returns {ok, fail}. */
  async function apply(opts) {
    opts = opts || {};
    const ids = dirtyIds();
    if (!ids.length) return { ok: 0, fail: 0 };
    const btn = $('#btn-apply');
    btn.setAttribute('data-busy', ''); busy(true);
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
      if (got != null && norm(got) === norm(want)) { ok++; S.base[id] = want; log(id + ' ← ' + want, 'ok'); }
      else {
        fail++;
        if (got != null) { S.base[id] = got; S.val[id] = got; log(id + ': wanted ' + want + ', kernel kept ' + got + (wrote ? '' : ' (write rejected)'), 'bad'); }
        else log(id + ': write failed (' + k.path + ')', 'bad');
      }
    }
    // Governor changes can add or remove dependent nodes (schedutil rate limits).
    if (ids.some((i) => /^gov/.test(i))) { await refresh(true); }
    syncAll();
    btn.removeAttribute('data-busy'); busy(false);
    if (!opts.silent) toast(fail ? 'Applied ' + ok + ' · ' + fail + ' not accepted' : ok + (ok === 1 ? ' change applied' : ' changes applied'), fail ? 'bad' : '');
    return { ok, fail };
  }

  function configText() {
    const L = ['#!/system/bin/sh', '# Vmuru Tuner saved profile (generated ' + new Date().toISOString() + ')', '# Sourced by service.sh about 20 s after boot.', 'setv() { [ -e "$1" ] && echo "$2" > "$1" 2>/dev/null; }', ''];
    const put = (path, v) => { if (path && v !== undefined && v !== null && String(v) !== '') L.push('setv ' + B.q(path) + ' ' + B.q(v)); };
    const ids = Object.keys(K).filter((id) => S.ok[id]);
    const done = new Set();
    ids.sort((a, b) => K[a].group - K[b].group).forEach((id) => {
      const r = rangeOf[id];
      if (r) {
        if (done.has(r)) return; done.add(r);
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
    btn.setAttribute('data-busy', ''); busy(true);
    const r = await apply({ silent: true });
    const ok = await B.saveFile(CONFIG, configText());
    S.cfg = await B.fileInfo(CONFIG);
    btn.removeAttribute('data-busy'); busy(false);
    renderBootCard();
    if (ok) { log('saved profile → ' + CONFIG, 'ok'); toast(r.fail ? 'Saved · ' + r.fail + ' value(s) were not accepted' : 'Profile saved · applies at boot', r.fail ? 'bad' : ''); }
    else { log('save failed: ' + CONFIG, 'bad'); toast('Could not save the profile', 'bad'); }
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
    return apply({ silent: true }).then((r) => toast(p.name + ' profile ' + (r.fail ? 'applied with ' + r.fail + ' rejected' : 'applied') + ' · Save to keep it after reboot', r.fail ? 'bad' : ''));
  }
  const nearest = (list, v) => list.reduce((a, b) => (Math.abs(+b - v) < Math.abs(+a - v) ? b : a), list[0]);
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
    if (note) note.innerHTML = found ? icon('check', '', 18) + '<span>' + esc(PRESETS[found].note) + '</span>' : icon('sliders', '', 18) + '<span>Custom values. Pick a profile to apply a preset.</span>';
    const chip = $('#hero-profile');
    if (chip) chip.textContent = found ? PRESETS[found].name : 'Custom';
  }

  /* builders */
  function field(id, o, control, right) {
    const un = o.unsupported !== undefined ? o.unsupported : !S.ok[id];
    return '<div class="field" data-field="' + id + '"' + (un ? ' data-unsupported' : '') + '><div class="field-top"><div class="field-label"><b>' + esc(o.label) + '</b><span>' +
      esc(un ? o.na || 'Not available on this kernel' : o.hint || '') + '</span></div>' + (right || '') + '</div>' + control + '</div>';
  }

  function fNum(id, o) {
    const un = !S.ok[id], v = S.val[id] === '' ? 0 : S.val[id];
    const max = Math.max(o.max, num(v) || 0);
    const w = Math.max(3, String(max).length) + 0.6;
    const ro = '<label class="readout"><input type="number" inputmode="numeric" data-n="' + id + '" value="' + esc(v) + '" min="' + o.min + '" step="' + o.step + '"' + (un ? ' disabled' : '') +
      ' style="inline-size:' + w + 'ch" aria-label="' + esc(o.label) + ' value">' + (o.unit ? '<small>' + o.unit + '</small>' : '') + '</label>';
    const sl = '<div class="slider-row">' +
      '<button class="step-btn" type="button" data-step-k="' + id + '" data-step-dir="-1" data-step-amt="' + o.step + '" data-step-min="' + o.min + '" data-step-max="' + max + '"' + (un ? ' disabled' : '') + ' aria-label="Decrease ' + esc(o.label) + '">' + icon('minus') + '</button>' +
      '<div class="slider-track-box"><input class="slider" type="range" data-k="' + id + '" min="' + o.min + '" max="' + max + '" step="' + o.step + '" value="' + esc(v) + '"' + (un ? ' disabled' : '') + ' aria-label="' + esc(o.label) + '"></div>' +
      '<button class="step-btn" type="button" data-step-k="' + id + '" data-step-dir="1" data-step-amt="' + o.step + '" data-step-min="' + o.min + '" data-step-max="' + max + '"' + (un ? ' disabled' : '') + ' aria-label="Increase ' + esc(o.label) + '">' + icon('plus') + '</button></div>';
    return field(id, o, sl, ro);
  }

  function fEnum(id, o) {
    const k = K[id], opts = S.opts[id] || [], name = 'e-' + id, labels = (o && o.labels) || (k && k.labels) || {};
    const un = !S.ok[id];
    const g = '<div class="connected-group" role="radiogroup" aria-label="' + esc(o.label) + '">' + opts.map((v) =>
      '<label class="segment"><input type="radio" name="' + name + '" value="' + esc(v) + '" data-k="' + id + '"' + (norm(v) === norm(S.val[id]) ? ' checked' : '') + (un ? ' disabled' : '') + '>' + icon('check') + '<span>' + esc(labels[v] || v) + '</span></label>').join('') + '</div>';
    return field(id, o, g);
  }

  function fFreq(id, o) {
    const opts = S.opts[id] || [], un = !S.ok[id] || !opts.length;
    const i = idxOf(opts, S.val[id]);
    const sl = '<div class="slider-row">' +
      '<button class="step-btn" type="button" data-step-f="' + id + '" data-step-dir="-1"' + (un ? ' disabled' : '') + ' aria-label="Lower ' + esc(o.label) + '">' + icon('minus') + '</button>' +
      '<div class="slider-track-box"><input class="slider" type="range" data-f="' + id + '" min="0" max="' + Math.max(0, opts.length - 1) + '" step="1" value="' + i + '"' + (un ? ' disabled' : '') + ' aria-label="' + esc(o.label) + '"></div>' +
      '<button class="step-btn" type="button" data-step-f="' + id + '" data-step-dir="1"' + (un ? ' disabled' : '') + ' aria-label="Raise ' + esc(o.label) + '">' + icon('plus') + '</button></div>';
    return field(id, o, sl, '<span class="readout" data-ro="' + id + '">' + (opts.length ? fmtF(opts[i]) : '–') + '</span>');
  }

  function fRange(rid, o) {
    const R = RANGES[rid], opts = S.opts[R.min] || [], un = !S.ok[R.min] || !S.ok[R.max] || opts.length < 2;
    const a = idxOf(opts, S.val[R.min]), b = idxOf(opts, S.val[R.max]), n = Math.max(1, opts.length - 1);
    const ctl = '<div class="freq-bounds" data-dual="' + rid + '" style="--a:' + a / n + ';--b:' + b / n + '">' +
      '<div class="freq-bar"><div class="freq-fill"></div></div>' +
      '<div class="bound-grid">' +
        '<div class="bound-box"><div class="bound-head"><span class="bound-tag">Min</span><span class="bound-val" data-bval="' + rid + '-min">' + (opts.length ? fmtF(opts[a]) : '–') + '</span></div>' +
          '<div class="bound-btns">' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="min" data-dir="-1"' + (un || a <= 0 ? ' disabled' : '') + ' aria-label="Lower minimum frequency">' + icon('minus') + '</button>' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="min" data-dir="1"' + (un || a >= b ? ' disabled' : '') + ' aria-label="Raise minimum frequency">' + icon('plus') + '</button>' +
          '</div></div>' +
        '<div class="bound-box"><div class="bound-head"><span class="bound-tag">Max</span><span class="bound-val" data-bval="' + rid + '-max">' + (opts.length ? fmtF(opts[b]) : '–') + '</span></div>' +
          '<div class="bound-btns">' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="max" data-dir="-1"' + (un || b <= a ? ' disabled' : '') + ' aria-label="Lower maximum frequency">' + icon('minus') + '</button>' +
            '<button class="step-btn" type="button" data-bound="' + rid + '" data-end="max" data-dir="1"' + (un || b >= n ? ' disabled' : '') + ' aria-label="Raise maximum frequency">' + icon('plus') + '</button>' +
          '</div></div>' +
      '</div></div>';
    return field(rid, Object.assign({ unsupported: un }, o), ctl);
  }

  function fBool(id, o) {
    const on = S.val[id] === '1';
    const sw = '<label class="switch"><input type="checkbox" data-k="' + id + '"' + (on ? ' checked' : '') + (S.ok[id] ? '' : ' disabled') + ' aria-label="' + esc(o.label) + '"><span class="track"><span class="thumb">' + icon('check') + '</span></span></label>';
    return '<div class="field" data-field="' + id + '"' + (S.ok[id] ? '' : ' data-unsupported') + '><div class="field-top"><div class="field-label"><b>' + esc(o.label) + '</b><span>' + esc(S.ok[id] ? o.hint : 'Not available on this kernel') + '</span></div>' + sw + '</div></div>';
  }

  function fText(id, o) {
    const inp = '<input class="input mono" type="text" data-k="' + id + '" value="' + esc(S.val[id]) + '" autocomplete="off" autocapitalize="off" spellcheck="false"' + (S.ok[id] ? '' : ' disabled') + ' aria-label="' + esc(o.label) + '">';
    return field(id, o, inp);
  }

  function idxOf(list, v) {
    if (!list.length) return 0;
    const i = list.findIndex((x) => norm(x) === norm(v));
    return i >= 0 ? i : list.indexOf(nearest(list, num(v) || 0));
  }

  function card(o) {
    return '<section class="card morph-host' + (o.role ? ' role-' + o.role : '') + '"' + (o.id ? ' id="' + o.id + '"' : '') + '><div class="card-head">' +
      UI.shapeIcon(o.pair || 'Cookie9Sided>Sunny', o.glyph, { size: 48, i: o.i || 0, spin: 12 + (o.i || 0) * 3 }) +
      '<div class="card-titles"><h2 class="card-title">' + o.title + '</h2><span class="card-sub">' + (o.sub || '') + '</span></div>' + (o.badge || '') + '</div><div class="card-body">' + o.body + '</div></section>';
  }

  function head(eyebrow, title, lede) {
    return '<div class="panel-head"><span class="eyebrow">' + eyebrow + '</span><div class="sec-head"><h1 class="panel-title">' + title + '</h1>' +
      '<button class="btn btn-standard btn-icon" type="button" data-act="reload" aria-label="Reload values from device" title="Reload from device">' + icon('refresh') + '</button></div>' +
      (lede ? '<p class="lede">' + lede + '</p>' : '') + '</div>';
  }

  /* panels */
  const PANELS = [
    { id: 'live', label: 'Live', icon: 'pulse' },
    { id: 'cpu', label: 'CPU', icon: 'chip' },
    { id: 'gpu', label: 'GPU', icon: 'cube' },
    { id: 'memory', label: 'Memory', icon: 'ram' },
    { id: 'system', label: 'System', icon: 'sliders' },
    { id: 'console', label: 'Console', icon: 'terminal' },
  ];

  function tile(id, o) {
    return '<div class="stat morph-host" id="tile-' + id + '"><div class="stat-top">' + UI.shapeIcon(o.pair, o.glyph, { size: 40, i: o.i, spin: 14 + o.i * 2, alive: true }) +
      '<div class="stat-label"><b>' + o.label + '</b><span id="sub-' + id + '">' + (o.sub || '&nbsp;') + '</span></div></div>' +
      '<div class="stat-value"><span id="v-' + id + '">–</span><small>' + o.unit + '</small>' + (o.badge ? '<span class="badge" id="badge-' + id + '">–</span>' : '') + '</div>' +
      (o.wavy ? UI.wavyMarkup('determinate', true, o.label) : '<svg class="spark" viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true"><path class="area" id="sa-' + id + '"/><path class="line" id="sl-' + id + '"/></svg>') + '</div>';
  }

  function buildLive() {
    const profiles = '<div class="connected-group fill profiles" role="radiogroup" aria-label="Profile" id="presets">' + Object.entries(PRESETS).map(([k, p]) =>
      '<label class="segment"><input type="radio" name="profile" value="' + k + '">' + icon(p.icon) + '<span>' + p.name + '</span></label>').join('') + '</div>';
    return head('Live', 'Status', 'Temperatures and clocks refresh every two seconds while this tab is open.') +
      '<section class="hero morph-host" id="hero" data-state="cool">' + UI.decor('Cookie12Sided', 'a') + UI.decor('SoftBurst', 'b') +
        '<div class="hero-top"><div class="hero-titles"><span class="hero-kicker">Thermal state</span><h2 class="hero-title" id="hero-title">Reading sensors</h2><p class="hero-sub" id="hero-sub">&nbsp;</p></div>' +
        UI.shapeIcon('Cookie9Sided>Sunny', 'thermo', { size: 64, spin: 18, alive: true }) + '</div>' +
        '<div class="hero-chips"><span class="hero-chip">' + icon('balance') + '<span id="hero-profile">–</span></span><span class="hero-chip" id="hero-vth-wrap" hidden>' + icon('thermo') + '<span id="hero-vth">–</span></span><span class="hero-chip">' + icon('save') + '<span id="hero-boot">–</span></span><span class="hero-chip">' + icon('speed') + '<span id="hero-load">Load –</span></span></div></section>' +
      '<div class="grid-auto" style="gap:12px"><div style="display:grid;gap:12px"><div class="sec-head"><span class="eyebrow">' + icon('bolt', '', 18) + 'Profiles</span></div>' + profiles + '<div class="profile-note" id="profile-note"></div></div></div>' +
      '<div style="display:grid;gap:12px"><div class="sec-head"><span class="eyebrow">' + icon('thermo', '', 18) + 'Temperatures</span></div><div class="grid-2">' +
        tile('l0', { label: 'LITTLE0', sub: 'CPU 0–3', glyph: 'chip', pair: 'Cookie9Sided>Sunny', unit: '°C', wavy: true, badge: true, i: 0 }) +
        tile('l1', { label: 'LITTLE1', sub: 'CPU 4–7', glyph: 'chip', pair: 'Sunny>Cookie12Sided', unit: '°C', wavy: true, badge: true, i: 1 }) +
        tile('g3d', { label: 'GPU', sub: 'Mali-G52', glyph: 'cube', pair: 'Clover4Leaf>SoftBurst', unit: '°C', wavy: true, badge: true, i: 2 }) +
        tile('batt', { label: 'Battery', sub: '&nbsp;', glyph: 'battery', pair: 'Gem>Pentagon', unit: '°C', wavy: true, badge: true, i: 3 }) + '</div></div>' +
      '<div style="display:grid;gap:12px"><div class="sec-head"><span class="eyebrow">' + icon('pulse', '', 18) + 'Clocks</span></div><div class="grid-2">' +
        tile('cpu0', { label: 'CPU 0–3', sub: 'little cluster', glyph: 'chip', pair: 'Cookie9Sided>Sunny', unit: 'MHz', i: 4 }) +
        tile('cpu4', { label: 'CPU 4–7', sub: 'big cluster', glyph: 'chip', pair: 'Sunny>Cookie12Sided', unit: 'MHz', i: 5 }) +
        tile('gpu', { label: 'GPU clock', sub: 'Mali-G52', glyph: 'cube', pair: 'Clover4Leaf>SoftBurst', unit: 'MHz', i: 6 }) +
        tile('mif', { label: 'MIF bus', sub: 'memory interface', glyph: 'ram', pair: 'Gem>Pentagon', unit: 'MHz', i: 7 }) + '</div></div>';
  }

  function cpuCard(n, i) {
    const r = 'cpu' + n, cores = n === 0 ? '0–3' : '4–7';
    return card({
      role: n ? 'primary' : 'cpu', glyph: 'chip', pair: n ? 'Sunny>Cookie12Sided' : 'Cookie9Sided>Sunny', i, title: n ? 'Performance cluster' : 'Efficiency cluster', sub: 'Cores ' + cores,
      badge: '<span class="badge" id="cur-' + r + '">–</span>',
      body: fEnum('gov' + n, { label: 'Governor', hint: 'Controls how quickly clocks respond to load' }) + fRange(r, { label: 'Clock range', hint: 'Tap − / + to cap min or max clock' }) +
        '<div class="subhead">schedutil</div>' +
        fNum('sup' + n, { label: 'Up delay', hint: 'Lower boosts faster on load spikes', min: 0, max: 20000, step: 100, unit: 'µs', na: 'Needs schedutil' }) +
        fNum('sdn' + n, { label: 'Down delay', hint: 'Lower drops clocks faster when idle', min: 0, max: 40000, step: 500, unit: 'µs', na: 'Needs schedutil' }),
    });
  }

  function buildCpu() {
    return head('Processor', 'CPU', 'Per-cluster governor, frequency bounds and schedutil rate limits.') + '<div class="grid-auto">' + cpuCard(0, 0) + cpuCard(4, 1) + '</div>';
  }

  function buildGpu() {
    return head('Graphics', 'GPU', 'Mali-G52 governor, boost targets, and clock caps.') + '<div class="grid-auto">' +
      card({ role: 'gpu', glyph: 'cube', pair: 'Clover4Leaf>SoftBurst', i: 0, title: 'Mali-G52', sub: 'Governor and boost', badge: '<span class="badge" id="cur-gpu">–</span>',
        body: fEnum('ggov', { label: 'Governor', hint: 'How the GPU scales clocks' }) +
          fFreq('ghs', { label: 'High-speed clock', hint: 'Jump clock under heavy load' }) +
          fNum('ghsl', { label: 'High-speed load', hint: 'GPU load % needed to trigger boost', min: 0, max: 100, step: 1, unit: '%' }) +
          fNum('ghsd', { label: 'High-speed delay', hint: 'Consecutive high-load samples before jumping', min: 0, max: 20, step: 1, unit: '' }) }) +
      card({ role: 'cpu', glyph: 'clock', pair: 'Cookie9Sided>Sunny', i: 1, title: 'Timing and caps', sub: 'Polling, power tail, and clock range',
        body: fNum('gpoll', { label: 'DVFS polling', hint: 'Interval between GPU load checks', min: 4, max: 100, step: 2, unit: 'ms' }) +
          fNum('gpoff', { label: 'Autosuspend delay', hint: 'How long the GPU stays awake after a frame', min: 0, max: 500, step: 10, unit: 'ms' }) +
          fRange('gpuR', { label: 'Clock range', hint: 'Tap − / + to cap min or max GPU clock' }) }) + '</div>';
  }

  function memTile(id, label, glyph, pair, i) {
    return '<div class="stat morph-host"><div class="stat-top">' + UI.shapeIcon(pair, glyph, { size: 40, i, spin: 16, alive: true }) + '<div class="stat-label"><b>' + label + '</b><span id="sub-' + id + '">&nbsp;</span></div></div>' +
      '<div class="stat-value"><span id="v-' + id + '">–</span><small>%</small></div>' + UI.wavyMarkup('determinate', true, label) + '</div>';
  }

  function buildMemory() {
    return head('Memory and storage', 'Memory', 'Bus frequency bounds, I/O scheduling and swap behaviour.') +
      '<div class="grid-2">' + memTile('ram', 'RAM used', 'ram', 'Cookie9Sided>Sunny', 0) + memTile('swap', 'Swap used', 'database', 'Gem>Pentagon', 1) + '</div>' +
      '<div class="grid-auto">' +
      card({ role: 'mem', glyph: 'ram', pair: 'Sunny>Cookie12Sided', i: 0, title: 'MIF bus', sub: 'Memory interface', badge: '<span class="badge" id="cur-mif">–</span>',
        body: fRange('mifR', { label: 'Bus clock range', hint: 'Higher minimum uses more battery' }) }) +
      card({ role: 'cpu', glyph: 'chip', pair: 'Clover4Leaf>Sunny', i: 1, title: 'INT bus', sub: 'Internal interconnect', body: fRange('intR', { label: 'Bus clock range', hint: 'Caps the internal bus clock' }) }) +
      card({ role: 'gpu', glyph: 'database', pair: 'Cookie9Sided>Sunny', i: 2, title: 'I/O and VM', sub: 'eMMC queue and swappiness',
        body: fEnum('iosched', { label: 'I/O scheduler', hint: 'Request ordering for the eMMC' }) +
          fNum('ra', { label: 'Read-ahead', hint: 'Prefetch size', min: 0, max: 2048, step: 32, unit: 'KB' }) +
          fNum('nrq', { label: 'Queue depth', hint: 'nr_requests', min: 4, max: 512, step: 4, unit: '' }) +
          fNum('swappiness', { label: 'vm.swappiness', hint: 'Higher swaps out earlier (90 default for LZ4 zRAM)', min: 0, max: 200, step: 1, unit: '' }) +
          fNum('vfscache', { label: 'VFS cache pressure', hint: 'Lower keeps directory/inode cache longer', min: 10, max: 200, step: 5, unit: '' }) +
          fNum('dirty', { label: 'Dirty ratio', hint: 'Max dirty page % before sync writeback', min: 5, max: 60, step: 1, unit: '%' }) }) +
      card({ glyph: 'net', pair: 'Gem>Pentagon', i: 3, title: 'Network', sub: 'TCP congestion control',
        body: fEnum('tcpcc', { label: 'Congestion control', hint: 'BBR improves throughput & stability on weak Wi-Fi/LTE' }) }) + '</div>';
  }

  function buildSystem() {
    return head('Device', 'System', 'Smart thermal guard, touch boost, the boot profile and every thermal zone.') + '<div class="grid-auto">' +
      card({ role: 'thermal', glyph: 'thermo', pair: 'Cookie9Sided>Sunny', i: 0, title: 'Smart thermal', sub: 'Adaptive CPU and GPU ceiling guard',
        badge: '<span class="badge" id="cur-vth">–</span>',
        body: fBool('vthEn', { label: 'Adaptive guard', hint: 'Steps CPU/GPU ceilings smoothly before the SoC overheats' }) +
          fEnum('vthProf', { label: 'Thermal profile', hint: 'Cool (-4 °C), Balanced (default), or Performance (+4 °C)' }) }) +
      card({ glyph: 'touch', pair: 'Clover4Leaf>SoftBurst', i: 1, title: 'Input booster', sub: 'Touch CPU boost head and tail',
        body: fBool('ibEn', { label: 'Enabled', hint: 'Boost on every touch' }) +
          fText('ibHead', { label: 'Head', hint: 'release delay · frequencies' }) + fText('ibTail', { label: 'Tail', hint: 'release delay · frequencies' }) }) +
      card({ role: 'tertiary', glyph: 'volume', pair: 'Sunny>Cookie12Sided', i: 1, title: 'Audio boost', sub: 'Vmuru hardware digital gain',
        body: fNum('spkgain', S.amp === 'aw8896'
          ? { label: 'Speaker loudness', hint: 'AW8896 digital boost (0–8 dB)', na: 'AW8896 SmartPA active — speaker boost is not exposed by this driver', min: 0, max: 8, step: 1, unit: 'dB' }
          : { label: 'Speaker loudness', hint: 'SMA1303 digital boost (0–8 dB)', na: 'SMA1303 speaker boost not available on this kernel', min: 0, max: 8, step: 1, unit: 'dB' }) +
          fNum('micgain', { label: 'Mic ADC gain', hint: 'AUD3004X recording boost (0–12 dB)', min: 0, max: 12, step: 1, unit: 'dB' }) }) +
      card({ glyph: 'camera', pair: 'Gem>Pentagon', i: 2, title: 'Quick utilities', sub: 'Instant maintenance & camera tweaks',
        body: '<div class="button-group">' +
          '<button class="btn btn-tonal" type="button" data-act="dropcache">' + icon('database') + 'Drop cache</button>' +
          '<button class="btn btn-outlined" type="button" data-act="tdnr-toggle">' + icon('camera') + 'Toggle TDNR</button>' +
          '</div><div class="note" style="margin-top:8px">' + icon('info') + '<span>Drop cache frees RAM immediately. Camera TDNR defaults to Off for sharp, ghost-free photos.</span></div>' }) +
      '<div id="boot-card"></div></div>' +
      '<div style="display:grid;gap:12px"><div class="sec-head"><span class="eyebrow">' + icon('thermo', '', 18) + 'Thermal zones</span><span class="chip-btn" style="pointer-events:none" id="zone-count">–</span></div><div class="list-group" id="thermal-list"></div></div>';
  }

  function renderBootCard() {
    const el = $('#boot-card'); if (!el) return;
    const c = S.cfg;
    const sub = c.exists ? 'Saved ' + (c.mtime ? ago(c.mtime) : '') + (c.size ? ' · ' + (c.size / 1024).toFixed(1) + ' KB' : '') : 'Nothing saved yet. Values reset on reboot.';
    el.innerHTML = card({ role: 'secondary', glyph: 'save', pair: 'Cookie9Sided>Sunny', i: 1, title: 'Boot profile', sub: 'Re-applied about 20 s after boot',
      badge: '<span class="badge" style="' + (c.exists ? 'background:var(--md-sys-color-primary);color:var(--md-sys-color-on-primary)' : '') + '">' + (c.exists ? 'Saved' : 'Not saved') + '</span>',
      body: '<div class="note">' + icon('info') + '<span>' + esc(sub) + '</span></div>' +
        '<div class="button-group"><button class="btn btn-filled" type="button" data-act="save">' + icon('save') + 'Save now</button>' +
        '<button class="btn btn-outlined" type="button" data-act="viewcfg"' + (c.exists ? '' : ' disabled') + '>' + icon('file') + 'View</button>' +
        '<button class="btn btn-standard" type="button" data-act="delcfg"' + (c.exists ? '' : ' disabled') + '>' + icon('trash') + 'Delete</button></div>' }).replace('<section class="card', '<section class="card');
    UI.hydrate(el);
    const hb = $('#hero-boot'); if (hb) hb.textContent = c.exists ? 'Boot profile saved' : 'No boot profile';
  }

  function buildConsole() {
    const quick = [[VTH + '/active_stage', 'thermal stage'], [CL(0) + '/scaling_cur_freq', 'cpu0 clock'], [CL(4) + '/scaling_cur_freq', 'cpu4 clock'], [GPU + '/gpu_clock', 'gpu clock'], [MIF + '/cur_freq', 'mif clock'], ['/proc/sys/vm/swappiness', 'swappiness'], [CONFIG, 'saved config']];
    return head('Advanced', 'Console', 'Read or write any sysfs value as root. Results are verified by reading the value back.') +
      card({ glyph: 'terminal', pair: 'Gem>Pentagon', i: 0, title: 'Raw access', sub: 'Runs as root through KernelSU',
        body: '<div class="path-chips" aria-label="Quick paths">' + quick.map((q) => '<button class="chip-btn" type="button" data-path="' + esc(q[0]) + '">' + esc(q[1]) + '</button>').join('') + '</div>' +
          '<div class="field"><div class="field-top"><div class="field-label"><b>Path</b></div></div><input class="input mono" id="raw-path" type="text" placeholder="/sys/…" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
          '<div class="field"><div class="field-top"><div class="field-label"><b>Value</b><span>Only needed for writing</span></div></div><input class="input mono" id="raw-val" type="text" placeholder="value" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
          '<div class="console-actions"><button class="btn btn-tonal" type="button" id="raw-read">' + icon('search') + 'Read</button><button class="btn btn-filled" type="button" id="raw-write">' + icon('check') + 'Write</button>' +
          '<span class="spacer" style="flex:1"></span><button class="btn btn-standard btn-icon" type="button" id="raw-copy" aria-label="Copy log" title="Copy log">' + icon('copy') + '</button><button class="btn btn-standard btn-icon" type="button" id="raw-clear" aria-label="Clear log" title="Clear log">' + icon('close') + '</button></div>' +
          '<pre class="console" id="console" aria-live="polite"></pre>' });
  }

  /* sync UI */
  function syncAll() {
    for (const id of Object.keys(K)) syncField(id);
    $$('[data-dual]').forEach((d) => syncDual(d.dataset.dual));
    refreshDirty();
    const gov0 = $('#cur-cpu0'), gov4 = $('#cur-cpu4');
    if (gov0) gov0.textContent = S.base.gov0 || '–';
    if (gov4) gov4.textContent = S.base.gov4 || '–';
    const gg = $('#cur-gpu'); if (gg) gg.textContent = S.base.ggov || '–';
  }

  function syncField(id) {
    const k = K[id], v = S.val[id], un = !S.ok[id];
    const f = $('[data-field="' + id + '"]'); if (!f) return;
    f.toggleAttribute('data-unsupported', un && !rangeOf[id]);
    if (k.kind === 'num') {
      const sl = $('[data-k="' + id + '"]', f), n = $('[data-n="' + id + '"]', f);
      if (sl) { if (num(v) > +sl.max) sl.max = v; sl.value = v; sl.disabled = un; setPf(sl); }
      if (n && document.activeElement !== n) { n.value = v; n.disabled = un; }
    } else if (k.kind === 'enum') {
      $$('input[data-k="' + id + '"]', f).forEach((r) => { r.checked = norm(r.value) === norm(v); r.disabled = un; });
    } else if (k.kind === 'bool') {
      const c = $('input[data-k="' + id + '"]', f); if (c) { c.checked = v === '1'; c.disabled = un; }
    } else if (k.kind === 'text') {
      const t = $('input[data-k="' + id + '"]', f); if (t && document.activeElement !== t) { t.value = v; t.disabled = un; }
    } else if (k.kind === 'freq' && !rangeOf[id]) {
      const sl = $('[data-f="' + id + '"]', f), opts = S.opts[id] || [];
      if (sl && opts.length) { sl.value = idxOf(opts, v); setPf(sl); const ro = $('[data-ro="' + id + '"]', f); if (ro) ro.textContent = fmtF(opts[+sl.value]); }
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
    const f = d.closest('.field'); if (f) f.toggleAttribute('data-unsupported', un);
  }

  function setPf(sl) { const mn = +sl.min, mx = +sl.max; sl.style.setProperty('--pf', mx > mn ? (sl.value - mn) / (mx - mn) : 0); }

  /* events */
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
    } else if (t.matches('input[data-r]')) {
      const rid = t.dataset.r, R = RANGES[rid], opts = S.opts[R.min];
      const d = t.closest('[data-dual]'), ins = $$('input', d);
      let a = +ins[0].value, b = +ins[1].value;
      if (t.dataset.end === 'min') { a = Math.min(a, b); ins[0].value = a; } else { b = Math.max(b, a); ins[1].value = b; }
      S.val[R.min] = opts[a]; S.val[R.max] = opts[b];
      const n = opts.length - 1; d.style.setProperty('--a', a / n); d.style.setProperty('--b', b / n);
      const rr = $('[data-rr="' + rid + '"]'); rr.children[0].textContent = fmtF(opts[a]); rr.children[2].textContent = fmtF(opts[b]);
      refreshDirty();
    } else if (t.matches('input.input[data-k]')) {
      S.val[t.dataset.k] = t.value; refreshDirty();
    }
  }

  function onChange(e) {
    const t = e.target;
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
      const next = Math.max(mn, Math.min(mx, (isNaN(cur) ? mn : cur) + dir * amt));
      S.val[id] = String(Math.round(next));
      syncField(id); refreshDirty();
      return;
    }
    const sf = e.target.closest('[data-step-f]');
    if (sf) {
      const id = sf.dataset.stepF, dir = +sf.dataset.stepDir, opts = S.opts[id] || [];
      if (!opts.length) return;
      const i = Math.max(0, Math.min(opts.length - 1, idxOf(opts, S.val[id]) + dir));
      S.val[id] = opts[i];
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
      if (act === 'reload') { reload(a); }
      else if (act === 'dropcache') { dropCache(); }
      else if (act === 'tdnr-toggle') { toggleTdnr(); }
      else if (act === 'save') save();
      else if (act === 'viewcfg') { go('console'); $('#raw-path').value = CONFIG; rawRead(); }
      else if (act === 'delcfg') confirmDelete();
      return;
    }
    const p = e.target.closest('[data-path]');
    if (p) { $('#raw-path').value = p.dataset.path; $('#raw-path').focus({ preventScroll: true }); rawRead(); }
  }

  async function dropCache() {
    busy(true);
    await B.run('sync && echo 3 > /proc/sys/vm/drop_caches');
    busy(false);
    log('dropped page/dentry/inode caches', 'ok');
    toast('Memory caches cleared');
    poll();
  }

  async function toggleTdnr() {
    busy(true);
    const cur = (await B.run('getprop persist.vendor.vmuru.tdnr')).trim();
    const next = cur === '1' ? '0' : '1';
    await B.run('setprop persist.vendor.vmuru.tdnr ' + next);
    busy(false);
    log('persist.vendor.vmuru.tdnr -> ' + next, 'ok');
    toast('Camera TDNR ' + (next === '1' ? 'Enabled (restart camera)' : 'Disabled (sharp mode)'));
  }

  async function reload(btn) {
    if (btn) btn.setAttribute('data-busy', ''); busy(true);
    await refresh(false); S.cfg = await B.fileInfo(CONFIG); renderBootCard(); await poll();
    if (btn) btn.removeAttribute('data-busy'); busy(false);
    toast('Reloaded from device');
  }

  function confirmDelete() {
    const d = $('#dlg-confirm');
    $('#dlg-confirm-sum').textContent = 'Your saved values will no longer be re-applied at boot. The current live values stay until you reboot.';
    openDialog(d);
    $('#dlg-confirm-ok').onclick = async () => {
      d.close();
      const ok = await B.deleteFile(CONFIG); S.cfg = await B.fileInfo(CONFIG); renderBootCard();
      log(ok ? 'deleted ' + CONFIG : 'could not delete ' + CONFIG, ok ? 'ok' : 'bad'); toast(ok ? 'Saved profile deleted' : 'Could not delete', ok ? '' : 'bad');
    };
  }

  /* console */
  async function rawRead() {
    const p = $('#raw-path').value.trim(); if (!p) { toast('Enter a path first', 'bad'); return; }
    busy(true);
    const r = await B.readMany([p]); busy(false);
    const v = r[p];
    if (v === null || v === undefined) log(p + ': not found', 'bad');
    else { log(p + (v.indexOf('\n') >= 0 ? '' : ' = ' + (v || '(empty)'))); if (v.indexOf('\n') >= 0) log(v); }
  }
  async function rawWrite() {
    const p = $('#raw-path').value.trim(), v = $('#raw-val').value; if (!p) { toast('Enter a path first', 'bad'); return; }
    busy(true);
    const res = await B.writeMany([{ path: p, val: v }]);
    const back = await B.readMany([p]); busy(false);
    if (res[0]) log('wrote ' + p + ' = ' + v + (back[p] != null && norm(back[p]) !== norm(v) ? ' (reads back ' + back[p] + ')' : ''), 'ok');
    else log('write failed: ' + p, 'bad');
    setTimeout(() => poll(), 200);
  }

  /* live */
  const HIST = { cpu0: [], cpu4: [], gpu: [], mif: [] };
  const TEMPS = { l0: ['LITTLE0'], l1: ['LITTLE1'], g3d: ['G3D'], batt: ['battery', 'Battery', 'batt'] };
  const tone = (t, batt) => (batt ? (t >= 43 ? 'hot' : t >= 38 ? 'warm' : 'cool') : t >= 62 ? 'hot' : t >= 48 ? 'warm' : 'cool');
  const TONE_LABEL = { cool: 'Cool', warm: 'Warm', hot: 'Hot' };
  const VTH_STAGES = ['Burst', 'Stock peak', 'Sustained', 'Hot', 'Thermal guard'];
  let zoneNames = null, polling = false, lastStats = null;

  const STATS = [
    'for z in /sys/class/thermal/thermal_zone*; do echo "Z|$(cat $z/type 2>/dev/null)|$(cat $z/temp 2>/dev/null)"; done',
    'echo "C0|$(cat ' + CL(0) + '/scaling_cur_freq 2>/dev/null)"', 'echo "C4|$(cat ' + CL(4) + '/scaling_cur_freq 2>/dev/null)"',
    'echo "G|$(cat ' + GPU + '/gpu_clock 2>/dev/null)"', 'echo "M|$(cat ' + MIF + '/cur_freq 2>/dev/null)"',
    'echo "B|$(cat /sys/class/power_supply/battery/capacity 2>/dev/null)|$(cat /sys/class/power_supply/battery/status 2>/dev/null)"',
    "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo | sed 's/^/R|/'", 'echo "L|$(cat /proc/loadavg 2>/dev/null)"',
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

  function spark(id, arr, lo, hi) {
    const w = 100, h = 34, n = arr.length; if (n < 2) return;
    lo = Math.min(lo, Math.min.apply(null, arr)); hi = Math.max(hi, Math.max.apply(null, arr)); if (hi - lo < 1) hi = lo + 1;
    const pts = arr.map((v, i) => [(i / (HISTN - 1)) * w + (HISTN - n) / (HISTN - 1) * 0 * w, h - 3 - ((v - lo) / (hi - lo)) * (h - 8)]);
    const x0 = (HISTN - n) / (HISTN - 1) * w;
    const P = pts.map((p, i) => [x0 + (i / (n - 1)) * (w - x0), p[1]]);
    let d = 'M' + P[0][0].toFixed(2) + ' ' + P[0][1].toFixed(2);
    for (let i = 1; i < P.length; i++) { const mx = (P[i - 1][0] + P[i][0]) / 2; d += 'C' + mx.toFixed(2) + ' ' + P[i - 1][1].toFixed(2) + ',' + mx.toFixed(2) + ' ' + P[i][1].toFixed(2) + ',' + P[i][0].toFixed(2) + ' ' + P[i][1].toFixed(2); }
    $('#sl-' + id).setAttribute('d', d);
    $('#sa-' + id).setAttribute('d', d + 'L' + P[P.length - 1][0].toFixed(2) + ' ' + h + 'L' + P[0][0].toFixed(2) + ' ' + h + 'Z');
  }
  const HISTN = 30;

  async function poll() {
    if (polling) return; polling = true;
    try {
      const txt = await B.run(STATS);
      const st = parseStats(txt); lastStats = st;
      paintStats(st);
    } catch (e) { /* keep the loop alive */ }
    polling = false;
  }

  function findZone(zones, names) {
    for (const n of names) if (zones[n] !== undefined) return [n, zones[n]];
    const key = Object.keys(zones).find((k) => names.some((n) => k.toLowerCase() === n.toLowerCase()));
    return key ? [key, zones[key]] : [null, NaN];
  }

  function paintStats(st) {
    const f1 = (n) => (isNaN(n) ? '–' : n.toFixed(1));
    let hottest = { t: -1, name: '' };
    for (const id of Object.keys(TEMPS)) {
      const [name, t] = findZone(st.zones, TEMPS[id]);
      const tile = $('#tile-' + id); if (!tile) continue;
      UI.tween($('#v-' + id), t, f1);
      const tn = isNaN(t) ? 'cool' : tone(t, id === 'batt');
      tile.dataset.tone = tn;
      const b = $('#badge-' + id); if (b) b.textContent = isNaN(t) ? 'n/a' : TONE_LABEL[tn];
      const w = $('.wavy-progress', tile); if (w) { w.dataset.tone = tn; UI.wavySet(w, isNaN(t) ? 0 : (t - 25) / 50); }
      if (id === 'batt' && st.batt && !isNaN(st.batt.pct)) $('#sub-batt').textContent = st.batt.pct + '% · ' + (st.batt.status || '').toLowerCase();
      if (id !== 'batt' && !isNaN(t) && t > hottest.t) hottest = { t, name: name || id, tone: tn };
    }
    const hero = $('#hero');
    if (hero && hottest.t > 0) {
      const tn = tone(hottest.t);
      hero.dataset.state = tn;
      $('#hero-title').textContent = tn === 'cool' ? 'Running cool' : tn === 'warm' ? 'Getting warm' : 'Running hot';
      $('#hero-sub').textContent = 'Hottest sensor is ' + hottest.name + ' at ' + hottest.t.toFixed(1) + ' °C.';
    }
    const hl = $('#hero-load'); if (hl && st.load != null && !isNaN(st.load)) hl.textContent = 'Load ' + st.load.toFixed(2);
    const vthWrap = $('#hero-vth-wrap'), vthEl = $('#hero-vth'), curVth = $('#cur-vth');
    if (st.vth && !isNaN(st.vth.stage)) {
      const stg = st.vth.en === '0' ? 'Guard off' : (VTH_STAGES[st.vth.stage] || ('Stage ' + st.vth.stage));
      if (vthWrap) vthWrap.hidden = false;
      if (vthEl) vthEl.textContent = stg;
      if (curVth) curVth.textContent = stg;
    } else if (curVth) {
      curVth.textContent = S.ok.vthEn ? (S.val.vthEn === '1' ? 'Active' : 'Off') : 'n/a';
    }

    const clk = [['cpu0', st.c0, K.max0 && S.opts.max0], ['cpu4', st.c4, K.max4 && S.opts.max4], ['gpu', st.g, S.opts.gmax], ['mif', st.m, S.opts.mifmax]];
    for (const [id, raw, opts] of clk) {
      const m = mhzOf(raw);
      UI.tween($('#v-' + id), m, (n) => (isNaN(n) ? '–' : String(Math.round(n))));
      if (!isNaN(m)) {
        const h = HIST[id]; h.push(m); if (h.length > HISTN) h.shift();
        const lo = opts && opts.length ? mhzOf(opts[0]) : 0, hi = opts && opts.length ? mhzOf(opts[opts.length - 1]) : m;
        spark(id, h, lo, hi);
      }
    }
    const cm = $('#cur-mif'); if (cm && !isNaN(st.m)) cm.textContent = fmtF(st.m);
    // Memory
    const M = st.mem;
    if (M.MemTotal) {
      const used = M.MemTotal - (M.MemAvailable || 0), pct = (used / M.MemTotal) * 100;
      const el = $('#v-ram'); if (el) { UI.tween(el, pct, (n) => (isNaN(n) ? '–' : Math.round(n))); $('#sub-ram').textContent = fmtBytes(used) + ' / ' + fmtBytes(M.MemTotal); const w = $('#v-ram').closest('.stat').querySelector('.wavy-progress'); UI.wavySet(w, pct / 100); }
      const sp = M.SwapTotal ? ((M.SwapTotal - (M.SwapFree || 0)) / M.SwapTotal) * 100 : 0;
      const es = $('#v-swap'); if (es) { UI.tween(es, sp, (n) => (isNaN(n) ? '–' : Math.round(n))); $('#sub-swap').textContent = M.SwapTotal ? fmtBytes(M.SwapTotal - (M.SwapFree || 0)) + ' / ' + fmtBytes(M.SwapTotal) : 'No swap'; const w = es.closest('.stat').querySelector('.wavy-progress'); UI.wavySet(w, sp / 100); }
    }
    paintZones(st.zones);
  }

  function paintZones(zones) {
    const host = $('#thermal-list'); if (!host) return;
    const names = Object.keys(zones);
    if (!zoneNames || zoneNames.join() !== names.join()) {
      zoneNames = names;
      host.innerHTML = names.map((n, i) => '<div class="list-row morph-host" data-zone="' + esc(n) + '">' + UI.shapeIcon('Cookie9Sided>Sunny', 'thermo', { size: 44, i }) +
        '<div><div class="row-title">' + esc(n) + '</div><div class="row-sub" data-zs>–</div></div><span class="badge" data-zb>–</span></div>').join('');
      $('#zone-count').textContent = names.length + ' zones';
      UI.hydrate(host);
    }
    names.forEach((n) => {
      const row = host.querySelector('[data-zone="' + CSS.escape(n) + '"]'); if (!row) return;
      const t = zones[n], tn = tone(t, /batt/i.test(n));
      row.querySelector('[data-zb]').textContent = t.toFixed(1) + ' °C';
      row.querySelector('[data-zb]').dataset.tone = tn;
      row.querySelector('[data-zs]').textContent = TONE_LABEL[tn];
    });
  }

  let pollT = 0;
  function schedule() {
    clearTimeout(pollT);
    if (document.hidden) return;
    pollT = setTimeout(async () => { await poll(); schedule(); }, current === 'live' ? 2000 : 5000);
  }

  /* navigation */
  let current = 'live';
  function renderToolbar() {
    $('#toolbar-list').innerHTML = PANELS.map((p) => {
      const a = p.id === current;
      return '<li><button class="item state' + (a ? ' active' : '') + '" type="button" data-nav="' + p.id + '"' + (a ? ' aria-current="page"' : '') + '><span class="icon-pill">' + (a ? '<span class="indicator" aria-hidden="true"></span>' : '') + icon(p.icon) + '</span><span class="label">' + p.label + '</span></button></li>';
    }).join('');
  }
  function go(id, noPush) {
    if (!PANELS.some((p) => p.id === id)) id = 'live';
    current = id;
    $$('.panel').forEach((p) => {
      const on = p.dataset.panel === id;
      p.hidden = !on;
      if (on) { p.removeAttribute('data-enter'); void p.offsetWidth; p.setAttribute('data-enter', ''); }
    });
    renderToolbar();
    window.scrollTo(0, 0);
    if (!noPush && location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    schedule();
    if (id === 'live') poll();
  }

  /* dialogs */
  function openDialog(d) {
    if (d.open) return;
    d.showModal();
    d.querySelectorAll('.shape-icon[data-morph]').forEach((s) => UI.morphTo(s, 1));
  }
  async function showInfo() {
    const d = $('#dlg-info'); openDialog(d);
    const body = $('#dlg-info-body');
    body.innerHTML = '<div style="display:grid;place-items:center;padding:24px">' + UI.loadingMarkup(true, 'Loading') + '</div>'; UI.loadingHydrate(body);
    const txt = await B.run(['echo "model|$(getprop ro.product.model)"', 'echo "android|$(getprop ro.build.version.release)"', 'echo "kernel|$(uname -r)"', 'echo "selinux|$(getenforce 2>/dev/null)"', 'echo "up|$(cut -d. -f1 /proc/uptime)"', 'echo "soc|$(getprop ro.board.platform)"'].join('\n'));
    const m = {}; txt.split('\n').forEach((l) => { const i = l.indexOf('|'); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1).trim(); });
    const prop = (await B.readMany([MODDIR + '/module.prop']))[MODDIR + '/module.prop'] || '';
    const ver = (/^version=(.*)$/m.exec(prop) || [])[1] || VERSION;
    $('#dlg-info-sum').textContent = 'Version ' + ver + (B.mode === 'demo' ? ' · demo data' : '');
    const rows = [['Device', m.model || '–', 'phone'], ['Android', m.android || '–', 'phone'], ['Kernel', m.kernel || S.kernel || '–', 'code'], ['SoC', m.soc || '–', 'chip'], ['SELinux', m.selinux || '–', 'shield'], ['Uptime', m.up ? uptime(+m.up) : '–', 'clock']];
    body.innerHTML = '<div class="kv">' + rows.map((r, i) => '<div class="list-row"><div class="row-title">' + r[0] + '</div><div class="kv-val">' + esc(r[1]) + '</div></div>').join('') + '</div>' +
      '<div class="xdialog-note">' + icon('info') + '<span>Changes are runtime-only until you press Save. The boot profile is re-applied by service.sh about 20 s after boot.</span></div>';
  }

  /* boot */
  function chrome() {
    const mp = $('#mark-path'); if (mp) mp.setAttribute('d', SH.paths.Cookie9Sided || '');
    [['decor-a', 'Cookie12Sided'], ['decor-b', 'SoftBurst'], ['decor-c', 'Clover4Leaf']].forEach(([id, n]) => { const e = $('#' + id); if (e) e.setAttribute('d', SH.paths[n] || ''); });
    $('svg defs').insertAdjacentHTML('beforeend', '<linearGradient id="spark-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff8a95" stop-opacity=".34"/><stop offset="1" stop-color="#ff8a95" stop-opacity="0"/></linearGradient>');
    const onScroll = () => $('#header').toggleAttribute('data-lifted', window.scrollY > 6);
    addEventListener('scroll', onScroll, { passive: true }); onScroll();
    // Hide the bottom chrome while a text field has focus so the keyboard keeps room.
    let kbT;
    document.addEventListener('focusin', (e) => { if (e.target.matches('input[type=text], input[type=number]')) { clearTimeout(kbT); root.setAttribute('data-kb', ''); } });
    document.addEventListener('focusout', () => { kbT = setTimeout(() => root.removeAttribute('data-kb'), 120); });
    $$('dialog').forEach((d) => {
      d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
      d.addEventListener('close', () => d.querySelectorAll('.shape-icon[data-morph]').forEach((s) => UI.morphTo(s, 0)));
    });
    $('#brand').addEventListener('click', showInfo);
    // Double-tap the header to save, like before.
    let last = 0;
    $('.top-bar').addEventListener('pointerup', (e) => { if (e.target.closest('button, a')) return; const n = Date.now(); if (n - last < 350) { last = 0; save(); } else last = n; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(pollT); else { poll(); schedule(); } });
    addEventListener('hashchange', () => go(location.hash.slice(1), true));
  }

  async function start() {
    UI.init();
    chrome();
    $('#dock').hidden = false;
    if (!B.available) { $('#boot').hidden = true; $('#nosu').hidden = false; UI.hydrate($('#nosu')); return; }
    busy(true);
    const probe = await B.run([
      'echo "model|$(getprop ro.product.model)"',
      'echo "sku|$(getprop ro.boot.product.vendor.sku)"',
      'echo "bl|$(getprop ro.boot.bootloader)"',
      'if [ -e /sys/module/aw8896/parameters/spk_gain_boost_db ]; then echo "awparam|/sys/module/aw8896/parameters/spk_gain_boost_db"; elif [ -e /sys/module/aw8896_smartpa/parameters/spk_gain_boost_db ]; then echo "awparam|/sys/module/aw8896_smartpa/parameters/spk_gain_boost_db"; fi',
      'for d in /sys/bus/i2c/drivers/aw8896*/[0-9]*; do [ -e "$d" ] && echo "amp|aw8896" && break; done',
      'for d in /sys/bus/i2c/drivers/sma1303*/[0-9]*; do [ -e "$d" ] && echo "amp|sma1303" && break; done',
    ].join('\n'));
    const info = {};
    probe.split('\n').forEach((l) => { const i = l.indexOf('|'); if (i > 0) info[l.slice(0, i)] = l.slice(i + 1).trim(); });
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

    $('#kernel-ver').textContent = S.kernel || 'vmuru';
    if (info.model) $('#dev-name').textContent = info.model;

    const builders = { live: buildLive, cpu: buildCpu, gpu: buildGpu, memory: buildMemory, system: buildSystem, console: buildConsole };
    const host = $('#panels');
    host.innerHTML = PANELS.map((p) => '<div class="panel" data-panel="' + p.id + '" hidden>' + builders[p.id]() + '</div>').join('');
    $$('.panel').forEach((p) => Array.from(p.children).forEach((c, i) => c.style.setProperty('--i', i)));
    host.hidden = false; $('#boot').hidden = true;
    $('#toolbar').hidden = false;
    UI.hydrate(host); UI.wavyHydrate(host); UI.loadingHydrate(host);
    renderBootCard();
    $$('[data-panel="live"] input[name="profile"]');
    // Fill the console log with what already happened.
    const c = $('#console'); logLines.forEach((l) => c.appendChild(logLine(l)));

    // Touch scroll-guard: if a touch on a range slider moves vertically to scroll, restore its pre-touch value.
    let slGuard = null;
    host.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || !e.target.matches('input.slider')) return;
      const t = e.target, id = t.dataset.k || t.dataset.f;
      slGuard = { el: t, id, isF: !!t.dataset.f, prevVal: S.val[id], prevIdx: t.value, x: e.clientX, y: e.clientY, locked: null };
    }, { passive: true });
    host.addEventListener('pointermove', (e) => {
      if (!slGuard || slGuard.locked) return;
      const dx = Math.abs(e.clientX - slGuard.x), dy = Math.abs(e.clientY - slGuard.y);
      if (dy > 8 && dy > dx * 1.2) {
        slGuard.locked = 'scroll';
        S.val[slGuard.id] = slGuard.prevVal;
        slGuard.el.value = slGuard.prevIdx;
        syncField(slGuard.id); refreshDirty();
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
    document.addEventListener('click', (e) => { onClick(e); const n = e.target.closest('[data-nav]'); if (n) go(n.dataset.nav); });
    $('#btn-apply').addEventListener('click', () => apply());
    $('#btn-save').addEventListener('click', save);
    $('#btn-discard').addEventListener('click', discard);
    $('#raw-read').addEventListener('click', rawRead);
    $('#raw-write').addEventListener('click', rawWrite);
    $('#raw-clear').addEventListener('click', () => { logLines.length = 0; $('#console').textContent = ''; });
    $('#raw-copy').addEventListener('click', async () => {
      const t = logLines.map((l) => l.t + '  ' + l.msg).join('\n');
      try { await navigator.clipboard.writeText(t); toast('Log copied'); } catch (e) { const r = document.createRange(); r.selectNodeContents($('#console')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast('Log selected'); }
    });
    $('#raw-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rawRead(); } });
    $('#raw-val').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rawWrite(); } });

    log('connected · kernel ' + (S.kernel || 'unknown') + ' · ' + (B.mode === 'demo' ? 'demo data' : 'KernelSU'), 'ok');
    syncAll();
    go(location.hash.slice(1) || 'live', true);
    await poll();
    schedule();
  }

  document.addEventListener('DOMContentLoaded', start);
})();
