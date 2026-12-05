#!/usr/bin/env python3
"""Real headless Chromium CDP verification of the redesigned Status page, local diagnostics,
strict opt-in network silence, consent withdrawal, diagnostic export sanitization, empty/error states,
and desktop/mobile responsive layout + screenshot capture.
Zero external Python dependencies (uses stdlib RFC6455 WebSocket + installed Chromium).
"""
import base64, hashlib, http.server, json, os, pathlib, socket, struct, subprocess, tempfile, threading, time, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
WWW = ROOT / 'osu/osu.Web/wwwroot'
BENCH_FILE = ROOT / 'server/XcOsu.Server/Content/official-benchmarks.json'
CHROME = '/home/admin/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome'
SHOT_DIR = pathlib.Path(os.environ.get('XC_SHOT_DIR', '/home/admin/.gemini/antigravity-cli/brain/299186ef-cc48-4e86-bf30-02ca0021a928'))

server_state = {'fail_community': False, 'tm_requests': [], 'clear_cache_calls': 0}


class TestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WWW), **kwargs)

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()

    def do_GET(self):
        path = self.path.split('?', 1)[0]
        if path == '/api/xc/status/benchmarks':
            data = BENCH_FILE.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'public, max-age=300')
            self.end_headers()
            self.wfile.write(data)
            return
        if path == '/api/xc/status/community-performance':
            if server_state['fail_community']:
                self.send_response(500)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(b'{"error":"simulated failure"}')
                return
            payload = json.dumps({
                'schemaVersion': 2,
                'source': 'privacy_preserving_community_telemetry',
                'status': 'insufficient_data',
                'emptyMessage': 'Not enough community data to publish reliable, privacy-preserving statistics yet.',
                'thresholds': {'minContributors': 10, 'minSessions': 30, 'publicationDelayHours': 24, 'minGameplayObservationSeconds': 30},
                'disclaimer': {'en': 'Aggregated from opt-in sessions only.', 'fr': 'Agrégé uniquement sur accord.'},
                'aggregationWindow': None,
                'cohorts': [],
            }).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(payload)
            return
        if path.startswith('/api/xc/tm'):
            server_state['tm_requests'].append(('GET', self.path))
            self.send_response(204)
            self.end_headers()
            return
        if path == '/api/v2/seasonal-backgrounds':
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"backgrounds":[]}')
            return
        if path == '/_framework/dotnet.js':
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript')
            self.end_headers()
            self.wfile.write(b'export const dotnet = { withApplicationCulture(){return this;}, withConfig(){return this;}, withResourceLoader(){return this;}, withModuleConfig(){return this;}, download(){return new Promise(()=>{});} };')
            return
        if path == '/index.html' or path == '/':
            html = (WWW / 'index.html').read_text().replace('main#[.{fingerprint}].js', 'main.js')
            data = html.encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.startswith('/api/xc/clear-engine-cache'):
            server_state['clear_cache_calls'] += 1
            self.send_response(204)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Clear-Site-Data', '"cache"')
            self.end_headers()
            return
        if self.path.startswith('/api/xc/tm'):
            ln = int(self.headers.get('Content-Length') or 0)
            body = self.rfile.read(ln) if ln else b''
            server_state['tm_requests'].append(('POST', self.path, body.decode('utf-8', 'replace')[:400]))
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"seq":1}')
            return
        self.send_response(404)
        self.end_headers()


