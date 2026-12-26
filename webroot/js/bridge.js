/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Copyright (C) 2026 Varifocal. Licensed under the GNU AGPL v3.0 or later. See LICENSE.
 *
 * Root access layer. In the KernelSU / SukiSU manager it talks to the `ksu`
 * WebView bridge; with `?demo` in the URL it runs against a simulated device so
 * the UI can be previewed in any browser.
 */
(function () {
  'use strict';

  const real = typeof window.ksu === 'object' && window.ksu && typeof window.ksu.exec === 'function';
  const demo = !real && /[?&]demo\b/.test(location.search);
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  let cbN = 0;

  /* real */
  function exec(cmd, timeout) {
    return new Promise((resolve) => {
      const name = '__ksu_' + Date.now().toString(36) + '_' + cbN++;
      let done = false;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { delete window[name]; } catch (e) { window[name] = undefined; } resolve(r); };
      const timer = setTimeout(() => finish({ errno: -1, stdout: '', stderr: 'timeout' }), timeout || 20000);
      window[name] = (errno, stdout, stderr) => finish({ errno: Number(errno) || 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
      try { window.ksu.exec(cmd, '{}', name); }
      catch (e) { finish({ errno: -2, stdout: '', stderr: String(e && e.message ? e.message : e) }); }
    });
  }

  async function realReadMany(paths) {
    const list = paths.map(q).join(' ');
    const script = 'for p in ' + list + '; do if [ -e "$p" ]; then echo "@@Y $p"; cat "$p" 2>/dev/null; else echo "@@N $p"; fi; done';
    const r = await exec(script);
    const out = {};
    let cur = null, buf = [];
    const flush = () => { if (cur !== null) out[cur.path] = cur.ok ? buf.join('\n').trim() : null; };
    for (const line of r.stdout.split('\n')) {
      if (line.startsWith('@@Y ') || line.startsWith('@@N ')) { flush(); cur = { ok: line[2] === 'Y', path: line.slice(4) }; buf = []; }
      else if (cur) buf.push(line);
    }
    flush();
    return out;
  }

  async function realWriteMany(writes) {
    const lines = writes.map((w, i) => 'echo ' + q(w.val) + ' > ' + q(w.path) + ' 2>/dev/null && echo "OK ' + i + '" || echo "ER ' + i + '"');
    const r = await exec(lines.join('\n'));
    const res = writes.map(() => false);
    r.stdout.split('\n').forEach((l) => { const m = /^(OK|ER) (\d+)$/.exec(l.trim()); if (m) res[+m[2]] = m[1] === 'OK'; });
    return res;
  }

  async function realSaveFile(path, text) {
    const dir = path.replace(/\/[^/]*$/, '');
    const b64 = btoa(unescape(encodeURIComponent(text)));
    const r = await exec('mkdir -p ' + q(dir) + ' && echo ' + q(b64) + ' | base64 -d > ' + q(path) + ' && chmod 0644 ' + q(path));
    return r.errno === 0;
  }

  async function realFileInfo(path) {
    const r = await exec('if [ -f ' + q(path) + ' ]; then echo "Y $(stat -c %Y ' + q(path) + ' 2>/dev/null) $(wc -c < ' + q(path) + ')"; else echo N; fi');
    const m = /^Y (\d*) ?(\d*)/.exec(r.stdout.trim());
    return m ? { exists: true, mtime: m[1] ? +m[1] * 1000 : 0, size: m[2] ? +m[2] : 0 } : { exists: false };
  }

  /* demo */
  const KHZ = (a) => a.join(' ');
  const cpuL = [442000, 546000, 650000, 754000, 858000, 962000, 1066000, 1170000, 1274000, 1378000, 1482000, 1586000, 1690000, 1794000, 2002000, 2210000];
  const cpuB = [546000, 754000, 962000, 1170000, 1378000, 1586000, 1794000, 2002000, 2210000];
  const gpuT = [1196, 1001, 910, 754, 676, 598, 520, 433, 300, 200];
  const memF = [421000, 546000, 676000, 845000, 1014000, 1352000, 1539000, 2028000, 2437000];
  const intF = [100000, 200000, 267000, 333000, 400000, 467000, 533000, 667000];
  const fs = {};
  const set = (p, v) => { fs[p] = String(v); };
  const CL = (n) => '/sys/devices/system/cpu/cpufreq/policy' + n;
  const MALI = '/sys/devices/platform/11500000.mali', GPU = '/sys/kernel/gpu';
  const MIF = '/sys/class/devfreq/17000010.devfreq_mif', INT = '/sys/class/devfreq/17000020.devfreq_int';
  const VTH = '/sys/module/vmuru_thermal/parameters';
  let sim = { t: 0, tdnr: '0' }, savedCfg = null, savedAt = 0;
  if (demo) {
    for (const [n, tbl] of [[0, cpuL], [4, cpuB]]) {
      set(CL(n) + '/scaling_available_governors', 'schedutil performance powersave conservative ondemand userspace');
      set(CL(n) + '/scaling_available_frequencies', KHZ(tbl));
      set(CL(n) + '/scaling_governor', 'schedutil');
      set(CL(n) + '/scaling_min_freq', tbl[0]); set(CL(n) + '/scaling_max_freq', tbl[tbl.length - 1]);
      set(CL(n) + '/scaling_cur_freq', tbl[2]);
      set(CL(n) + '/schedutil/up_rate_limit_us', 1500); set(CL(n) + '/schedutil/down_rate_limit_us', 6000);
    }
    set(GPU + '/gpu_freq_table', KHZ(gpuT)); set(GPU + '/gpu_available_governor', 'Static Booster Interactive Dynamic');
    set(GPU + '/gpu_governor', 'Interactive'); set(GPU + '/gpu_clock', 433);
    set(GPU + '/gpu_min_clock', 200); set(GPU + '/gpu_max_clock', 1196);
    set(MALI + '/highspeed_clock', 598000); set(MALI + '/highspeed_load', 75); set(MALI + '/highspeed_delay', 1); set(MALI + '/polling_speed', 16); set(MALI + '/power/autosuspend_delay_ms', 50);
    set(VTH + '/enabled', 1); set(VTH + '/profile', 1); set(VTH + '/active_stage', 0); set(VTH + '/max_temp_mc', 46000); set(VTH + '/batt_temp_mc', 35000);
    set(MIF + '/available_frequencies', KHZ(memF)); set(MIF + '/min_freq', memF[0]); set(MIF + '/max_freq', memF[memF.length - 1]); set(MIF + '/cur_freq', memF[2]);
    set(INT + '/available_frequencies', KHZ(intF)); set(INT + '/min_freq', intF[0]); set(INT + '/max_freq', intF[intF.length - 1]);
    set('/sys/block/mmcblk0/queue/scheduler', 'mq-deadline kyber [bfq] none');
    set('/sys/block/mmcblk0/queue/read_ahead_kb', 128); set('/sys/block/mmcblk0/queue/nr_requests', 64);
    set('/proc/sys/vm/swappiness', 90);
    set('/proc/sys/vm/vfs_cache_pressure', 100);
    set('/proc/sys/vm/dirty_ratio', 20);
    set('/proc/sys/net/ipv4/tcp_available_congestion_control', 'bbr cubic reno');
    set('/proc/sys/net/ipv4/tcp_congestion_control', 'bbr');
    set('/sys/module/aud3004x/parameters/mic_gain_boost_db', 4);
    set('/sys/module/sma1303/parameters/spk_gain_boost_db', 3);
    set('/sys/class/input_booster/enable_event', 1); set('/sys/class/input_booster/touch/head', '500 1066000 1274000 0');
    set('/sys/class/input_booster/touch/tail', '300 754000 858000 0');
    set('/proc/sys/kernel/osrelease', '4.19.191-Vmuru-v2.3');
    set('/data/adb/modules/vmuru-ui/module.prop', 'id=vmuru-ui\nname=Vmuru Tuner\nversion=3.0\nversionCode=7\nauthor=varifocal');
  }
  const wander = (base, amp, sp, ph) => base + Math.sin(sim.t * sp + ph) * amp + (Math.random() - 0.5) * amp * 0.25;
  function demoStats() {
    sim.t += 1;
    const load = Math.max(0, Math.min(1, 0.5 + 0.45 * Math.sin(sim.t / 3.2) + (Math.random() - 0.5) * 0.2));
    const zone = (n, base, amp, ph) => 'Z|' + n + '|' + Math.round(wander(base, amp, 0.18, ph) * 1000);
    const pick = (tbl, k) => tbl[Math.max(0, Math.min(tbl.length - 1, Math.round(k * (tbl.length - 1))))];
    const vthEn = fs[VTH + '/enabled'] === '0' ? '0' : '1';
    const vthStage = vthEn === '0' ? 0 : (load > 0.85 ? 2 : load > 0.65 ? 1 : 0);
    const lines = [
      zone('LITTLE0', 41 + load * 12, 3, 0), zone('LITTLE1', 42 + load * 11, 3, 1), zone('G3D', 39 + load * 10, 3, 2), zone('battery', 34 + load * 3, 0.6, 3),
      zone('cpu-thermal', 43 + load * 8, 2, 4), zone('pa-thermal', 36, 1, 5),
      'C0|' + pick(cpuL, load), 'C4|' + pick(cpuB, Math.max(0, load - 0.15)), 'G|' + pick(gpuT.slice().reverse(), load * 0.8),
      'M|' + pick(memF, load * 0.7), 'B|' + Math.round(72 - sim.t / 30) + '|Discharging',
      'R|MemTotal:        3790636 kB', 'R|MemAvailable:    ' + Math.round(1650000 + Math.sin(sim.t / 9) * 120000) + ' kB',
      'R|SwapTotal:       2097148 kB', 'R|SwapFree:        ' + Math.round(1500000 - Math.sin(sim.t / 12) * 90000) + ' kB',
      'L|' + (0.4 + load * 2).toFixed(2) + ' 0.80 0.60 1/900 1234',
      'VT|' + vthStage + '|' + vthEn,
    ];
    return lines.join('\n');
  }
  const demoInfo = () => 'model|SM-A127F\nsku|a12s\namp|sma1303\ntdnr|' + sim.tdnr + '\nandroid|16\nkernel|4.19.191-Vmuru-v2.3\nselinux|Permissive\nup|' + (86400 + sim.t) + '\nsoc|exynos850';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* public */
  const api = {
    mode: real ? 'ksu' : demo ? 'demo' : 'none',
    available: real || demo,

    async run(script) {
      if (real) return (await exec(script)).stdout;
      await sleep(25);
      if (/\bZ\|/.test(script) && /meminfo/.test(script)) return demoStats();
      if (/model\|/.test(script)) return demoInfo();
      const setTdnr = /setprop\s+persist\.vendor\.vmuru\.tdnr\s+([01])/.exec(script);
      if (setTdnr) { sim.tdnr = setTdnr[1]; return ''; }
      if (/getprop\s+persist\.vendor\.vmuru\.tdnr/.test(script)) return sim.tdnr;
      return '';
    },
    async sh(cmd) { if (real) return exec(cmd); await sleep(25); return { errno: 0, stdout: '', stderr: '' }; },

    async readMany(paths) {
      if (real) return realReadMany(paths);
      await sleep(50);
      const o = {}; paths.forEach((p) => { o[p] = Object.prototype.hasOwnProperty.call(fs, p) ? fs[p] : null; });
      return o;
    },
    async writeMany(writes) {
      if (real) return realWriteMany(writes);
      await sleep(100);
      return writes.map((w) => {
        if (!Object.prototype.hasOwnProperty.call(fs, w.path)) return false;
        const v = String(w.val).trim();
        if (/scaling_min_freq$|scaling_max_freq$/.test(w.path)) {
          const pre = w.path.replace(/scaling_(min|max)_freq$/, '');
          const mn = +(/min_freq$/.test(w.path) ? v : fs[pre + 'scaling_min_freq']), mx = +(/max_freq$/.test(w.path) ? v : fs[pre + 'scaling_max_freq']);
          if (mn > mx) return false;
        }
        if (/scheduler$/.test(w.path)) { fs[w.path] = fs[w.path].replace(/[\[\]]/g, '').split(/\s+/).map((s) => (s === v ? '[' + s + ']' : s)).join(' '); return true; }
        fs[w.path] = v; return true;
      });
    },

    async fileInfo(path) { if (real) return realFileInfo(path); return savedCfg ? { exists: true, mtime: savedAt, size: savedCfg.length } : { exists: false }; },
    async readFile(path) { if (real) return (await exec('cat ' + q(path) + ' 2>/dev/null')).stdout; return savedCfg || ''; },
    async saveFile(path, text) { if (real) return realSaveFile(path, text); await sleep(80); savedCfg = text; savedAt = Date.now(); fs[path] = text; return true; },
    async deleteFile(path) { if (real) return (await exec('rm -f ' + q(path))).errno === 0; await sleep(60); savedCfg = null; delete fs[path]; return true; },

    toast(msg) { if (real && window.ksu.toast) { try { window.ksu.toast(msg); } catch (e) {} } },
    q,
  };
  window.Bridge = api;
})();
