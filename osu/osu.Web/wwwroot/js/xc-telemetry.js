// Bounded, acknowledged opt-in telemetry outbox. One storage key per session avoids cross-tab overwrites.
// Optional performance telemetry is OFF by default and only runs when explicitly enabled by the user.
const PREFIX = 'xc.tm.v1.';
const LOCAL_PREFIX = 'xc.tm.local.v1.';
const LIVE_PREFIX = 'xc.tm.live.v1.';
const IID_KEY = 'xc.tm.iid';
const LAUNCHER_KEY = 'xc.launcher.v1';

export function localSessions() {
  try {
    return Object.keys(localStorage).filter(k => k.startsWith(LOCAL_PREFIX)).flatMap(k => {
      try { const s = JSON.parse(localStorage.getItem(k)); return s && Array.isArray(s.items) ? [s] : []; } catch { return []; }
    }).sort((a, b) => b.started - a.started);
  } catch { return []; }
}
export function clearLocalSessions() {
  for (const s of localSessions()) { try { localStorage.removeItem(LOCAL_PREFIX + s.sid); } catch { } }
}

/** Immediately deletes any queued remote telemetry outbox and unclean-exit markers from this browser. */
export function clearRemoteTelemetryOutbox() {
  try {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(PREFIX) || k.startsWith(LIVE_PREFIX) || k === IID_KEY) localStorage.removeItem(k);
    }
  } catch { }
}

/** Coarse browser name + major version (data minimization: never transmits raw full user-agent). */
export function normalizedBrowserLabel() {
  const ua = navigator.userAgent || '';
  const edg = /\bEdg(?:A|iOS)?\/(\d+)/.exec(ua);
  if (edg) return 'Edge ' + edg[1];
  const opr = /\bOPR\/(\d+)/.exec(ua);
  if (opr) return 'Opera ' + opr[1];
  const ff = /\bFirefox\/(\d+)/.exec(ua);
  if (ff) return 'Firefox ' + ff[1];
  const crios = /\bCriOS\/(\d+)/.exec(ua);
  if (crios) return 'Chrome iOS ' + crios[1];
  const ch = /\bChrome\/(\d+)/.exec(ua);
  if (ch) return 'Chrome ' + ch[1];
  const sf = /\bVersion\/(\d+)(?:\.\d+)*.*Safari\//.exec(ua);
  if (sf) return 'Safari ' + sf[1];
  return 'Other';
}