class CDPClient:
    def __init__(self, ws_url):
        rest = ws_url.split('ws://', 1)[1]
        hostport, path = rest.split('/', 1)
        host, port = hostport.split(':')
        self.sock = socket.create_connection((host, int(port)), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode()
        req = f'GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n'
        self.sock.sendall(req.encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            buf += self.sock.recv(4096)
        assert b'101 ' in buf.split(b'\r\n', 1)[0], buf[:200]
        self.buf = buf.split(b'\r\n\r\n', 1)[1]
        self.seq = 0
        self.events = []

    def _recv_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise EOFError('WebSocket closed')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def _read_msg(self):
        while True:
            hdr = self._recv_exact(2)
            op = hdr[0] & 0x0F
            ln = hdr[1] & 0x7F
            if ln == 126: ln = struct.unpack('>H', self._recv_exact(2))[0]
            elif ln == 127: ln = struct.unpack('>Q', self._recv_exact(8))[0]
            payload = self._recv_exact(ln)
            if op == 1:
                return json.loads(payload.decode())
            if op == 8:
                raise EOFError('Close frame')

    def send(self, method, params=None):
        self.seq += 1
        mid = self.seq
        raw = json.dumps({'id': mid, 'method': method, 'params': params or {}}).encode()
        mask = os.urandom(4)
        hdr = bytearray([0x81])
        ln = len(raw)
        if ln < 126: hdr.append(0x80 | ln)
        elif ln < 65536: hdr.append(0x80 | 126); hdr.extend(struct.pack('>H', ln))
        else: hdr.append(0x80 | 127); hdr.extend(struct.pack('>Q', ln))
        hdr.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(raw))
        self.sock.sendall(bytes(hdr) + masked)
        while True:
            msg = self._read_msg()
            if msg.get('id') == mid:
                if 'error' in msg:
                    raise RuntimeError(f'CDP error on {method}: {msg["error"]}')
                return msg.get('result', {})
            self.events.append(msg)

    def eval(self, expr):
        res = self.send('Runtime.evaluate', {'expression': expr, 'awaitPromise': True, 'returnByValue': True})
        if 'exceptionDetails' in res:
            raise RuntimeError(f'JS exception: {res["exceptionDetails"]}')
        return res.get('result', {}).get('value')

    def close(self):
        try: self.sock.close()
        except Exception: pass


httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), TestHandler)
port = httpd.server_address[1]
t = threading.Thread(target=httpd.serve_forever, daemon=True)
t.start()

