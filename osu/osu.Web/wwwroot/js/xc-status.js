// xc-osu! Layer A (Public project status, benchmarks, community performance) + Layer B (Local diagnostics) dashboard. xc softworks (kudasaixc)

import { collectLocalDiagnostics, openDiagnosticExportDialog } from './xc-diagnostics.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tr = (v, lang) => (v && typeof v === 'object') ? (v[lang] ?? v.en ?? '') : (v ?? '');
const fmtBytes = (b) => b == null ? '-' : b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';

const STATUS_WEIGHT = { done: 1.0, validating: 0.85, partial: 0.5, todo: 0.0 };

const CATEGORY_LABELS = {
  en: {
    nvidia_dedicated: 'NVIDIA dedicated graphics',
    amd_dedicated: 'AMD dedicated graphics',
    intel_integrated: 'Intel integrated graphics',
    amd_integrated: 'AMD integrated graphics',
    apple_silicon: 'Apple Silicon',
    software_rendering: 'Software rendering (CPU)',
    other_supported: 'Other supported hardware',
    up_to_1080p: 'Up to 1080p',
    '1080p_to_1440p': '1080p – 1440p',
    above_1440p: 'Above 1440p',
    up_to_60hz: 'Up to 60 Hz',
    '61_to_120hz': '61 – 120 Hz',
    '121_to_165hz': '121 – 165 Hz',
    above_165hz: 'Above 165 Hz',
  },
  fr: {
    nvidia_dedicated: 'GPU dédié NVIDIA',
    amd_dedicated: 'GPU dédié AMD',
    intel_integrated: 'GPU intégré Intel',
    amd_integrated: 'GPU intégré AMD',
    apple_silicon: 'Apple Silicon',
    software_rendering: 'Rendu logiciel (CPU)',
    other_supported: 'Autre matériel pris en charge',
    up_to_1080p: 'Jusqu’à 1080p',
    '1080p_to_1440p': '1080p – 1440p',
    above_1440p: 'Au-delà de 1440p',
    up_to_60hz: 'Jusqu’à 60 Hz',
    '61_to_120hz': '61 – 120 Hz',
    '121_to_165hz': '121 – 165 Hz',
    above_165hz: 'Au-delà de 165 Hz',
  },
};

export function computePortCompletion(items = []) {
  const counts = { done: 0, validating: 0, partial: 0, todo: 0 };
  let totalWeight = 0, earned = 0;
  for (const item of items) {
    const st = item.status in STATUS_WEIGHT ? item.status : 'todo';
    const w = Number(item.weight) || 1;
    counts[st]++;
    totalWeight += w;
    earned += w * STATUS_WEIGHT[st];
  }
  const pct = totalWeight ? Math.round((100 * earned) / totalWeight) : 0;
  return { pct, total: items.length, counts, totalWeight, earned };
}

function fmtRange(r, lang) {
  if (!r) return '-';
  const nf = (n) => Number(n).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 1 });
  if (Array.isArray(r)) return `${nf(r[0])}–${nf(r[1])} ms`;
  if (r.upper == null) return `> ${nf(r.lower)} ms`;
  return `${nf(r.lower)}–${nf(r.upper)} ms`;
}

/** Compact inline SVG bar chart for official benchmarks (zero third-party dependencies). */
function renderBenchmarkChartSvg(benchmarks, mode, lang) {
  if (!benchmarks?.length) return '';
  const fr = lang === 'fr';
  const rows = benchmarks.map((b) => {
    const m = mode === 'menus' ? b.menus : b.gameplay;
    const label = tr(b.label, lang).replace(/\s*·\s*/, ' · ');
    const cadence = m?.renderSubmissionHz || 0;
    const refresh = b.environment?.refreshHz || 60;
    const p99Hi = m?.p99MsRange ? m.p99MsRange[1] : 0;
    const p50Hi = m?.p50MsRange ? m.p50MsRange[1] : 0;
    const mean = m?.meanFrameTimeMs || 0;
    const ratio = Math.min(1, refresh > 0 ? cadence / refresh : 0);
    return { label, cadence, refresh, mean, p50Hi, p99Hi, ratio, late: m?.lateFramePercent ?? 0 };
  });
  const rowH = 44, padT = 10, padL = 285, barW = 280, W = 745, H = padT + rows.length * rowH + 16;
  const bars = rows.map((r, i) => {
    const y = padT + i * rowH;
    const fillW = Math.max(4, Math.round(barW * r.ratio));
    const color = r.late <= 1 ? '#66cc88' : r.late <= 4 ? '#ff85bc' : '#ffcc22';
    const shortLbl = r.label.length > 42 ? r.label.slice(0, 41) + '…' : r.label;
    return `
      <g transform="translate(0,${y})">
        <text x="${padL - 10}" y="19" text-anchor="end" fill="#dcd3e8" font-size="12.5" font-family="IBM Plex Sans, sans-serif">${esc(shortLbl)}</text>
        <rect x="${padL}" y="7" width="${barW}" height="16" rx="4" fill="rgba(255,255,255,0.08)"/>
        <rect x="${padL}" y="7" width="${fillW}" height="16" rx="4" fill="${color}"/>
        <text x="${padL + barW + 10}" y="19" fill="#f2eaff" font-size="12" font-family="ui-monospace, monospace">${esc(`${r.cadence.toFixed(0)}/${r.refresh} Hz · ${r.mean.toFixed(1)} ms`)}</text>
      </g>`;
  }).join('');
  const aria = fr
    ? 'Graphique comparatif des cadences de rendu officielles par rapport à la fréquence d’écran'
    : 'Comparison chart of official benchmark render cadence relative to display refresh rate';
  return `<figure class="st-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}" preserveAspectRatio="xMidYMid meet">${bars}</svg><figcaption class="muted small">${esc(fr ? 'Barre = cadence de soumission de rendu mesurée par rapport à la fréquence de l’écran cible (vert : ≤ 1 % d’images en retard).' : 'Bar = measured render submission cadence relative to target display refresh rate (green: <= 1% late frames).')}</figcaption></figure>`;
}

