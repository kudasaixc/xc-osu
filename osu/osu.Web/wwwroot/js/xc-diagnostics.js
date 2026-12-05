// xc-osu! Layer B: Local machine diagnostics ("Your device — Local diagnostics"). xc softworks (kudasaixc)
// Strictly local by default: reading, displaying, inspecting or exporting these values NEVER contacts the server.

import { localSessions, normalizedBrowserLabel, coarseOsLabel } from './xc-telemetry.js';

const SENSITIVE_KEY_RX = /^(password|token|secret|cookie|authorization|access_token|refresh_token|session|email|username|user_id|account_id|iid|sid|server|auth|csrf|totp)$/i;

export function sanitizeString(value) {
  return String(value ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<redacted-email>')
    .replace(/\beyJ[\w-]{8,}\.[\w-]+(\.[\w-]+)?/g, '<redacted-jwt>')
    .replace(/\b(bearer|token|password|secret|authorization|cookie)\b\s*[:=]?\s*\S+/gi, '$1 <redacted>')
    .replace(/(https?:\/\/[^\s"'?]+)\?[^\s"']+/gi, '$1')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<redacted-ip>');
}

/**
 * Produces a strictly allowlisted, sanitized diagnostic report safe to copy or share.
 * Excludes credentials, tokens, account identifiers, private URLs, cookies and unrelated browser info.
 */
export function sanitizeDiagnosticReport(raw) {
  const cleanVal = (v) => {
    if (v == null || typeof v === 'boolean' || typeof v === 'number') return v;
    if (typeof v === 'string') return sanitizeString(v);
    if (Array.isArray(v)) return v.map(cleanVal);
    if (typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (SENSITIVE_KEY_RX.test(k)) continue;
        out[k] = cleanVal(val);
      }
      return out;
    }
    return undefined;
  };
  const d = raw || {};
  return cleanVal({
    reportVersion: 1,
    scope: 'local_device_diagnostics_only',
    generatedAt: new Date().toISOString(),
    build: d.build || 'unknown',
    hardware: {
      gpuRenderer: d.gpuRenderer || 'unavailable',
      gpuCleanName: d.gpuClean || 'unavailable',
      softwareRenderer: !!d.softwareRenderer,
      cpuThreads: d.cpuThreads ?? null,
      deviceMemoryGbEstimate: d.deviceMemoryGb ?? null,
    },
    browser: {
      nameVersion: d.browser || 'Other',
      osFamily: d.os || 'Other',
      webgl2Available: !!d.webgl2,
      sharedArrayBufferAvailable: !!d.sharedArrayBuffer,
      crossOriginIsolated: !!d.crossOriginIsolated,
    },
    display: {
      cssResolution: d.cssResolution || null,
      physicalResolution: d.physicalResolution || null,
      devicePixelRatio: d.dpr ?? 1,
      measuredRefreshHz: d.measuredRefreshHz ?? null,
    },
    frameTiming: {
      currentRafMeanMs: d.rafMeanMs ?? null,
      currentRafP95Ms: d.rafP95Ms ?? null,
      samplesMeasured: d.rafSamples ?? 0,
    },
    storage: {
      usageBytes: d.storageUsageBytes ?? null,
      quotaBytes: d.storageQuotaBytes ?? null,
      persistentStorage: d.persistentStorage ?? null,
    },
    engine: {
      lastBootDurationMs: d.lastBootMs ?? null,
      lastBootTimestamp: d.lastBootAt ?? null,
      localHistorySessionsCount: d.localHistoryCount ?? 0,
      lastLocalSessionSummary: d.lastLocalSessionSummary || null,
    },
    audio: d.audio || null,
  });
}

export function formatDiagnosticText(report) {
  const r = sanitizeDiagnosticReport(report);
  const fmtBytes = (b) => b == null ? '-' : b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';
  const lines = [
    '=== xc-osu! Local Device Diagnostics ===',
    `Generated: ${r.generatedAt}`,
    `Build: ${r.build}`,
    `GPU: ${r.hardware.gpuRenderer}${r.hardware.softwareRenderer ? ' [SOFTWARE RENDERER]' : ''}`,
    `CPU threads: ${r.hardware.cpuThreads ?? 'unavailable'} | Device memory estimate: ${r.hardware.deviceMemoryGbEstimate != null ? '>= ' + r.hardware.deviceMemoryGbEstimate + ' GB' : 'unavailable'}`,
    `Browser: ${r.browser.nameVersion} (${r.browser.osFamily})`,
    `Capabilities: WebGL2=${r.browser.webgl2Available ? 'yes' : 'no'}, SharedArrayBuffer=${r.browser.sharedArrayBufferAvailable ? 'yes' : 'no'}, Cross-origin isolated=${r.browser.crossOriginIsolated ? 'yes' : 'no'}`,
    `Display: ${r.display.physicalResolution || '-'} physical (${r.display.cssResolution || '-'} CSS, DPR ${r.display.devicePixelRatio}), measured refresh ~${r.display.measuredRefreshHz ?? '?'} Hz`,
    `Current frame timing (rAF): mean ${r.frameTiming.currentRafMeanMs ?? '-'} ms, P95 ${r.frameTiming.currentRafP95Ms ?? '-'} ms (${r.frameTiming.samplesMeasured} frames)`,
    `Storage: ${fmtBytes(r.storage.usageBytes)} / ${fmtBytes(r.storage.quotaBytes)} (${r.storage.persistentStorage === true ? 'persistent' : r.storage.persistentStorage === false ? 'best-effort' : 'unknown'})`,
    `Last engine boot: ${r.engine.lastBootDurationMs != null ? (r.engine.lastBootDurationMs / 1000).toFixed(1) + ' s' : 'never'}${r.engine.lastBootTimestamp ? ' @ ' + r.engine.lastBootTimestamp : ''}`,
    `Audio: ${r.audio ? `${r.audio.sampleRate ? r.audio.sampleRate + ' Hz' : '-'}, state=${r.audio.state || '-'}, baseLatency=${r.audio.baseLatencyMs ?? '-'} ms, outputLatency=${r.audio.outputLatencyMs ?? '-'} ms` : 'unavailable'}`,
    `Local performance history: ${r.engine.localHistorySessionsCount} session(s) stored locally`,
  ];
  if (r.engine.lastLocalSessionSummary) {
    const ls = r.engine.lastLocalSessionSummary;
    lines.push(`Last local session: ${ls.windows} windows (${ls.gameplaySeconds} s gameplay), mean draw ${ls.meanDrawMs ?? '-'} ms, P99 ${ls.p99DrawMsRange || '-'}`);
  }
  return lines.join('\n');
}

function measureRaf(durationMs = 550) {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function' || document.hidden) {
      return resolve({ refreshHz: null, meanMs: null, p95Ms: null, samples: 0 });
    }
    const deltas = [];
    let last = 0, start = 0;
    const step = (ts) => {
      if (!start) { start = ts; last = ts; requestAnimationFrame(step); return; }
      const d = ts - last;
      last = ts;
      if (d > 0.5 && d < 200) deltas.push(d);
      if (ts - start < durationMs && deltas.length < 180) requestAnimationFrame(step);
      else {
        if (!deltas.length) return resolve({ refreshHz: null, meanMs: null, p95Ms: null, samples: 0 });
        const sorted = deltas.slice().sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
        const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
        const rawHz = 1000 / median;
        const snapped = [30, 60, 75, 90, 100, 120, 144, 165, 180, 240, 300, 360, 480].reduce((a, b) => Math.abs(b - rawHz) < Math.abs(a - rawHz) ? b : a);
        const refreshHz = Math.abs(snapped - rawHz) <= Math.max(4, snapped * 0.06) ? snapped : Math.round(rawHz);
        resolve({ refreshHz, meanMs: Math.round(mean * 100) / 100, p95Ms: Math.round(p95 * 100) / 100, samples: deltas.length });
      }
    };
    requestAnimationFrame(step);
  });
}

