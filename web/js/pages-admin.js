// xc-osu! web: moderation & private administrative telemetry (Layer C, staff + 2FA only). xc softworks (kudasaixc)
import { L, state, t, esc, num, api, act, requireSignIn, dateTimeText, userLink } from './core.js';

const TABS = [
  ['reports', t('Reports', 'Signalements')],
  ['scores', t('Flagged scores', 'Scores signalés')],
  ['user', t('Player', 'Joueur')],
  ['telemetry', t('Telemetry', 'Télémétrie')],
  ['audit', t('Log', 'Journal')],
];

export async function admin({ query, go }) {
  requireSignIn();
  if (!state.me?.is_admin) return { title: t('Not found', 'Introuvable'), html: `<section class="panel narrow"><h1>${t('Not found', 'Introuvable')}</h1></section>` };
  const tab = TABS.some(([k]) => k === query.get('tab')) ? query.get('tab') : 'reports';
  return {
    title: t('Administration', 'Administration'),
    html: `<h1 class="page-title">${t('Administration', 'Administration')}</h1>
      <nav class="tabs">${TABS.map(([k, label]) => `<a href="${L('/admin?tab=' + k)}"${k === tab ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>
      <section class="panel" id="admin-body"><span class="muted">${t('Loading…', 'Chargement…')}</span></section>`,
    async mount(view) {
      const body = view.querySelector('#admin-body');
      try { await ({ reports, scores, user, telemetry, audit })[tab](body, query, go); }
      catch (e) { body.innerHTML = `<p class="bad">${esc(e.message)}</p>`; }
    },
  };
}

async function reports(body, query) {
  const resolved = query.get('status') === 'resolved';
  const list = await api('/api/xc/admin/reports' + (resolved ? '?status=resolved' : ''));
  body.innerHTML = `<p><a href="${L('/admin?tab=reports' + (resolved ? '' : '&status=resolved'))}">${resolved ? t('Open reports', 'Signalements ouverts') : t('Resolved reports', 'Signalements traités')}</a></p>
    <ul class="list">${list.map((r) => `<li class="score" data-id="${r.id}"><div class="score-main">
      <b>${esc(r.type)} #${esc(r.target_id)}</b> ${r.target_user_id ? `<a href="${L('/admin?tab=user&id=' + r.target_user_id)}">${t('player', 'joueur')} #${esc(r.target_user_id)}</a>` : ''}
      <span class="score-meta">${esc(dateTimeText(r.created_at))} · ${t('by', 'par')} ${esc(r.reporter || '#' + r.reporter_id)} · ${esc(r.reason || '')}</span>
      ${r.target ? `<blockquote>${esc(r.target)}</blockquote>` : ''}${r.comments ? `<p>${esc(r.comments)}</p>` : ''}
      ${r.resolved_at ? `<p class="muted">${t('Resolved', 'Traité')}: ${esc(r.resolution)}</p>` : `<form class="form form-grid" data-resolve><input name="resolution" maxlength="500" required placeholder="${t('What was done', 'Ce qui a été fait')}"><div><button class="btn ghost" type="submit">${t('Resolve', 'Clore')}</button> <span class="msg"></span></div></form>`}
    </div></li>`).join('') || `<li class="muted">${t('Nothing here.', 'Rien ici.')}</li>`}</ul>`;
  body.querySelectorAll('[data-resolve]').forEach((form) => form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = form.closest('li').dataset.id;
    if (await act(form.querySelector('button'), form.querySelector('.msg'), () => api(`/api/xc/admin/reports/${id}/resolve`, { method: 'POST', json: { resolution: form.resolution.value } }), t('Resolved.', 'Traité.'))) form.remove();
  }));
}

async function scores(body) {
  const list = await api('/api/xc/admin/scores/flagged');
  body.innerHTML = `<ul class="list">${list.map((s) => `<li class="score" data-id="${s.id}"><div class="score-main">
      <a href="${L('/scores/' + s.id)}"><b>${t('Score', 'Score')} #${s.id}</b></a> · <a href="${L('/admin?tab=user&id=' + s.user_id)}">${esc(s.username)}</a> · ${t('beatmap', 'beatmap')} #${s.beatmap_id}
      <span class="score-meta">${esc(String(s.total_score))} · ${(s.accuracy * 100).toFixed(2)} % · ${s.max_combo}x · ${s.ranked ? t('ranked', 'classé') : t('not ranked', 'non classé')}</span>
      <p>${esc(s.reason)}</p></div>
      ${s.reason.startsWith('approved:') || s.reason.startsWith('unranked by staff:') ? '' : `<button class="btn ghost" data-decision="approve">${t('Approve', 'Valider')}</button> <button class="btn ghost danger" data-decision="unrank">${t('Unrank', 'Déclasser')}</button>`}</li>`).join('') || `<li class="muted">${t('Nothing to review.', 'Rien à examiner.')}</li>`}</ul><span class="msg" id="score-msg"></span>`;
  body.addEventListener('click', async (e) => {
    const button = e.target.closest('[data-decision]');
    if (!button) return;
    const li = button.closest('li');
    if (await act(button, body.querySelector('#score-msg'), () => api(`/api/xc/admin/scores/${li.dataset.id}/review`, { method: 'POST', json: { decision: button.dataset.decision } }), t('Done.', 'Fait.')))
      li.querySelectorAll('[data-decision]').forEach((b) => b.remove());
  });
}

async function user(body, query, go) {
  const id = Number(query.get('id'));
  body.innerHTML = `<form class="form form-grid" id="find"><label>${t('Player id', 'Id du joueur')}<input name="id" type="number" min="1" value="${id || ''}" required></label><div><button class="btn" type="submit">${t('Open', 'Ouvrir')}</button></div></form><div id="user-body"></div>`;
  body.querySelector('#find').addEventListener('submit', (e) => { e.preventDefault(); go('/admin?tab=user&id=' + Number(e.target.id.value)); });
  if (!id) return;
  const u = await api('/api/xc/admin/users/' + id);
  const box = body.querySelector('#user-body');
  box.innerHTML = `<h2>${userLink(u, { withAvatar: false })}</h2>
    <p class="muted">${esc(u.email)} · ${esc(u.country)} · ${t('joined', 'inscrit le')} ${esc(dateTimeText(u.join_date))} · ${u.reports_against} ${t('reports', 'signalements')}
      ${u.restricted ? ' · <b class="bad">' + t('restricted', 'restreint') + '</b>' : ''}${u.silenced_until && new Date(u.silenced_until) > new Date() ? ' · ' + t('silenced until', 'silencieux jusqu’au') + ' ' + esc(dateTimeText(u.silenced_until)) : ''}</p>
    <form class="form form-grid" id="silence"><label>${t('Silence (minutes, 0 lifts it)', 'Silence (minutes, 0 pour lever)')}<input name="minutes" type="number" min="0" max="525600" required></label>
      <label>${t('Reason', 'Raison')}<input name="reason" maxlength="300"></label><div><button class="btn ghost" type="submit">${t('Apply', 'Appliquer')}</button> <span class="msg"></span></div></form>
    <form class="form form-grid" id="restrict"><label>${t('Reason', 'Raison')}<input name="reason" maxlength="300" required></label>
      <div><button class="btn ghost danger" type="submit">${u.restricted ? t('Lift the restriction', 'Lever la restriction') : t('Restrict the account', 'Restreindre le compte')}</button> <span class="msg"></span></div></form>
    <h3>${t('Recent messages', 'Messages récents')}</h3>
    <ul class="list">${(u.recent_messages || []).map((m) => `<li class="score" data-message="${m.id}"><div class="score-main"><span class="score-meta">${esc(dateTimeText(m.timestamp))} · ${t('channel', 'canal')} ${m.channel_id}</span>${esc(m.content)}</div><button class="btn ghost" data-remove>${t('Remove', 'Retirer')}</button></li>`).join('') || `<li class="muted">-</li>`}</ul>
    <h3>${t('History', 'Historique')}</h3>
    <ul class="list">${(u.history || []).map((h) => `<li>${esc(dateTimeText(new Date(h.at * 1000)))} · ${esc(h.action)} · #${esc(h.by)} ${h.details ? '· ' + esc(h.details) : ''}</li>`).join('') || `<li class="muted">-</li>`}</ul>`;
  const silence = box.querySelector('#silence'), restrict = box.querySelector('#restrict');
  silence.addEventListener('submit', async (e) => { e.preventDefault(); await act(silence.querySelector('button'), silence.querySelector('.msg'), () => api(`/api/xc/admin/users/${id}/silence`, { method: 'POST', json: { minutes: Number(silence.minutes.value), reason: silence.reason.value } }), t('Done.', 'Fait.')); });
  restrict.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (confirm(t('Are you sure?', 'Confirmer ?'))) await act(restrict.querySelector('button'), restrict.querySelector('.msg'), () => api(`/api/xc/admin/users/${id}/restrict`, { method: 'POST', json: { restricted: !u.restricted, reason: restrict.reason.value } }), t('Done.', 'Fait.'));
  });
  box.addEventListener('click', async (e) => {
    const li = e.target.closest('[data-remove]')?.closest('li');
    if (li && confirm(t('Remove this message?', 'Retirer ce message ?')) && await act(e.target, null, () => api('/api/xc/admin/chat/messages/' + li.dataset.message, { method: 'DELETE' }))) li.remove();
  });
}