/** Compact inline SVG stacked bar for slow-frame distribution of a community cohort. */
function renderSlowFrameBarSvg(dist, lang) {
  if (!dist) return '';
  const fr = lang === 'fr';
  const parts = [
    { v: Number(dist.le8msPct) || 0, c: '#66cc88', k: '≤ 8 ms' },
    { v: Number(dist.ms8to17Pct) || 0, c: '#5cb8ff', k: '8–17 ms' },
    { v: Number(dist.ms17to33Pct) || 0, c: '#ffcc22', k: '17–33 ms' },
    { v: Number(dist.gt33msPct) || 0, c: '#ff6666', k: '> 33 ms' },
  ];
  let x = 0;
  const rects = parts.map((p) => {
    const w = Math.max(0, Math.min(100 - x, p.v));
    const out = `<rect x="${x.toFixed(2)}" y="0" width="${w.toFixed(2)}" height="10" fill="${p.c}"/>`;
    x += w;
    return out;
  }).join('');
  const legend = parts.map((p) => `<span><i style="background:${p.c}"></i>${esc(p.k)}: ${p.v.toFixed(1)}%</span>`).join('');
  return `<div class="st-dist"><svg viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label="${esc(fr ? 'Distribution des temps d’image' : 'Frame time distribution')}">${rects}</svg><div class="st-dist-leg">${legend}</div></div>`;
}

export class StatusController {
  constructor(root, launcher) {
    this.root = root;
    this.launcher = launcher;
    this.newsData = null;
    this.buildData = null;
    this.benchmarksData = null;
    this.communityData = null;
    this.diagData = null;
    this.featureFilter = 'all';
    this.benchMode = 'gameplay';
    this.commWorkload = 'gameplay';
    this.commDimension = 'hardware';
  }

  get t() { return this.launcher.t; }
  get lang() { return this.launcher.t.lang; }
  get fr() { return this.lang === 'fr'; }
  L(frText, enText) { return this.fr ? frText : enText; }