async function probeAudioDiagnostics() {
  try {
    if (globalThis.xcAudioDebug) {
      const a = globalThis.xcAudioDebug();
      return {
        available: true,
        source: 'live_engine',
        state: a.state || 'unknown',
        sampleRate: a.rate || null,
        baseLatencyMs: a.lat?.base ?? null,
        outputLatencyMs: a.lat?.device ?? (a.rate ? Math.round((a.latency / a.rate) * 10000) / 10 : null),
        underruns: a.underruns ?? 0,
      };
    }
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return { available: false, state: 'unsupported', sampleRate: null, baseLatencyMs: null, outputLatencyMs: null };
    const ctx = new AC({ latencyHint: 'interactive' });
    const info = {
      available: true,
      source: 'browser_probe',
      state: ctx.state,
      sampleRate: ctx.sampleRate || null,
      baseLatencyMs: Number.isFinite(ctx.baseLatency) ? Math.round(ctx.baseLatency * 10000) / 10 : null,
      outputLatencyMs: Number.isFinite(ctx.outputLatency) && ctx.outputLatency > 0 ? Math.round(ctx.outputLatency * 10000) / 10 : null,
    };
    try { await ctx.close(); } catch { }
    return info;
  } catch {
    return { available: false, state: 'unavailable', sampleRate: null, baseLatencyMs: null, outputLatencyMs: null };
  }
}

