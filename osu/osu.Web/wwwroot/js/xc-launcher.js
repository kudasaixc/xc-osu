// xc-osu! launcher: xc softworks (kudasaixc)
// Game-launcher layout: top bar (Play / News / Status / Options), one tab at a time, bottom bar whose Launch button fills with the download.
// The background is a canvas of approach circles closing onto hit circles to a slow beat.
// Each option maps to a real mechanism (runtime config, environment variable read by the engine, WebGL context
// attribute, AudioContext option, or canvas resolution); see buildLaunch().

import { clearRemoteTelemetryOutbox } from './xc-telemetry.js';
import { StatusController, computePortCompletion } from './xc-status.js';

const KEY = 'xc.launcher.v1';
const OPTIONS_REV = 4;
const cores = navigator.hardwareConcurrency || 4;

const range = (key, sec, min, max, step, def, unit, extra = {}) => ({ key, sec, type: 'range', min, max, step, def, unit, ...extra });
const select = (key, sec, def, choices, extra = {}) => ({ key, sec, type: 'select', def, choices, ...extra });
const toggle = (key, sec, def, extra = {}) => ({ key, sec, type: 'toggle', def, ...extra });

export const OPTIONS = [
  select('frameSync', 'perf', 'game', ['game', 'VSync', 'Limit2x', 'Limit4x', 'Limit8x', 'Unlimited'], { label: (v, t) => v === 'game' ? t('opt.game') : t('fs.' + v) }),
  range('maxDrawHz', 'perf', 0, 1000, 10, 0, 'fps', { zero: 'off' }),
  range('maxUpdateHz', 'perf', 0, 2000, 50, 0, 'Hz', { zero: 'webUpdateDefault' }),
  range('inactiveHz', 'perf', 0, 240, 5, 0, 'Hz', { zero: 'default' }),
  range('renderScale', 'perf', 25, 200, 5, 100, '%'),

  range('workers', 'cpu', 4, 32, 1, 12, ''),
  range('cpuCount', 'cpu', 0, Math.max(cores, 2), 1, 0, '', { zero: 'auto' }),
  range('threadPoolMax', 'cpu', 0, 64, 1, 0, '', { zero: 'default' }),

  select('softHeap', 'mem', 0, [0, 256, 384, 512, 768, 1024, 1536, 2048, 3072], { num: true, label: (v, t) => v ? mb(v) : t('opt.off') }),
  select('hardHeap', 'mem', 0, [0, 512, 768, 1024, 1536, 2048, 3072, 4096], { num: true, label: (v, t) => v ? mb(v) : t('opt.off') }),
  select('nursery', 'mem', 32, [0, 1, 2, 4, 8, 16, 32, 64], { num: true, label: (v, t) => v ? v + ' MB' : t('opt.default') }),

  select('gpu', 'gfx', 'high-performance', ['high-performance', 'default', 'low-power'], { label: (v, t) => t('gpu.' + v) }),
  toggle('lowLatency', 'gfx', false),
  toggle('iosCompat', 'gfx', false),
  toggle('msaa', 'gfx', false),
  toggle('fullscreen', 'gfx', true),

  select('audioLatency', 'audio', 'interactive', ['interactive', 'balanced', 'playback'], { label: (v, t) => t('al.' + v) }),
  select('audioHz', 'audio', 0, [0, 1000, 750, 500, 250], { num: true, label: (v, t) => v ? v + ' Hz' : t('opt.default') }),

  select('log', 'diag', 'boot', ['boot', 'verbose', 'quiet'], { label: (v, t) => t('log.' + v) }),
  toggle('realmTrace', 'diag', false),
  toggle('perfOverlay', 'diag', false),
  select('perfPos', 'diag', 'tr', ['tr', 'tl', 'br', 'bl'], { label: (v, t) => t('pos.' + v) }),
  select('perfMs', 'diag', 1000, [500, 1000, 2000, 5000], { num: true, label: (v) => v >= 1000 ? v / 1000 + ' s' : v + ' ms' }),
  toggle('diag', 'diag', false),
  toggle('telemetry', 'diag', false),

  { key: 'server', sec: 'net', type: 'text', def: '', placeholder: () => location.origin },

  toggle('startGate', 'launcher', true),
  toggle('autoLaunch', 'launcher', false),
  select('lang', 'launcher', 'en', ['en', 'fr'], { label: (v) => v === 'fr' ? 'Français' : 'English' }),
];
// the settings most people change sit at the top of Options; everything else is folded under Advanced
const ESSENTIAL = new Set(['frameSync', 'renderScale', 'fullscreen', 'audioLatency', 'lang', 'autoLaunch']);
const SECTIONS = ['perf', 'cpu', 'mem', 'gfx', 'audio', 'diag', 'net', 'launcher'];
const NOT_PRESET = new Set(['telemetry', 'server', 'autoLaunch', 'lang', 'perfPos', 'startGate', 'fullscreen']);

export const PRESETS = {
  balanced: {},
  ios: { iosCompat: true, frameSync: 'VSync', maxDrawHz: 60, maxUpdateHz: 240, inactiveHz: 10, renderScale: 50, workers: 4, cpuCount: 2, softHeap: 512, nursery: 16, audioLatency: 'playback', msaa: false, lowLatency: false, fullscreen: false },
  competitive: { frameSync: 'Unlimited', lowLatency: false, gpu: 'high-performance', audioLatency: 'interactive', renderScale: 100, msaa: false },
  battery: { frameSync: 'VSync', maxDrawHz: 60, maxUpdateHz: 240, inactiveHz: 10, gpu: 'low-power', renderScale: 75, workers: 8, softHeap: 768, audioLatency: 'balanced', audioHz: 500, lowLatency: false },
  potato: { frameSync: 'VSync', maxDrawHz: 60, inactiveHz: 15, renderScale: 50, workers: 8, softHeap: 512, audioLatency: 'balanced', audioHz: 500 },
  debug: { log: 'verbose', realmTrace: true, perfOverlay: true, perfMs: 500, diag: true },
};

function mb(v) { return v >= 1024 ? (v / 1024).toFixed(v % 1024 ? 1 : 0) + ' GB' : v + ' MB'; }
export const fmtBytes = (b) => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';

export function defaults() { return Object.fromEntries(OPTIONS.map((o) => [o.key, o.def])); }