/** Coarse OS family (data minimization). */
export function coarseOsLabel() {
  const ua = navigator.userAgent || '';
  const plat = navigator.platform || '';
  if (/iPhone|iPad|iPod/i.test(ua) || (plat === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Win/i.test(plat) || /Windows/i.test(ua)) return 'Windows';
  if (/Mac/i.test(plat) || /Mac OS/i.test(ua)) return 'macOS';
  if (/Linux/i.test(plat) || /Linux/i.test(ua)) return 'Linux';
  return 'Other';
}

const ALLOWED_OPTIONS = new Set([
  'frameSync', 'maxDrawHz', 'maxUpdateHz', 'inactiveHz', 'renderScale',
  'workers', 'cpuCount', 'threadPoolMax', 'softHeap', 'hardHeap', 'nursery',
  'gpu', 'lowLatency', 'iosCompat', 'msaa', 'fullscreen', 'audioLatency', 'audioHz',
]);

const MAX_BYTES = 48000; // below the browser's shared 64 KiB keepalive budget
const encode = (x) => JSON.stringify(x);
const size = (s) => new TextEncoder().encode(s).length;

export function startTelemetry(options, build, log) {
  const keys = () => { try { return Object.keys(localStorage).filter(k => k.startsWith(PREFIX)); } catch { return []; } };
  const liveKeys = () => { try { return Object.keys(localStorage).filter(k => k.startsWith(LIVE_PREFIX)); } catch { return []; } };
  if (!options?.telemetry) {
    clearRemoteTelemetryOutbox();
    globalThis.xcTelemetryStop?.();
    return null;
  }

  let stopped = false;
  const intervals = [];
  const timeouts = [];
  const cleanups = [];
  const sid = crypto.randomUUID(), key = PREFIX + sid;
  // Sessions are never linked across restarts: no installation id is created, and any legacy one is removed.
  const iid = undefined;
  try { localStorage.removeItem(IID_KEY); } catch { }
  let q = 0, busy = false;
  const context = [];
  let contextDropped = 0;
  function remember(type, data = {}, at = Date.now()) {
    if (stopped) return;
    context.push({ at, type, ...data });
    while (context.length && context[0].at < Date.now() - 10000) context.shift();
    if (context.length > 1000) { context.shift(); contextDropped++; }
  }
  globalThis.xcTelemetryEvent = remember;
  function packet(value) {
    const result = { ...value, items: [] };
    for (const item of value.items) {
      result.items.push(item);
      if (size(encode(result)) > MAX_BYTES) { result.items.pop(); break; }
    }
    return encode(result);
  }
  const hw = {
    cores: navigator.hardwareConcurrency,
    ram: navigator.deviceMemory,
    browser: normalizedBrowserLabel(),
    os: coarseOsLabel(),
    dpr: devicePixelRatio,
    width: screen.width,
    height: screen.height,
  };
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: options.gpu || 'high-performance' });
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    hw.gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
    globalThis.xcDetectedGpu = hw.gpu || '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { }
  const meta = {
    build,
    channel: location.pathname.startsWith('/dev') ? 'dev' : location.pathname.startsWith('/wasmtest') ? 'wasmtest' : 'aot',
    hw,
    options: Object.fromEntries(Object.entries(options).filter(([k]) => ALLOWED_OPTIONS.has(k))),
  };
  let batch = { sid, iid, meta, items: [] };
  const archive = { sid, meta, started: Date.now(), items: [], dropped: 0 };
  let archiveTimer = 0;
  function persistArchive() {
    clearTimeout(archiveTimer); archiveTimer = 0;
    try {
      while (archive.items.length && size(encode(archive)) > 256000) { archive.items.shift(); archive.dropped++; }
      localStorage.setItem(LOCAL_PREFIX + sid, encode(archive));
      for (const old of localSessions().slice(3)) localStorage.removeItem(LOCAL_PREFIX + old.sid);
    } catch { /* Local history must never interrupt the game when storage is unavailable. */ }
  }
  let persistTimer = 0;
  const persist = () => {
    clearTimeout(persistTimer); persistTimer = 0;
    if (stopped) return;
    try { localStorage.setItem(key, encode(batch)); } catch { }
  };
  function add(item) {
    if (stopped) return;
    item.q = ++q; item.at ||= Date.now();
    if (size(encode(item)) > 22000) return;
    batch.items.push(item);
    archive.items.push(item);
    if (archive.items.length > 1500) { archive.items.shift(); archive.dropped++; }
    if (!archiveTimer) archiveTimer = setTimeout(persistArchive, 1000);
    while (size(encode(batch)) > 256000) { batch.items.shift(); meta.outboxDropped = (meta.outboxDropped || 0) + 1; }
    if (!persistTimer) persistTimer = setTimeout(persist, 100);
  }
  function event(n, data = {}) { remember(n, data); add({ k: 'e', n, ...data }); }

  // ------------------------------------------------------------------ errors, warnings and crashes
  const scrubLine = (s) => String(s)
    .replace(/https?:\/\/[^\s"')]+/g, (u) => { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/\d+/g, '/#'); } catch { return '<url>'; } })
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(\.[\w-]+)?/g, '<jwt>')
    .replace(/\b(bearer|token|password|secret|authorization)\b\s*[:=]?\s*\S+/gi, '$1 <redacted>')
    // long random identifiers only: method and symbol names (underscores, dots, no digit) must stay readable
    .replace(/\b(?=[A-Za-z-]*\d)[A-Za-z0-9-]{32,}\b/g, '<id>')
    .replace(/[ \t]+/g, ' ').trim();
  const scrub = (s, max = 300) => scrubLine(String(s).replace(/\s+/g, ' ')).slice(0, max);
  const scrubLines = (s, maxLines, maxChars) => {
    const out = []; let chars = 0;
    for (const part of String(s).split('\n')) {
      const line = scrubLine(part).slice(0, 300);
      if (!line) continue;
      if (out.length >= maxLines || chars + line.length > maxChars) break;
      out.push(line); chars += line.length + 1;
    }
    return out.join('\n');
  };
  const FATAL = /thread handle : 0x|\* Assertion|RuntimeError|Aborted\(|\babort\(|signature mismatch|out of bounds|unreachable|out of memory|\[launch\] xc-osu! crashed|runtime start failed|uncaught: |SIGSEGV|SIGABRT|Unhandled exception|mono_wasm_.*fail/i;
  const categorize = (text) => FATAL.test(text) ? 'crash' : /webgl|shader|texture|framebuffer|\bGL_[A-Z]/i.test(text) ? 'graphics'
    : /audio|\bbass\b/i.test(text) ? 'audio' : /memory|heap|alloc/i.test(text) ? 'memory' : 'runtime';

  const where = { scr: 'boot', ov: '' };
  const started = Date.now();

  const liveKey = LIVE_PREFIX + sid;
  const live = { sid, started, at: started, build, scr: where.scr, ov: where.ov, hidden: +document.hidden };
  function saveLive() {
    if (stopped) return;
    live.at = Date.now(); live.scr = where.scr; live.ov = where.ov; live.hidden = +document.hidden;
    try { const h = globalThis.xcWasmBytes?.(); if (h) live.heap = h; } catch { }
    try { localStorage.setItem(liveKey, encode(live)); } catch { }
  }
  const previous = [], recent = [];
  for (const k of liveKeys()) {
    try {
      const old = JSON.parse(localStorage.getItem(k));
      if (old && !old.end && Date.now() - old.at < 20000) { recent.push([k, old.at]); continue; }
      localStorage.removeItem(k);
      if (old && !old.end && Date.now() - old.at < 7 * 86400000) previous.push(old);
    } catch { try { localStorage.removeItem(k); } catch { } }
  }

  const BLOCK_LINES = 80, BLOCK_CHARS = 9000, BLOCK_GAP = 300;
  let block = null, suppressing = false, lastLineAt = 0;
  let logCount = 0, logRepeats = 0;
  const logSeen = new Map();
  intervals.push(setInterval(() => { logCount = 0; }, 10000));
  function closeBlock() { block = null; }
  let urgentTimer = 0;
  function urgent(now = false) {
    if (stopped) return;
    persist();
    if (now) { clearTimeout(urgentTimer); urgentTimer = 0; beacon(); }
    else if (!urgentTimer) urgentTimer = setTimeout(() => { urgentTimer = 0; persist(); beacon(); }, 60);
  }
  function onLogLine(line) {
    if (stopped) return;
    const text = scrub(line.text);
    if (!text) return;
    const now = Date.now(), fatal = FATAL.test(text);
    const continues = now - lastLineAt <= BLOCK_GAP;
    lastLineAt = now;
    if (continues && suppressing && !fatal) return;
    if (continues && block && block.lines < BLOCK_LINES && block.text.length + text.length < BLOCK_CHARS) {
      block.text += '\n' + text; block.lines++;
      if (line.level === 'error') block.name = 'error';
      if (fatal && block.category !== 'crash') block.category = 'crash';
    } else {
      const seen = logSeen.get(text) || 0;
      suppressing = !fatal && (seen >= 3 || (!seen && logSeen.size >= 200) || logCount >= 20);
      if (logSeen.has(text) || logSeen.size < 200) logSeen.set(text, seen + 1);
      if (suppressing) { logRepeats++; block = null; return; }
      logCount++;
      const cont = continues && block ? 1 : undefined;
      block = { k: 'e', n: 'log', name: line.level, category: categorize(text), scr: where.scr, ov: where.ov, lines: 1, cont, text };
      remember('log', { name: line.level, category: block.category });
      add(block);
    }
    if (fatal) {
      if (!live.fatal) { live.fatal = text.slice(0, 200); saveLive(); }
      urgent();
    } else if (!persistTimer) persistTimer = setTimeout(persist, 100);
  }

  let nextCapture = 0, acceptedCapture = null;
  let sampledSpikes = 0, sampledCaptures = 0, engineDropped = 0;
  intervals.push(setInterval(() => {
    if (!stopped && (sampledSpikes || sampledCaptures || engineDropped)) {
      event('diagnostics-sampled', { spikes: sampledSpikes, captures: sampledCaptures, engineDropped });
      sampledSpikes = sampledCaptures = engineDropped = 0;
    }
  }, 30000));

  const unsubLog = log.on(line => {
    if (stopped) return;
    if (line.text.startsWith('[tm] ')) {
      try {
        const item = JSON.parse(line.text.slice(5));
        if (item.k === 's') {
          const all = Array.isArray(item.sp) ? item.sp : [];
          item.sp = document.hidden ? [] : all.filter(s => s.ms >= 33)
            .sort((a, b) => b.ms - a.ms).slice(0, 5);
          sampledSpikes += all.length - item.sp.length;
          engineDropped += Number(item.spx) || 0;
          delete item.spx;
          if (!item.sp.length) return;
        }
        if (item.n === 'flight') {
          if (item.part === 0) {
            const now = performance.now();
            acceptedCapture = !document.hidden && now >= nextCapture ? item.at : null;
            if (acceptedCapture !== null) nextCapture = now + 60000;
            else sampledCaptures++;
          }
          if (acceptedCapture === null || item.at !== acceptedCapture) return;
        }
        if (item.k === 'e' && item.n === 'screen' && item.to) { where.scr = String(item.to); saveLive(); }
        if (item.k === 'e' && item.n === 'overlay') { where.ov = String(item.to || ''); saveLive(); }
        if (item.k === 'e' && item.n !== 'flight') remember(item.n, { from: item.from, to: item.to, scr: item.scr }, item.at);
        if (item.n === 'flight' && item.part === 0) {
          const events = context.filter(e => e.at >= item.at - 2000 && e.at <= item.at + 2000);
          for (let i = 0; i < events.length; i += 50)
            add({ k: 'e', n: 'flight-context', at: item.at, part: i / 50, parts: Math.ceil(events.length / 50), dropped: contextDropped, events: events.slice(i, i + 50) });
        }
        if (item.k === 'w') {
          item.js = { hidden: +document.hidden, audio: globalThis.xcAudioDebug?.(), heap: performance.memory?.usedJSHeapSize, wasm: globalThis.xcWasmBytes?.() };
          const fsStats = globalThis.xcFsStats?.(); if (fsStats) item.js.fs = fsStats;
          const pack = globalThis.xcResPack?.takeStats?.(); if (pack) item.js.pack = pack;
        }
        add(item);
      } catch { }
    } else if (line.level === 'error' || line.level === 'warn') {
      try { onLogLine(line); } catch { }
    }
  });
  if (typeof unsubLog === 'function') cleanups.push(unsubLog);

  intervals.push(setInterval(() => { if (!stopped && logRepeats) { event('log-repeats', { count: logRepeats }); logRepeats = 0; } }, 30000));

  let crashes = 0;
  globalThis.xcTelemetryCrash = (name, info = {}) => {
    if (stopped) return;
    try {
      if (crashes++ >= 5) return;
      let tail;
      try { tail = scrubLines((log.lines || []).slice(-60).map(l => (l.level === 'log' ? '' : l.level + ': ') + l.text).join('\n'), 60, 7000); } catch { }
      closeBlock();
      add({
        k: 'e', n: 'crash', name: String(name), code: Number.isFinite(info.code) ? info.code : undefined,
        text: info.text ? scrubLines(info.text, 80, 8000) : undefined, tail,
        scr: where.scr, ov: where.ov, up: Math.round((Date.now() - started) / 1000), hidden: +document.hidden,
        heap: performance.memory?.usedJSHeapSize, booted: meta.boot ? 1 : 0,
      });
      live.end = 'crash'; saveLive();
      urgent(true);
      void send();
    } catch { }
  };

  try {
    const ltObs = new PerformanceObserver(list => {
      if (stopped) return;
      for (const e of list.getEntries()) event('longtask', { ms: e.duration, start: e.startTime, hidden: +document.hidden });
    });
    ltObs.observe({ type: 'longtask', buffered: true });
    cleanups.push(() => ltObs.disconnect());
  } catch { }
  try {
    const resObs = new PerformanceObserver(list => {
      if (stopped) return;
      for (const e of list.getEntries()) {
        if (e.name.includes('/api/xc/tm')) continue;
        const duration = Math.max(0, e.duration);
        const end = performance.timeOrigin + e.startTime + duration;
        remember('network', { phase: 'start', kind: e.initiatorType }, performance.timeOrigin + e.startTime);
        remember('network', { phase: 'end', kind: e.initiatorType, ms: duration, bytes: e.transferSize }, end);
      }
    });
    resObs.observe({ type: 'resource', buffered: true });
    cleanups.push(() => resObs.disconnect());
  } catch { }

  const onCtxLost = () => event('context-lost');
  const onCtxRestored = () => event('context-restored');
  const onBootComplete = e => { meta.boot = { ms: e.detail }; event('boot', { ms: e.detail }); };
  document.addEventListener('webglcontextlost', onCtxLost, true);
  document.addEventListener('webglcontextrestored', onCtxRestored, true);
  addEventListener('xc-boot-complete', onBootComplete);
  cleanups.push(() => {
    document.removeEventListener('webglcontextlost', onCtxLost, true);
    document.removeEventListener('webglcontextrestored', onCtxRestored, true);
    removeEventListener('xc-boot-complete', onBootComplete);
  });

  const cutoff = Date.now() - 7 * 86400000;
  for (const k of keys()) {
    try { const old = JSON.parse(localStorage.getItem(k)); if (!old.items?.length || old.items.at(-1).at < cutoff) localStorage.removeItem(k); } catch { localStorage.removeItem(k); }
  }
  for (const k of keys().slice(0, -8)) localStorage.removeItem(k);

  function consentStillGranted() {
    if (stopped) return false;
    try {
      const raw = localStorage.getItem(LAUNCHER_KEY);
      if (!raw) return true; // test harness or memory-only launch where options were explicitly passed
      const parsed = JSON.parse(raw);
      if (parsed && parsed.telemetry === false) return false;
    } catch { }
    return true;
  }

  let sessionUntil = 0;
  async function send() {
    if (stopped || busy) return;
    if (!consentStillGranted()) { stop(); return; }
    busy = true;
    closeBlock();
    try {
      if (Date.now() >= sessionUntil) {
        const session = await fetch('/api/xc/tm/session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!session.ok) return;
        sessionUntil = Date.now() + 50 * 60000;
      }
      if (stopped || !consentStillGranted()) { stop(); return; }
      for (const k of new Set([key, ...keys()])) {
        if (stopped) break;
        const raw = k === key ? batch : JSON.parse(localStorage.getItem(k) || 'null');
        const body = raw ? packet(raw) : null;
        if (!body || size(body) > MAX_BYTES) continue;
        const response = await fetch('/api/xc/tm', { method: 'POST', body, credentials: 'same-origin', headers: { 'Content-Type': 'text/plain' }, signal: AbortSignal.timeout(10000) });
        if (response.status === 401) sessionUntil = 0;
        if (!response.ok) break;
        const { seq } = await response.json();
        if (!Number.isSafeInteger(seq)) break;
        if (k === key) { batch.items = batch.items.filter(i => i.q > seq); persist(); }
        else {
          const latest = JSON.parse(localStorage.getItem(k) || 'null');
          if (!latest) continue;
          latest.items = latest.items.filter(i => i.q > seq);
          if (latest.items.length) localStorage.setItem(k, encode(latest)); else localStorage.removeItem(k);
        }
      }
    } catch { /* Retain until acknowledged; retry on next tick or next launch. */ }
    finally { busy = false; }
  }

  function beacon() {
    if (stopped || !consentStillGranted()) return;
    closeBlock();
    try { navigator.sendBeacon('/api/xc/tm', new Blob([packet(batch)], { type: 'text/plain' })); } catch { }
  }

  let lastCheckpoint = '', stallSent = false;
  const pastAttach = new Set(['attached', 'gate-shown', 'start-click', 'gate-open']);
  globalThis.xcTelemetryCheckpoint = name => { if (stopped) return; lastCheckpoint = name; event('boot-checkpoint', { name }); persist(); void send(); };

  let tailCleared = false, attachedAt = 0;
  const unsubTail = log.on(() => {
    if (stopped || tailCleared) return;
    if (pastAttach.has(lastCheckpoint)) {
      attachedAt ||= Date.now();
      if (Date.now() - attachedAt > 20000) { tailCleared = true; delete live.tail; delete live.cp; saveLive(); return; }
    }
    try { live.tail = scrubLines((log.lines || []).slice(-25).map(l => (l.level === 'log' ? '' : l.level + ': ') + l.text).join('\n'), 25, 2500); } catch { }
    live.heap = globalThis.xcWasmBytes?.(); live.cp = lastCheckpoint;
    saveLive();
  });
  if (typeof unsubTail === 'function') cleanups.push(unsubTail);

  let memSamples = 0;
  const memTimer = setInterval(() => {
    if (stopped) { clearInterval(memTimer); return; }
    if (!pastAttach.has(lastCheckpoint)) return;
    if (++memSamples > 30) { clearInterval(memTimer); return; }
    event('mem', {
      heap: globalThis.xcWasmBytes?.(), js: performance.memory?.usedJSHeapSize, scr: where.scr,
      up: Math.round((Date.now() - started) / 1000),
    });
    void send();
  }, 2000);
  intervals.push(memTimer);

  function leaving(e) {
    if (stopped || !consentStillGranted()) return;
    if (lastCheckpoint && !pastAttach.has(lastCheckpoint) && !stallSent) {
      stallSent = true;
      let tail;
      try { tail = scrubLines((log.lines || []).slice(-60).map(l => (l.level === 'log' ? '' : l.level + ': ') + l.text).join('\n'), 60, 7000); } catch { }
      event('boot-stall', { name: lastCheckpoint, tail, up: Math.round((Date.now() - started) / 1000) });
    }
    const closing = e?.type === 'pagehide';
    event('lifecycle', { name: closing ? 'pagehide' : 'hidden' });
    if (closing && !live.end) live.end = 'pagehide';
    saveLive();
    persist();
    persistArchive();
    beacon();
  }
  const onVis = () => { if (stopped) return; if (document.hidden) leaving(); else { saveLive(); send(); } };
  const onPageShow = (e) => { if (!stopped && e.persisted && live.end === 'pagehide') { delete live.end; saveLive(); } };
  const onStorage = (e) => {
    if (e.key === LAUNCHER_KEY) {
      try {
        const parsed = JSON.parse(e.newValue || '{}');
        if (parsed.telemetry === false) stop();
      } catch { }
    }
  };
  document.addEventListener('visibilitychange', onVis);
  addEventListener('pagehide', leaving);
  addEventListener('pageshow', onPageShow);
  addEventListener('online', send);
  addEventListener('storage', onStorage);
  cleanups.push(() => {
    document.removeEventListener('visibilitychange', onVis);
    removeEventListener('pagehide', leaving);
    removeEventListener('pageshow', onPageShow);
    removeEventListener('online', send);
    removeEventListener('storage', onStorage);
  });

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(persistTimer); clearTimeout(archiveTimer); clearTimeout(urgentTimer);
    for (const id of intervals) clearInterval(id);
    for (const id of timeouts) clearTimeout(id);
    for (const fn of cleanups) { try { fn(); } catch { } }
    batch.items = [];
    clearRemoteTelemetryOutbox();
  }
  globalThis.xcTelemetryStop = stop;

  saveLive();
  intervals.push(setInterval(saveLive, 5000));
  event('start');
  const reportUnclean = old =>
    event('unclean-exit', {
      name: old.scr || 'unknown', ov: old.ov || '', prev: old.sid, build: old.build,
      up: Math.round((old.at - old.started) / 1000), ago: Math.round((Date.now() - old.at) / 1000),
      hidden: old.hidden ? 1 : 0, fatal: old.fatal, cp: old.cp, heap: old.heap, tail: old.tail,
    });
  for (const old of previous.slice(-4)) reportUnclean(old);

  for (let i = recent.length - 1; i >= 0; i--) {
    const [k, at] = recent[i];
    if (Date.now() - at <= 5600) continue;
    recent.splice(i, 1);
    try { const old = JSON.parse(localStorage.getItem(k)); localStorage.removeItem(k); if (old) reportUnclean(old); } catch { }
  }
  if (recent.length) timeouts.push(setTimeout(() => {
    if (stopped) return;
    for (const [k, at] of recent) {
      try {
        const old = JSON.parse(localStorage.getItem(k));
        if (!old || old.end || old.at !== at) continue;
        localStorage.removeItem(k);
        reportUnclean(old);
      } catch { }
    }
    void send();
  }, 6500));
  intervals.push(setInterval(send, 2000));
  send();
  return { stop };
}
