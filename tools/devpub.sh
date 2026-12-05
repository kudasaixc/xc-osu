#!/bin/bash
# xc-osu! dev publish (interpreter, no trimming, no compression). Output: out/dev/wwwroot
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export DOTNET_ROOT=${DOTNET_ROOT:-$HOME/.dotnet} PATH=$HOME/.dotnet:$PATH DOTNET_NOLOGO=1
cd "$ROOT/osu/osu.Web"
start=$(date +%s)
log=$(mktemp)
python3 "$ROOT/tools/portstats.py" "$ROOT/osu/osu.Web/wwwroot/launcher/build.json" || true
dotnet publish -c Release -o "$ROOT/out/dev" -p:PublishTrimmed=false -p:CompressionEnabled=false -p:WasmEmitSymbolMap=true > "$log" 2>&1
rc=$?
grep -E " error |error :|Build succeeded|failed" "$log" | sed 's/\[\/.*//' | sort -u | head -40
rm -f "$log"
if [ $rc -ne 0 ]; then echo "devpub FAILED (rc=$rc) in $(( $(date +%s) - start ))s"; exit 1; fi
cp "$ROOT"/osu/osu.Web/wwwroot/manifest.webmanifest "$ROOT"/osu/osu.Web/wwwroot/icon* "$ROOT/out/dev/wwwroot/" 2>/dev/null
python3 - "$ROOT/out/dev/wwwroot/_framework" <<'PY'
import glob, pathlib, sys
needle = 'catch(ex){Module["__emscripten_thread_crashed"]?.();throw ex}'
repl = 'catch(ex){try{const c=new BroadcastChannel("xc-worker-err");c.postMessage({message:String(ex?.message||ex),stack:String(ex?.stack||""),pthread:Module["_pthread_self"]?.()|0});c.close()}catch{}Module["__emscripten_thread_crashed"]?.();throw ex}'
for f in glob.glob(sys.argv[1] + '/dotnet.native.worker*.mjs'):
    p = pathlib.Path(f)
    s = p.read_text()
    if needle in s:
        p.write_text(s.replace(needle, repl, 1))
        print('devpub: instrumented worker crash stack in', p.name)
PY
python3 "$ROOT/tools/stamp.py" "$ROOT/out/dev/wwwroot"
echo "devpub done in $(( $(date +%s) - start ))s"
