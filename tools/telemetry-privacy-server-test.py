#!/usr/bin/env python3
"""End-to-end backend security, privacy, retention, aggregation & admin authorization test suite."""
import base64, datetime, hashlib, hmac, json, os, pathlib, struct, subprocess, tempfile, time, urllib.error, urllib.request, uuid
import psycopg2

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 5193
BASE = f'http://127.0.0.1:{PORT}'


def totp_code(secret_b32: str) -> str:
    pad = '=' * ((8 - len(secret_b32) % 8) % 8)
    key = base64.b32decode(secret_b32.upper() + pad)
    step = int(time.time()) // 30
    msg = struct.pack('>Q', step)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    off = digest[-1] & 0x0F
    code = (struct.unpack('>I', digest[off:off + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f'{code:06d}'


def req(path, body=None, token=None, headers=None, method=None):
    hdrs = dict(headers or {})
    if body is not None and 'Content-Type' not in hdrs:
        hdrs['Content-Type'] = 'application/json'
    if token:
        hdrs['Authorization'] = 'Bearer ' + token
    data = None if body is None else (body.encode() if isinstance(body, str) else json.dumps(body).encode())
    r = urllib.request.Request(BASE + path, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            raw = resp.read()
            return resp.status, dict(resp.headers), json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: parsed = json.loads(raw) if raw else None
        except Exception: parsed = raw.decode('utf-8', 'replace')
        return e.code, dict(e.headers), parsed


db_name = 'xc_tm_test_' + uuid.uuid4().hex
dsn = f'dbname={db_name} host=/var/run/postgresql'
subprocess.run(['createdb', '-T', 'template0', '-E', 'UTF8', '--lc-collate=C', '--lc-ctype=C', db_name], check=True)

try:
    with tempfile.TemporaryDirectory(prefix='xc-tm-priv-test-') as tmp:
        env = dict(
            os.environ,
            DataDirectory=tmp,
            Urls=BASE,
            AccountMail__Enabled='false',
            Database__ConnectionString=f'Host=/var/run/postgresql;Database={db_name}',
            Telemetry__RetentionDays='30',
            Telemetry__MinContributors='10',
            Telemetry__MinSessions='30',
            Telemetry__PublicationDelayHours='24',
            Telemetry__MaxBatchesPerSessionPerMinute='10',
        )
        dll = str(ROOT / 'server/XcOsu.Server/bin/Debug/net10.0/xc-osu-server.dll')
        with open(tmp + '/server.log', 'w') as logf:
            proc = subprocess.Popen(['/home/admin/.dotnet/dotnet', dll], env=env, stdout=logf, stderr=logf)
            try:
                for _ in range(60):
                    if proc.poll() is not None:
                        raise RuntimeError(pathlib.Path(tmp + '/server.log').read_text()[-4000:])
                    try:
                        if req('/api/xc/health')[0] == 200:
                            break
                    except OSError:
                        time.sleep(0.2)
                else:
                    raise RuntimeError('Server did not start in time')

                # 1. Public benchmarks endpoint: strict structure + public cache header
                st, hdrs, bench = req('/api/xc/status/benchmarks')
                assert st == 200 and bench['source'] == 'official_developer_benchmark', (st, bench)
                assert len(bench['benchmarks']) >= 3
                assert 'public' in hdrs.get('Cache-Control', '').lower(), hdrs
                print('PASS 1: Public official benchmarks endpoint & Cache-Control')

                # 2. Public community-performance endpoint: empty state + anti-enumeration filter validation
                st, hdrs, comm = req('/api/xc/status/community-performance')
                assert st == 200 and comm['status'] == 'insufficient_data', (st, comm)
                assert comm['emptyMessage'] == 'Not enough community data to publish reliable, privacy-preserving statistics yet.'
                assert comm['cohorts'] == []
                assert 'suppressed' not in json.dumps(comm).lower()
                # Reject arbitrary/debug/combinatorial filter params
                for bad_qs in ['?gpu=RTX', '?build=abc', '?debug=1', '?includeSuppressed=true', '?workload=invalid', '?dimension=browser']:
                    st_b, _, _ = req('/api/xc/status/community-performance' + bad_qs)
                    assert st_b == 400, f'Expected 400 for {bad_qs}, got {st_b}'
                print('PASS 2: Public community performance empty state & anti-enumeration query rejection')

                # 3. Admin endpoints: strict server-side auth (anon 404, non-admin 404, admin w/o 2FA 403, admin w/ 2FA 200 + no-store)
                admin_paths = [
                    '/api/xc/admin/telemetry/overview',
                    '/api/xc/admin/telemetry/builds',
                    '/api/xc/admin/telemetry/hardware',
                    '/api/xc/admin/telemetry/cohorts',
                    '/api/xc/admin/telemetry/errors',
                ]
                for p in admin_paths:
                    st, hdrs, _ = req(p)
                    assert st == 404, f'Anon got {st} on {p}'
                    assert 'no-store' in hdrs.get('Cache-Control', '').lower(), (p, hdrs)
                assert req('/api/xc/admin/telemetry/aggregate', {}, method='POST')[0] == 404
                assert req('/api/xc/admin/telemetry/purge', {}, method='POST')[0] == 404

                # Register regular user & operator user (distinct strong passwords)
                r1 = req('/users', {'user[username]': 'PlayerOne', 'user[user_email]': 'one@example.invalid', 'user[password]': 'xc-alpha-pw-948271-unique'})
                assert r1[0] == 200, r1
                r2 = req('/users', {'user[username]': 'PlayerTwo', 'user[user_email]': 'two@example.invalid', 'user[password]': 'xc-beta-pw-736194-unique'})
                assert r2[0] == 200, r2
                reg_tok = req('/oauth/token', {'grant_type': 'password', 'username': 'PlayerOne', 'password': 'xc-alpha-pw-948271-unique'})[2]['access_token']
                adm_tok = req('/oauth/token', {'grant_type': 'password', 'username': 'PlayerTwo', 'password': 'xc-beta-pw-736194-unique'})[2]['access_token']

                for p in admin_paths:
                    assert req(p, token=reg_tok)[0] == 404, f'Regular user reached {p}'

                # Promote PlayerTwo via local operator command (no 2FA yet -> must get 403!)
                conn = psycopg2.connect(dsn)
                conn.autocommit = True
                cur = conn.cursor()
                cur.execute("SELECT id FROM users WHERE username = 'PlayerTwo'")
                adm_id = cur.fetchone()[0]
                subprocess.run(['/home/admin/.dotnet/dotnet', dll, 'grant-admin', str(adm_id)], env=env, check=True)

                for p in admin_paths:
                    st, hdrs, _ = req(p, token=adm_tok)
                    assert st == 403, f'Admin without 2FA got {st} on {p}'
                    assert 'no-store' in hdrs.get('Cache-Control', '').lower()

                # Enable 2FA on PlayerTwo, sign in again, verify unverified session gets 403, then verify TOTP -> 200!
                st, _, setup = req('/api/xc/account/2fa/setup', {'password': 'xc-beta-pw-736194-unique'}, token=adm_tok, method='POST')
                assert st == 200 and setup['secret'], (st, setup)
                secret = setup['secret']
                assert req('/api/xc/account/2fa/enable', {'code': totp_code(secret)}, token=adm_tok, method='POST')[0] == 204
                adm_tok2 = req('/oauth/token', {'grant_type': 'password', 'username': 'PlayerTwo', 'password': 'xc-beta-pw-736194-unique'})[2]['access_token']
                assert req('/api/xc/admin/telemetry/overview', token=adm_tok2)[0] == 403, 'Unverified 2FA session allowed!'
                # Wait for next TOTP step if same code was just used on enable
                code2 = totp_code(secret)
                st_v, _, _ = req('/api/v2/session/verify', {'verification_key': code2}, token=adm_tok2, method='POST')
                if st_v == 422:
                    # Update totp_last_step back by 1 in throwaway test DB so we don't sleep 30s
                    cur.execute("UPDATE users SET totp_last_step = totp_last_step - 1 WHERE id = %s", (adm_id,))
                    conn.commit()
                    st_v, _, _ = req('/api/v2/session/verify', {'verification_key': totp_code(secret)}, token=adm_tok2, method='POST')
                assert st_v == 204, f'TOTP verify failed: {st_v}'

                for p in admin_paths:
                    st, hdrs, data = req(p, token=adm_tok2)
                    assert st == 200 and data is not None, (p, st, data)
                    assert 'no-store' in hdrs.get('Cache-Control', '').lower(), (p, hdrs)

                # Verify audit log recorded admin telemetry access
                cur.execute("SELECT COUNT(*) FROM audit_log WHERE action = 'telemetry.admin_overview' AND actor_id = %s", (adm_id,))
                assert cur.fetchone()[0] >= 1, 'Admin telemetry access not audited'
                print('PASS 3: Strict admin 2FA auth, cache isolation (no-store), and audit logging')

                # 4. Ingestion validation, data minimization (UA/battery stripped), invalid windows dropped, flood protection (429)
                with urllib.request.urlopen(BASE + '/api/xc/tm/session') as r:
                    tm_cookie = r.headers['Set-Cookie'].split(';')[0]
                tm_hdrs = {'Content-Type': 'text/plain', 'Cookie': tm_cookie, 'Origin': BASE}
                sid = str(uuid.uuid4())
                valid_win = {
                    'q': 1, 'k': 'w', 'at': int(time.time() * 1000), 'dur': 10000, 'per': 16.67, 'scr': 'Player', 'play': 1,
                    'js': {'hidden': 0, 'bat': {'charging': 1, 'level': 88}},
                    'th': {'draw': {'n': 600, 'pres': 590, 'is': 10000, 'im': 19.5, 'late': 2, 'empty': 10, 'ih': [0]*14 + [600]}, 'update': {'n': 2400, 'wm': 1.2, 'wh': [2400]}},
                }
                bad_win = {
                    'q': 2, 'k': 'w', 'at': int(time.time() * 1000), 'dur': -500, 'per': 16.67, 'scr': 'Player', 'play': 1,
                    'th': {'draw': {'n': 100, 'is': -5, 'ih': [-1]}},
                }
                batch = {
                    'sid': sid, 'iid': 'should-never-be-stored',
                    'meta': {
                        'build': 'pacing1:testbuild', 'channel': 'aot',
                        'hw': {'gpu': 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti (0x00002489) Direct3D11, D3D11)', 'browser': 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'cores': 12, 'ram': 32, 'width': 2560, 'height': 1440, 'dpr': 1},
                        'options': {'frameSync': 'game', 'renderScale': 100, 'server': 'https://private.example.invalid/?token=secret'},
                    },
                    'items': [valid_win, bad_win],
                }
                st, hdrs, res = req('/api/xc/tm', batch, headers=tm_hdrs, method='POST')
                assert st == 200 and res['seq'] == 2, (st, res)
                assert 'no-store' in hdrs.get('Cache-Control', '').lower()

                cur.execute("SELECT iid, browser, browser_family, gpu_category, resolution_bucket, contributor_bucket, info FROM tm_sessions WHERE sid = %s", (sid,))
                iid, br, brf, gc, rb, cb, info = cur.fetchone()
                assert iid is None, 'iid must stay NULL'
                assert br == 'Edge 131' and brf == 'Chromium', (br, brf)
                assert gc == 'nvidia_dedicated' and rb == '1080p_to_1440p', (gc, rb)
                assert cb is not None and '127.0.0.1' not in cb, f'Bad contributor bucket: {cb}'
                assert 'private.example.invalid' not in info and 'Mozilla/5.0' not in info, f'Meta not minimized: {info}'
                cur.execute("SELECT COUNT(*), string_agg(data, '') FROM tm_windows WHERE sid = %s", (sid,))
                wcnt, wdata = cur.fetchone()
                assert wcnt == 1, f'Expected 1 valid window (bad window dropped), got {wcnt}'
                assert '"bat"' not in wdata, 'Battery info was not stripped!'

                # Flood protection: exceed MaxBatchesPerSessionPerMinute=10
                got_429 = False
                for i in range(15):
                    st_f, _, _ = req('/api/xc/tm', {'sid': sid, 'items': []}, headers=tm_hdrs, method='POST')
                    if st_f == 429:
                        got_429 = True
                        break
                assert got_429, 'Per-session telemetry flood protection did not trigger 429!'
                print('PASS 4: Ingestion minimization (no UA/battery/server/iid), malformed window drop, flood 429')

                # 5. Seed closed week (>24h ago) with 12 distinct contributors & 32 qualifying sessions -> run admin aggregate -> verify public DTO allowlist!
                old_week_start = int((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=14)).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)
                # Snap to Monday of that week
                dt_old = datetime.datetime.fromtimestamp(old_week_start / 1000, tz=datetime.timezone.utc)
                old_monday = int((dt_old - datetime.timedelta(days=dt_old.weekday())).timestamp() * 1000)
                w_ts = old_monday + 7200_000
                for i in range(32):
                    s_id = f'00000000-0000-4000-8000-{i:012d}'
                    cb_val = f'2026-W01:contrib{i % 12:02d}'
                    cur.execute("""
                        INSERT INTO tm_sessions (sid, iid, first_seen, last_seen, build, channel, gpu, gpu_category, resolution_bucket, refresh_bucket, browser, browser_family, renderer_backend, hw_accel_failed, contributor_bucket, info)
                        VALUES (%s, NULL, %s, %s, 'pacing1:bench', 'aot', 'NVIDIA GeForce RTX 3060 Ti', 'nvidia_dedicated', '1080p_to_1440p', 'above_165hz', 'Chrome 131', 'Chromium', 'ANGLE D3D11', 0, %s, '{}')
                    """, (s_id, w_ts, w_ts + 40000, cb_val))
                    for j in range(3):
                        win_obj = {
                            'dur': 10000, 'per': 2.78, 'scr': 'Player', 'play': 1, 'js': {'hidden': 0},
                            'th': {'draw': {'n': 3580, 'pres': 2800, 'is': 10000.0, 'im': 12.0, 'late': 10, 'empty': 780, 'ih': [0,0,0,0,3500,80]}, 'update': {'n': 3500, 'wm': 3.5, 'wh': [0,0,0,0,3500]}},
                        }
                        cur.execute("INSERT INTO tm_windows (sid, at, scr, ov, play, hidden, data) VALUES (%s, %s, 'Player', '', 1, 0, %s)",
                                    (s_id, w_ts + j * 10000, json.dumps(win_obj)))
                # Also insert an expired >45-day session + expired salt to test retention purge!
                expired_ts = int((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=40)).timestamp() * 1000)
                cur.execute("INSERT INTO tm_sessions (sid, first_seen, last_seen, build) VALUES ('eeeeeeee-0000-4000-8000-000000000001', %s, %s, 'old')", (expired_ts, expired_ts))
                cur.execute("INSERT INTO tm_windows (sid, at, data) VALUES ('eeeeeeee-0000-4000-8000-000000000001', %s, '{}')", (expired_ts,))
                cur.execute("INSERT INTO tm_window_salts (window_id, secret_hex, closes_at) VALUES ('2020-W01', '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', %s)", (expired_ts,))
                conn.commit()

                # Trigger aggregation as verified 2FA admin
                st, _, agg_res = req('/api/xc/admin/telemetry/aggregate', {}, token=adm_tok2, method='POST')
                assert st == 200 and agg_res['publishedCohorts'] >= 1, (st, agg_res)

                # Query fresh public endpoint (different filter key so we bypass earlier 5m cache for 'all:all')
                st, hdrs, pub_hw = req('/api/xc/status/community-performance?workload=gameplay&dimension=hardware')
                assert st == 200 and pub_hw['status'] == 'published', (st, pub_hw)
                assert len(pub_hw['cohorts']) == 1
                coh = pub_hw['cohorts'][0]
                assert coh['category'] == 'nvidia_dedicated' and coh['sampleSizeRange'] == '30–49'
                pub_dump = json.dumps(pub_hw)
                for forbidden in ['RTX 3060 Ti', 'contrib00', 'pacing1:bench', '00000000-0000', '"32"', 'suppressed']:
                    assert forbidden not in pub_dump, f'Leaked private field in public API: {forbidden}'
                print('PASS 5: Aggregation publication, strict public allowlist & zero leakage')

                # 6. Trigger retention purge and verify >30d raw telemetry & expired salts are genuinely deleted!
                st, _, purge_res = req('/api/xc/admin/telemetry/purge', {}, token=adm_tok2, method='POST')
                assert st == 200 and purge_res['rawRowsDeleted'] >= 2 and purge_res['expiredSaltsDeleted'] >= 1, (st, purge_res)
                cur.execute("SELECT COUNT(*) FROM tm_sessions WHERE sid = 'eeeeeeee-0000-4000-8000-000000000001'")
                assert cur.fetchone()[0] == 0, 'Expired session was NOT deleted!'
                cur.execute("SELECT COUNT(*) FROM tm_window_salts WHERE window_id = '2020-W01'")
                assert cur.fetchone()[0] == 0, 'Expired ephemeral salt was NOT deleted!'
                print('PASS 6: Configurable 30-day retention purge deletes expired raw rows & ephemeral salts')

                # 7. Verify admin overview/builds/hardware/cohorts return rich Layer C data
                st, _, ov = req('/api/xc/admin/telemetry/overview', token=adm_tok2)
                assert st == 200 and ov['policy']['retentionDays'] == 30 and len(ov['recentJobs']) >= 2
                st, _, hw_rep = req('/api/xc/admin/telemetry/hardware?workload=gameplay', token=adm_tok2)
                assert st == 200 and hw_rep['total'] >= 1
                st, _, coh_rep = req('/api/xc/admin/telemetry/cohorts', token=adm_tok2)
                assert st == 200 and coh_rep['total'] >= 1
                print('PASS 7: Private Layer C admin telemetry endpoints return full diagnostics')

                # 8. Verify Clear-Site-Data engine cache wipe endpoint (same-origin 204, cross-origin 403)
                st_no, _, _ = req('/api/xc/clear-engine-cache', method='POST')
                assert st_no == 403, f'Expected 403 without Origin, got {st_no}'
                st_bad, _, _ = req('/api/xc/clear-engine-cache', headers={'Origin': 'https://evil.example'}, method='POST')
                assert st_bad == 403, f'Expected 403 for foreign Origin, got {st_bad}'
                st_ok, hdrs_ok, _ = req('/api/xc/clear-engine-cache', headers={'Origin': BASE}, method='POST')
                hdrs_l = {k.lower(): v for k, v in hdrs_ok.items()}
                assert st_ok == 204, f'Expected 204 for same-origin clear-engine-cache, got {st_ok}'
                assert hdrs_l.get('clear-site-data') == '"cache"', f'Unexpected Clear-Site-Data header: {hdrs_l}'
                assert 'no-store' in hdrs_l.get('cache-control', ''), f'Expected no-store Cache-Control: {hdrs_l}'
                print('PASS 8: Clear-Site-Data: "cache" endpoint enforces same-origin & no-store')

                conn.close()
                print('ALL BACKEND TELEMETRY PRIVACY & SECURITY TESTS PASSED!')
            finally:
                proc.terminate()
                try: proc.wait(timeout=10)
                except subprocess.TimeoutExpired: proc.kill(); proc.wait()
finally:
    subprocess.run(['dropdb', '--if-exists', '-f', db_name], check=True)
