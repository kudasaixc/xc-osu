#!/usr/bin/env python3
"""Publish privacy-preserving, fixed-window community performance aggregates (schema v2).
Read-only DB snapshot; enforces minimum distinct contributors, minimum qualifying sessions,
minimum observation duration, 24h post-window publication delay, broad hardware/display categories,
complementary suppression (anti-differencing), and rounded sample-size ranges.
Zero session IDs, zero exact counts, zero exact GPUs, zero build hashes, zero user timestamps in public output.

Usage:
  python3 tools/performance-history.py --output out/performance --public site/launcher/performance.json
"""
import argparse, datetime, json, math, pathlib, re
import psycopg2, psycopg2.extras

EDGES = [.25, .5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 17, 20, 25, 33, 50, 75, 100, 150, 250, 500, 1000]
BUCKET_COUNT = 26

STARTUP_SCREENS = {
    'boot', 'intro', 'introtriangles', 'introcircles', 'introwelcome', 'loader', 'disclaimer', 'startup'
}

SW_RX = re.compile(r'Basic Render Driver|SwiftShader|llvmpipe|softpipe|Software Rasterizer|\bWARP\b', re.I)
APPLE_RX = re.compile(r'Apple\s*(GPU|M\d|A\d)|ANGLE\s*\(Apple', re.I)
NVIDIA_RX = re.compile(r'NVIDIA|GeForce|Quadro|Tesla|TITAN|\bRTX\b|\bGTX\b', re.I)
AMD_IGPU_RX = re.compile(r'Radeon\s*\(TM\)\s*Graphics|Radeon\s+Vega\s*\d*\s*Graphics|AMD\s+Radeon\s+Graphics\b|AMD\s+Radeon\s+[678]\d0M|Vega\s*\d+\s*Graphics', re.I)
AMD_DGPU_RX = re.compile(r'Radeon\s+(RX|Pro|R9|R7|R5|HD|VII|Instinct|W\d)|AMD.*Navi|AMD.*RDNA', re.I)
INTEL_IGPU_RX = re.compile(r'Intel.*(UHD|HD\s+Graphics|Iris|Graphics\s*\(|Graphics$|\bXe\b|Mesa\s+Intel)', re.I)


def percentile(hist, fraction=0.99):
    total = sum(hist)
    if total <= 0:
        return None
    target = max(1, math.ceil(total * fraction))
    count = 0
    for i, n in enumerate(hist):
        count += n
        if count >= target:
            return {'lower': EDGES[i - 1] if i else 0, 'upper': EDGES[i] if i < len(EDGES) else None}
    return None


def slow_frame_distribution(hist):
    total = sum(n for n in hist if n > 0)
    if total <= 0:
        return {'le8msPct': 0.0, 'ms8to17Pct': 0.0, 'ms17to33Pct': 0.0, 'gt33msPct': 0.0}
    le8 = sum(hist[i] for i in range(0, min(10, len(hist))) if hist[i] > 0)
    m8_17 = sum(hist[i] for i in range(10, min(15, len(hist))) if hist[i] > 0)
    m17_33 = sum(hist[i] for i in range(15, min(18, len(hist))) if hist[i] > 0)
    gt33 = sum(hist[i] for i in range(18, len(hist)) if hist[i] > 0)
    return {
        'le8msPct': round(100.0 * le8 / total, 1),
        'ms8to17Pct': round(100.0 * m8_17 / total, 1),
        'ms17to33Pct': round(100.0 * m17_33 / total, 1),
        'gt33msPct': round(100.0 * gt33 / total, 1),
    }


def sample_size_range(sessions):
    if sessions < 30: return 'suppressed'
    if sessions < 50: return '30–49'
    if sessions < 100: return '50–99'
    if sessions < 250: return '100–249'
    if sessions < 500: return '250–499'
    if sessions < 1000: return '500–999'
    if sessions < 2500: return '1,000–2,499'
    if sessions < 5000: return '2,500–4,999'
    return '5,000+'


def classify_gpu_category(gpu):
    if not gpu or not str(gpu).strip(): return 'other_supported'
    s = str(gpu)
    if SW_RX.search(s): return 'software_rendering'
    if APPLE_RX.search(s): return 'apple_silicon'
    if NVIDIA_RX.search(s): return 'nvidia_dedicated'
    if AMD_IGPU_RX.search(s): return 'amd_integrated'
    if AMD_DGPU_RX.search(s): return 'amd_dedicated'
    if INTEL_IGPU_RX.search(s): return 'intel_integrated'
    if 'amd' in s.lower() or 'radeon' in s.lower(): return 'amd_dedicated'
    return 'other_supported'


