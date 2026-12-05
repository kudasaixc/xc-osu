#!/usr/bin/env python3
"""Comprehensive automated tests for privacy-preserving v2 aggregation in tools/performance-history.py."""
import datetime, importlib.util, json, pathlib, subprocess, uuid
import psycopg2

spec = importlib.util.spec_from_file_location('history', pathlib.Path(__file__).with_name('performance-history.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

# 1. Histogram percentile & slow-frame distribution correctness
assert m.percentile([0] * 26) is None
h = [0] * 26; h[14] = 990; h[18] = 10
assert m.percentile(h, 0.99) == {'lower': 14, 'upper': 17}
h[14] = 989; h[18] = 11
assert m.percentile(h, 0.99) == {'lower': 33, 'upper': 50}
assert m.percentile(h, 0.50) == {'lower': 14, 'upper': 17}
dist = m.slow_frame_distribution(h)
assert abs(dist['ms8to17Pct'] - 98.9) < 0.2 and abs(dist['gt33msPct'] - 1.1) < 0.2

# 2. Classification checks
assert m.classify_gpu_category('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11, D3D11)') == 'nvidia_dedicated'
assert m.classify_gpu_category('ANGLE (Intel, Intel(R) UHD Graphics (0x00004628), D3D11)') == 'intel_integrated'
assert m.classify_gpu_category('ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001681), D3D11)') == 'amd_integrated'
assert m.classify_gpu_category('ANGLE (AMD, AMD Radeon RX 6650 XT, D3D11)') == 'amd_dedicated'
assert m.classify_gpu_category('Apple GPU') == 'apple_silicon'
assert m.classify_gpu_category('Google SwiftShader') == 'software_rendering'
assert m.classify_resolution_bucket(1920, 1080, 1) == 'up_to_1080p'
assert m.classify_resolution_bucket(2560, 1440, 1) == '1080p_to_1440p'
assert m.classify_resolution_bucket(3840, 2160, 1) == 'above_1440p'
assert m.classify_refresh_bucket(60) == 'up_to_60hz'
assert m.classify_refresh_bucket(120) == '61_to_120hz'
assert m.classify_refresh_bucket(144) == '121_to_165hz'
assert m.classify_refresh_bucket(360) == 'above_165hz'

PUBLIC_COHORT_ALLOWLIST = {
    'workload', 'dimension', 'category', 'sampleSizeRange',
    'typicalRenderCadenceHz', 'typicalPresentedFps', 'typicalUpdateHz',
    'medianFrameTimeMsRange', 'p95FrameTimeMsRange', 'p99FrameTimeMsRange',
    'updateWorkP99MsRange', 'slowFrameDistribution', 'performanceStabilityPct',
}
FORBIDDEN_SUBSTRINGS = ['RTX 3060 Ti', 'private-session', '0x00002489', 'contrib-', 'build-secret']

name = 'xc_test_' + uuid.uuid4().hex
dsn = f'dbname={name} host=/var/run/postgresql'
subprocess.run(['createdb', '-T', 'template0', '-E', 'UTF8', '--lc-collate=C', '--lc-ctype=C', name], check=True)
try:
    conn = psycopg2.connect(dsn)
    c = conn.cursor()
    c.execute("""
        CREATE TABLE tm_sessions (
            sid TEXT PRIMARY KEY, gpu TEXT, build TEXT, info TEXT,
            contributor_bucket TEXT, gpu_category TEXT, resolution_bucket TEXT, refresh_bucket TEXT
        )
    """)
    c.execute('CREATE TABLE tm_windows (sid TEXT, at BIGINT, data TEXT)')

    def make_win(n=600, total_ms=10000, bucket=14, hidden=0, scr='Player', play=1, dur=10000, per=16.67, resume=0):
        ih = [0] * 26; ih[bucket] = n
        return {
            'dur': dur, 'per': per, 'scr': scr, 'play': play,
            'js': {'hidden': hidden},
            'th': {
                'draw': {'n': n, 'pres': n, 'is': total_ms, 'ih': ih, 'im': 17, 'late': 0, 'empty': 0, 'resume': resume},
                'update': {'n': 2400, 'wh': [2400], 'wm': 0.5},
            },
        }

    # Fixed closed week: 2026-11-16 00:00 UTC .. 2026-11-23 00:00 UTC
    week_start = int(datetime.datetime(2026, 11, 16, 0, 0, tzinfo=datetime.timezone.utc).timestamp() * 1000)
    week_end = int(datetime.datetime(2026, 11, 23, 0, 0, tzinfo=datetime.timezone.utc).timestamp() * 1000)
    win_at = week_start + 3600_000

    # Helper to insert a qualifying session (3 x 10s = 30s gameplay)
    def insert_session(sid, contrib, gpu='ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489), D3D11)', w=1920, h_px=1080, per=16.67, windows=3, scr='Player'):
        info = json.dumps({'hw': {'width': w, 'height': h_px, 'dpr': 1, 'browser': 'Chrome 131'}})
        c.execute("INSERT INTO tm_sessions VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
                  (sid, gpu, 'build-secret-1', info, contrib, None, None, None))
        for j in range(windows):
            c.execute("INSERT INTO tm_windows VALUES (%s,%s,%s)", (sid, win_at + j * 10000, json.dumps(make_win(per=per, scr=scr))))

    # Test A: 35 sessions from ONLY 1 distinct contributor MUST be suppressed!
    for i in range(35):
        insert_session(f'private-session-single-{i}', 'contrib-only-one')
    conn.commit()
    r = m.build_public_report(dsn, min_contributors=10, min_sessions=30, delay_hours=24, now_ms=week_end + 48 * 3600_000)
    assert r['status'] == 'insufficient_data' and r['cohorts'] == [], f'35 sessions from 1 contributor leaked: {r}'

    # Clean and Test B: 12 distinct contributors but only 29 sessions -> MUST be suppressed!
    c.execute('DELETE FROM tm_windows; DELETE FROM tm_sessions')
    for i in range(29):
        insert_session(f'private-session-few-{i}', f'contrib-{i % 12}')
    conn.commit()
    r = m.build_public_report(dsn, min_contributors=10, min_sessions=30, delay_hours=24, now_ms=week_end + 48 * 3600_000)
    assert r['status'] == 'insufficient_data' and r['cohorts'] == [], f'29 sessions leaked: {r}'

    # Test C: Add 1 more qualifying session (now 30 sessions, 12 contributors) -> STILL suppressed before 24h delay!
    insert_session('private-session-few-29', 'contrib-11')
    # Also add invalid/short/hidden/loading windows that must NOT inflate or leak
    insert_session('private-session-short', 'contrib-short', gpu='Apple GPU', windows=1) # 10s < 30s -> ignored
    insert_session('private-session-loading', 'contrib-load', gpu='Apple GPU', windows=5, scr='Intro') # startup -> ignored
    conn.commit()
    r_early = m.build_public_report(dsn, min_contributors=10, min_sessions=30, delay_hours=24, now_ms=week_end + 12 * 3600_000)
    assert r_early['status'] == 'insufficient_data', f'Published before 24h delay: {r_early}'

    # Test D: After 24h delay -> PUBLISHED with strict allowlist & zero private fields!
    r_pub = m.build_public_report(dsn, min_contributors=10, min_sessions=30, delay_hours=24, now_ms=week_end + 25 * 3600_000)
    assert r_pub['status'] == 'published' and len(r_pub['cohorts']) == 3, r_pub
    raw_json = json.dumps(r_pub)
    for bad in FORBIDDEN_SUBSTRINGS:
        assert bad not in raw_json, f'Forbidden string leaked: {bad}'
    for coh in r_pub['cohorts']:
        assert set(coh.keys()) == PUBLIC_COHORT_ALLOWLIST, f'Unexpected fields: {set(coh.keys())}'
        assert coh['sampleSizeRange'] == '30–49', coh['sampleSizeRange']

    # Test E: Complementary suppression (anti-differencing)
    # Add 1 qualifying AMD cohort with 3 sessions (suppressed) alongside the single published NVIDIA cohort
    # -> hardware partition now has 1 suppressed + 1 published -> complementary suppression suppresses the companion too!
    for i in range(3):
        insert_session(f'private-session-rare-{i}', f'contrib-rare-{i}', gpu='ANGLE (AMD, AMD Radeon RX 6650 XT, D3D11)', w=2560, h_px=1440, per=6.94)
    conn.commit()
    r_diff = m.build_public_report(dsn, min_contributors=10, min_sessions=30, delay_hours=24, now_ms=week_end + 25 * 3600_000)
    hw_cohorts = [x for x in r_diff['cohorts'] if x['dimension'] == 'hardware']
    assert hw_cohorts == [], f'Complementary suppression failed to prevent differencing: {hw_cohorts}'

    conn.close()
finally:
    subprocess.run(['dropdb', '--if-exists', '-f', name], check=True)

print('PASS: histograms, classification, contributor/session thresholds, 24h delay, short/loading exclusion, complementary suppression, public field allowlist')