  skeletonHtml() {
    const L = (a, b) => this.L(a, b);
    return `
      <header class="pane-head st-head">
        <div>
          <p class="st-kicker">${esc(L('TABLEAU DE BORD TECHNIQUE · TRANSPARENCE & VIE PRIVÉE', 'ENGINEERING STATUS · TRANSPARENCY & PRIVACY'))}</p>
          <h1 class="title">${esc(this.t('nav.status'))}</h1>
          <p class="muted st-lead">${esc(L('Avancement du portage, préservation des sources osu!lazer, benchmarks officiels, performances communautaires protégées et diagnostics locaux de cet appareil.', 'Port completion, upstream osu!lazer source preservation, official benchmarks, privacy-preserving community performance and local diagnostics for this device.'))}</p>
        </div>
        <nav class="st-subnav" aria-label="${esc(L('Sections de la page État', 'Status page sections'))}">
          <a href="#st-overview">${esc(L('Aperçu', 'Overview'))}</a>
          <a href="#st-engineering">${esc(L('Ingénierie', 'Engineering'))}</a>
          <a href="#st-features">${esc(L('Fonctionnalités', 'Feature matrix'))}</a>
          <a href="#st-limitations">${esc(L('Limitations', 'Known limitations'))}</a>
          <a href="#st-performance">${esc(L('Performances', 'Performance'))}</a>
          <a href="#st-device">${esc(L('Ton appareil', 'Your device'))}</a>
          <a href="#st-privacy">${esc(L('Confidentialité', 'Privacy'))}</a>
        </nav>
      </header>

      <section class="st-sec" id="st-overview" aria-labelledby="h-overview">
        <div class="st-sec-head"><h2 id="h-overview">${esc(L('Aperçu du projet', 'Overview'))}</h2><span class="st-layer-pill">${esc(L('Couche A · Public', 'Layer A · Public'))}</span></div>
        <div class="st-overview-grid">
          <article class="st-card st-card-meter">
            <h3>${esc(L('Avancement pondéré du portage', 'Weighted port completion'))}</h3>
            <div id="ln-gauge" class="meter"><p class="muted">${esc(this.t('news.loading'))}</p></div>
          </article>
          <article class="st-card">
            <h3>${esc(L('Version publique & ressources', 'Current build & resources'))}</h3>
            <dl id="st-build-summary" class="st-kv"></dl>
            <div class="st-links">
              <a class="btn-sm" href="https://osu.xcsoftworks.com/web/home/changelog" target="_blank" rel="noopener">${esc(L('Journal des modifications', 'Changelog'))}</a>
              <a class="btn-sm" href="https://osu.xcsoftworks.com/web/wiki" target="_blank" rel="noopener">${esc(L('Documentation / Wiki', 'Documentation / Wiki'))}</a>
              <a class="btn-sm" href="https://osu.xcsoftworks.com/web/wiki/Privacy" target="_blank" rel="noopener">${esc(L('Politique de confidentialité', 'Privacy policy'))}</a>
              <a class="btn-sm" href="https://github.com/kudasaixc/xc-osu" target="_blank" rel="noopener">GitHub</a>
            </div>
          </article>
          <article class="st-card st-card-wide">
            <h3>${esc(L('Navigateurs et plateformes pris en charge', 'Supported browsers & platforms'))}</h3>
            <div id="st-browsers" class="st-browser-grid"><p class="muted">${esc(this.t('news.loading'))}</p></div>
          </article>
        </div>
      </section>

      <section class="st-sec" id="st-engineering" aria-labelledby="h-engineering">
        <div class="st-sec-head"><h2 id="h-engineering">${esc(L('Ingénierie — Préservation des sources upstream', 'Engineering — Upstream source preservation'))}</h2><span class="st-layer-pill">${esc(L('Mesure dynamique', 'Dynamically measured'))}</span></div>
        <div id="ln-build" class="st-card"><p class="muted">${esc(this.t('news.loading'))}</p></div>
      </section>

      <section class="st-sec" id="st-features" aria-labelledby="h-features">
        <div class="st-sec-head">
          <h2 id="h-features">${esc(L('Matrice des fonctionnalités', 'Feature matrix'))}</h2>
          <div class="st-filter-row" id="st-feat-filters" role="group" aria-label="${esc(L('Filtrer les fonctionnalités', 'Filter features'))}">
            <button type="button" class="st-pill on" data-f="all">${esc(L('Toutes', 'All'))}</button>
            <button type="button" class="st-pill" data-f="done">${esc(L('Implémenté', 'Implemented'))}</button>
            <button type="button" class="st-pill" data-f="validating">${esc(L('En validation', 'Under validation'))}</button>
            <button type="button" class="st-pill" data-f="partial">${esc(L('Partiel', 'Partially implemented'))}</button>
            <button type="button" class="st-pill" data-f="todo">${esc(L('Non implémenté', 'Not implemented'))}</button>
          </div>
        </div>
        <div class="st-card">
          <p class="legend">
            <span class="st-done"><span class="dot"></span>${esc(L('Implémenté', 'Implemented'))}</span>
            <span class="st-validating"><span class="dot"></span>${esc(L('Implémenté (en validation)', 'Implemented (under validation)'))}</span>
            <span class="st-partial"><span class="dot"></span>${esc(L('Partiellement implémenté', 'Partially implemented'))}</span>
            <span class="st-todo"><span class="dot"></span>${esc(L('Non implémenté', 'Not implemented'))}</span>
          </p>
          <table class="port" id="ln-port"></table>
        </div>
      </section>

      <section class="st-sec" id="st-limitations" aria-labelledby="h-limitations">
        <div class="st-sec-head"><h2 id="h-limitations">${esc(L('Limitations connues', 'Known limitations'))} <span id="ln-asof" class="muted small"></span></h2></div>
        <ul id="ln-issues" class="st-issues-grid"></ul>
      </section>

      <section class="st-sec" id="st-performance" aria-labelledby="h-performance">
        <div class="st-sec-head"><h2 id="h-performance">${esc(L('Performances', 'Performance'))}</h2></div>
        <details class="st-metric-guide">
          <summary>${esc(L('Comprendre nos métriques (cadence de rendu ≠ fréquence de mise à jour ≠ FPS affichés)', 'Metric definitions (render cadence vs engine update rate vs presented FPS)'))}</summary>
          <dl class="st-def-grid">
            <div><dt>${esc(L('Fréquence de mise à jour moteur (Hz)', 'Engine update frequency (Hz)'))}</dt><dd>${esc(L('Cadence de la logique de jeu et des entrées osu!lazer (jusqu’à 360 Hz en partie). Ce n’est PAS les FPS affichés.', 'osu!lazer game logic & input tick rate (up to 360 Hz in gameplay). This is NOT displayed FPS.'))}</dd></div>
            <div><dt>${esc(L('Cadence de soumission de rendu (Hz)', 'Render submission cadence (Hz)'))}</dt><dd>${esc(L('Trames WebGL2 soumises par le worker de rendu au compositeur navigateur, bornées par requestAnimationFrame et l’écran.', 'WebGL2 frames submitted by the draw worker to the browser compositor, bounded by requestAnimationFrame and the display.'))}</dd></div>
            <div><dt>${esc(L('FPS présentés (images distinctes)', 'Presented FPS (unique frames)'))}</dt><dd>${esc(L('Images réellement nouvelles présentées à l’écran, hors images répétées lorsque l’état du jeu n’a pas changé.', 'Distinct newly updated frames presented on screen, excluding repeated frames when game state did not change.'))}</dd></div>
            <div><dt>${esc(L('Percentiles P50 / P95 / P99', 'P50 / P95 / P99 percentiles'))}</dt><dd>${esc(L('Plages calculées en fusionnant des histogrammes exacts à 26 tranches (jamais par moyenne de percentiles). Démarrage et onglets masqués exclus du gameplay.', 'Ranges computed from merged 26-bucket histograms (never averaged session percentiles). Startup and hidden tabs excluded from gameplay.'))}</dd></div>
          </dl>
        </details>

        <div class="st-perf-split">
          <article class="st-card" id="st-benchmarks-box">
            <div class="st-subhead">
              <div>
                <span class="st-badge st-badge-dev">${esc(L('Benchmarks officiels · Équipe xc softworks', 'Official benchmarks · Developer-published'))}</span>
                <h3>${esc(L('Benchmarks officiels', 'Official benchmarks'))}</h3>
              </div>
              <div class="st-filter-row" id="st-bench-modes" role="group">
                <button type="button" class="st-pill on" data-bm="gameplay">${esc(L('Gameplay', 'Gameplay'))}</button>
                <button type="button" class="st-pill" data-bm="menus">${esc(L('Menus', 'Menus'))}</button>
                <button type="button" class="st-pill" data-bm="startup">${esc(L('Démarrage', 'Startup'))}</button>
              </div>
            </div>
            <div id="st-benchmarks"><p class="muted">${esc(this.t('news.loading'))}</p></div>
          </article>

          <article class="st-card" id="st-community-box">
            <div class="st-subhead">
              <div>
                <span class="st-badge st-badge-priv">${esc(L('Télémétrie communautaire agrégée · Protégée par seuils', 'Community performance · Privacy-preserving'))}</span>
                <h3>${esc(L('Performances communautaires', 'Community performance'))}</h3>
              </div>
              <div class="st-filter-row" id="st-comm-controls">
                <select id="st-comm-wl" aria-label="${esc(L('Charge de travail', 'Workload'))}">
                  <option value="gameplay">${esc(L('Gameplay actif', 'Active gameplay'))}</option>
                  <option value="menu">${esc(L('Menus', 'Menus'))}</option>
                </select>
                <select id="st-comm-dim" aria-label="${esc(L('Regroupement', 'Grouping'))}">
                  <option value="hardware">${esc(L('Par catégorie matérielle', 'By hardware category'))}</option>
                  <option value="resolution">${esc(L('Par tranche de résolution', 'By resolution tier'))}</option>
                  <option value="refresh">${esc(L('Par tranche de fréquence', 'By refresh tier'))}</option>
                </select>
              </div>
            </div>
            <div id="ln-performance"><p class="muted">${esc(this.t('news.loading'))}</p></div>
          </article>
        </div>
      </section>

      <section class="st-sec" id="st-device" aria-labelledby="h-device">
        <div class="st-sec-head">
          <h2 id="h-device">${esc(L('Ton appareil — Diagnostics locaux', 'Your device — Local diagnostics'))}</h2>
          <span class="st-layer-pill st-layer-local">${esc(L('Couche B · Reste sur cet appareil', 'Layer B · Stays on this device'))}</span>
        </div>
        <div class="st-card">
          <p class="st-local-notice">${esc(L('Ces diagnostics sont lus localement par ton navigateur et ne sont jamais publiés ni envoyés automatiquement au serveur.', 'These diagnostics are read locally inside your browser and are never automatically published or transmitted to the server.'))}</p>
          <div class="st-device-actions">
            <button type="button" class="btn primary-act" id="st-copy-diag">${esc(L('Copier / Exporter les diagnostics', 'Copy / Export diagnostics'))}</button>
            <button type="button" class="btn" id="st-refresh-diag">${esc(L('Actualiser les mesures locales', 'Refresh local checks'))}</button>
            <button type="button" class="btn" id="st-open-local-tm">${esc(this.t('tm.local'))}</button>
          </div>
          <dl id="ln-sys" class="st-diag-grid"><div class="muted">${esc(this.t('news.loading'))}</div></dl>
        </div>
      </section>

      <section class="st-sec" id="st-privacy" aria-labelledby="h-privacy">
        <div class="st-sec-head"><h2 id="h-privacy">${esc(L('Confidentialité & télémétrie', 'Privacy & telemetry'))}</h2></div>
        <div class="st-card st-privacy-card" id="st-privacy-body"></div>
      </section>`;
  }