export function loadOptions() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { }
  // rev 2: Mono's default 4 MB nursery and the desynchronized (low-latency) canvas turned out to be the source of the
  // overlay / scrolling stutter. Options saved before that still carry the old defaults: reset those two once.
  if ((saved.rev || 1) < 2) { delete saved.nursery; delete saved.lowLatency; }
  // rev 3: the light presets (low-end, iPhone) still set that 4 MB nursery and the low-end one raised the update rate to
  // 500 Hz on fast displays. Options saved from them get the new values once.
  if ((saved.rev || 1) < 3) {
    if (saved.nursery === 4) { if (saved.iosCompat) saved.nursery = 16; else delete saved.nursery; }
    if (saved.maxUpdateHz === 500 && saved.renderScale === 50) delete saved.maxUpdateHz;
  }
  // rev 4: optional performance telemetry is strictly opt-in by default; clear legacy implicit defaults.
  if ((saved.rev || 1) < 4 && saved.telemetryConsentExplicit !== true) {
    saved.telemetry = false;
  }
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && saved.iosDefaultsVersion !== 1) {
    saved = { ...saved, ...PRESETS.ios, iosDefaultsVersion: 1 };
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { }
  }
  const o = { ...defaults(), ...saved, rev: OPTIONS_REV };
  if (o.lang !== 'fr') o.lang = 'en'; // the launcher is English unless French was picked explicitly
  // legacy URL switches still work (not saved)
  const q = new URLSearchParams(location.search);
  if (q.has('log')) { o.log = 'verbose'; o.realmTrace = true; }
  if (q.has('perf')) o.perfOverlay = true;
  if (q.has('diag')) o.diag = true;
  return o;
}
export function saveOptions(o) { try { localStorage.setItem(KEY, JSON.stringify({ ...o, rev: OPTIONS_REV })); } catch { } }

/** Turns launcher options into what the boot actually consumes. */
export function buildLaunch(o) {
  const env = { XC_ORIGIN: (o.server || location.origin).replace(/\/+$/, '') };
  if (o.frameSync !== 'game') env.XC_FRAMESYNC = o.frameSync;
  if (o.maxDrawHz > 0) env.XC_MAX_DRAW_HZ = String(o.maxDrawHz);
  if (o.maxUpdateHz > 0) env.XC_MAX_UPDATE_HZ = String(o.maxUpdateHz);
  if (o.audioHz > 0) env.XC_AUDIO_HZ = String(o.audioHz);
  if (o.inactiveHz > 0) env.XC_INACTIVE_HZ = String(o.inactiveHz);
  if (o.cpuCount > 0) env.DOTNET_PROCESSOR_COUNT = String(o.cpuCount);
  if (o.threadPoolMax > 0) env.XC_THREADPOOL_MAX = String(o.threadPoolMax);
  const gc = [];
  if (o.softHeap > 0) gc.push(`soft-heap-limit=${o.softHeap}m`);
  if (o.hardHeap > 0) gc.push(`max-heap-size=${o.hardHeap}m`);
  if (o.nursery > 0) gc.push(`nursery-size=${o.nursery}m`);
  if (gc.length) env.MONO_GC_PARAMS = gc.join(',');
  env.XC_TM = o.telemetry ? '1' : '0';
  env.XC_LOG = o.log;
  if (o.realmTrace) env.XC_REALM_TRACE = '1';
  if (o.perfOverlay) { env.XC_PERF = '1'; env.XC_PERF_MS = String(o.perfMs); }
  if (o.diag) env.XC_DIAG = '1';
  if (o.startGate) env.XC_START_GATE = '1';
  return {
    env,
    workers: o.workers,
    gl: { powerPreference: o.gpu, desynchronized: !!o.lowLatency, antialias: !!o.msaa },
    renderScale: o.renderScale / 100,
    audioLatency: o.audioLatency,
    fullscreen: !!o.fullscreen && !o.iosCompat,
    iosCompat: !!o.iosCompat,
    startGate: !!o.startGate,
    perfOverlay: !!o.perfOverlay,
    perfPos: o.perfPos,
  };
}