def classify_resolution_bucket(width, height, dpr):
    try:
        w = float(width); h = float(height)
        d = float(dpr) if dpr and 0.25 < float(dpr) <= 6 else 1.0
    except (TypeError, ValueError):
        return 'unknown'
    if w <= 0 or h <= 0: return 'unknown'
    area = w * d * h * d
    if area <= 1920 * 1080 * 1.05: return 'up_to_1080p'
    if area <= 2560 * 1440 * 1.05: return '1080p_to_1440p'
    return 'above_1440p'


def classify_refresh_bucket(hz):
    try:
        v = float(hz)
    except (TypeError, ValueError):
        return 'unknown'
    if v <= 10 or v > 1000: return 'unknown'
    if v <= 65: return 'up_to_60hz'
    if v <= 125: return '61_to_120hz'
    if v <= 170: return '121_to_165hz'
    return 'above_165hz'


def week_window_for(unix_ms):
    dt = datetime.datetime.fromtimestamp(unix_ms / 1000.0, tz=datetime.timezone.utc)
    monday = datetime.datetime(dt.year, dt.month, dt.day, tzinfo=datetime.timezone.utc) - datetime.timedelta(days=dt.weekday())
    next_monday = monday + datetime.timedelta(days=7)
    iso = monday.isocalendar()
    return f'{iso[0]}-W{iso[1]:02d}', int(monday.timestamp() * 1000), int(next_monday.timestamp() * 1000)


def classify_window(w, play_col=None, hidden_col=None):
    if (hidden_col or 0) != 0 or (w.get('js', {}) or {}).get('hidden', 0) != 0:
        return False, 'excluded'
    scr = (w.get('scr') or '').strip().lower()
    if not scr or scr in STARTUP_SCREENS:
        return False, 'startup_transition'
    dur = w.get('dur') or 0
    if not isinstance(dur, (int, float)) or dur < 5000 or dur > 15000:
        return False, 'excluded'
    per = w.get('per') or 0
    if not isinstance(per, (int, float)) or per <= 0.5 or per > 120:
        return False, 'excluded'
    draw = (w.get('th') or {}).get('draw') or {}
    if draw.get('resume', 0):
        return False, 'excluded'
    frames = draw.get('n') or 0
    interval_sum = draw.get('is') or 0
    if frames <= 0 or interval_sum <= 0:
        return False, 'excluded'
    if per <= 35 and (frames / (dur / 1000.0)) < 10:
        return False, 'excluded'
    ih = draw.get('ih')
    if not isinstance(ih, list) or not ih or len(ih) > BUCKET_COUNT or any(not isinstance(x, int) or x < 0 for x in ih) or sum(ih) <= 0:
        return False, 'excluded'
    is_play = (play_col if play_col is not None else (w.get('play') or 0)) >= 0.5
    return True, ('gameplay' if is_play else 'menu')