cdp_port = 9229
with tempfile.TemporaryDirectory(prefix='xc-chrome-test-', ignore_cleanup_errors=True) as prof:
    chrome = subprocess.Popen(
        [CHROME, '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
         '--enable-unsafe-swiftshader', f'--remote-debugging-port={cdp_port}', f'--user-data-dir={prof}',
         '--window-size=1440,900', 'about:blank'],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        ws_url = None
        for _ in range(50):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{cdp_port}/json/list', timeout=2) as r:
                    tabs = json.load(r)
                    page = next((x for x in tabs if x.get('type') == 'page'), None)
                    if page and page.get('webSocketDebuggerUrl'):
                        ws_url = page['webSocketDebuggerUrl']
                        break
            except Exception:
                time.sleep(0.2)
        assert ws_url, 'Chrome CDP did not start'

        cdp = CDPClient(ws_url)
        cdp.send('Page.enable')
        cdp.send('Network.enable')
        cdp.send('Runtime.enable')
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 1440, 'height': 900, 'deviceScaleFactor': 1, 'mobile': False})

        # Load launcher directly on Status tab
        cdp.send('Page.navigate', {'url': f'http://127.0.0.1:{port}/?tab=status'})
        time.sleep(2.5)

        # Collect browser-observed network URLs
        net_urls = [e['params']['request']['url'] for e in cdp.events if e.get('method') == 'Network.requestWillBeSent']
        assert not any('/api/xc/tm' in u for u in net_urls), f'Telemetry leaked with default OFF: {net_urls}'
        assert not any('/launcher/performance.json' in u for u in net_urls), f'Legacy performance.json still fetched: {net_urls}'
        assert not server_state['tm_requests'], f'Server saw telemetry requests while disabled: {server_state["tm_requests"]}'
        print('PASS 1: Zero telemetry network traffic when disabled (default) and zero legacy performance.json calls')

        # Inspect rendered Status page content
        check = cdp.eval("""(() => {
            const p = document.querySelector('#pane-status');
            const txt = p ? p.innerText : '';
            const toggle = document.querySelector('#st-telemetry-toggle');
            return {
                visible: p && !p.hidden,
                hasOverview: txt.includes('Overview') && txt.includes('Weighted port completion'),
                hasEngineering: txt.includes('Upstream source preservation') && txt.includes('osu!lazer'),
                hasFeatures: txt.includes('Feature matrix') && txt.includes('under validation'),
                hasLimitations: txt.includes('Known limitations') && txt.includes('Workaround'),
                hasBenchmarks: txt.includes('Official benchmarks') && txt.includes('RTX 3060 Ti'),
                hasCommunityEmpty: txt.includes('Not enough community data to publish reliable, privacy-preserving statistics yet.'),
                hasLocalLabel: txt.includes('Your device — Local diagnostics') && txt.includes('never automatically published'),
                telemetryDefaultChecked: toggle ? toggle.checked : null,
                overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
                stageOverflow: document.querySelector('.stage').scrollWidth > document.querySelector('.stage').clientWidth + 2,
            };
        })()""")
        for k, v in check.items():
            if k in ('telemetryDefaultChecked', 'overflowX', 'stageOverflow'):
                assert v is False, f'Check failed {k}={v}: {check}'
            else:
                assert v is True, f'Check failed {k}={v}: {check}'
        print('PASS 2: All Status sections, Official Benchmarks, Community Empty State, Local Diagnostics & default OFF verified')

        # Capture desktop screenshot (top overview + scrolled performance/local diagnostics)
        shot1 = cdp.send('Page.captureScreenshot', {'format': 'png'})
        (SHOT_DIR / 'status-desktop-overview.png').write_bytes(base64.b64decode(shot1['data']))

        cdp.eval("document.querySelector('#st-performance').scrollIntoView()")
        time.sleep(0.3)
        shot2 = cdp.send('Page.captureScreenshot', {'format': 'png'})
        (SHOT_DIR / 'status-desktop-performance.png').write_bytes(base64.b64decode(shot2['data']))

        cdp.eval("document.querySelector('#st-device').scrollIntoView()")
        time.sleep(0.3)
        shot3 = cdp.send('Page.captureScreenshot', {'format': 'png'})
        (SHOT_DIR / 'status-desktop-device.png').write_bytes(base64.b64decode(shot3['data']))

        # Test Layer B inspect-before-copy modal + sanitizer unit check inside browser
        san_ok = cdp.eval("""(async () => {
            document.querySelector('#st-copy-diag').click();
            await new Promise(r => setTimeout(r, 150));
            const dlg = document.querySelector('#xc-diag-export');
            const preview = dlg?.querySelector('#xc-diag-preview')?.textContent || '';
            dlg?.querySelector('[data-close]')?.click();
            const m = await import('./js/xc-diagnostics.js');
            const dirty = {
                build: 'test?token=abc123',
                gpuRenderer: 'Test GPU bearer SuperSecretToken999 user@example.com 192.168.1.50',
                password: 'leaked-password',
                access_token: 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
                username: 'SecretUser',
                email: 'me@example.com',
                cookie: 'session=xyz',
                sid: '1234',
                browser: 'Chrome 131',
            };
            const clean = JSON.stringify(m.sanitizeDiagnosticReport(dirty));
            return {
                modalOpened: !!dlg && preview.includes('xc-osu! Local Device Diagnostics'),
                strippedAll: !clean.includes('SuperSecretToken999') && !clean.includes('user@example.com')
                    && !clean.includes('192.168.1.50') && !clean.includes('leaked-password')
                    && !clean.includes('eyJhbGci') && !clean.includes('SecretUser') && !clean.includes('abc123'),
            };
        })()""")
        assert san_ok['modalOpened'] and san_ok['strippedAll'], san_ok
        print('PASS 3: Local diagnostics inspect-before-export modal & strict sanitizer verified')

        # Test consent opt-in + immediate withdrawal + outbox wipe
        consent_ok = cdp.eval("""(async () => {
            const { startTelemetry } = await import('./js/xc-telemetry.js');
            // Seed fake stale outbox & legacy iid
            localStorage.setItem('xc.tm.v1.stale', '{"sid":"stale","items":[]}');
            localStorage.setItem('xc.tm.iid', 'legacy-id');
            // Start with telemetry OFF -> must wipe outbox and NOT touch log.on
            let listenerCalled = false;
            startTelemetry({ telemetry: false }, 'test', { on() { listenerCalled = true; } });
            const wipedOff = !localStorage.getItem('xc.tm.v1.stale') && !localStorage.getItem('xc.tm.iid');

            // Toggle ON via UI -> persists explicit opt-in
            const tog = document.querySelector('#st-telemetry-toggle');
            tog.checked = true; tog.dispatchEvent(new Event('change'));
            const savedOn = JSON.parse(localStorage.getItem('xc.launcher.v1') || '{}');

            // Toggle OFF via UI -> immediately stops and clears
            localStorage.setItem('xc.tm.v1.pending', '{"sid":"p","items":[]}');
            tog.checked = false; tog.dispatchEvent(new Event('change'));
            const savedOff = JSON.parse(localStorage.getItem('xc.launcher.v1') || '{}');
            const wipedWithdraw = !localStorage.getItem('xc.tm.v1.pending');
            return { listenerCalled, wipedOff, optedIn: savedOn.telemetry === true && savedOn.telemetryConsentExplicit === true, optedOut: savedOff.telemetry === false, wipedWithdraw };
        })()""")
        assert not consent_ok['listenerCalled'] and consent_ok['wipedOff'] and consent_ok['optedIn'] and consent_ok['optedOut'] and consent_ok['wipedWithdraw'], consent_ok
        assert not server_state['tm_requests'], f'Unexpected telemetry request during opt-out check: {server_state["tm_requests"]}'
        print('PASS 4: Opt-in consent & immediate withdrawal outbox clearing verified')

        # Test failed backend request handling (500 on community-performance)
        server_state['fail_community'] = True
        cdp.eval("document.querySelector('#st-comm-wl').value = 'menu'; document.querySelector('#st-comm-wl').dispatchEvent(new Event('change'));")
        time.sleep(0.5)
        err_txt = cdp.eval("document.querySelector('#ln-performance').innerText")
        assert 'temporarily unavailable' in err_txt.lower(), err_txt
        server_state['fail_community'] = False
        print('PASS 5: Graceful error state on failed backend community-performance request')

        # Test responsive mobile viewport (390x844) + screenshot
        cdp.send('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 2, 'mobile': True})
        cdp.eval("document.querySelector('.stage').scrollTop = 0")
        time.sleep(0.4)
        mob = cdp.eval("({ overflowX: document.documentElement.scrollWidth > window.innerWidth + 2, stageOverflow: document.querySelector('.stage').scrollWidth > document.querySelector('.stage').clientWidth + 2 })")
        assert not mob['overflowX'] and not mob['stageOverflow'], f'Mobile overflow detected: {mob}'
        shot4 = cdp.send('Page.captureScreenshot', {'format': 'png'})
        (SHOT_DIR / 'status-mobile-overview.png').write_bytes(base64.b64decode(shot4['data']))
        print('PASS 6: Responsive mobile (390x844) verified with zero overflow + screenshots captured')

        # Test Wipe engine data button: clears WASM/engine Cache Storage + calls Clear-Site-Data + sets reload flag while keeping game data & options
        cdp.send('Emulation.clearDeviceMetricsOverride')
        seed_res = cdp.eval("""(async () => {
            const put = async (name, url, body) => { const c = await caches.open(name); await c.put(url, new Response(body)); };
            await put('xc-respack-v1', '/_framework/osu.Game.Resources.test.xcpack', 'XCRP');
            await put('xc-big-assets-v1', '/_framework/osu.Game.Resources.test.wasm', 'wasm');
            await put('dotnet-resources/', '/_framework/interp_pgo', 'pgo');
            await put('misc-cache', '/_framework/extra.wasm', 'wasm');
            await put('misc-cache', '/other/keep.txt', 'keep');
            await new Promise((res, rej) => {
                const r = indexedDB.open('/xc', 21);
                r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('FILE_DATA')) r.result.createObjectStore('FILE_DATA'); };
                r.onsuccess = () => {
                    const db = r.result, tx = db.transaction('FILE_DATA', 'readwrite');
                    tx.objectStore('FILE_DATA').put({ keep: true }, '/xc/keep');
                    tx.oncomplete = () => { db.close(); res(); };
                    tx.onerror = () => rej(tx.error);
                };
                r.onerror = () => rej(r.error);
            });
            document.querySelector('#tab-options').click();
            document.querySelector('#ln-data').open = true;
            // First test Cancel: nothing should be deleted
            window.confirm = () => false;
            document.querySelector('#ln-wipe-engine').click();
            await new Promise(r => setTimeout(r, 150));
            const afterCancel = await caches.keys();
            return { btnText: document.querySelector('#ln-wipe-engine')?.textContent, afterCancel };
        })()""")
        assert seed_res['btnText'] == 'Wipe engine data', seed_res
        assert set(['xc-respack-v1', 'xc-big-assets-v1', 'dotnet-resources/', 'misc-cache']).issubset(set(seed_res['afterCancel'])), seed_res
        assert server_state['clear_cache_calls'] == 0

        # Now accept confirmation: triggers wipe + Clear-Site-Data + location.reload()
        cdp.eval("window.confirm = () => true; document.querySelector('#ln-wipe-engine').click();")
        time.sleep(2.0)
        after_wipe = cdp.eval("""(async () => {
            const names = await caches.keys();
            let miscUrls = [];
            if (names.includes('misc-cache')) {
                const c = await caches.open('misc-cache');
                miscUrls = (await c.keys()).map(r => new URL(r.url).pathname);
            }
            const idbKept = await new Promise((res) => {
                const r = indexedDB.open('/xc', 21);
                r.onsuccess = () => {
                    const db = r.result, tx = db.transaction('FILE_DATA', 'readonly');
                    const g = tx.objectStore('FILE_DATA').get('/xc/keep');
                    g.onsuccess = () => { db.close(); res(!!g.result?.keep); };
                    g.onerror = () => { db.close(); res(false); };
                };
                r.onerror = () => res(false);
            });
            const optsKept = !!localStorage.getItem('xc.launcher.v1');
            const reloadFlagLeft = sessionStorage.getItem('xc.reloadEngine');
            const { xcLog } = await import('./js/xc-log.js');
            const loggedForceReload = xcLog.lines.some(l => l.text.includes('engine cache wiped'));
            return { names, miscUrls, idbKept, optsKept, reloadFlagLeft, loggedForceReload };
        })()""")
        assert server_state['clear_cache_calls'] == 1, server_state
        for gone in ('xc-respack-v1', 'xc-big-assets-v1', 'dotnet-resources/'):
            assert gone not in after_wipe['names'], f'{gone} survived wipe: {after_wipe}'
        assert '/_framework/extra.wasm' not in after_wipe['miscUrls'], after_wipe
        assert '/other/keep.txt' in after_wipe['miscUrls'], after_wipe
        assert after_wipe['idbKept'] is True, f'IndexedDB game data was wiped unexpectedly! {after_wipe}'
        assert after_wipe['optsKept'] is True, f'Launcher options were wiped unexpectedly! {after_wipe}'
        assert after_wipe['reloadFlagLeft'] is None, f'xc.reloadEngine not consumed on reload: {after_wipe}'
        assert after_wipe['loggedForceReload'] is True, f'main.js did not log forced engine reload: {after_wipe}'
        print('PASS 7: Wipe engine data clears all WASM/engine caches, calls Clear-Site-Data, forces reload, and keeps game data & options')

        cdp.close()
    finally:
        chrome.terminate()
        try: chrome.wait(timeout=5)
        except subprocess.TimeoutExpired: chrome.kill()
httpd.shutdown()
print('ALL BROWSER STATUS & PRIVACY TESTS PASSED!')