function commandLine(o) {
  const d = defaults(), parts = ['xc-osu'];
  for (const opt of OPTIONS) {
    if (['autoLaunch', 'lang', 'perfPos'].includes(opt.key)) continue;
    if (o[opt.key] === d[opt.key] || (opt.key === 'perfMs' && !o.perfOverlay)) continue;
    const flag = '--' + opt.key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    parts.push(opt.type === 'toggle' ? (o[opt.key] ? flag : '--no-' + flag.slice(2)) : `${flag}=${/\s/.test(o[opt.key]) ? JSON.stringify(o[opt.key]) : o[opt.key]}`);
  }
  return parts.join(' ');
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tr = (v, lang) => (v && typeof v === 'object') ? (v[lang] ?? v.en ?? '') : (v ?? '');

// Names WebGL reports when the browser draws on the CPU instead of the graphics card (Windows WARP, SwiftShader, Mesa).
// The game runs at a fraction of its normal frame rate there, and the cause is a browser/driver setting, not the game.
// Integrated / mobile GPUs and small machines: the game is CPU- and fill-rate-bound there (telemetry: the update thread at
// 92-96 % on Radeon / UHD laptops). Only used to *suggest* the low-end preset, never applied without the player.
export const isLightGpu = (gpu) => /Intel\(R\) (UHD|HD|Iris|Arc\(TM\) Graphics)|Radeon\(TM\) (Graphics|Vega)|Radeon Vega|Vega \d+ Graphics|Mali|Adreno|PowerVR|GeForce (MX|9\d0M)|RTX 2050/i.test(String(gpu || ''));

/** Share of the last local session's gameplay time the update thread was busy (from the local telemetry archive). */
function lastUpdateBusy() {
  try {
    const key = Object.keys(localStorage).filter((k) => k.startsWith('xc.tm.local.v1.')).map((k) => JSON.parse(localStorage.getItem(k)))
      .filter((x) => x && Array.isArray(x.items)).sort((a, b) => b.started - a.started)[0];
    const ws = (key?.items || []).filter((i) => i.k === 'w' && i.play && i.th?.update && i.dur > 0);
    if (ws.length < 3) return null;
    return ws.reduce((a, w) => a + w.th.update.ws, 0) / ws.reduce((a, w) => a + w.dur, 0);
  } catch { return null; }
}

export const isSoftwareRenderer = (gpu) => /Basic Render Driver|SwiftShader|llvmpipe|softpipe|Software Rasterizer|\bWARP\b/i.test(String(gpu || ''));

export class Launcher {
  constructor(root, t, { options, build, blocked, onLangChange }) {
    this.root = root; this.t = t; this.o = options; this.build = build; this.blocked = blocked; this.onLangChange = onLangChange;
    const qp = new URLSearchParams(location.search).get('tab') || location.hash.replace(/^#/, '');
    this.tab = this.tab || (['play', 'news', 'status', 'options'].includes(qp) ? qp : 'play');
    this.statusCtrl = new StatusController(root, this);
    this.render();
    this.statusCtrl.bind();
    this.loadNews();
    this.loadBuild();
    this.statusCtrl.loadAll();
    root.classList.add('show');
  }

  setTelemetryPreference(enabled) {
    this.o.telemetry = !!enabled;
    this.o.telemetryConsentExplicit = !!enabled;
    this.o.telemetryConsentAt = enabled ? new Date().toISOString() : null;
    if (!enabled) {
      clearRemoteTelemetryOutbox();
      globalThis.xcTelemetryStop?.();
    }
    this.changed(false);
    const optToggle = this.root.querySelector('[data-key="telemetry"]');
    if (optToggle) optToggle.checked = !!enabled;
    const privToggle = this.root.querySelector('#opt-privacy-telemetry');
    if (privToggle) privToggle.checked = !!enabled;
    this.statusCtrl?.renderPrivacy();
    this.renderOptionsPrivacySummary?.();
  }


  waitForLaunch() { return new Promise((res) => { this.resolve = res; }); }

  render() {
    const t = this.t;
    const nav = ['play', 'news', 'status', 'options'].map((k) => `
      <button type="button" class="ln-tab" role="tab" id="tab-${k}" aria-controls="pane-${k}" data-tab="${k}">${t('nav.' + k)}</button>`).join('');
    this.root.innerHTML = `
      <div class="ln-art" id="ln-art" aria-hidden="true"></div>
      <canvas class="ln-bg" id="ln-bg" aria-hidden="true"></canvas>
      <header class="ln-top">
        <span class="ln-brand"><span class="ln-logo" title="xc-osu!">xc</span><b>xc-osu!</b></span>
        <nav class="ln-tabs" role="tablist">${nav}</nav>
        <a class="ln-site" id="ln-site" href="https://osu.xcsoftworks.com/web/" target="_blank" rel="noopener" title="osu.xcsoftworks.com/web">
          <svg viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"><circle cx="12" cy="12" r="8"/><path d="M4 12h16 M12 4c2.6 2.4 2.6 13.6 0 16 M12 4c-2.6 2.4-2.6 13.6 0 16"/></svg>
          <span>${t('nav.site')}</span></a>
      </header>
      <main class="stage">
        <section class="pane" id="pane-play" role="tabpanel" aria-labelledby="tab-play">
          <div class="hero">
          <header class="pane-head">
            <p class="ver"><span id="ln-ver">osu!lazer</span><small id="ln-ahead"></small></p>
            <h1 class="title">${t('play.hero')}</h1>
            <p class="lede">${t('play.lede')}</p>
            <p class="hello" id="ln-hello">${this.hello()}</p>
            <div id="ln-perfhint" hidden style="margin:16px 0 0;padding:12px 16px;border-left:3px solid var(--l-accent);background:hsl(330 100% 70% / .08);font-size:15px;line-height:1.55;max-width:640px"></div>
            <div id="ln-gpuwarn" role="alert" hidden style="margin:16px 0 0;padding:12px 16px;border-left:3px solid var(--l-warn);background:hsl(45 100% 57% / .1);font-size:15px;line-height:1.55;max-width:640px"></div>
          </header>
          <div class="launch-slot" id="ln-slot"></div>
          </div>
          <div class="ln-strip">
            <section><h2>${t('play.latest')}</h2><div id="ln-latest"><p class="muted">${t('news.loading')}</p></div></section>
            <section><h2>${t('issues.title')}</h2><ul class="issue-mini" id="ln-issues-mini"></ul>
              <button type="button" class="link" data-goto="status">${t('play.allissues')}</button></section>
            <details class="ln-specs"><summary>${t('spec.title')}</summary><dl class="spec" id="ln-spec"></dl></details>
          </div>
        </section>

        <section class="pane" id="pane-news" role="tabpanel" aria-labelledby="tab-news">
          <header class="pane-head"><h1 class="title">${t('news.title')}</h1></header>
          <div id="ln-posts" class="posts"><p class="muted">${t('news.loading')}</p></div>
        </section>

        <section class="pane" id="pane-status" role="tabpanel" aria-labelledby="tab-status">
          ${this.statusCtrl.skeletonHtml()}
        </section>

        <section class="pane" id="pane-options" role="tabpanel" aria-labelledby="tab-options">
          <header class="pane-head"><h1 class="title">${t('nav.options')}</h1></header>
          <section class="presets sect"><h2>${t('presets')}</h2><div id="ln-presets" class="chips" role="group"></div></section>
          <section class="sect st-card st-opt-privacy" id="ln-privacy-opt"></section>
          <div id="ln-opts" class="opt-grid"></div>
          <details class="adv" id="ln-data"><summary>${t('opt.data')}</summary>
            <div class="data-row">
              <label>${t('backup.password')}<input type="password" id="ln-backup-password" autocomplete="off" maxlength="256"></label>
              <button type="button" class="btn" id="ln-export" title="${esc(t('backup.export.hint'))}">${t('backup.export')}</button>
              <button type="button" class="btn" id="ln-import" title="${esc(t('backup.import.hint'))}">${t('backup.import')}</button>
              <input type="file" id="ln-import-file" accept=".xcbak" hidden>
            </div>
            <p class="backup-status" id="ln-backup-status" role="status" hidden></p>
            <div class="data-row"><button type="button" class="btn" id="ln-reset">${t('opt.reset')}</button><button type="button" class="btn warn" id="ln-wipe-engine" title="${esc(t('wipe.engine.hint'))}">${t('wipe.engine.btn')}</button><button type="button" class="btn danger" id="ln-wipe" title="${esc(t('wipe.hint'))}">${t('wipe.btn')}</button></div>
            <div class="cmd"><h2>${t('cmd')}</h2><code id="ln-cmd"></code></div>
          </details>
        </section>
      </main>
      <footer class="dock">
        <div class="dock-dl" id="ln-dl">
          <strong id="ln-dl-state">${this.blocked ? t('launch.blocked') : t('dl.idle')}</strong>
          <span class="dl-pct" id="ln-dl-pct"></span>
          <span class="dl-track" aria-hidden="true"><i id="ln-dl-fill"></i></span>
          <span id="ln-dl-files"></span><span id="ln-dl-size"></span><span id="ln-dl-speed"></span>
          ${this.blocked ? `<span class="bad">${esc(t('launch.noisolation'))}</span>` : ''}
        </div>
        <div class="dock-right">
          <div class="dock-meta"><span id="ln-dock-preset"></span><span class="muted" id="ln-play-sub">${t('launch.sub', esc(this.build))}</span></div>
          <button type="button" id="ln-play" class="play"${this.blocked ? ' disabled' : ''}><i id="ln-dl-bar" aria-hidden="true"></i><span id="ln-play-label">${this.blocked ? t('launch.blocked') : t('launch.play')}</span></button>
        </div>
      </footer>`;
    this.renderOptions();
    this.root.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => this.show(b.dataset.tab));
    this.root.querySelectorAll('[data-goto]').forEach((b) => b.onclick = () => this.show(b.dataset.goto));
    this.root.querySelector('.ln-tabs').onkeydown = (e) => {
      const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight', back = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      if (!fwd && !back) return;
      const tabs = ['play', 'news', 'status', 'options'], i = tabs.indexOf(this.tab);
      this.show(tabs[(i + (fwd ? 1 : 3)) % 4], true); e.preventDefault();
    };
    this.root.querySelector('#ln-play').onclick = () => this.launch();
    this.root.querySelector('#ln-reset').onclick = () => { const keep = { lang: this.o.lang }; this.o = { ...defaults(), ...keep }; clearRemoteTelemetryOutbox(); this.changed(true); this.statusCtrl?.renderPrivacy(); };
    this.root.querySelector('#ln-wipe-engine').onclick = () => this.wipeEngineData();
    this.root.querySelector('#ln-wipe').onclick = () => this.wipeStorage();
    this.root.querySelector('#ln-export').onclick = () => this.exportData();
    this.root.querySelector('#ln-import').onclick = () => this.root.querySelector('#ln-import-file').click();
    this.root.querySelector('#ln-import-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) this.importData(f); };
    this.show(this.tab);
    this.startBackground();
    this.loadArt();
  }

  // Clears cached WebAssembly (.wasm), resource pack and .NET runtime engine files in this browser
  // (Cache Storage + same-origin HTTP/code cache via Clear-Site-Data + one-shot reload with cache:'reload'),
  // without touching persistent game data (IndexedDB /xc, OPFS beatmaps/skins/scores, login) or launcher options.
  async wipeEngineData() {
    if (this.busy || this.launched) return;
    const t = this.t, btn = this.root.querySelector('#ln-wipe-engine');
    if (!confirm(t('wipe.engine.confirm'))) return;
    this.busy = true;
    for (const id of ['#ln-export', '#ln-import', '#ln-wipe-engine', '#ln-wipe', '#ln-play']) {
      const b = this.root.querySelector(id);
      if (b) b.disabled = true;
    }
    if (btn) btn.textContent = t('wipe.engine.busy');
    globalThis.xcWipingEngine = true;
    if (typeof caches !== 'undefined') {
      try {
        const names = await caches.keys();
        const engineRe = /^(?:xc-respack|xc-big-assets|dotnet-resources|blazor-resources)/i;
        await Promise.all(names.map(async (name) => {
          if (engineRe.test(name)) {
            await caches.delete(name);
            return;
          }
          try {
            const c = await caches.open(name);
            const keys = await c.keys();
            const engineKeys = keys.filter((req) => /\/_framework\/|\.(?:wasm|xcpack)(?:$|\?)/i.test(req.url));
            if (engineKeys.length && engineKeys.length === keys.length) await caches.delete(name);
            else await Promise.all(engineKeys.map((req) => c.delete(req)));
          } catch { }
        }));
      } catch { }
    }
    try {
      await fetch('/api/xc/clear-engine-cache', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    } catch { }
    try { sessionStorage.setItem('xc.reloadEngine', '1'); } catch { }
    location.reload();
  }

  // Erases the game's persistent storage (the IDBFS mount = IndexedDB, holding realm, beatmaps, skins, settings,
  // login). Runs before the runtime mounts it, so nothing in this tab holds the database open. Launcher options are kept.
  async wipeStorage() {
    const t = this.t, btn = this.root.querySelector('#ln-wipe');
    if (!confirm(t('wipe.confirm'))) return;
    btn.disabled = true; btn.textContent = t('wipe.busy');
    let names = ['/xc'];
    try { if (indexedDB.databases) names = [...new Set([...names, ...(await indexedDB.databases()).map((d) => d.name).filter(Boolean)])]; } catch { }
    let blocked = false;
    await Promise.all(names.map((n) => new Promise((done) => {
      try {
        const r = indexedDB.deleteDatabase(n);
        r.onsuccess = r.onerror = () => done();
        r.onblocked = () => { blocked = true; done(); };
      } catch { done(); }
    })));
    try { localStorage.removeItem('xc.lastBoot'); } catch { }
    try { sessionStorage.clear(); } catch { }
    if (blocked) { alert(t('wipe.blocked')); btn.disabled = false; btn.textContent = t('wipe.btn'); return; }
    location.reload();
  }

  // ----------------------------------------------------------------- backup (js/xc-backup.js, the .xcbak format)
  backupBusy(busy, text, error) {
    for (const id of ['#ln-export', '#ln-import', '#ln-wipe-engine', '#ln-wipe', '#ln-play']) { const b = this.root.querySelector(id); if (b && !(id === '#ln-play' && this.blocked)) b.disabled = busy; }
    this.busy = busy;
    const s = this.root.querySelector('#ln-backup-status');
    if (s) { s.hidden = !text; s.textContent = text || ''; s.classList.toggle('err', !!error); }
  }

  backupError(e) {
    const t = this.t, known = ['empty', 'format', 'version', 'truncated', 'blocked', 'unsupported'];
    if (e?.code === 'aborted') return this.backupBusy(false, '');
    console.warn('[backup]', e);
    this.backupBusy(false, known.includes(e?.code) ? t('backup.err.' + e.code) : t('backup.err.other', e?.name === 'QuotaExceededError' ? t('backup.err.quota') : e?.message || String(e)), true);
  }

  async exportData() {
    if (this.busy || this.launched) return;
    const t = this.t;
    try {
      const picker = import('./xc-backup.js'); // the save dialog needs the click, so nothing slow before it
      this.backupBusy(true, t('backup.export.start'));
      const { exportBackup } = await picker;
      const r = await exportBackup({ build: this.build, password: this.root.querySelector('#ln-backup-password')?.value || '', onProgress: (n, total, bytes) => this.backupBusy(true, t('backup.export.busy', Math.floor(100 * n / total), fmtBytes(bytes))) });
      this.backupBusy(false, t('backup.export.done', r.name, fmtBytes(r.bytes), r.entries));
    } catch (e) { this.backupError(e); }
  }

  async importData(file) {
    if (this.busy || this.launched) return;
    const t = this.t;
    if (!confirm(t('backup.import.confirm', file.name))) return;
    try {
      this.backupBusy(true, t('backup.import.check', 0));
      const { importBackup } = await import('./xc-backup.js');
      await importBackup(file, { password: this.root.querySelector('#ln-backup-password')?.value || '', onProgress: (phase, n, total) => this.backupBusy(true, t('backup.import.' + phase, total ? Math.min(100, Math.floor(100 * n / total)) : 0)) });
      this.backupBusy(true, t('backup.import.done'));
      setTimeout(() => location.reload(), 900);
    } catch (e) { this.backupError(e); }
  }

  hello() {
    let last = null;
    try { last = JSON.parse(localStorage.getItem('xc.lastBoot') || 'null'); } catch { }
    return last ? this.t('hello.back', (last.ms / 1000).toLocaleString(this.t.lang, { maximumFractionDigits: 1 })) : this.t('hello.first');
  }

  // one of the game's own menu backgrounds (the site's seasonal set), different each visit
  async loadArt() {
    try {
      const r = await fetch('/api/v2/seasonal-backgrounds', { cache: 'no-store' });
      if (!r.ok) return;
      const list = (await r.json()).backgrounds || [];
      if (!list.length) return;
      const src = new URL(list[Math.floor(Math.random() * list.length)].url).pathname; // same origin, so COEP lets it through
      const img = new Image();
      img.onload = () => { const el = this.root.querySelector('#ln-art'); if (!el) return; el.style.backgroundImage = `url("${src}")`; el.classList.add('on'); };
      img.src = src;
    } catch { }
  }

  show(tab, focus) {
    this.tab = tab;
    this.root.querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    this.root.querySelectorAll('.pane').forEach((p) => p.hidden = p.id !== 'pane-' + tab);
    this.root.dataset.tab = tab;
    this.root.querySelector('.stage').scrollTop = 0;
    this.placeDock();
  }

  // On wide screens the Play tab hosts the download + Launch panel beside the title, like a game launcher;
  // every other tab (and narrow screens) keeps it as the bottom bar.
  placeDock() {
    const dock = this.root.querySelector('.dock'), slot = this.root.querySelector('#ln-slot');
    if (!dock || !slot) return;
    this.wideMq ||= matchMedia('(min-width: 1024px)');
    if (!this.wideMq.onchange) this.wideMq.onchange = () => this.placeDock();
    const hero = this.tab === 'play' && this.wideMq.matches;
    if (hero && dock.parentNode !== slot) slot.append(dock);
    else if (!hero && dock.parentNode !== this.root) this.root.append(dock);
    dock.classList.toggle('in-hero', hero);
  }

  // A tiny playfield in the empty band beside the Play title: approach circles close onto numbered hit circles
  // on a slow beat, and you can click them for a judgement. The xc logo pulses on the same beat.
  startBackground() {
    const cv = this.root.querySelector('#ln-bg'), ctx = cv.getContext('2d'), logo = this.root.querySelector('.ln-logo');
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const BEAT = 60000 / 92, APPROACH = 1100, FADE = 260, R = 30;
    const JUDGE = [[80, '300', '#66ccff'], [140, '100', '#88dd22'], [200, '50', '#ffcc22']];
    const notes = [], pops = [];
    let combo = 0, next = performance.now(), last = null, t0 = next;
    const size = () => { const d = Math.min(devicePixelRatio || 1, 2); cv.width = Math.round(cv.clientWidth * d); cv.height = Math.round(cv.clientHeight * d); ctx.setTransform(d, 0, 0, d, 0, 0); };
    size(); addEventListener('resize', size);
    const band = () => {
      const head = this.root.querySelector('#pane-play .pane-head'), c = cv.getBoundingClientRect();
      if (!head || this.tab !== 'play') return null;
      const dock = this.root.querySelector('#ln-slot > .dock');
      if (dock) { // circles play in the space above the launch panel
        const d = dock.getBoundingClientRect(), y0 = head.getBoundingClientRect().top - c.top + 10, y1 = d.top - c.top - 24;
        return y1 - y0 > 2 * R + 40 ? { x0: d.left - c.left + R + 10, x1: d.right - c.left - R - 10, y0: y0 + R, y1: y1 - R } : null;
      }
      const h = head.getBoundingClientRect();
      const x0 = Math.max(h.left - c.left + Math.min(h.width, 640) + 60, c.width * .55), x1 = c.width - 60;
      const y0 = h.top - c.top + 10, y1 = h.bottom - c.top - 10;
      return x1 - x0 > 160 && y1 - y0 > 60 ? { x0, x1, y0: y0 + R, y1: y1 - R } : null;
    };
    const spawn = (at) => {
      const B = band();
      if (!B) { last = null; return; }
      // stay near the previous note, like a real map
      let x = last ? last.x + (Math.random() - .5) * 220 : (B.x0 + B.x1) / 2, y = last ? last.y + (Math.random() - .5) * 120 : (B.y0 + B.y1) / 2;
      x = Math.min(B.x1, Math.max(B.x0, x)); y = Math.min(B.y1, Math.max(B.y0, y));
      combo = combo >= 8 || Math.random() < .1 ? 1 : combo + 1;
      last = { x, y, t: at, n: combo };
      notes.push(last);
    };
    let actx = null;
    const tick = () => {
      try {
        actx ||= new AudioContext();
        const now = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
        o.type = 'triangle'; o.frequency.setValueAtTime(1400, now); o.frequency.exponentialRampToValueAtTime(500, now + .05);
        g.gain.setValueAtTime(.12, now); g.gain.exponentialRampToValueAtTime(.0001, now + .09);
        o.connect(g).connect(actx.destination); o.start(now); o.stop(now + .1);
      } catch { }
    };
    this.root.addEventListener('pointerdown', (e) => {
      if (this.tab !== 'play' || e.target.closest('button, a, input, select, label, summary, .panel, .ln-strip, .dock')) return;
      const c = cv.getBoundingClientRect(), x = e.clientX - c.left, y = e.clientY - c.top, now = performance.now();
      const n = notes.find((n) => !n.hit && Math.hypot(n.x - x, n.y - y) <= R * 1.15);
      if (!n) return;
      const off = Math.abs(now - n.t - APPROACH);
      if (now - n.t < APPROACH - 200) return; // too early: the note stays, like notelock
      const j = JUDGE.find(([w]) => off <= w);
      n.hit = now;
      pops.push({ x: n.x, y: n.y, t: now, text: j ? j[1] : '✕', color: j ? j[2] : '#ff6b6b' });
      if (j) tick();
    });
    const frame = (now) => {
      if (!this.root.isConnected || this.launched) return;
      if (!document.hidden) {
        while (now >= next) { spawn(next); next += BEAT; }
        if (logo) { const ph = ((now - t0) % BEAT) / BEAT; logo.style.transform = `scale(${1 + .07 * Math.pow(1 - ph, 4)})`; }
        const w = cv.clientWidth, h = cv.clientHeight;
        if (cv.width !== Math.round(w * Math.min(devicePixelRatio || 1, 2))) size();
        ctx.clearRect(0, 0, w, h);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (let i = notes.length - 1; i >= 0; i--) {
          const n = notes[i], age = now - n.t, end = n.hit ? n.hit + FADE : n.t + APPROACH + FADE;
          if (now > end) { notes.splice(i, 1); continue; }
          const out = n.hit ? (now - n.hit) / FADE : age > APPROACH ? (age - APPROACH) / FADE : 0;
          const k = (1 - out) * Math.min(1, age / 220);
          const scale = n.hit ? 1 + .4 * out : 1 + .1 * out;
          ctx.globalAlpha = k;
          ctx.lineWidth = 3; ctx.strokeStyle = n.hit ? '#ffffff' : '#e8ecf4';
          ctx.fillStyle = 'rgba(18,23,34,.85)';
          ctx.beginPath(); ctx.arc(n.x, n.y, R * scale, 0, 7); ctx.fill(); ctx.stroke();
          ctx.fillStyle = '#e8ecf4'; ctx.font = `700 ${Math.round(20 * scale)}px "Chakra Petch", sans-serif`;
          ctx.fillText(n.n, n.x, n.y + 1);
          if (!n.hit && age < APPROACH) {
            ctx.globalAlpha = k * .9; ctx.strokeStyle = '#ff66aa'; ctx.lineWidth = 2.5;
            ctx.beginPath(); ctx.arc(n.x, n.y, R * (1 + 2.4 * (1 - age / APPROACH)), 0, 7); ctx.stroke();
          }
        }
        for (let i = pops.length - 1; i >= 0; i--) {
          const p = pops[i], a = (now - p.t) / 700;
          if (a >= 1) { pops.splice(i, 1); continue; }
          ctx.globalAlpha = 1 - a * a; ctx.fillStyle = p.color;
          ctx.font = '700 22px "Chakra Petch", sans-serif';
          ctx.fillText(p.text, p.x, p.y - 8 - 18 * a);
        }
        ctx.globalAlpha = 1;
      } else next = now;
      if (!still) requestAnimationFrame(frame);
    };
    if (!still) requestAnimationFrame(frame);
  }

  renderOptions() {
    const t = this.t, o = this.o;
    const host = this.root.querySelector('#ln-opts');
    const sec = (k, keys) => `<section class="opt-sec" data-sec="${k}"><h2>${t('sec.' + k)}</h2>${keys.map((x) => this.optHtml(x)).join('')}</section>`;
    host.innerHTML = `<div class="ess">${OPTIONS.filter((x) => ESSENTIAL.has(x.key)).map((x) => this.optHtml(x)).join('')}</div>
      <details class="adv"${this.advOpen ? ' open' : ''}><summary>${t('opt.advanced')}</summary><div class="adv-body">
        ${SECTIONS.map((k) => [k, OPTIONS.filter((x) => x.sec === k && !ESSENTIAL.has(x.key))]).filter(([k, keys]) => keys.length || k === 'diag').map(([k, keys]) => sec(k, keys)).join('')}
      </div></details>`;
    host.querySelector('.adv').ontoggle = (e) => { this.advOpen = e.target.open; };
    for (const x of OPTIONS) {
      const el = host.querySelector(`[data-key="${x.key}"]`);
      const ev = x.type === 'range' || x.type === 'text' ? 'input' : 'change';
      el.addEventListener(ev, () => {
        const v = x.type === 'toggle' ? el.checked : x.type === 'range' || x.num ? +el.value : el.value;
        if (x.key === 'telemetry') { this.setTelemetryPreference(v); return; }
        o[x.key] = v;
        if (x.type === 'range') host.querySelector(`[data-out="${x.key}"]`).textContent = this.rangeText(x, v);
        if (x.key === 'lang') { saveOptions(o); this.onLangChange?.(v); return; }
        this.changed(false);
      });
    }
    this.renderOptionsPrivacySummary();
    const local = document.createElement('button');
    local.type = 'button'; local.className = 'btn'; local.id = 'ln-local-telemetry';
    local.textContent = t('tm.local');
    local.onclick = async () => {
      local.disabled = true;
      try { const { showLocalTelemetry } = await import('./xc-telemetry-viewer.js'); showLocalTelemetry(t); }
      catch { local.textContent = t('tm.failed'); }
      finally { local.disabled = false; }
    };
    host.querySelector('[data-sec="diag"]').append(local);
    this.renderPresets();
    this.root.querySelector('#ln-cmd').textContent = commandLine(o);
  }

  renderOptionsPrivacySummary() {
    const box = this.root.querySelector('#ln-privacy-opt');
    if (!box) return;
    const fr = this.t.lang === 'fr';
    const L = (a, b) => fr ? a : b;
    const on = !!this.o.telemetry;
    box.innerHTML = `
      <div class="st-priv-top">
        <div>
          <h2>${esc(L('Confidentialité & télémétrie', 'Telemetry privacy'))}</h2>
          <p class="muted small">${esc(L('La télémétrie de performance facultative est désactivée par défaut. Si tu l’actives, le jeu envoie des histogrammes de temps d’image, durées de démarrage, métadonnées GPU/navigateur et erreurs moteur nettoyées (sans compte, sans IP, sans identifiant persistant). Les données brutes sont supprimées au bout de 30 jours et seules des statistiques agrégées différées sous seuils stricts (≥ 10 contributeurs, ≥ 30 sessions, délai 24 h) peuvent être publiées.', 'Optional performance telemetry is disabled by default. If you opt in, the game sends frame-time histograms, startup timings, GPU/browser technical metadata and scrubbed engine errors (no account, no IP, no persistent device ID). Raw data is deleted after 30 days and only delayed, threshold-protected aggregates (>= 10 contributors, >= 30 sessions, 24h delay) can contribute to public statistics.'))}</p>
          <p class="muted small">${esc(L('Les diagnostics locaux restent toujours sur ton appareil. Désactiver la télémétrie n’affecte jamais le jeu, ton compte, les classements, le multijoueur, les beatmaps ni les diagnostics locaux.', 'Local diagnostics always stay on your device. Disabling optional telemetry never disables gameplay, accounts, rankings, multiplayer, beatmap downloads or local diagnostics.'))} <a href="https://osu.xcsoftworks.com/web/wiki/Privacy" target="_blank" rel="noopener">${esc(L('Politique de confidentialité', 'Privacy policy'))}</a></p>
        </div>
        <label class="st-priv-switch">
          <input type="checkbox" role="switch" id="opt-privacy-telemetry"${on ? ' checked' : ''}>
          <i class="sw" aria-hidden="true"></i>
          <span>${esc(on ? L('Activée', 'Enabled') : L('Désactivée', 'Disabled'))}</span>
        </label>
      </div>`;
    box.querySelector('#opt-privacy-telemetry').onchange = (e) => this.setTelemetryPreference(e.target.checked);
  }

  rangeText(x, v) {
    if (v === 0 && x.zero) return this.t('opt.' + x.zero);
    return v + (x.unit ? (x.unit === '%' ? ' %' : ' ' + x.unit) : '');
  }

  optHtml(x) {
    const t = this.t, v = this.o[x.key], id = 'o-' + x.key, help = t('o.' + x.key + '.h');
    const helpHtml = help !== 'o.' + x.key + '.h' ? `<p class="help">${esc(help)}</p>` : '';
    const modified = v !== x.def ? ' mod' : '';
    if (x.type === 'toggle') return `<div class="opt tog${modified}"><label for="${id}"><span>${t('o.' + x.key)}</span><input type="checkbox" role="switch" id="${id}" data-key="${x.key}"${v ? ' checked' : ''}><i class="sw" aria-hidden="true"></i></label>${helpHtml}</div>`;
    if (x.type === 'range') return `<div class="opt${modified}"><label for="${id}"><span>${t('o.' + x.key)}</span><output data-out="${x.key}">${this.rangeText(x, v)}</output></label><input type="range" id="${id}" data-key="${x.key}" min="${x.min}" max="${x.max}" step="${x.step}" value="${v}">${helpHtml}</div>`;
    if (x.type === 'text') return `<div class="opt${modified}"><label for="${id}"><span>${t('o.' + x.key)}</span></label><input type="url" id="${id}" data-key="${x.key}" value="${esc(v)}" placeholder="${esc(x.placeholder())}" spellcheck="false">${helpHtml}</div>`;
    return `<div class="opt${modified}"><label for="${id}"><span>${t('o.' + x.key)}</span></label><select id="${id}" data-key="${x.key}">${x.choices.map((c) => `<option value="${c}"${c === v ? ' selected' : ''}>${esc(x.label ? x.label(c, t) : c)}</option>`).join('')}</select>${helpHtml}</div>`;
  }

  currentPreset() {
    const d = defaults();
    for (const [name, p] of Object.entries(PRESETS)) {
      const target = { ...d, ...p };
      if (OPTIONS.every((x) => NOT_PRESET.has(x.key) || this.o[x.key] === target[x.key])) return name;
    }
    return null;
  }

  renderPresets() {
    const cur = this.currentPreset();
    const box = this.root.querySelector('#ln-presets');
    box.innerHTML = Object.keys(PRESETS).map((p) => `<button type="button" class="chip${p === cur ? ' on' : ''}" aria-pressed="${p === cur}" data-p="${p}">${this.t('preset.' + p)}</button>`).join('')
      + (cur ? '' : `<span class="chip on static">${this.t('preset.custom')}</span>`);
    const dp = this.root.querySelector('#ln-dock-preset');
    if (dp) dp.textContent = this.t('dock.preset', this.t('preset.' + (cur || 'custom')));
    box.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
      const keep = Object.fromEntries([...NOT_PRESET].map((k) => [k, this.o[k]]));
      const wasIos = !!this.o.iosCompat;
      this.o = { ...defaults(), ...PRESETS[b.dataset.p], ...keep, iosDefaultsVersion: this.o.iosDefaultsVersion };
      if (b.dataset.p === 'ios') this.o.fullscreen = false;
      // the iPhone / iPad preset switches fullscreen off; leaving it must not keep it off for good
      else if (wasIos) this.o.fullscreen = true;
      this.changed(true);
    });
  }

  changed(rerender) {
    saveOptions(this.o);
    if (rerender) this.renderOptions();
    else {
      this.renderPresets();
      this.root.querySelector('#ln-cmd').textContent = commandLine(this.o);
      for (const x of OPTIONS) this.root.querySelector(`[data-key="${x.key}"]`)?.closest('.opt')?.classList.toggle('mod', this.o[x.key] !== x.def);
    }
  }

  launch() {
    if (this.blocked || this.launched || this.busy) return;
    this.launched = true;
    saveOptions(this.o);
    // still inside the click: the only moment a page may enter fullscreen
    if (this.o.fullscreen && !this.o.iosCompat && !this.o.startGate) requestGameFullscreen();
    this.root.classList.add('gone');
    setTimeout(() => { this.root.classList.remove('show', 'gone'); this.root.innerHTML = ''; }, 450);
    this.resolve?.(this.o);
  }

  // ----------------------------------------------------------------- download status (driven by main.js)
  download(s) {
    if (!this.root.isConnected || this.launched) return;
    const t = this.t, q = (id) => this.root.querySelector(id);
    if (!q('#ln-dl-state')) return;
    if (s.error) { q('#ln-dl-state').textContent = t('dl.failed', s.error); q('#ln-dl').classList.add('err'); return; }
    const frac = s.total ? s.loaded / s.total : 0;
    q('#ln-dl-state').textContent = s.done ? t('dl.ready') : t('dl.downloading');
    q('#ln-dl-files').textContent = t('dl.files', s.done ? s.total : s.loaded, s.total || '…');
    q('#ln-dl-size').textContent = s.bytes ? fmtBytes(s.bytes) : '';
    q('#ln-dl-speed').textContent = s.done ? (s.network === 0 || !s.bytes ? t('dl.cached') : '') : s.speed ? t('dl.speed', fmtBytes(s.speed)) : '';
    const pct = s.done ? 100 : frac * 100;
    q('#ln-dl-bar').style.width = q('#ln-dl-fill').style.width = pct.toFixed(1) + '%';
    q('#ln-dl-pct').textContent = Math.floor(pct) + ' %';
    this.root.classList.toggle('dl-done', !!s.done);
    if (!this.blocked) q('#ln-play-label').textContent = s.done ? t('launch.play') : t('launch.wait', Math.floor(frac * 100));
  }

  // ----------------------------------------------------------------- news / progress / issues
  async loadNews() {
    const lang = this.t.lang, t = this.t;
    let data;
    try {
      const r = await fetch(new URL('../launcher/news.json?t=' + Date.now(), import.meta.url), { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      data = await r.json();
    } catch {
      for (const id of ['#ln-posts', '#ln-latest']) this.root.querySelector(id).innerHTML = `<p class="muted">${t('news.error')}</p>`;
      return;
    }
    const post = (p) => `
      <article class="post">
        <div class="post-meta"><time datetime="${esc(p.date)}">${esc(new Date(p.date + 'T12:00:00').toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' }))}</time>${p.tag ? `<span class="tag">${esc(p.tag)}</span>` : ''}</div>
        <h3>${esc(tr(p.title, lang))}</h3>
        ${tr(p.body, lang) ? `<p>${esc(tr(p.body, lang))}</p>` : ''}
        ${(p.items || []).length ? `<details class="more"><summary>${t('news.more', p.items.length)}</summary><ul>${p.items.map((i) => `<li>${esc(tr(i, lang))}</li>`).join('')}</ul></details>` : ''}
      </article>`;
    const posts = data.posts || [];
    this.root.querySelector('#ln-posts').innerHTML = posts.map((p) => `<div class="panel">${post(p)}</div>`).join('');
    this.root.querySelector('#ln-latest').innerHTML = posts.length ? posts.slice(0, 2).map(post).join('<hr class="news-divider">') + `<button type="button" class="link" data-goto="news">${t('play.allnews', posts.length)}</button>` : '';
    this.root.querySelector('#ln-latest [data-goto]')?.addEventListener('click', () => this.show('news'));

    // completion & status sections driven by a single source of truth (StatusController)
    const comp = computePortCompletion(data.progress || []);
    this.port = { pct: comp.pct, done: comp.counts.done, total: comp.total };
    this.statusCtrl.setNews(data);
    const issues = data.issues || [];
    this.root.querySelector('#ln-issues-mini').innerHTML = issues.slice(0, 5).map((i) => `
      <li class="sev-${esc(i.severity)}"><span class="dot" aria-hidden="true"></span><span>${esc(tr(i.title, lang))}</span><span class="sev">${t('sev.' + i.severity)}</span></li>`).join('');
    this.renderSpec();
  }

  // ----------------------------------------------------------------- upstream version + how much upstream code is kept
  async loadBuild() {
    const t = this.t, lang = t.lang;
    let b;
    try {
      const r = await fetch(new URL('../launcher/build.json?t=' + Date.now(), import.meta.url), { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      b = await r.json();
    } catch { this.statusCtrl.setBuild(null); return; }
    if (!b.upstreamLines || !b.trees?.length) { this.statusCtrl.setBuild(null); return; }
    this.b = b;
    const lz = b.lazer || {};
    const sub = this.root.querySelector('#ln-play-sub');
    if (sub) sub.textContent = t('launch.sub', this.build);
    this.root.querySelector('#ln-ver').textContent = 'osu!lazer ' + (lz.release || '');
    if (lz.ahead) this.root.querySelector('#ln-ahead').textContent = t('build.ahead', lz.ahead);
    this.statusCtrl.setBuild(b);
    this.renderSpec();
  }

  // the engine spec sheet on the Play tab
  renderSpec() {
    const t = this.t, lang = t.lang, b = this.b, el = this.root.querySelector('#ln-spec');
    if (!el) return;
    const nf = (n) => n.toLocaleString(lang);
    const lz = b?.lazer || {};
    const rows = [];
    if (b) {
      const commitUrl = `https://github.com/ppy/osu/commit/${encodeURIComponent(lz.commit || '')}`;
      rows.push([t('spec.lazer'), `${esc(lz.release || '?')} <span class="muted">${lz.ahead ? esc(t('build.ahead', lz.ahead)) : ''}</span>`]);
      rows.push([t('spec.commit'), `<a href="${commitUrl}" target="_blank" rel="noopener">${esc((lz.commit || '').slice(0, 10))}</a> <span class="muted">${esc(lz.date ? new Date(lz.date + 'T12:00:00').toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' }) : '')}</span>`]);
      rows.push(['osu-framework', esc(b.framework || '?')]);
      rows.push(['Realm', esc(b.realm || '?')]);
      rows.push([t('spec.kept'), `${b.keptPct.toLocaleString(lang, { maximumFractionDigits: 2 })} % <span class="muted">${esc(t('spec.of', nf(b.upstreamLines)))}</span>`]);
      rows.push([t('spec.port'), `${nf(b.portLines)} <span class="muted">${esc(t('spec.lines'))}</span>`]);
    }
    if (this.port) rows.push([t('port.title'), `${this.port.pct} % <span class="muted">${esc(t('port.ndone', this.port.done, this.port.total))}</span>`]);
    rows.push([t('spec.runtime'), esc(t('spec.runtimev', this.o.workers))]);
    rows.push([t('spec.renderer'), esc(t('spec.rendererv', this.gpu || 'WebGL2'))]);
    rows.push([t('spec.audio'), esc(t('spec.audiov'))]);
    rows.push([t('spec.db'), esc(t('spec.dbv'))]);
    el.innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
  }

  /** Shown on the Play tab when the browser renders on the CPU; `raw` is the unmasked WebGL renderer string. */
  renderGpuWarning(raw) {
    const box = this.root.querySelector('#ln-gpuwarn');
    if (!box || !isSoftwareRenderer(raw)) return;
    const t = this.t, ua = navigator.userAgent;
    const steps = /Firefox\//.test(ua) ? t('gpuwarn.firefox')
      : /Edg\//.test(ua) ? t('gpuwarn.chromium', 'edge://settings/system', 'edge://gpu')
      : /Chrome\//.test(ua) ? t('gpuwarn.chromium', 'chrome://settings/system', 'chrome://gpu')
      : t('gpuwarn.other');
    const code = (s) => esc(s).replace(/\[\[(.+?)\]\]/g, '<code style="user-select:all">$1</code>');
    box.innerHTML = `<strong style="color:var(--warn)">${esc(t('gpuwarn.title'))}</strong>
      <p style="margin:6px 0 0">${esc(t('gpuwarn.body', this.gpu || raw))}</p>
      <p style="margin:6px 0 0">${code(steps)}</p>`;
    box.hidden = false;
  }

  /** Suggests the low-end preset on light hardware or when the last session showed a saturated update thread. */
  renderPerfHint(raw) {
    const box = this.root.querySelector('#ln-perfhint');
    if (!box || isSoftwareRenderer(raw)) return;
    let dismissed = false;
    try { dismissed = localStorage.getItem('xc.perfhint.v1') === 'off'; } catch { }
    const cur = this.currentPreset();
    if (dismissed || cur === 'potato' || cur === 'battery' || cur === 'ios') return;
    const busy = lastUpdateBusy();
    const reasons = [];
    if (busy != null && busy > 0.85) reasons.push(this.t('perfhint.busy', Math.round(busy * 100)));
    else if (busy == null || busy > 0.6) {
      if (isLightGpu(raw)) reasons.push(this.t('perfhint.gpu', this.gpu || raw));
      if (cores <= 4) reasons.push(this.t('perfhint.cores', cores));
      if (navigator.deviceMemory && navigator.deviceMemory <= 4) reasons.push(this.t('perfhint.ram', navigator.deviceMemory));
    }
    if (!reasons.length) return;
    box.innerHTML = `<strong>${esc(this.t('perfhint.title'))}</strong>
      <p style="margin:6px 0 0">${esc(reasons.join(' · '))} ${esc(this.t('perfhint.body'))}</p>
      <p style="margin:8px 0 0"><button type="button" class="chip on" data-act="apply">${esc(this.t('perfhint.apply'))}</button>
      <button type="button" class="chip" data-act="no">${esc(this.t('perfhint.dismiss'))}</button></p>`;
    box.hidden = false;
    box.querySelector('[data-act=apply]').onclick = () => { box.hidden = true; this.root.querySelector('#ln-presets [data-p=potato]')?.click(); };
    box.querySelector('[data-act=no]').onclick = () => { box.hidden = true; try { localStorage.setItem('xc.perfhint.v1', 'off'); } catch { } };
  }

  // Local diagnostics are handled by StatusController -> xc-diagnostics.js (Layer B, local only).
}

// Unsupported fullscreen APIs and synchronous browser errors must never block the start gate.
export async function requestGameFullscreen() {
  if (document.fullscreenElement || !document.documentElement.requestFullscreen) return false;
  try { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); return true; } catch { return false; }
}