  bind() {
    this.root.querySelectorAll('#st-feat-filters [data-f]').forEach((b) => {
      b.onclick = () => {
        this.featureFilter = b.dataset.f;
        this.root.querySelectorAll('#st-feat-filters [data-f]').forEach((x) => x.classList.toggle('on', x === b));
        this.renderFeatures();
      };
    });
    this.root.querySelectorAll('#st-bench-modes [data-bm]').forEach((b) => {
      b.onclick = () => {
        this.benchMode = b.dataset.bm;
        this.root.querySelectorAll('#st-bench-modes [data-bm]').forEach((x) => x.classList.toggle('on', x === b));
        this.renderBenchmarks();
      };
    });
    const wlSel = this.root.querySelector('#st-comm-wl');
    const dimSel = this.root.querySelector('#st-comm-dim');
    if (wlSel) wlSel.onchange = () => { this.commWorkload = wlSel.value; this.loadCommunityPerformance(); };
    if (dimSel) dimSel.onchange = () => { this.commDimension = dimSel.value; this.loadCommunityPerformance(); };

    const copyBtn = this.root.querySelector('#st-copy-diag');
    if (copyBtn) copyBtn.onclick = () => { if (this.diagData) openDiagnosticExportDialog(this.diagData, this.t); };
    const refBtn = this.root.querySelector('#st-refresh-diag');
    if (refBtn) refBtn.onclick = () => this.refreshLocalDiagnostics();
    const locBtn = this.root.querySelector('#st-open-local-tm');
    if (locBtn) locBtn.onclick = async () => {
      locBtn.disabled = true;
      try { const { showLocalTelemetry } = await import('./xc-telemetry-viewer.js'); showLocalTelemetry(this.t); }
      catch { locBtn.textContent = this.t('tm.failed'); }
      finally { locBtn.disabled = false; }
    };

    this.renderPrivacy();
  }

  setNews(data) {
    this.newsData = data;
    this.renderOverview();
    this.renderFeatures();
    this.renderLimitations();
  }

  setBuild(data) {
    this.buildData = data;
    this.renderOverview();
    this.renderEngineering();
  }

  renderOverview() {
    const items = this.newsData?.progress || [];
    const comp = computePortCompletion(items);
    this.launcher.port = { pct: comp.pct, done: comp.counts.done, total: comp.total };
    const L = (a, b) => this.L(a, b);
    const gauge = this.root.querySelector('#ln-gauge');
    if (gauge && items.length) {
      const pDone = (100 * comp.counts.done / comp.total).toFixed(1);
      const pVal = (100 * comp.counts.validating / comp.total).toFixed(1);
      const pPar = (100 * comp.counts.partial / comp.total).toFixed(1);
      gauge.innerHTML = `
        <div class="meter-top"><b>${comp.pct} %</b><span class="muted">${esc(L(`${comp.counts.done} implémentés · ${comp.counts.validating} en validation`, `${comp.counts.done} implemented · ${comp.counts.validating} validating`))}</span></div>
        <div class="meter-bar st-meter-seg" role="img" aria-label="${esc(L(`Avancement pondéré : ${comp.pct} %`, `Weighted completion: ${comp.pct}%`))}">
          <i class="seg-done" style="width:${pDone}%"></i><i class="seg-val" style="width:${pVal}%"></i><i class="seg-par" style="width:${pPar}%"></i>
        </div>
        <div class="st-counts-row">
          <span class="st-done"><span class="dot"></span>${comp.counts.done} ${esc(L('implémentés', 'implemented'))}</span>
          <span class="st-validating"><span class="dot"></span>${comp.counts.validating} ${esc(L('en validation', 'under validation'))}</span>
          <span class="st-partial"><span class="dot"></span>${comp.counts.partial} ${esc(L('partiels', 'partial'))}</span>
          <span class="st-todo"><span class="dot"></span>${comp.counts.todo} ${esc(L('non implémentés', 'not implemented'))}</span>
        </div>
        <p class="muted small">${esc(L('Pondéré selon la couverture fonctionnelle : implémenté = 100 %, en validation = 85 %, partiel = 50 %, non implémenté = 0 %.', 'Weighted by functional coverage: implemented = 100%, under validation = 85%, partial = 50%, not implemented = 0%.'))}</p>`;
    }

    const sum = this.root.querySelector('#st-build-summary');
    if (sum) {
      const lz = this.buildData?.lazer || {};
      const rows = [
        [L('Build public', 'Public build'), this.launcher.build || '-'],
        ['osu!lazer', lz.release ? `${lz.release}${lz.ahead ? ' (+' + lz.ahead + ')' : ''}` : '-'],
        ['osu-framework', this.buildData?.framework || '-'],
        ['Realm', this.buildData?.realm || '-'],
        [L('Prérequis navigateur', 'Browser requirements'), 'WebGL2 · SharedArrayBuffer · COOP/COEP'],
      ];
      sum.innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    }

    const bHost = this.root.querySelector('#st-browsers');
    const browsers = this.newsData?.browsers || [];
    if (bHost && browsers.length) {
      const badge = (st) => st === 'supported' ? ['st-done', L('Pris en charge', 'Supported')]
        : st === 'validating' ? ['st-validating', L('En validation', 'Under validation')]
        : ['st-partial', L('Partiel / expérimental', 'Partial / experimental')];
      bHost.innerHTML = browsers.map((b) => {
        const [cls, txt] = badge(b.status);
        return `<div class="st-browser-item ${cls}">
          <div class="st-browser-top"><strong>${esc(tr(b.platform, this.lang))}</strong><span class="st-status-tag">${esc(txt)}</span></div>
          <p class="muted small">${esc(tr(b.note, this.lang))}</p>
        </div>`;
      }).join('');
    }
  }