function summarizeLocalHistory() {
  const sessions = localSessions();
  if (!sessions.length) return { count: 0, summary: null };
  const latest = sessions[0];
  const wins = (latest.items || []).filter((i) => i.k === 'w' && !i.js?.hidden && i.th?.draw?.n > 0);
  const playWins = wins.filter((i) => i.play);
  const target = playWins.length ? playWins : wins;
  const EDGES = [.25, .5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 17, 20, 25, 33, 50, 75, 100, 150, 250, 500, 1000];
  const hist = new Array(26).fill(0);
  let isum = 0, frames = 0, playSec = 0;
  for (const w of target) {
    isum += w.th.draw.is || 0;
    frames += w.th.draw.n || 0;
    if (w.play) playSec += (w.dur || 0) / 1000;
    (w.th.draw.ih || []).forEach((n, idx) => { if (idx < 26) hist[idx] += n; });
  }
  const htot = hist.reduce((a, b) => a + b, 0);
  let p99Range = null;
  if (htot > 0) {
    const aim = Math.ceil(htot * 0.99);
    let acc = 0;
    for (let i = 0; i < hist.length; i++) {
      acc += hist[i];
      if (acc >= aim) {
        p99Range = i < EDGES.length ? `${i ? EDGES[i - 1] : 0}–${EDGES[i]} ms` : `> ${EDGES[i - 1]} ms`;
        break;
      }
    }
  }
  return {
    count: sessions.length,
    summary: {
      startedAt: new Date(latest.started).toISOString(),
      windows: wins.length,
      gameplaySeconds: Math.round(playSec),
      meanDrawMs: htot > 0 ? Math.round((isum / htot) * 100) / 100 : null,
      p99DrawMsRange: p99Range,
      frames,
    },
  };
}

/** Collects comprehensive local-only machine diagnostics inside the browser. Never performs network requests. */
export async function collectLocalDiagnostics(build = '') {
  let gpuRenderer = 'WebGL2 unavailable';
  let gpuClean = 'WebGL2 unavailable';
  let webgl2 = false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (gl) {
      webgl2 = true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      gpuRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      const parts = String(gpuRenderer).replace(/^ANGLE \((.*)\)$/, '$1').split(', ');
      gpuClean = (parts[1] || parts[0]).replace(/\s*\(0x[0-9a-f]+\).*$/i, '').replace(/\s+(Direct3D|OpenGL|Metal)\b.*$/, '').trim();
    }
  } catch { }

  const softwareRenderer = /Basic Render Driver|SwiftShader|llvmpipe|softpipe|Software Rasterizer|\bWARP\b/i.test(String(gpuRenderer || ''));
  const dpr = Number.isFinite(devicePixelRatio) ? Math.round(devicePixelRatio * 100) / 100 : 1;
  const cssW = screen?.width || 0, cssH = screen?.height || 0;
  const physW = Math.round(cssW * dpr), physH = Math.round(cssH * dpr);

  let storageUsageBytes = null, storageQuotaBytes = null, persistentStorage = null;
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) { storageUsageBytes = est.usage ?? 0; storageQuotaBytes = est.quota ?? 0; }
    if (navigator.storage?.persisted) persistentStorage = await navigator.storage.persisted();
  } catch { }

  let lastBootMs = null, lastBootAt = null;
  try {
    const last = JSON.parse(localStorage.getItem('xc.lastBoot') || 'null');
    if (last && Number.isFinite(last.ms)) {
      lastBootMs = Math.round(last.ms);
      if (last.at) lastBootAt = new Date(last.at).toISOString();
    }
  } catch { }

  const [raf, audio] = await Promise.all([measureRaf(500), probeAudioDiagnostics()]);
  const history = summarizeLocalHistory();

  return {
    build,
    gpuRenderer: String(gpuRenderer || ''),
    gpuClean,
    webgl2,
    softwareRenderer,
    cpuThreads: navigator.hardwareConcurrency || null,
    deviceMemoryGb: navigator.deviceMemory || null,
    browser: normalizedBrowserLabel(),
    os: coarseOsLabel(),
    cssResolution: cssW && cssH ? `${cssW} × ${cssH}` : null,
    physicalResolution: physW && physH ? `${physW} × ${physH}` : null,
    dpr,
    measuredRefreshHz: raf.refreshHz,
    rafMeanMs: raf.meanMs,
    rafP95Ms: raf.p95Ms,
    rafSamples: raf.samples,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    crossOriginIsolated: !!globalThis.crossOriginIsolated,
    storageUsageBytes,
    storageQuotaBytes,
    persistentStorage,
    lastBootMs,
    lastBootAt,
    audio,
    localHistoryCount: history.count,
    lastLocalSessionSummary: history.summary,
  };
}