// ---------------------------------------------------------------- Layer C: Private Administrative Telemetry

const fmtRange = (r) => !r ? '-' : r.upper == null ? `> ${r.lower} ms` : `${r.lower}–${r.upper} ms`;
const fmtMb = (b) => b == null ? '-' : (b / 1048576).toFixed(1) + ' MB';

async function telemetry(body, query, go) {
  const sub = ['overview', 'builds', 'hardware', 'cohorts', 'errors'].includes(query.get('view')) ? query.get('view') : 'overview';
  const SUBS = [
    ['overview', t('Health & Retention', 'Santé & Rétention')],
    ['builds', t('Builds & Regressions', 'Builds & Régressions')],
    ['hardware', t('Hardware & Browsers', 'Matériel & Navigateurs')],
    ['cohorts', t('Cohorts (incl. suppressed)', 'Cohortes (incl. masquées)')],
    ['errors', t('Errors & Stutters', 'Erreurs & Saccades')],
  ];
  body.innerHTML = `
    <p class="muted small">${t('Private Layer C telemetry — staff with 2FA only. Responses carry Cache-Control: no-store and access is audit-logged.', 'Télémétrie privée Couche C — réservée aux administrateurs 2FA. Réponses sans cache (no-store) et accès journalisés.')}</p>
    <nav class="tabs sub">${SUBS.map(([k, label]) => `<a href="${L('/admin?tab=telemetry&view=' + k)}"${k === sub ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>
    <div id="tm-admin-view"><span class="muted">${t('Loading…', 'Chargement…')}</span></div>`;

  const host = body.querySelector('#tm-admin-view');
  if (sub === 'overview') await tmOverview(host);
  else if (sub === 'builds') await tmBuilds(host, query, go);
  else if (sub === 'hardware') await tmHardware(host, query, go);
  else if (sub === 'cohorts') await tmCohorts(host, query, go);
  else await tmErrors(host, query, go);
}

async function tmOverview(host) {
  const d = await api('/api/xc/admin/telemetry/overview');
  const tot = d.totals || {}, st = d.storage || {}, pol = d.policy || {}, stab = d.stability7d || {};
  host.innerHTML = `
    <dl class="stat-grid">
      <div><dt>${t('Sessions retained', 'Sessions conservées')}</dt><dd>${num(tot.totalSessions)} <small>(${num(tot.sessionsLast7d)} / 7d)</small></dd></div>
      <div><dt>${t('Distinct weekly contributors (7d)', 'Contributeurs distincts (7j)')}</dt><dd>${num(tot.distinctContributors7d)}</dd></div>
      <div><dt>${t('Windows / Events', 'Fenêtres / Événements')}</dt><dd>${num(st.windowsCount)} / ${num(st.eventsCount)}</dd></div>
      <div><dt>${t('Telemetry payload size', 'Volume télémétrie')}</dt><dd>${fmtMb(st.payloadBytes)} <small>/ ${fmtMb(st.maxDbBytes)}</small></dd></div>
      <div><dt>${t('Crashes / Unclean (7d)', 'Crashs / Arrêts (7j)')}</dt><dd>${num(stab.crashesAndUncleanExits)} <small>(WebGL lost: ${num(stab.webglContextLost)})</small></dd></div>
      <div><dt>${t('HW accel failures (30d)', 'Échecs accélération GPU (30j)')}</dt><dd>${num(tot.hwAccelFailures30d)}</dd></div>
      <div><dt>${t('Scores submitted (7d context)', 'Scores soumis (contexte 7j)')}</dt><dd>${num(stab.scoresSubmittedLast7d)}</dd></div>
      <div><dt>${t('Active ephemeral salts', 'Sels éphémères actifs')}</dt><dd>${num(st.activeEphemeralSalts)}</dd></div>
    </dl>
    <p class="muted small">${t('Policy:', 'Politique :')} ${t('Raw retention', 'Rétention brute')} <b>${pol.retentionDays}d</b> · ${t('Aggregate retention', 'Rétention agrégats')} <b>${pol.aggregateRetentionDays}d</b> · ${t('Min contributors', 'Min. contributeurs')} <b>${pol.minContributors}</b> · ${t('Min sessions', 'Min. sessions')} <b>${pol.minSessions}</b> · ${t('Delay', 'Délai')} <b>${pol.publicationDelayHours}h</b> · ${t('Oldest raw session:', 'Plus ancienne session brute :')} ${esc(dateTimeText(tot.oldestSessionAt))}</p>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin:14px 0 20px;align-items:center">
      <button type="button" class="btn ghost" id="tm-run-agg">${t('Run fixed-window aggregation now', 'Exécuter l’agrégation maintenant')}</button>
      <button type="button" class="btn ghost danger" id="tm-run-purge">${t('Run retention purge now', 'Exécuter la purge de rétention')}</button>
      <span class="msg" id="tm-job-msg" role="status"></span>
    </div>
    <h3>${t('Aggregation windows', 'Fenêtres d’agrégation')}</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>${t('Window', 'Fenêtre')}</th><th>${t('Dates', 'Dates')}</th><th>${t('Status', 'État')}</th><th class="n">${t('Qualifying sessions', 'Sessions qualifiantes')}</th><th class="n">${t('Published', 'Publiées')}</th><th class="n">${t('Suppressed', 'Masquées')}</th><th>${t('Publish after', 'Publiable après')}</th></tr></thead>
    <tbody>${(d.aggregationWindows || []).map((w) => `<tr><td>${esc(w.windowId)}</td><td>${esc(w.startDate)} → ${esc(w.endDate)}</td><td>${esc(w.status)}</td><td class="n">${num(w.qualifyingSessions)}</td><td class="n">${num(w.publishedCohorts)}</td><td class="n">${num(w.suppressedCohorts)}</td><td>${esc(dateTimeText(w.publishAfter))}</td></tr>`).join('') || `<tr><td colspan="7" class="muted">${t('No closed windows aggregated yet.', 'Aucune fenêtre clôturée agrégée.')}</td></tr>`}</tbody></table></div>
    <h3 style="margin-top:20px">${t('Ingestion health (last 14 days)', 'Santé d’ingestion (14 derniers jours)')}</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>${t('Day (UTC)', 'Jour (UTC)')}</th><th class="n">${t('Accepted', 'Acceptés')}</th><th class="n">${t('Rejected', 'Rejetés')}</th><th class="n">${t('Invalid', 'Invalides')}</th><th class="n">${t('Flood', 'Flood')}</th><th class="n">${t('Windows', 'Fenêtres')}</th><th class="n">${t('Dropped win.', 'Fen. rejetées')}</th><th class="n">${t('Volume', 'Volume')}</th></tr></thead>
    <tbody>${(d.ingestionDaily || []).map((r) => `<tr><td>${esc(r.dayUtc)}</td><td class="n">${num(r.acceptedBatches)}</td><td class="n">${num(r.rejectedBatches)}</td><td class="n">${num(r.invalidPayloads)}</td><td class="n">${num(r.floodRejections)}</td><td class="n">${num(r.acceptedWindows)}</td><td class="n">${num(r.invalidWindowsDropped)}</td><td class="n">${fmtMb(r.bytesIngested)}</td></tr>`).join('') || `<tr><td colspan="8" class="muted">${t('No ingestion stats recorded yet.', 'Aucune statistique d’ingestion encore enregistrée.')}</td></tr>`}</tbody></table></div>
    <h3 style="margin-top:20px">${t('Recent maintenance & aggregation jobs', 'Dernières exécutions (purge & agrégation)')}</h3>
    <div class="table-wrap"><table class="table"><thead><tr><th>${t('Job', 'Tâche')}</th><th>${t('Started', 'Début')}</th><th>${t('Status', 'État')}</th><th class="n">${t('Processed', 'Traités')}</th><th class="n">${t('Deleted', 'Supprimés')}</th><th>${t('Details', 'Détails')}</th></tr></thead>
    <tbody>${(d.recentJobs || []).map((j) => `<tr><td>${esc(j.jobType)}</td><td>${esc(dateTimeText(j.startedAt))}</td><td>${esc(j.status)}</td><td class="n">${num(j.rowsProcessed)}</td><td class="n">${num(j.rowsDeleted)}</td><td class="small">${esc(j.details || '')}</td></tr>`).join('') || `<tr><td colspan="6" class="muted">-</td></tr>`}</tbody></table></div>`;

  const msg = host.querySelector('#tm-job-msg');
  host.querySelector('#tm-run-agg').onclick = async (e) => {
    await act(e.currentTarget, msg, async () => {
      const r = await api('/api/xc/admin/telemetry/aggregate', { method: 'POST' });
      msg.textContent = `OK: ${r.windowsProcessed} windows (${r.publishedCohorts} published, ${r.suppressedCohorts} suppressed)`;
      await tmOverview(host);
    });
  };
  host.querySelector('#tm-run-purge').onclick = async (e) => {
    if (!confirm(t('Run retention cleanup now? Expired telemetry older than the configured retention window will be permanently deleted.', 'Lancer la purge de rétention maintenant ? Les données expirées seront supprimées.'))) return;
    await act(e.currentTarget, msg, async () => {
      const r = await api('/api/xc/admin/telemetry/purge', { method: 'POST' });
      msg.textContent = `Purged: ${r.rawRowsDeleted} raw rows, ${r.aggregateWindowsDeleted} agg windows, ${r.expiredSaltsDeleted} salts`;
      await tmOverview(host);
    });
  };
}

async function tmBuilds(host, query, go) {
  const wl = query.get('workload') || 'gameplay';
  const ch = query.get('channel') || '';
  const page = Math.max(1, Number(query.get('page')) || 1);
  const qs = new URLSearchParams({ workload: wl, page: String(page), pageSize: '20' });
  if (ch) qs.set('channel', ch);
  const d = await api('/api/xc/admin/telemetry/builds?' + qs);
  host.innerHTML = `
    <form class="filters" id="tm-build-f">
      <select name="workload"><option value="gameplay"${wl === 'gameplay' ? ' selected' : ''}>Gameplay</option><option value="menu"${wl === 'menu' ? ' selected' : ''}>Menus</option><option value="all"${wl === 'all' ? ' selected' : ''}>All</option></select>
      <input name="channel" value="${esc(ch)}" placeholder="${t('Channel (aot, dev…)', 'Canal (aot, dev…)')}">
      <button class="btn ghost" type="submit">${t('Filter', 'Filtrer')}</button>
    </form>
    <div class="table-wrap"><table class="table"><thead><tr><th>Build</th><th class="n">Sess.</th><th class="n">Sec.</th><th class="n">Mean</th><th>P50</th><th>P95</th><th>P99</th><th>P99.9</th><th class="n">Late %</th><th class="n">Boot P50</th><th class="n">Crashes</th><th>${t('Regression', 'Régression')}</th></tr></thead>
    <tbody>${(d.items || []).map((b) => `<tr>
      <td><code>${esc(b.build)}</code><div class="small muted">${esc(b.channel || '-')}</div></td>
      <td class="n">${num(b.sessions)}</td><td class="n">${num(b.seconds, 0)}</td>
      <td class="n">${b.meanMs ?? '-'} ms</td><td>${esc(fmtRange(b.p50))}</td><td>${esc(fmtRange(b.p95))}</td><td>${esc(fmtRange(b.p99))}</td><td>${esc(fmtRange(b.p999))}</td>
      <td class="n">${b.latePercent} %</td><td class="n">${b.bootP50Ms != null ? (b.bootP50Ms / 1000).toFixed(1) + ' s' : '-'}</td><td class="n">${num(b.crashes)}</td>
      <td>${b.regressionFlag ? `<span class="bad">${esc(b.regressionNote)}</span>` : '<span class="online">OK</span>'}</td>
    </tr>`).join('') || `<tr><td colspan="12" class="muted">${t('No matching builds.', 'Aucun build correspondant.')}</td></tr>`}</tbody></table></div>
    ${pagerHtml(page, d.pageSize, d.total, (p) => `/admin?tab=telemetry&view=builds&workload=${encodeURIComponent(wl)}&channel=${encodeURIComponent(ch)}&page=${p}`)}`;
  host.querySelector('#tm-build-f').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    go(`/admin?tab=telemetry&view=builds&workload=${encodeURIComponent(f.workload.value)}&channel=${encodeURIComponent(f.channel.value.trim())}`);
  };
}

async function tmHardware(host, query, go) {
  const wl = query.get('workload') || 'gameplay';
  const build = query.get('build') || '', gpu = query.get('gpu') || '', browser = query.get('browser') || '';
  const page = Math.max(1, Number(query.get('page')) || 1);
  const qs = new URLSearchParams({ workload: wl, page: String(page), pageSize: '25' });
  if (build) qs.set('build', build);
  if (gpu) qs.set('gpu', gpu);
  if (browser) qs.set('browser', browser);
  const d = await api('/api/xc/admin/telemetry/hardware?' + qs);
  host.innerHTML = `
    <form class="filters" id="tm-hw-f">
      <select name="workload"><option value="gameplay"${wl === 'gameplay' ? ' selected' : ''}>Gameplay</option><option value="menu"${wl === 'menu' ? ' selected' : ''}>Menus</option><option value="all"${wl === 'all' ? ' selected' : ''}>All</option></select>
      <input name="build" value="${esc(build)}" placeholder="Build…">
      <input name="gpu" value="${esc(gpu)}" placeholder="GPU…">
      <input name="browser" value="${esc(browser)}" placeholder="Browser…">
      <button class="btn ghost" type="submit">${t('Filter', 'Filtrer')}</button>
    </form>
    <div class="table-wrap"><table class="table"><thead><tr><th>GPU / Backend</th><th>Browser</th><th>Build</th><th class="n">Sess.</th><th class="n">Sec.</th><th class="n">Sub / Pres / Upd Hz</th><th>P50 / P99 / P99.9</th><th class="n">Late %</th><th>Quality</th></tr></thead>
    <tbody>${(d.items || []).map((r) => `<tr>
      <td><b>${esc(r.gpu)}</b><div class="small muted">${esc(r.gpuCategory)} · ${esc(r.rendererBackend)}${r.hwAccelFailed ? ' · <span class="bad">SW RENDERER</span>' : ''}</div></td>
      <td>${esc(r.browser)}</td><td><code>${esc(r.build)}</code></td>
      <td class="n">${num(r.sessions)}</td><td class="n">${num(r.seconds, 0)}</td>
      <td class="n">${r.renderSubmissionHz} / ${r.presentedFps} / ${r.engineUpdateHz}</td>
      <td>${esc(fmtRange(r.p50))} · ${esc(fmtRange(r.p99))} · ${esc(fmtRange(r.p999))}</td>
      <td class="n">${r.latePercent} %</td>
      <td>${r.qualityIndicator === 'ok' ? '<span class="online">ok</span>' : `<span class="bad">${esc(r.qualityIndicator)}</span>`}</td>
    </tr>`).join('') || `<tr><td colspan="9" class="muted">${t('No matching records.', 'Aucun résultat.')}</td></tr>`}</tbody></table></div>
    ${pagerHtml(page, d.pageSize, d.total, (p) => `/admin?tab=telemetry&view=hardware&workload=${encodeURIComponent(wl)}&build=${encodeURIComponent(build)}&gpu=${encodeURIComponent(gpu)}&browser=${encodeURIComponent(browser)}&page=${p}`)}`;
  host.querySelector('#tm-hw-f').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    go(`/admin?tab=telemetry&view=hardware&workload=${encodeURIComponent(f.workload.value)}&build=${encodeURIComponent(f.build.value.trim())}&gpu=${encodeURIComponent(f.gpu.value.trim())}&browser=${encodeURIComponent(f.browser.value.trim())}`);
  };
}

async function tmCohorts(host, query, go) {
  const win = query.get('window') || '';
  const page = Math.max(1, Number(query.get('page')) || 1);
  const qs = new URLSearchParams({ page: String(page), pageSize: '50' });
  if (win) qs.set('window', win);
  const d = await api('/api/xc/admin/telemetry/cohorts?' + qs);
  host.innerHTML = `
    <p class="muted small">${t('Includes suppressed cohorts and exact contributor/session counts (strictly private to staff).', 'Inclut les cohortes masquées ainsi que les comptes exacts de contributeurs et sessions (strictement privé).')}</p>
    <form class="filters" id="tm-coh-f"><input name="window" value="${esc(win)}" placeholder="Window ID (e.g. 2026-W48)"><button class="btn ghost" type="submit">${t('Filter', 'Filtrer')}</button></form>
    <div class="table-wrap"><table class="table"><thead><tr><th>Window</th><th>Workload</th><th>Dimension / Category</th><th class="n">Contributors</th><th class="n">Sessions</th><th class="n">Mean</th><th>P50 / P99</th><th>Status</th></tr></thead>
    <tbody>${(d.items || []).map((c) => `<tr>
      <td>${esc(c.windowId)}</td><td>${esc(c.workload)}</td><td><b>${esc(c.dimension)}</b>: ${esc(c.category)}</td>
      <td class="n">${num(c.distinctContributors)}</td><td class="n">${num(c.qualifyingSessions)}</td>
      <td class="n">${c.meanMs ?? '-'} ms</td><td>${esc(fmtRange(c.p50))} · ${esc(fmtRange(c.p99))}</td>
      <td>${c.suppressed ? `<span class="bad">suppressed (${esc(c.suppressionReason || '-')})</span>` : `<span class="online">published (${esc(c.windowStatus)})</span>`}</td>
    </tr>`).join('') || `<tr><td colspan="8" class="muted">${t('No aggregated cohorts yet. Run aggregation on closed windows from Health & Retention.', 'Aucune cohorte agrégée pour le moment.')}</td></tr>`}</tbody></table></div>
    ${pagerHtml(page, d.pageSize, d.total, (p) => `/admin?tab=telemetry&view=cohorts&window=${encodeURIComponent(win)}&page=${p}`)}`;
  host.querySelector('#tm-coh-f').onsubmit = (e) => { e.preventDefault(); go(`/admin?tab=telemetry&view=cohorts&window=${encodeURIComponent(e.target.window.value.trim())}`); };
}

async function tmErrors(host, query, go) {
  const build = query.get('build') || '', kind = query.get('kind') || '';
  const page = Math.max(1, Number(query.get('page')) || 1);
  const qs = new URLSearchParams({ page: String(page), pageSize: '30' });
  if (build) qs.set('build', build);
  if (kind) qs.set('kind', kind);
  const d = await api('/api/xc/admin/telemetry/errors?' + qs);
  const pills = (d.countsByKind || []).map((k) => `<span class="count">${esc(k.kind)}: ${num(k.count)}</span>`).join(' ');
  host.innerHTML = `
    <p style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">${pills}</p>
    <form class="filters" id="tm-err-f">
      <select name="kind"><option value="">${t('All kinds', 'Tous types')}</option>${['crash', 'unclean-exit', 'context-lost', 'boot-stall', 'log', 'spike'].map((k) => `<option value="${k}"${kind === k ? ' selected' : ''}>${k}</option>`).join('')}</select>
      <input name="build" value="${esc(build)}" placeholder="Build…">
      <button class="btn ghost" type="submit">${t('Filter', 'Filtrer')}</button>
    </form>
    <div class="table-wrap"><table class="table"><thead><tr><th>When</th><th>Kind</th><th>Name / Screen</th><th class="n">ms</th><th>Build / GPU / Browser</th><th>Summary</th></tr></thead>
    <tbody>${(d.items || []).map((e) => `<tr>
      <td class="small">${esc(dateTimeText(e.at))}</td>
      <td><span class="${e.kind === 'crash' || e.kind === 'unclean-exit' ? 'bad' : ''}">${esc(e.kind)}</span></td>
      <td><b>${esc(e.name || '-')}</b><div class="small muted">${esc(e.screen || '-')}${e.overlay ? ' / ' + esc(e.overlay) : ''}</div></td>
      <td class="n">${e.ms ?? '-'}</td>
      <td class="small"><code>${esc(e.build || '-')}</code><br>${esc(e.gpu || '-')} · ${esc(e.browser || '-')}</td>
      <td class="small">${esc(e.summary || '')}</td>
    </tr>`).join('') || `<tr><td colspan="6" class="muted">${t('No matching events.', 'Aucun événement.')}</td></tr>`}</tbody></table></div>
    ${pagerHtml(page, d.pageSize, d.total, (p) => `/admin?tab=telemetry&view=errors&kind=${encodeURIComponent(kind)}&build=${encodeURIComponent(build)}&page=${p}`)}`;
  host.querySelector('#tm-err-f').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    go(`/admin?tab=telemetry&view=errors&kind=${encodeURIComponent(f.kind.value)}&build=${encodeURIComponent(f.build.value.trim())}`);
  };
}

function pagerHtml(page, pageSize, total, makePath) {
  const pages = Math.max(1, Math.ceil((total || 0) / (pageSize || 25)));
  if (pages <= 1) return '';
  return `<div class="pager">
    ${page > 1 ? `<a class="btn ghost" href="${L(makePath(page - 1))}">${t('Previous', 'Précédent')}</a>` : ''}
    <span class="muted">${page} / ${pages} (${num(total)})</span>
    ${page < pages ? `<a class="btn ghost" href="${L(makePath(page + 1))}">${t('Next', 'Suivant')}</a>` : ''}
  </div>`;
}

async function audit(body) {
  const list = await api('/api/xc/admin/audit');
  body.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>${t('When', 'Quand')}</th><th>${t('Action', 'Action')}</th><th>${t('By', 'Par')}</th><th>${t('Target', 'Cible')}</th><th>${t('Details', 'Détails')}</th></tr></thead><tbody>
    ${list.map((a) => `<tr><td>${esc(dateTimeText(a.at))}</td><td>${esc(a.action)}</td><td>${a.actor_id ?? '-'}</td><td>${esc(a.target_type || '')} ${a.target_id ?? ''}</td><td>${esc(a.details ? JSON.stringify(a.details) : '')}</td></tr>`).join('')}
    </tbody></table></div>`;
}