def build_public_report(db_dsn, min_contributors=10, min_sessions=30, delay_hours=24, min_obs_seconds=30, now_ms=None):
    if now_ms is None:
        now_ms = int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)

    thresholds = {
        'minContributors': min_contributors,
        'minSessions': min_sessions,
        'publicationDelayHours': delay_hours,
        'minGameplayObservationSeconds': min_obs_seconds,
    }
    base = {
        'schemaVersion': 2,
        'source': 'privacy_preserving_community_telemetry',
        'thresholds': thresholds,
        'disclaimer': {
            'en': 'Aggregated from opt-in sessions only. Real-world performance depends on hardware, browser, settings and beatmap workload.',
            'fr': 'Agrégé uniquement à partir de sessions volontaires. Les performances réelles dépendent du matériel, du navigateur, des réglages et de la charge de jeu.',
        },
        'status': 'insufficient_data',
        'emptyMessage': 'Not enough community data to publish reliable, privacy-preserving statistics yet.',
        'aggregationWindow': None,
        'cohorts': [],
    }

    conn = psycopg2.connect(db_dsn)
    try:
        conn.set_session(isolation_level='REPEATABLE READ', readonly=True)
        cur = conn.cursor()
        # Check which optional columns exist so tests with minimal schemas also work cleanly.
        cur.execute("SELECT column_name FROM information_schema.columns WHERE table_name = 'tm_sessions'")
        session_cols = {r[0] for r in cur.fetchall()}
        has_contrib = 'contributor_bucket' in session_cols
        has_cats = 'gpu_category' in session_cols and 'resolution_bucket' in session_cols and 'refresh_bucket' in session_cols

        # Only consider closed weekly windows whose publication delay has fully elapsed.
        eligible_end_cutoff = now_ms - delay_hours * 3600 * 1000
        _, cur_week_start, _ = week_window_for(now_ms)
        cur.execute('SELECT MIN(at), MAX(at) FROM tm_windows WHERE at < %s', (cur_week_start,))
        row = cur.fetchone()
        if not row or row[0] is None:
            return base

        min_at, max_at = row
        _, first_start, _ = week_window_for(min_at)
        candidate_windows = []
        cursor_ms = first_start
        while cursor_ms < cur_week_start and cursor_ms <= max_at:
            wid, st, en = week_window_for(cursor_ms)
            if en <= cur_week_start and en <= eligible_end_cutoff:
                candidate_windows.append((wid, st, en))
            cursor_ms = en

        # Inspect closed, delay-elapsed windows newest first until we find one with publishable cohorts.
        for wid, start_ms, end_ms in reversed(candidate_windows):
            select_contrib = 's.contributor_bucket' if has_contrib else 'NULL::text'
            select_cats = 's.gpu_category, s.resolution_bucket, s.refresh_bucket' if has_cats else 'NULL::text, NULL::text, NULL::text'
            rcur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            rcur.execute(f"""
                SELECT w.sid, w.data,
                       {select_contrib} AS contributor_bucket,
                       s.gpu, s.info, {select_cats}
                FROM tm_windows w
                JOIN tm_sessions s USING (sid)
                WHERE w.at >= %s AND w.at < %s
            """, (start_ms, end_ms))

            session_rollups = {}
            for r in rcur:
                try:
                    w = json.loads(r['data'])
                except Exception:
                    continue
                ok, wl = classify_window(w)
                if not ok or wl not in ('gameplay', 'menu'):
                    continue
                k = (r['sid'], wl)
                sr = session_rollups.get(k)
                if sr is None:
                    meta = json.loads(r['info'] or '{}')
                    hw = meta.get('hw', {}) or {}
                    gpu_cat = r.get('gpu_category') or classify_gpu_category(r['gpu'])
                    res_cat = r.get('resolution_bucket') or classify_resolution_bucket(hw.get('width'), hw.get('height'), hw.get('dpr'))
                    per = w.get('per') or 0
                    ref_cat = r.get('refresh_bucket')
                    if not ref_cat or ref_cat == 'unknown':
                        ref_cat = classify_refresh_bucket(1000.0 / per if per > 0 else None)
                    sr = {
                        'sid': r['sid'],
                        'contributor': r.get('contributor_bucket') or None,
                        'gpu_cat': gpu_cat, 'res_cat': res_cat, 'ref_cat': ref_cat,
                        'seconds': 0.0, 'frames': 0, 'presented': 0, 'late': 0, 'interval_sum': 0.0,
                        'upd_frames': 0, 'draw_hist': [0] * BUCKET_COUNT, 'upd_hist': [0] * BUCKET_COUNT,
                    }
                    session_rollups[k] = sr
                d = w['th']['draw']; u = w['th'].get('update', {})
                sr['seconds'] += w['dur'] / 1000.0
                sr['frames'] += d.get('n', 0)
                sr['presented'] += d.get('pres', 0)
                sr['late'] += d.get('late', 0)
                sr['interval_sum'] += d.get('is', 0.0)
                sr['upd_frames'] += u.get('n', 0)
                for i, n in enumerate(d.get('ih', [])[:BUCKET_COUNT]):
                    sr['draw_hist'][i] += n
                for i, n in enumerate(u.get('wh', [])[:BUCKET_COUNT]):
                    sr['upd_hist'][i] += n

            cohorts = {}
            def add_cohort(wl, dim, cat, sr):
                if not cat or cat == 'unknown': return
                ck = (wl, dim, cat)
                c = cohorts.get(ck)
                if c is None:
                    c = {
                        'workload': wl, 'dimension': dim, 'category': cat,
                        'sessions': set(), 'contributors': set(),
                        'seconds': 0.0, 'frames': 0, 'presented': 0, 'late': 0,
                        'interval_sum': 0.0, 'upd_frames': 0,
                        'draw_hist': [0] * BUCKET_COUNT, 'upd_hist': [0] * BUCKET_COUNT,
                        'suppressed': True,
                    }
                    cohorts[ck] = c
                c['sessions'].add(sr['sid'])
                if sr['contributor']:
                    c['contributors'].add(sr['contributor'])
                c['seconds'] += sr['seconds']
                c['frames'] += sr['frames']
                c['presented'] += sr['presented']
                c['late'] += sr['late']
                c['interval_sum'] += sr['interval_sum']
                c['upd_frames'] += sr['upd_frames']
                for i in range(BUCKET_COUNT):
                    c['draw_hist'][i] += sr['draw_hist'][i]
                    c['upd_hist'][i] += sr['upd_hist'][i]

            for (_, wl), sr in session_rollups.items():
                if sr['seconds'] < min_obs_seconds:
                    continue
                add_cohort(wl, 'hardware', sr['gpu_cat'], sr)
                add_cohort(wl, 'resolution', sr['res_cat'], sr)
                add_cohort(wl, 'refresh', sr['ref_cat'], sr)

            for c in cohorts.values():
                c['suppressed'] = not (len(c['contributors']) >= min_contributors and len(c['sessions']) >= min_sessions)

            # Complementary suppression (anti-differencing) per (workload, dimension)
            by_part = {}
            for c in cohorts.values():
                by_part.setdefault((c['workload'], c['dimension']), []).append(c)
            for grp in by_part.values():
                sup = [x for x in grp if x['suppressed']]
                pub = [x for x in grp if not x['suppressed']]
                if len(sup) == 1 and len(pub) >= 1:
                    smallest = min(pub, key=lambda x: (len(x['sessions']), len(x['contributors'])))
                    smallest['suppressed'] = True

            published = []
            for c in sorted(cohorts.values(), key=lambda x: (x['workload'], x['dimension'], x['category'])):
                if c['suppressed']:
                    continue
                htot = sum(c['draw_hist'])
                mean_ms = round(c['interval_sum'] / htot, 2) if htot else None
                published.append({
                    'workload': c['workload'],
                    'dimension': c['dimension'],
                    'category': c['category'],
                    'sampleSizeRange': sample_size_range(len(c['sessions'])),
                    'typicalRenderCadenceHz': round(1000.0 / mean_ms, 1) if mean_ms and mean_ms > 0 else None,
                    'typicalPresentedFps': round(c['presented'] / c['seconds'], 1) if c['seconds'] > 0 else None,
                    'typicalUpdateHz': round(c['upd_frames'] / c['seconds'], 1) if c['seconds'] > 0 else None,
                    'medianFrameTimeMsRange': percentile(c['draw_hist'], 0.50),
                    'p95FrameTimeMsRange': percentile(c['draw_hist'], 0.95),
                    'p99FrameTimeMsRange': percentile(c['draw_hist'], 0.99),
                    'updateWorkP99MsRange': percentile(c['upd_hist'], 0.99),
                    'slowFrameDistribution': slow_frame_distribution(c['draw_hist']),
                    'performanceStabilityPct': round(100.0 * max(0, c['frames'] - c['late']) / c['frames'], 1) if c['frames'] else 0.0,
                })

            if published:
                base['status'] = 'published'
                base.pop('emptyMessage', None)
                base['aggregationWindow'] = {
                    'label': wid,
                    'startDate': datetime.datetime.fromtimestamp(start_ms / 1000.0, tz=datetime.timezone.utc).strftime('%Y-%m-%d'),
                    'endDate': datetime.datetime.fromtimestamp(end_ms / 1000.0, tz=datetime.timezone.utc).strftime('%Y-%m-%d'),
                }
                base['cohorts'] = published
                return base

        return base
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', default='dbname=xc_osu host=/var/run/postgresql')
    parser.add_argument('--output', default='out/performance')
    parser.add_argument('--public')
    parser.add_argument('--min-contributors', type=int, default=10)
    parser.add_argument('--min-sessions', type=int, default=30)
    parser.add_argument('--delay-hours', type=int, default=24)
    parser.add_argument('--min-seconds', type=int, default=30)
    args = parser.parse_args()

    report = build_public_report(
        args.db,
        min_contributors=args.min_contributors,
        min_sessions=args.min_sessions,
        delay_hours=args.delay_hours,
        min_obs_seconds=args.min_seconds,
    )
    payload = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    out = pathlib.Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    targets = [out / 'community-performance.json']
    if args.public:
        targets.append(pathlib.Path(args.public))
    for path in targets:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix('.tmp')
        tmp.write_text(payload)
        tmp.replace(path)
    print(f"community-performance v2: status={report['status']} cohorts={len(report['cohorts'])} window={report['aggregationWindow']}")


if __name__ == '__main__':
    main()