/** Accessible inspect-before-copy / export modal for Layer B local diagnostics. */
export function openDiagnosticExportDialog(rawDiag, t) {
  const report = sanitizeDiagnosticReport(rawDiag);
  const textView = formatDiagnosticText(report);
  const jsonView = JSON.stringify(report, null, 2);

  const dialog = document.createElement('dialog');
  dialog.id = 'xc-diag-export';
  dialog.className = 'xc-modal';
  dialog.setAttribute('aria-labelledby', 'xc-diag-export-title');

  const fr = t.lang === 'fr';
  const L = (a, b) => fr ? a : b;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  dialog.innerHTML = `
    <header class="xc-modal-head">
      <div>
        <h2 id="xc-diag-export-title">${esc(L('Inspecter et exporter les diagnostics locaux', 'Inspect & export local diagnostics'))}</h2>
        <p class="muted small">${esc(L('Vérifie exactement ce qui sera copié ou exporté. Aucune donnée n’est envoyée automatiquement. Identifiants, jetons, informations de compte et URL privées sont exclus.', 'Review exactly what will be copied or exported. Nothing is sent automatically. Credentials, tokens, account identifiers and private URLs are excluded.'))}</p>
      </div>
      <button type="button" class="btn" data-close>${esc(L('Fermer', 'Close'))}</button>
    </header>
    <div class="xc-modal-tabs" role="tablist">
      <button type="button" class="chip on" role="tab" aria-selected="true" data-mode="text">${esc(L('Résumé texte', 'Summary text'))}</button>
      <button type="button" class="chip" role="tab" aria-selected="false" data-mode="json">JSON</button>
    </div>
    <pre class="xc-modal-pre" id="xc-diag-preview" tabindex="0"></pre>
    <footer class="xc-modal-foot">
      <button type="button" class="btn primary-act" data-copy>${esc(L('Copier dans le presse-papiers', 'Copy to clipboard'))}</button>
      <button type="button" class="btn" data-download>${esc(L('Télécharger le rapport (.json)', 'Download report (.json)'))}</button>
      <span class="muted small" id="xc-diag-status" role="status"></span>
    </footer>`;

  const pre = dialog.querySelector('#xc-diag-preview');
  const status = dialog.querySelector('#xc-diag-status');
  let mode = 'text';
  const renderMode = () => {
    pre.textContent = mode === 'json' ? jsonView : textView;
    dialog.querySelectorAll('[data-mode]').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
  };
  renderMode();

  dialog.querySelectorAll('[data-mode]').forEach((b) => {
    b.onclick = () => { mode = b.dataset.mode; renderMode(); };
  });
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.querySelector('[data-copy]').onclick = async () => {
    try {
      await navigator.clipboard.writeText(mode === 'json' ? jsonView : textView);
      status.textContent = L('Copié dans le presse-papiers.', 'Copied to clipboard.');
    } catch {
      status.textContent = L('Copie automatique bloquée par le navigateur : sélectionne le texte ci-dessus.', 'Clipboard blocked by browser: select the text above manually.');
    }
  };
  dialog.querySelector('[data-download]').onclick = () => {
    const url = URL.createObjectURL(new Blob([jsonView], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `xc-osu-local-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = L('Rapport JSON téléchargé.', 'JSON report downloaded.');
  };
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return report;
}