  renderEngineering() {
    const box = this.root.querySelector('#ln-build');
    const b = this.buildData;
    const L = (a, b2) => this.L(a, b2);
    if (!box) return;
    if (!b || !b.upstreamLines || !b.trees?.length) {
      box.innerHTML = `<p class="muted">${esc(this.t('build.none'))}</p>`;
      return;
    }
    const nf = (n) => Number(n).toLocaleString(this.lang);
    const pct = (x) => Number(x).toLocaleString(this.lang, { maximumFractionDigits: 2 });
    const totalCounted = (b.upstreamKept || 0) + (b.portLines || 0);
    const upShare = totalCounted ? (100 * b.upstreamKept / totalCounted) : 0;
    const inTreeShare = totalCounted ? (100 * (b.portInUpstreamTrees || 0) / totalCounted) : 0;
    const standaloneShare = totalCounted ? (100 * (b.portStandalone || 0) / totalCounted) : 0;

    box.innerHTML = `
      <div class="st-eng-top">
        <div class="kept"><b>${pct(b.keptPct)} %</b><span>${esc(L(`des ${nf(b.upstreamLines)} lignes de sources upstream sélectionnées conservées intactes`, `of ${nf(b.upstreamLines)} selected upstream source lines kept untouched`))}</span></div>
        <p class="muted small">${esc(L('Mesure générée automatiquement le ', 'Automatically generated '))}${esc(new Date(b.generated).toLocaleString(this.lang))}</p>
      </div>
      <div class="st-comp-bar" role="img" aria-label="${esc(L('Composition du code source compté', 'Counted source code composition'))}">
        <i style="width:${upShare.toFixed(2)}%;background:var(--l-accent)"></i>
        <i style="width:${inTreeShare.toFixed(2)}%;background:#5cb8ff"></i>
        <i style="width:${standaloneShare.toFixed(2)}%;background:#66cc88"></i>
      </div>
      <div class="st-counts-row small">
        <span><i class="swatch" style="background:var(--l-accent)"></i>${esc(L('Sources upstream intactes', 'Untouched upstream'))}: ${nf(b.upstreamKept)} (${pct(upShare)} %)</span>
        <span><i class="swatch" style="background:#5cb8ff"></i>${esc(L('Ajouts dans les arbres upstream', 'Additions in upstream trees'))}: ${nf(b.portInUpstreamTrees)} (${pct(inTreeShare)} %)</span>
        <span><i class="swatch" style="background:#66cc88"></i>${esc(L('Code spécifique xc-osu!', 'Standalone xc-osu! code'))}: ${nf(b.portStandalone)} (${pct(standaloneShare)} %)</span>
      </div>
      <table class="trees">
        <thead><tr><th>${esc(this.t('build.tree'))}</th><th>${esc(this.t('build.keptcol'))}</th><th class="num">${esc(L('Modifiées / Total', 'Changed / Total'))}</th><th class="num">${esc(L('Ajoutées', 'Added'))}</th></tr></thead>
        <tbody>${b.trees.map((row) => {
          const kept = row.upstream ? 100 * (row.upstream - row.changed) / row.upstream : 100;
          return `<tr title="${esc(this.t('build.treeTip', nf(row.touched), nf(row.created), nf(row.changed), nf(row.added)))}">
            <td><strong>${esc(row.name)}</strong> <span class="muted small">(${nf(row.files)} ${esc(L('fichiers', 'files'))})</span></td>
            <td><span class="tbar"><i style="width:${kept.toFixed(3)}%"></i></span><span class="tv">${pct(kept)} %</span></td>
            <td class="num muted">${nf(row.changed)} / ${nf(row.upstream)}</td>
            <td class="num muted">+${nf(row.added)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
      <details class="st-method">
        <summary>${esc(L('Méthodologie et portée de la mesure', 'Source measurement methodology & scope'))}</summary>
        <ul>
          <li>${esc(L('Dépôts inclus : osu!lazer (osu.Game, osu.Game.Rulesets.Osu), osu-framework (osu.Framework), realm-core (src/realm) et realm-dotnet (Realm, wrappers/src).', 'Repositories included: osu!lazer (osu.Game, osu.Game.Rulesets.Osu), osu-framework (osu.Framework), realm-core (src/realm) and realm-dotnet (Realm, wrappers/src).'))}</li>
          <li>${esc(L('Fichiers comptés : uniquement les sources expédiées (.cs, .c, .h, .cpp, .hpp). Les tests, benchmarks, templates et têtes desktop/mobile (Desktop, Android, iOS) sont exclus.', 'Files counted: shipped source files only (.cs, .c, .h, .cpp, .hpp). Tests, benchmarks, templates and desktop/mobile platform heads are excluded.'))}</li>
          <li>${esc(L('Lignes modifiées : suppressions/réécritures mesurées par git diff --numstat par rapport au commit upstream HEAD. Lignes ajoutées : insertions dans ces arbres + code autonome xc-osu! (hôte web, xcbass, serveur, outils).', 'Modified lines: deletions/rewrites measured via git diff --numstat against upstream HEAD. Added lines: insertions in upstream trees plus standalone xc-osu! code (web host, xcbass, server, tooling).'))}</li>
          <li>${esc(L('Bibliothèques tierces vendored exclues (ex. décodeurs tiers, SQLite, node_modules, sorties de compilation).', 'Vendored third-party libraries, node_modules and build outputs are excluded.'))}</li>
          <li><strong>${esc(L('Nuance importante :', 'Important note:'))}</strong> ${esc(L(`Conserver ${pct(b.keptPct)} % des lignes upstream sélectionnées ne signifie pas que ${pct(b.keptPct)} % de toute l’application web est identique à l’upstream : xc-osu! ajoute ${nf(b.portLines)} lignes dédiées au portage navigateur, au moteur audio xcbass, au launcher et au serveur.`, `Keeping ${pct(b.keptPct)}% of selected upstream lines untouched does not mean ${pct(b.keptPct)}% of the entire web application is identical to upstream: xc-osu! adds ${nf(b.portLines)} lines of browser host, xcbass audio, launcher and server code.`))}</li>
        </ul>
      </details>`;
  }

  renderFeatures() {
    const tbl = this.root.querySelector('#ln-port');
    if (!tbl || !this.newsData) return;
    const L = (a, b) => this.L(a, b);
    const labels = {
      done: L('implémenté', 'implemented'),
      validating: L('en validation', 'under validation'),
      partial: L('partiel', 'partial'),
      todo: L('non implémenté', 'not implemented'),
    };
    const items = (this.newsData.progress || []).filter((i) => this.featureFilter === 'all' || i.status === this.featureFilter);
    tbl.innerHTML = `<tbody>${items.map((i) => `
      <tr class="st-${esc(i.status)}">
        <td><span class="dot" aria-hidden="true"></span></td>
        <td><strong>${esc(tr(i.name, this.lang))}</strong>${i.note ? `<div class="muted small">${esc(tr(i.note, this.lang))}</div>` : ''}</td>
        <td class="ps">${esc(labels[i.status] || i.status)}</td>
      </tr>`).join('') || `<tr><td colspan="3" class="muted">${esc(L('Aucun élément dans cette catégorie.', 'No items in this category.'))}</td></tr>`}</tbody>`;
  }

  renderLimitations() {
    const host = this.root.querySelector('#ln-issues');
    if (!host || !this.newsData) return;
    const L = (a, b) => this.L(a, b);
    if (this.newsData.updated) {
      const asof = this.root.querySelector('#ln-asof');
      if (asof) asof.textContent = this.t('issues.asof', new Date(this.newsData.updated + 'T12:00:00').toLocaleDateString(this.lang, { day: 'numeric', month: 'long', year: 'numeric' }));
    }
    const issues = this.newsData.issues || [];
    host.innerHTML = issues.map((i) => `
      <li class="st-issue-card sev-${esc(i.severity)}">
        <div class="iss-title">
          <span class="dot" aria-hidden="true"></span>
          <strong>${esc(tr(i.title, this.lang))}</strong>
          <span class="sev">${esc(this.t('sev.' + i.severity))}</span>
          ${i.reviewed ? `<span class="muted small st-reviewed">${esc(L('Revu le ', 'Reviewed '))}${esc(i.reviewed)}</span>` : ''}
        </div>
        <p>${esc(tr(i.impact || i.body, this.lang))}</p>
        ${i.workaround ? `<p class="st-workaround muted small"><strong>${esc(L('Contournement :', 'Workaround:'))}</strong> ${esc(tr(i.workaround, this.lang))}</p>` : ''}
      </li>`).join('');
  }

  async loadBenchmarks() {
    const host = this.root.querySelector('#st-benchmarks');
    if (!host) return;
    try {
      const r = await fetch('/api/xc/status/benchmarks', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      this.benchmarksData = await r.json();
      this.renderBenchmarks();
    } catch {
      host.innerHTML = `<p class="muted">${esc(this.L('Benchmarks officiels temporairement indisponibles.', 'Official benchmarks are temporarily unavailable.'))}</p>`;
    }
  }

  renderBenchmarks() {
    const host = this.root.querySelector('#st-benchmarks');
    const data = this.benchmarksData;
    const L = (a, b) => this.L(a, b);
    if (!host || !data) return;
    const list = data.benchmarks || [];
    if (!list.length) {
      host.innerHTML = `<p class="muted">${esc(L('Aucun benchmark officiel publié pour le moment.', 'No official benchmarks published yet.'))}</p>`;
      return;
    }
    const chart = this.benchMode === 'startup' ? '' : renderBenchmarkChartSvg(list, this.benchMode, this.lang);
    const cards = list.map((b) => {
      const e = b.environment || {};
      if (this.benchMode === 'startup') {
        const st = b.startup || {};
        const warm = st.warmCacheSecondsRange ? `${st.warmCacheSecondsRange[0]}–${st.warmCacheSecondsRange[1]} s` : '-';
        return `<article class="st-bench-item">
          <header><h4>${esc(tr(b.label, this.lang))}</h4><span class="muted small">${esc(b.date)}</span></header>
          <p class="muted small">${esc(e.gpu)} · ${esc(e.browser)} · ${esc(e.resolution)}</p>
          <dl class="st-bench-metrics">
            <div><dt>${esc(L('Démarrage cache chaud', 'Warm-cache startup'))}</dt><dd>${esc(warm)}</dd></div>
            <div><dt>${esc(L('Build testé', 'Tested build'))}</dt><dd class="mono small">${esc(b.build)}</dd></div>
          </dl>
          ${st.note ? `<p class="muted small">${esc(tr(st.note, this.lang))}</p>` : ''}
        </article>`;
      }
      const m = this.benchMode === 'menus' ? b.menus : b.gameplay;
      if (!m) return '';
      return `<article class="st-bench-item">
        <header><h4>${esc(tr(b.label, this.lang))}</h4><span class="muted small">${esc(b.date)} · ${esc(m.durationSeconds)} s (${esc(this.benchMode === 'menus' ? L('menus', 'menus') : L('gameplay actif', 'active gameplay'))})</span></header>
        <p class="muted small">${esc(e.gpu)} · ${esc(e.cpu)} · ${esc(e.resolution)} @ ${esc(e.refreshHz)} Hz · ${esc(e.browser)}</p>
        <dl class="st-bench-metrics">
          <div><dt>${esc(L('Cadence rendu', 'Render cadence'))}</dt><dd>${esc(m.renderSubmissionHz)} <small>Hz</small></dd></div>
          <div><dt>${esc(L('FPS présentés', 'Presented FPS'))}</dt><dd>${esc(m.presentedFps)} <small>fps</small></dd></div>
          <div><dt>${esc(L('Moteur (update)', 'Engine update'))}</dt><dd>${esc(m.engineUpdateHz)} <small>Hz</small></dd></div>
          <div><dt>${esc(L('Médiane P50', 'Median P50'))}</dt><dd>${esc(fmtRange(m.p50MsRange, this.lang))}</dd></div>
          <div><dt>${esc(L('P95 / P99', 'P95 / P99'))}</dt><dd>${esc(fmtRange(m.p95MsRange, this.lang))} / ${esc(fmtRange(m.p99MsRange, this.lang))}</dd></div>
          <div><dt>${esc(L('Images en retard', 'Late frames'))}</dt><dd>${esc(m.lateFramePercent)} %</dd></div>
        </dl>
        <details class="st-bench-det"><summary>${esc(L('Configuration & méthodologie', 'Environment & build details'))}</summary>
          <p class="muted small">${esc(e.settings)}<br>OS: ${esc(e.os)} · Build: ${esc(b.build)} · Update work P99: ${esc(fmtRange(m.updateWorkP99MsRange, this.lang))}</p>
        </details>
      </article>`;
    }).join('');
    host.innerHTML = `
      <p class="muted small">${esc(tr(data.notice, this.lang))}</p>
      ${chart}
      <div class="st-bench-list">${cards}</div>
      <details class="st-method"><summary>${esc(L('Méthodologie reproductible', 'Reproducible benchmark methodology'))}</summary><p class="muted small">${esc(tr(data.methodology, this.lang))}</p></details>`;
  }

  async loadCommunityPerformance() {
    const host = this.root.querySelector('#ln-performance');
    if (!host) return;
    host.innerHTML = `<p class="muted">${esc(this.t('news.loading'))}</p>`;
    try {
      const url = `/api/xc/status/community-performance?workload=${encodeURIComponent(this.commWorkload)}&dimension=${encodeURIComponent(this.commDimension)}`;
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      this.communityData = await r.json();
      this.renderCommunityPerformance();
    } catch {
      host.innerHTML = `<div class="st-empty-state"><p><strong>${esc(this.L('Statistiques communautaires temporairement indisponibles.', 'Community performance statistics are temporarily unavailable.'))}</strong></p><p class="muted small">${esc(this.L('Réessaie plus tard. Les benchmarks officiels et tes diagnostics locaux restent accessibles.', 'Please try again later. Official benchmarks and local device diagnostics remain available.'))}</p></div>`;
    }
  }

  renderCommunityPerformance() {
    const host = this.root.querySelector('#ln-performance');
    const data = this.communityData;
    const L = (a, b) => this.L(a, b);
    if (!host || !data) return;
    const th = data.thresholds || { minContributors: 10, minSessions: 30, publicationDelayHours: 24, minGameplayObservationSeconds: 30 };
    const policyLine = L(
      `Seuils de confidentialité : min. ${th.minContributors} contributeurs distincts, min. ${th.minSessions} sessions qualifiantes (≥ ${th.minGameplayObservationSeconds} s), fenêtres hebdomadaires fixes avec délai de ${th.publicationDelayHours} h après clôture.`,
      `Privacy thresholds: min. ${th.minContributors} distinct contributors, min. ${th.minSessions} qualifying sessions (>= ${th.minGameplayObservationSeconds}s), fixed weekly windows delayed ${th.publicationDelayHours}h after closing.`
    );
    const cohorts = data.cohorts || [];
    if (data.status !== 'published' || !cohorts.length) {
      host.innerHTML = `
        <div class="st-empty-state" role="status">
          <p class="st-empty-title">${esc(data.emptyMessage || 'Not enough community data to publish reliable, privacy-preserving statistics yet.')}</p>
          ${this.fr ? '<p class="muted small">Pas encore assez de données communautaires pour publier des statistiques fiables et respectueuses de la vie privée.</p>' : ''}
          <p class="muted small">${esc(policyLine)}</p>
          <p class="muted small">${esc(tr(data.disclaimer, this.lang))}</p>
        </div>`;
      return;
    }

    const catMap = CATEGORY_LABELS[this.lang] || CATEGORY_LABELS.en;
    const win = data.aggregationWindow;
    const cards = cohorts.map((c) => `
      <article class="st-comm-card">
        <header>
          <h4>${esc(catMap[c.category] || c.category)}</h4>
          <span class="tag">${esc(c.sampleSizeRange)} ${esc(L('sessions qualifiantes', 'qualifying sessions'))}</span>
        </header>
        <dl class="st-bench-metrics">
          <div><dt>${esc(L('Cadence rendu typique', 'Typical render cadence'))}</dt><dd>${c.typicalRenderCadenceHz ?? '-'} <small>Hz</small></dd></div>
          <div><dt>${esc(L('FPS présentés', 'Presented FPS'))}</dt><dd>${c.typicalPresentedFps ?? '-'} <small>fps</small></dd></div>
          <div><dt>${esc(L('Médiane P50', 'Median P50'))}</dt><dd>${esc(fmtRange(c.medianFrameTimeMsRange, this.lang))}</dd></div>
          <div><dt>${esc(L('P95 / P99', 'P95 / P99'))}</dt><dd>${esc(fmtRange(c.p95FrameTimeMsRange, this.lang))} / ${esc(fmtRange(c.p99FrameTimeMsRange, this.lang))}</dd></div>
          <div><dt>${esc(L('Stabilité', 'Stability'))}</dt><dd>${c.performanceStabilityPct ?? '-'} %</dd></div>
          <div><dt>${esc(L('Update moteur', 'Engine update'))}</dt><dd>${c.typicalUpdateHz ?? '-'} <small>Hz</small></dd></div>
        </dl>
        ${renderSlowFrameBarSvg(c.slowFrameDistribution, this.lang)}
      </article>`).join('');

    host.innerHTML = `
      <p class="muted small">${win ? esc(L(`Fenêtre publiée : ${win.label} (${win.startDate} → ${win.endDate})`, `Published window: ${win.label} (${win.startDate} to ${win.endDate})`)) + ' · ' : ''}${esc(policyLine)}</p>
      <div class="st-comm-grid">${cards}</div>
      <p class="muted small" style="margin-top:12px">${esc(tr(data.disclaimer, this.lang))}</p>`;
  }

  async refreshLocalDiagnostics() {
    const dl = this.root.querySelector('#ln-sys');
    if (dl) dl.innerHTML = `<div class="muted">${esc(this.L('Mesure locale en cours…', 'Running local checks…'))}</div>`;
    const diag = await collectLocalDiagnostics(this.launcher.build);
    this.diagData = diag;
    this.launcher.gpu = diag.gpuClean;
    this.launcher.renderGpuWarning(diag.gpuRenderer);
    this.launcher.renderPerfHint(diag.gpuRenderer);
    this.launcher.renderSpec();
    this.renderLocalDiagnostics();
  }

  renderLocalDiagnostics() {
    const dl = this.root.querySelector('#ln-sys');
    const d = this.diagData;
    const L = (a, b) => this.L(a, b);
    if (!dl || !d) return;
    const pill = (ok, yes, no) => `<span class="st-cap ${ok ? 'ok' : 'bad'}">${esc(ok ? yes : no)}</span>`;
    const bootTxt = d.lastBootMs != null
      ? `${(d.lastBootMs / 1000).toFixed(1)} s${d.lastBootAt ? ' · ' + new Date(d.lastBootAt).toLocaleString(this.lang, { dateStyle: 'short', timeStyle: 'short' }) : ''}`
      : this.t('sys.never');
    const storageTxt = d.storageQuotaBytes != null
      ? `${fmtBytes(d.storageUsageBytes)} / ${fmtBytes(d.storageQuotaBytes)} · ${d.persistentStorage ? this.t('sys.persist') : this.t('sys.besteffort')}`
      : L('Indisponible', 'Unavailable');
    const audioTxt = d.audio?.available
      ? `${d.audio.sampleRate ? (d.audio.sampleRate / 1000).toFixed(1) + ' kHz' : '-'} · ${d.audio.state}${d.audio.baseLatencyMs != null ? ` · base ${d.audio.baseLatencyMs} ms` : ''}${d.audio.outputLatencyMs != null ? ` · out ${d.audio.outputLatencyMs} ms` : ''}`
      : L('Indisponible', 'Unavailable');
    const rafTxt = d.rafSamples
      ? `${d.rafMeanMs} ms ${L('moy.', 'mean')} · P95 ${d.rafP95Ms} ms (${d.rafSamples} ${L('trames', 'frames')})`
      : L('Onglet inactif / indisponible', 'Tab hidden / unavailable');
    const histTxt = d.localHistoryCount
      ? `${d.localHistoryCount} ${L('session(s)', 'session(s)')}` + (d.lastLocalSessionSummary?.meanDrawMs != null ? ` · ${L('dernière moy.', 'last mean')} ${d.lastLocalSessionSummary.meanDrawMs} ms (P99 ${d.lastLocalSessionSummary.p99DrawMsRange || '-'})` : '')
      : L('Aucune session enregistrée localement', 'No local session history yet');

    const rows = [
      [L('Rendu GPU', 'GPU renderer'), `${esc(d.gpuRenderer)}${d.softwareRenderer ? ` <span class="st-cap bad">${esc(L('Rendu CPU', 'Software'))}</span>` : ''}`],
      ['WebGL2', pill(d.webgl2, L('Disponible', 'Available'), L('Indisponible', 'Unavailable'))],
      [L('Threads CPU', 'CPU threads'), esc(d.cpuThreads ?? '-')],
      [L('Mémoire appareil (est.)', 'Device memory estimate'), esc(d.deviceMemoryGb ? this.t('sys.atleast', d.deviceMemoryGb) : L('Non exposé par le navigateur', 'Not exposed by browser'))],
      [L('Navigateur', 'Browser'), esc(`${d.browser} (${d.os})`)],
      [L('Écran & fréquence', 'Display & refresh'), esc(`${d.physicalResolution || '-'} (${d.cssResolution || '-'}, DPR ${d.dpr}) · ${d.measuredRefreshHz ? '~' + d.measuredRefreshHz + ' Hz' : '?'}`)],
      ['SharedArrayBuffer', pill(d.sharedArrayBuffer, L('Disponible', 'Available'), L('Absent', 'Missing'))],
      [this.t('sys.isolation'), pill(d.crossOriginIsolated, L('Actif (COOP/COEP)', 'Active (COOP/COEP)'), L('Absent', 'Missing'))],
      [this.t('sys.storage'), esc(storageTxt)],
      [L('Dernier démarrage moteur', 'Engine startup & last boot'), esc(bootTxt)],
      [L('Temps d’image actuel (rAF)', 'Current frame timing (rAF)'), esc(rafTxt)],
      [L('Diagnostics audio', 'Audio diagnostics'), esc(audioTxt)],
      [L('Historique local', 'Local performance history'), esc(histTxt)],
    ];
    dl.innerHTML = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
  }

  renderPrivacy() {
    const box = this.root.querySelector('#st-privacy-body');
    if (!box) return;
    const L = (a, b) => this.L(a, b);
    const on = !!this.launcher.o.telemetry;
    box.innerHTML = `
      <div class="st-priv-top">
        <div>
          <p class="st-priv-state"><strong>${esc(L('Télémétrie de performance facultative :', 'Optional performance telemetry:'))}</strong>
            <span class="st-cap ${on ? 'ok' : 'neutral'}">${esc(on ? L('Activée (accord explicite)', 'Enabled (explicit opt-in)') : L('Désactivée par défaut', 'Disabled (default)'))}</span></p>
          <p class="muted small">${esc(L('Les diagnostics locaux ci-dessus ne quittent jamais ton appareil. La télémétrie facultative n’est envoyée que si tu l’actives ; elle n’inclut ni compte, ni IP, ni identifiant persistant, expire sous 30 jours, et la désactiver n’affecte jamais le jeu ni les fonctions en ligne.', 'Local diagnostics above never leave your device. Optional performance telemetry is only sent if you opt in; it never includes your account, IP or a persistent device ID, raw data expires after 30 days, and disabling it never affects gameplay or online features.'))}</p>
        </div>
        <label class="st-priv-switch">
          <input type="checkbox" role="switch" id="st-telemetry-toggle"${on ? ' checked' : ''}>
          <i class="sw" aria-hidden="true"></i>
          <span>${esc(on ? L('Activée', 'Enabled') : L('Désactivée', 'Disabled'))}</span>
        </label>
      </div>
      <div class="st-links">
        <button type="button" class="btn-sm" data-goto="options">${esc(L('Options du launcher', 'Launcher privacy settings'))}</button>
        <a class="btn-sm" href="https://osu.xcsoftworks.com/web/home/account/edit#telemetry" target="_blank" rel="noopener">${esc(L('Réglages du compte', 'Account settings'))}</a>
        <a class="btn-sm" href="https://osu.xcsoftworks.com/web/wiki/Privacy" target="_blank" rel="noopener">${esc(L('Politique de confidentialité', 'Privacy policy'))}</a>
      </div>`;
    const tog = box.querySelector('#st-telemetry-toggle');
    tog.onchange = () => {
      this.launcher.setTelemetryPreference(tog.checked);
      this.renderPrivacy();
    };
    box.querySelector('[data-goto="options"]')?.addEventListener('click', () => this.launcher.show('options'));
  }

  async loadAll() {
    await Promise.all([
      this.loadBenchmarks(),
      this.loadCommunityPerformance(),
      this.refreshLocalDiagnostics(),
    ]);
  }
}
