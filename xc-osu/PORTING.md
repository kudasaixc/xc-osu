# xc-osu! port web d'osu!lazer (code original): notes de travail

Sources: /var/www/osu/osu (lazer bb37f05418), /var/www/osu/osu-framework (tag 2026.1030.0)
Toolchain: ~/.dotnet (SDK 10.0.403, workloads wasm-tools, wasm-experimental). env: DOTNET_ROOT=$HOME/.dotnet PATH=$HOME/.dotnet:$PATH
Test harness: /var/www/osu/tools/shot.mjs (playwright + chromium-1248 swiftshader)

## Architecture cible
- Thread UI navigateur = DrawThread d'osu-framework (rAF), contexte WebGL2 via emscripten (DllImport -> libGL emscripten, glue C).
- Update/Audio threads = threads .NET (WasmEnableThreads, COOP/COEP requis).
- osuTK GL (ES30) remplacé par une classe GL statique DllImport (même API) -> GLRenderer d'origine inchangé.
- Shaders: libveldrid-spirv (shaderc+SPIRV-Cross) compilé en wasm + cache pré-rempli.
- Audio: backend Web Audio (remplace BASS), temps extrapolé côté C#.
- Realm: shim API-compatible (namespace Realms) en mémoire + persistance IndexedDB/OPFS.
- Storage: OPFS / IndexedDB.
- Tablette: ITabletHandler basé Pointer Events (pen) + WebHID optionnel.
- Serveur: API v2 lazer-compatible (ASP.NET Core) + spectator (SignalR), hébergé ici.
- Beatmaps / osu!direct: miroirs (catboy.best, nerinyan, osu.direct).
- Branding: "xc-osu!" partout, crédits xc softworks (kudasaixc).

## Statut
- [x] PoC WebGL2 depuis C# wasm (poc/GlPoc)
- [x] PoC MT: rendu sur JSWebWorker (reflection RunAsync) + OffscreenCanvas transféré via MAIN_THREAD_ASYNC_EM_ASM + GL.registerContext ; update thread séparé. NB: le thread UI navigateur ne peut PAS exécuter de C# en MT (.NET 10).
- [x] Audio: xcbass (API BASS/BASS_FX/BASSmix en C, décodeurs dr_*/stb_vorbis, tempo signalsmith) -> ring float partagé -> AudioWorklet. Build: native/xcbass/build.sh
- [x] Realm: realm-core d'origine compilé wasm+pthreads (native/build-realm.sh, `ninja realm-wrappers`, merge.mri). Patches IN PLACE dans realm-core: util/xcvfs.{hpp,cpp} (image mémoire cohérente par inode pour read/write/mmap, flock in-process), file.cpp/file_mapper.cpp via XCSYS(), external_commit_helper emscripten threadé, scheduler générique, DB fichier (pas in-memory).
- [x] Gardes navigateur (RuntimeInfo.IsBrowser): GC latency, PreloadBass, UnixNativeSleep, hard links, HttpClientHandler, hubs SignalR (version hash/session en query), websocket notifications (access_token en query).
- [x] Décodage d'images natif : stb_image (module StbiSharp `stbi`) compilé wasm+SIMD -> Native/stbi.a (native/stbi/build.sh). Sans lui tout passait par ImageSharp interprété (lent + GC = saccades des overlays).
- [x] MD5 managé (osu.Framework/Extensions/XcMd5.cs) : .NET navigateur n'a pas de provider MD5 ; utilisé si RuntimeInfo.IsBrowser.
- [x] Callbacks natif->managé avec structs par valeur (StringValue, NativeException, Schema de realm) : le générateur .NET passe `&argN` au lieu de `argN` -> tools/fix-pinvoke-structs.py lancé par la cible XcFixPInvokeStructArgs (AfterTargets=_GenerateManagedToNative). Symptôme sinon : assertion interp.c:2393 (has_resume_state) ou blocage dans Realm.GetInstance.
- [x] xcvfs::posix_fallocate : REALM_HAVE_POSIX_FALLOCATE=1 sous emscripten et File::prealloc appelait ::posix_fallocate en direct -> l'image cohérente restait à 0 octet -> boucle infinie dans DB::open (fichier .lock "vide"). Banc de test rapide : native/realm-test/run.sh (realm-core sous node, ~10 s).
- [x] Logs : Logger -> console navigateur (Important+ ; tout avec `?log` dans l'URL, + trace realm-core).
- [x] Program.cs ne dispose plus l'hôte (CanExit=false masquait la vraie exception sous "Exit must be called before the GameHost is disposed").
- [x] Branding: GAME_NAME, intro, footer réglages, SupporterDisplay, logo menu (osu.Web/Resources/Textures/Menu/logo.png via CreateOverrideResourceStores), chaînes anglaises + regex sur traductions (ResourceManagerLocalisationStore.Branding).

## Rulesets taiko / catch / mania (2026-11-16)
- Client : osu.Web référence les 4 rulesets (ProjectReference + `_XcAotKeep` + RunClassConstructor dans Program.cs, sinon le trimmer/la découverte par assembly les perd). XcSupportedModes (filtre osu-only) supprimé.
- Beatmaps importées avant : rangées en osu! (pas de ruleset pour les reconnaître). `BackgroundDataStoreProcessor.repairMisdetectedRulesets()` (navigateur, une fois, marqueur `xc-ruleset-repair-v1`) relit `Mode:` dans chaque .osu et remet StarRating/objets à -1 -> recalcul de fond.
- Serveur : `Performance.RULESETS` = les 4 ; LegacyBeatmapDecoder sans RulesetStore rend `unsupported-N` -> remappé sur `Performance.Ruleset(OnlineID)`. Converts : seul le mode 0 se convertit ; `mode_int`/`max_combo` du miroir décrivent le mode source (max_combo ignoré pour un convert). Submit refuse mode≠ruleset si mode≠0.
- Médailles par mode : ids `100 + m*20 + offset` (pass 1-8★ 0-7, FC 8-15, paliers de notes 16-19). Piège : `Medals.ALL = build()` est initialisé avant les champs déclarés plus bas -> build() ne lit aucun champ statique.
- Vérificateur de replays : ruleset = 1er octet de l'.osr (`VerificationScene.PlayedRuleset`), backlog `ruleset_id BETWEEN 0 AND 3`.
- Quick play / ranked play restent osu-only (comme upstream).
- Site : `modeName` = osu!/osu!taiko/osu!catch/osu!mania, `modeIcon` (SVG), stats de diff par mode (`diffStats` : Keys en mania, OD/HP seuls en taiko), libellés de notes par mode (`MODE_HIT_LABELS`).

## Serveur xc-osu! (/var/www/osu/server/XcOsu.Server)
- ASP.NET Core net10 référençant osu.Game + les 4 rulesets (Osu/Taiko/Catch/Mania ; modèles Newtonsoft/MessagePack d'origine, pp via les calculateurs d'osu!).
- SQLite /var/lib/xc-osu/xc-osu.db, cache .osu dans /var/lib/xc-osu/osu-files, replays .osr (enregistrés via spectator) dans /var/lib/xc-osu/replays.
- Endpoints: /oauth/token, POST /users, /api/v2/* (me, users, beatmaps, beatmapsets/search via miroirs, download proxy, solo scores + pp, leaderboards, rankings, chat, friends/blocks, favourites, rooms/playlists, news...), /notifications (ws chat), /signalr/{spectator,multiplayer,metadata}.
- Online complet (2026-11-10) : medals (Services/Medals.cs) + notifications live, commentaires/votes, tags de beatmap (Services/Tags.cs), scores épinglés, recent_activity, rank history (snapshot quotidien), daily challenge (Services/DailyChallenge.cs : salle playlists quotidienne, streaks, top 10%/50%), quick play + ranked play (Services/Matchmaking.cs : file, invitations, stages, cartes, Elo dans matchmaking_ratings), salons de chat par room, teams (/api/xc/teams*), avatars/covers/flags servis par le serveur (/api/xc/avatar|cover|team-flag), page de compte /api/xc/settings (Assets/settings.html).
- Pièges : les propriétés setter-only d'APIUser (rank_history, playstyle) ne sont jamais sérialisées -> injectées à la main (Endpoints.fullJson). SoloScoreInfo.BeatmapSet ne doit jamais être assigné quand Beatmap est null (exception).
- Miroirs: catboy.best (User-Agent obligatoire) -> osu.direct -> nerinyan pour sets/maps/téléchargements.
- Recherche du listing (Services/BeatmapSearch.cs, 2026-11-10) : osu.direct (Meilisearch : `sort=champ:asc|desc`, amount<=100, offset, UN seul `status` et `mode` ; genre/langue/extras ignorés) ; catboy en secours (ignore le tri, résultats lointains). Un flux par statut (Has leaderboard = 1,2,3,4) fusionnés sur la clé de tri, curseur `cursor[offsets]=a.b.c.d`. Syntaxe osu-web (ar>9 stars>=6 length<3m keys=7 status= creator= "phrase" ranked=2020…) parsée et filtrée localement ; tous les mots doivent matcher (tolérance fautes à la Meili) et un flux s'arrête quand une page du miroir a <5 vraies correspondances (Meili retire des mots sinon). Limite osu.direct 120/min, burst 25/5s : max 6 appels/recherche, pause sur 429/remaining=0, cache mémoire 5 min. Le listing n'envoie plus related_tags par set (pages de ~1 Mo -> ~200 Ko).
- Test E2E isolé : instance sur 127.0.0.1:5081 avec DataDirectory dans un dossier temporaire, scripts HTTP python + client SignalR C# (MessagePack + SignalRUnionWorkaroundResolver) qui joue quick/ranked play.
- Le JSON serveur ignore les ShouldSerialize* de SoloScoreInfo (id, user, pp...) via Api/Json.cs ServerContractResolver.
- Déploiement: `dotnet publish -c Release -o /var/www/osu/server/publish` puis `sudo systemctl restart xc-osu-server` (port 127.0.0.1:5080).
- Apache (`/etc/apache2/sites-available/osu-le-ssl.conf`) : DocumentRoot /var/www/osu/site (le jeu publié), COOP/COEP, fichiers .br/.gz pré-compressés, proxy /api /oauth /users /notifications /signalr (upgrade=websocket).

## Launcher (wwwroot/main.js + js/xc-*.js, 2026-11-10)
- main.js : `dotnet.download()` dès l'ouverture (assets seulement), launcher pendant ce temps, puis `withConfig/withEnvironmentVariable` + `create()` au clic sur Lancer (vérifié : aucun asset retéléchargé, pthreadPoolInitialSize pris après download).
- Options -> mécanismes réels : XC_FRAMESYNC / XC_MAX_DRAW_HZ / XC_MAX_UPDATE_HZ / XC_INACTIVE_HZ (WebGameHost.SetupConfig + GameHost.AdjustFrameLimits), DOTNET_PROCESSOR_COUNT, XC_THREADPOOL_MAX (Program.applyLaunchOptions), MONO_GC_PARAMS soft-heap-limit / max-heap-size / nursery-size, pthreadPoolInitialSize, globalThis.xcGlAttributes (xcweb.c, envoyé au worker avec l'OffscreenCanvas), globalThis.xcRenderScale (xc-ui.js), latencyHint AudioContext.
- Logs : XC_LOG=boot|verbose|quiet (boot = verbeux jusqu'à « entered Intro/MainMenu », ligne toujours émise, + « [launch] boot complete »). XC_REALM_TRACE séparé. ?log = ancien comportement (tout).
- Écran de boot (xc-boot.js) : étapes pilotées par les vrais logs (regex dans STAGES) ; console en jeu Ctrl+Alt+L, graphiques perf Ctrl+Alt+P (xc-perf.js, parse les lignes [perf] de Program.cs, XC_PERF_MS).
- Contenu : wwwroot/launcher/news.json (posts, progress, issues, à éditer à la main) ; launcher/build.json généré par tools/portstats.py (appelé par devpub/aotpub : version lazer via git describe, % de code upstream gardé via git diff --numstat, third_party exclu).
- ?launcher force le launcher (si « passer le launcher » est coché), ?launch / ?play le saute.
- stamp.py est générique : stampe aussi les imports entre js/*.js (xc-boot -> xc-log) ; même ?v= partout = même instance de module.

## Frame pacing (2026-11-10) : ne pas régresser
Symptôme : saccades / micro-retours en arrière dans les overlays en ligne (listing, profil) surtout au scroll, absents de l'ancien build /aot du 9 nov. Les correctifs de ce build n'étaient plus dans les sources ; réintégrés :
- Draw worker : pump rAF direct (`xcRafLoop` dans xcweb.c -> `WebNative.RequestAnimationFrameLoop`, callback synchrone dans l'animation frame). L'ancien `await xcRaf()` (promise -> Task -> sync context par image) reste derrière XC_DRAW_LEGACY=1.
- `GameHost.DrawReadTimeout` (virtuel) : 0 sur le web. Le TripleBuffer d'origine fait un spin jusqu'à 100 ms en attendant une frame update, ce qui fait rater des rafraîchissements au worker. XC_DRAW_WAIT=1 = comportement d'origine.
- Canvas `desynchronized: false` par défaut (option launcher « faible latence » désactivée par défaut, images dans le désordre sinon).
- Nursery GC 32 Mo par défaut (4 Mo par défaut de Mono = plusieurs GC mineures stop-the-world par seconde). Les options launcher enregistrées avant sont migrées une fois (champ `rev`, OPTIONS_REV dans xc-launcher.js).
- Sonde : la ligne `[perf]` contient `raf=N avg= max= late= presented= empty= work=` (WebDrawWorker.TakeStats).

## Build AOT (tools/aotpub.sh)
- Jobs AOT parallèles bornés par la RAM via DOTNET_PROCESSOR_COUNT (3 sous 15 Go, tous les coeurs au-dessus ; XC_AOT_JOBS=n pour forcer).
- osuTK est trimmé (TrimmableAssembly + XcTrim.osuTK.xml qui garde osuTK, osuTK.Input, osuTK.Graphics entiers) : 6,3 Mo -> 1,1 Mo d'IL, objet AOT 28 Mo -> 3,7 Mo.
- Pas de DWARF (WasmNativeDebugSymbols=false ; XC_SYMBOLS=1 pour le remettre). La symbol map reste générée.
- tools/prune-framework.py supprime les anciens fichiers fingerprintés de out/aot (ils s'accumulaient : 250 Mo).

## Frame pacing du draw worker (2026-11-10)
Le build /aot du 9 nov. (22:42) contenait des correctifs de pacing dont les sources C# n'étaient plus sur le VPS ; le build principal (launcher) les avait donc perdus -> saccades / « mini rollbacks » dans les overlays en ligne (listing, profil) et au scroll. Réintégrés :
- **Pump rAF direct** : `xcRafLoop(cb)` (xcweb.c) + `WebNative.RequestAnimationFrameLoop(Action<double>)` ; la frame s'exécute dans le callback rAF (plus de saut Promise -> Task -> SynchronizationContext par frame). `XC_DRAW_LEGACY=1` = ancien chemin attendu.
- **Draw sans attente** : `GameHost.DrawReadTimeout` (virtuel) vaut 0 sur le web. Le `TripleBuffer.GetForRead(100)` d'origine est une boucle active de 100 ms : dès que l'update thread accroche, le worker ratait plusieurs rafraîchissements. `XC_DRAW_WAIT=1` = comportement d'origine.
- **Canvas non désynchronisé par défaut** (`desynchronized:false`) ; l'option launcher « canvas faible latence » est désactivée par défaut (provoque des images dans le désordre).
- **Nursery GC 32 Mo par défaut** (launcher) : la nursery Mono de 4 Mo se remplit plusieurs fois par seconde, chaque collection mineure arrête tous les threads (draw worker compris).
- Options launcher sauvegardées avant ce correctif : `rev` 2 dans `xc.launcher.v1` remet une fois `nursery` et `lowLatency` aux nouveaux défauts.
- Stats de pacing dans la ligne `[perf]` : `raf=N avg= max= late= presented= empty= work=` (`WebDrawWorker.TakeStats`).
- Le plafond d'update (`XC_UPDATE_UNCAPPED` dans l'ancien binaire) n'a pas été retrouvé : valeur inconnue, non réimplémenté ; `XC_MAX_UPDATE_HZ` (launcher) reste disponible.

## Build AOT (tools/aotpub.sh)
- Étapes AOT en parallèle, bornées par la RAM via `DOTNET_PROCESSOR_COUNT` (3 jobs sous 15 Go ; `XC_AOT_JOBS=n` pour forcer).
- osuTK trimmé (`TrimmableAssembly` + `XcTrim.osuTK.xml` qui garde osuTK, osuTK.Input, osuTK.Graphics en entier) : 6,3 Mo -> 1,1 Mo, les bindings GL/AL desktop n'étaient compilés pour rien.
- `WasmNativeDebugSymbols=false` (plus de `-g`) ; `XC_SYMBOLS=1` pour le remettre.
- `tools/prune-framework.py` supprime les anciens fichiers fingerprintés de out/aot (252 Mo au premier passage).
- `tools/bench.mjs` : pilote Chromium avec des options launcher injectées (`XC_OPTS`), pour mesurer `[perf]` sur un build servi en local avec un serveur isolé.

### Suite (2026-11-10) : crash de la pompe rAF directe, cache du gros asset
- La pompe rAF directe plantait juste après l'intro (`JSWebWorker was disposed while running` → FailFast) : la `TaskCompletionSource` qui garde `loop()` en attente n'était référencée par rien, le premier GC finalisait le JSWebWorker. Corrigé : `keepAlive` / `workerTask` statiques dans `WebDrawWorker`.
- `main.js` force `XC_DRAW_LEGACY=1` par défaut (boucle rAF attendue, état validé en jeu). `XC_DRAW_LEGACY=0` active la pompe directe (non validée sur un vrai GPU).
- `osu.Game.Resources` (135 Mo) dépasse la taille max d'une entrée du cache HTTP de Chrome : `main.js` le garde dans Cache Storage (`xc-big-assets-v1`) via `withResourceLoader`.
- Serveur : `profile_json.badges` (`[{image, description, awarded_at, url}]`, images `Assets/badge-<image>`) et `profile_json.title`, attribués en base uniquement.

### Performance telemetry (2026-11-10)

Launcher diagnostics includes an enabled-by-default, persisted telemetry switch (`XC_TM`).
The C# collector in `osu.Web/Telemetry.cs` measures draw/update/audio/input frames,
10-second histograms, GC pauses/allocation, texture uploads, screen/overlay context,
and bounded individual stutter samples every 2 seconds (overflow counts are reported).
`js/xc-telemetry.js` adds GPU/browser/hardware, boot duration, long tasks, audio state,
visibility and error/warning messages. Each distinct message is sent once per session, truncated to
300 characters and scrubbed (URL queries and numeric path parts, e-mails, tokens, long identifiers);
repeats are only counted (`log-repeats`). Other console/chat/account content is not uploaded.
Boot checkpoints (`download-done`, `runtime-created`, `attached`, `gate-shown`, `start-click`, `gate-open`,
plus `download-failed` / `runtime-failed`) show where a session that never reached the menu stopped.
GC pause: Mono does not implement `GC.GetTotalPauseDuration()` (always 0), so the pause is estimated from
stalls of the 1 kHz input thread during frames in which a collection happened (`gc.est = 1` in windows).

Batches POST to `/api/xc/tm` every 2 seconds. Each page has a random session ID and a
48 KB localStorage outbox. Server sequence acknowledgements remove delivered items;
pagehide/hidden sendBeacon leaves the outbox intact for retry. Pending sessions retry
on the next opted-in launch (at most 8 retained sessions, 7 days). Opt-out clears pending
outboxes. With unavailable storage, live uploads still work but reload recovery cannot.
Power loss / OS kill / unavailable network cannot guarantee immediate final delivery.
The last in-memory engine samples (up to 2 seconds; aggregate window up to 10 seconds)
can be lost. No network delivery occurs after a user has opted out.

Server writes `/var/lib/xc-osu/telemetry.db`, separately from game/account data, with
45-day retention and ingestion/storage limits. No request address is read by telemetry;
Apache excludes `/api/xc/tm` from its access log. Other site access logging is unchanged.
Read reports with `python3 tools/tmreport.py`; test transport with
`node tools/telemetry-test.mjs`. Tests use a mocked endpoint in an actual browser.

Stutter flight recorder: a fixed 4096-entry ring records every draw frametime,
work duration, GC counters/pause, texture upload count/queue and latest update work.
A stutter freezes 2 seconds of history plus 2 seconds after the trigger. Nearby
triggers share the same capture; at most one new capture per 10 seconds. The capture
reports suppressed triggers and overflow, and splits into 100-frame events with
part counts so incomplete delivery is detectable. Browser events from the same
window include screen/overlay changes, resource timing (type/bytes/duration, no URL),
long tasks and explicit audio/UI worker bridge messages (operation only, no payload).
This is not instrumentation of all internal runtime worker messages or all networking.
Capture timestamps are epoch milliseconds; frame timestamps are offsets from trigger.
A 256 KB persistent outbox now sends 48 KB packets, allowing multi-part captures.
`tmreport.py` reports observed GC/texture correlations by GPU near the trigger,
with sample sizes and incomplete captures. These are sampled correlations, not causes.

### iPhone/iPad startup profile (2026-11-10)

The iOS preset selects 4 initial workers with no spare pool, 2 reported CPUs,
60 Hz draw / 240 Hz update, 512 MiB soft GC target, 4 MiB nursery, playback audio
latency and 50% render scale capped at device-pixel ratio 1. The `iosCompat` switch
also prevents automatic fullscreen and pointer lock. The profile is applied once
on iPhone/iPad (including iPad desktop UA), preserving telemetry opt-out and language;
subsequent choices are retained via `iosDefaultsVersion`. It remains selectable on
all devices. Fullscreen API absence, synchronous exceptions and rejected promises
cannot abort the start gate anymore. `tools/ios-preset-test.mjs` covers these cases.
This mitigates startup pressure and fixes a concrete gate error; physical-device
memory kills still require iPhone validation. No native/AOT rebuild is needed.

### Crash telemetry (2026-11-10)

All in `js/xc-telemetry.js` (page only, no engine change):

- `crash` event (`xcTelemetryCrash(name, {code, text})`, called by `main.js` on a non-zero engine exit and on a failed
  runtime start): exit code, message, current screen/overlay, uptime, JS heap and the last 60 console lines of every
  level, scrubbed. Sent at once by beacon.
- Error / warning lines arriving within 300 ms of each other (stack trace, Mono thread dump) are one `log` event
  (`text` multi-line, `lines`, up to 80 lines / 9000 chars; `cont: 1` when a burst continues in a second event).
  A message is sent three times at most per session, then counted in `log-repeats`; lines matching the fatal pattern
  (`FATAL`: thread dump, assertion, RuntimeError, abort...) are category `crash`, never capped, stored synchronously
  and beaconed 60 ms later.
- Scrubbing keeps method and symbol names: only identifiers of 32+ characters containing a digit and no underscore
  are masked, plus JWTs, e-mails, labelled secrets, URL query strings and numeric path segments.
- `unclean-exit` event: every session keeps a marker in `localStorage` (`xc.tm.live.v1.<sid>`, refreshed every 5 s
  with the screen/overlay). A marker without an end (`pagehide` or `crash`) found by the next launch is reported with
  the dead session id (`prev`), its last screen, uptime, whether it was hidden, and the first fatal line seen. This is
  the only trace of a frozen page or a killed tab. Markers refreshed in the last 20 s belong to another open tab.
- `iid`: random installation id (`xc.tm.iid`) sent with each batch, so the sessions of one browser can be linked.
  Removed with everything else when diagnostics are disabled.

`python3 tools/tmreport.py` lists crashes, unclean exits, fatal log blocks and sessions per installation.
Test: `node tools/telemetry-crash-test.mjs`. Not covered yet: the beatmap / ruleset / mods being loaded (needs the
engine side).

### Local telemetry viewer

Launcher → Options → Diagnostics & performance graphs → View local telemetry. The browser retains up to three sessions of 256 KB each independently of server acknowledgements. The viewer shows stutter frame intervals, browser context events, raw GC/texture/frame data, and session JSON; export and delete operate locally. Disabling diagnostics stops new collection on the next launch but preserves existing local history until deleted. Older records are evicted at the limit; partial captures are labelled. No previous server-only sessions are reconstructed. Run `node tools/telemetry-local-test.mjs` to verify archive persistence, opt-out, viewing, export, deletion and launcher integration.

### Stutter pacing and performance history (pacing1)

The web host defaults to a maximum of 240 update iterations/second, preserving explicit launcher caps (even higher ones) and any lower game limit. The old unlimited path could rebuild the entire drawable tree close to 1000 times/second for a 60 Hz canvas. This change reduces redundant work; it does not establish that every synchronous loading stall is fixed.

Flight recordings now trigger only on missed display deadlines or two repeated frames, not isolated slow CPU callbacks that still present on time. Stalls of at least 100 ms bypass the sampling cooldown when no recording is active. Background resumption (> 1 s) is excluded. The update-work column now holds the maximum since the last draw, instead of the last update callback (which could conceal a spike). Slow-update records also contain scheduler, subtree, masking and draw-node preparation durations.

`python3 tools/performance-history.py` reads telemetry in a consistent read-only transaction and maintains aggregate snapshots in `out/performance/`, with an optional `--public site/launcher/performance.json`. The launcher Status tab presents this history. `deploy/xc-osu-performance.{service,timer}` refreshes it every 15 minutes; install these in systemd on the production host. Deployment preserves the generated public history. No individual session IDs are exported. Baseline snapshots are committed under `docs/performance/`.

Mean frame interval is weighted by the histogram sample count. P99 is reported as a histogram bucket range, never as an exact percentile. Grouping includes build, GPU, browser family, core count, screen size, DPR, refresh rate and relevant launcher options. Visible windows include startup/transitions; periods exceeding one second are excluded by the engine. The maximum retained aggregate snapshot for a group is preserved if raw telemetry expires. Headless software-rendered checks are validation, not comparable to hardware user sessions.

Checks: `dotnet run --project tools/tests/stutter-policy/StutterPolicy.csproj`, `python3 tools/performance-history-test.py`, and the browser telemetry tests. The baseline and future observations may differ in workload; no automatic improvement claim is made.

Telemetry build IDs include a fingerprint of the published engine assets as well as the page revision, so an engine-only rebuild cannot silently merge into the previous version’s history. `python3 tools/stamp-test.py` verifies this and repeated stamping stability.

### Input, pointer lock and fullscreen in the browser (2026-11-10)

All in `wwwroot/js/xc-ui.js` and `Platform/Web/WebWindow.cs`.

- **Stuck keys.** A browser never delivers the key-up of a key still held when the page loses focus (Alt+Tab, tab
  switch, leaving fullscreen). The engine kept it pressed: a stuck Alt turns every scroll and arrow key into a volume
  change and breaks every shortcut. `xc-ui.js` tracks held keys / mouse buttons, releases them all on `blur`, hidden,
  `pagehide` and fullscreen changes, and drops stale modifiers using the modifier flags carried by every key, pointer
  and wheel event.
- **Pointer lock only while confined.** A page cannot warp the OS cursor, so the stock "leave relative mode at the
  window edge" made the cursor jump back to where the lock started. `WebWindow.RelativeMouseMode` is now only granted
  while `CursorState.Confined` is set (fullscreen, or `ConfineMouseMode.Always` = gameplay with osu!'s default
  setting); the cursor is then clamped to the canvas by `UserInputManager`. In windowed menus the absolute cursor is
  used and leaves the canvas freely. `WebWindow` binds `FrameworkSetting.ConfineMouseMode` itself (the SDL window did).
- **Fullscreen state is the browser's.** `fullscreenchange` writes the `FULLSCREEN` slot; `WebWindow.syncFullscreen`
  mirrors it into `FrameworkSetting.WindowMode` on the update thread without sending a request back. The setting is
  reset to windowed at startup (a page always starts windowed). A refused `requestFullscreen` (no user activation)
  stays pending and is retried on the next key press / click.
- **Escape.** While fullscreen, `navigator.keyboard.lock(['Escape'])` (Chromium) delivers Escape to the game instead of
  leaving fullscreen; holding Escape still exits. F11 and Alt+Enter toggle fullscreen (`FrameworkAction.ToggleFullscreen`
  -> `CycleMode`). Firefox / Safari have no Keyboard Lock: Escape still leaves fullscreen there.
- **Wheel.** Notches are detected with `wheelDeltaY % 120` (the pixel delta is 100 only at 100 % scaling), everything
  else is a precise (touchpad) scroll; Firefox line deltas are 3 lines per notch.

### Audio latency: direct worklet voices and the latency probe (2026-11-10)

Measured on Chrome / Windows (RTX 3060 Ti PC, 48 kHz, `?audiolat`): a sample used to be heard 85-112 ms after the key
press (up to ~165 ms after a few underruns), of which only ~50 ms is the browser's own output. Now ~63 ms.

| stage | before | now |
|---|---|---|
| press -> play request (input thread, update frame, audio thread) | 6-7 ms | 6-7 ms |
| request -> first mixed block | 14-26 ms | 3-10 ms |
| mixer ring | 10-16 ms, up to 85 ms after underruns | 0 (bypassed) |
| browser buffer + device (`baseLatency` + `outputLatency`) | 10 + 40 ms | 10 + 40 ms |

- **Direct voices** (`native/xcbass/xcbass.c` "direct voices", `js/xc-audio-worklet.js`): a one-shot sample channel with
  no effect anywhere up to the device is described in a 32-slot shared table (PCM address, length, pitch step, gains)
  and the AudioWorklet mixes its PCM straight into the block it renders, with linear interpolation. The channel still
  runs through the mixer for bookkeeping (position, end sync, levels) but its ring output is discarded. Looping
  samples, channels behind an effect and paused mixers keep the ring path. Volume / pan / frequency changes update the
  slot; seeking, pausing, removing or freeing the channel stops the voice; `BASS_SampleFree` waits until no voice
  reads the PCM. The page re-sends the wasm memory to the worklet when it grows (a sample beyond what the worklet sees
  falls back to the ring).
- **Ring depth** no longer grows forever: +256 frames per underrun (max 2048), -128 every 3 clean seconds down to the
  base (1024 frames = 21 ms; raised when a device underruns right after a reduction). It only affects dropouts, the
  music position is reported as heard.
- **Resampler read-ahead**: `kid_render` pulled up to 1024 source frames at once, so the 44.1 kHz osu! mixers were
  rendered ~21 ms ahead of the 48 kHz device. It now reads what the block consumes.
- **Probe**: the page stamps every key / button press (`xcAudioMarkInput`), xcbass timestamps each sample start and
  the worklet (or the mixer thread) the block that first contains it. `?audiolat` (or the perf overlay) prints one
  line per path every 5 s; `xcAudioDebug().lat` holds the last figures and telemetry windows carry them (`js.audio`).
  `output` is what the browser reports; a page cannot lower it (every `latencyHint` and sample rate gives 10 + 40 ms
  on that PC). True speaker latency needs a loopback measurement.
- `native/xcbass/build.sh` now works from any directory (it resolved its paths from `$0` after a `cd`).

- **Exact figures and music compensation** (same day). The worklet logs the audio frame at which each direct voice
  starts and the page converts it with `AudioContext.getOutputTimestamp()` (the browser's output clock; not a
  microphone, the last word on real speaker latency is a loopback recording). On that PC: request -> heard median
  ~50 ms, P99 ~53 ms; the worklet is called in bursts (73 % of calls back to back, 27 % after 6-12 ms: about four
  quanta every 10 ms), so a voice waits 0-10 ms for the next burst, not 0-2.7 ms.
  The same clock showed that rendered audio is on average 44.7 ms ahead of what leaves the device (400 samples,
  36-54 ms) while the music position was compensated with 52.7 ms (`baseLatency + outputLatency` + one quantum): the
  game's music clock ran ~8 ms behind the music. `main.js` now feeds xcbass the measured average (smoothed, 1 ms
  hysteresis); `?oldlatency` restores the previous figure for comparison.

## Site web /web/ (2026-11-11)
Équivalent d'osu-web pour xc-osu! : profils, réglages du compte, classements, beatmaps, équipes, scores, salons, amis, recherche, actualités, wiki, journal des modifications. Servi sous `https://osu.xcsoftworks.com/web/`.
- Sources : `web/` (SPA en modules ES sans build : `index.html`, `web.css`, `js/*.js`, `data/medals.json`, `fonts/`). Routage History sous `/web`, textes `t(en, fr)`, jeton dans `localStorage` (`xc.web.auth`).
- Déploiement : `tools/deploy-web.sh` → `site/web/a/<hash du contenu>/` + `site/web/index.html` (`__A__` remplacé). `tools/deploy.sh` exclut `/web/`.
- Tests : `node tools/web-test.mjs` (serveur isolé sur `XC_WEB_API`, défaut `http://127.0.0.1:5081`) ; `XC_WEB_READONLY=http://127.0.0.1:5080 XC_SHOT_DIR=…` ajoute une passe en lecture seule sur les vraies données avec captures desktop + mobile et contrôle de débordement.
- Apache (`/etc/apache2/sites-enabled/osu-le-ssl.conf`, fichier réel, la copie dans `sites-available` est périmée) : GET/HEAD sur `/users|u|beatmapsets|beatmaps|b|s|scores|teams|rankings|multiplayer|home|wiki|community|comments|news|changelog|help|legal|store|p` → 302 vers `/web$0` ; `POST /users` (inscription du jeu) reste proxifié vers le serveur ; repli SPA `^/web/` (hors `/web/a/`) → `/web/index.html` ; COEP/COOP retirés sur `/web` seulement ; `/web/a/` en cache immuable.
- Liens du jeu : `ExternalLinkOpener` réécrit `https://osu.ppy.sh…` vers `api.Endpoints.WebsiteUrl` ; `xc-ui.js` fait de même côté navigateur. Les sections qui n'existent pas (forums, boutique, tournois) tombent sur une page qui l'explique ; « report an issue » (`/community/forums/topics/create`) mène à `/web/wiki/Reporting_a_problem`.
- Visuel : toute la palette dérive d'une teinte `--h` (une par section, posée par `main.js` ; un profil applique la teinte du joueur). Colonne de 1000 px, blocs à plat séparés de 2 px, bandeau de titre pleine largeur, lignes de score avec bloc pp en biais. Police Nunito auto-hébergée (`web/fonts/`), aucune requête vers un tiers pour le style.

## Contenu rédigé : actualités, wiki, journal des modifications (2026-11-11)
Dans `server/XcOsu.Server/Content/` (copié à côté du binaire) :
- `news/YYYY-MM-DD[THHMM]-slug.{en,fr}.md` (première ligne `# Titre`) ;
- `wiki/{en,fr}/Chemin.md` (`Main_page.md` utilise les blocs HTML `wiki-main-page__blurb` / `wiki-main-page-panel` attendus par l'overlay du jeu) ;
- `changelog.json` (builds du plus récent au plus ancien ; entrées `category`/`category_fr`, `type`, `title`/`title_fr`, `major`).
Langue : `?locale=` puis `Accept-Language`. Endpoints aux formes attendues par le jeu : `/api/v2/news[/{slug}]`, `/api/v2/wiki/{locale}/{path}`, `/api/v2/changelog[/{stream}/{version}]`, plus `/api/v2/wiki-index` et `/api/xc/menu-content` pour le site et le menu. Ajouter un article = déposer deux fichiers puis republier le serveur.

## Correctifs de crash et ajouts (2026-11-11, branche `crash-fixes-and-upgrades`)
Télémétrie du 2026-11-10 15:50 au 2026-11-11 12:58 UTC (70 sessions).
- **Vidéo de beatmap = arrêt du runtime** (4 occurrences, toutes à `PlayerLoader`) : `VideoDecoder` passe par les bindings FFmpeg, absents du build web ; le premier appel déclenche une assertion de l'interpréteur Mono (`interp.c:3420`) puis « forcing abort ». `VideoDecoder` est désormais inerte quand `RuntimeInfo.IsBrowser` (`StartDecoding` passe en `Faulted`, aucun appel FFmpeg) : la vidéo est ignorée, le storyboard et la map se chargent. La lecture vidéo reste à faire.
- **Reproduction** : `node tools/crash-repro.mjs <url> <fichier.osz> [secondes] [capture.png]` lance le jeu, importe le .osz par glisser-déposer, entre en jeu et signale tout dump du runtime (code 0 seulement si le joueur est atteint sans dump). Il journalise aussi la taille de la mémoire wasm.
- **Mémoire** : deux crashs (« memory access out of bounds » à la sélection de map, `OutOfMemoryException` à l'import) pointent vers le plafond de 2 Go (`EmccMaximumHeapSize`), sans preuve. Les fenêtres de télémétrie portent maintenant `js.wasm` (taille de la mémoire linéaire, `globalThis.xcWasmBytes`) pour trancher. Ne pas passer à 4 Go sans revoir le JS maison (décalages signés `>> 2`).
- **Sensibilité en plein écran** : `MouseHandler` n'accorde le mode relatif qu'après une première position absolue, mais rien ne relançait l'évaluation à ce moment-là (dans le navigateur le curseur est « dans la fenêtre » dès le départ, donc pas d'évènement d'entrée). `HandleMouseMove` pose `pendingUpdateRelativeMode` à la première position absolue.
- **Nom absent dans l'historique du chat** : le serveur sérialisait `sender` avant `sender_id`, et le setter `Message.SenderId` remplaçait alors l'expéditeur complet par un `APIUser` sans nom (les messages en direct étaient réparés par la liste `users`). Le setter ne remplace plus un expéditeur du même id, et `Chat.ToJson(Message)` émet `sender` en dernier comme osu-web.
- **Liste des joueurs en ligne** : `RealtimeUserList` ne traitait les nouveaux présents que toutes les 2 s ; ils sont maintenant envoyés au cache après 120 ms.
- **Avatar par défaut** : `server/XcOsu.Server/Assets/avatar-default.png` (servi tant qu'un compte n'a pas d'avatar).
- **Launcher** : lien « Site web » en bas du rail (`https://osu.xcsoftworks.com/web/`) ; boutons Exporter / Importer dans Options (`js/xc-backup.js`).
- **Format `.xcbak`** (décrit en tête de `js/xc-backup.js`) : `XCOSUBAK`, version, drapeaux, puis un flux gzip contenant un en-tête JSON (dont `localStorage` = options du launcher) et chaque enregistrement de la base IndexedDB `/xc` (chemin, mode, date, contenu). Export en flux (boîte d'enregistrement si le navigateur en a une, sinon téléchargement) ; l'import lit d'abord tout le fichier pour le valider, puis recrée la base au format IDBFS (version 21, store `FILE_DATA`, index `timestamp`) et recharge. Test : `node tools/backup-test.mjs <url>`.

## Game language vs server content language

The game's satellite translation assemblies are not loaded in the browser, so the interface is always English. The
runtime used to take the browser's culture, which made a French browser run an English game that sent
`Accept-Language: fr` and received the French changelog, news and wiki. `main.js` now starts the runtime with
`.withApplicationCulture('en')`: the game language defaults to English and the server content follows it. A language
picked explicitly in the game's settings is still sent as is.

## Engine .wasm files on a CDN (Cloudflare R2, 2026-11-12)

The site sits behind Cloudflare but `.wasm` is not cached there by default, so every first visit pulled ~230 MB
(gzip on the fly) through the VPS. The engine `.wasm` files of the AOT build now live in an R2 bucket (`xc-osu`,
keys `_framework/<fingerprinted name>`) served by `https://cdn.xcsoftworks.com/`.

- **Upload**: `tools/r2-sync.py <wwwroot>` lists the bucket, uploads only the files that are not there yet
  (fingerprinted names: same name = same content), compressed with `brotli -q 9` and stored with
  `Content-Encoding: br`, `Content-Type: application/wasm`, `Cache-Control: immutable`. Cloudflare serves them as
  stored and decodes them itself for a client that does not accept brotli. 230 MB become 134 MB (the resources
  assembly is mostly already-compressed data: 135 → 108 MB; the runtime: 57 → 13 MB). A full upload takes ~4 min,
  a later build only sends what changed. Nothing is ever deleted from the bucket.
- **Switch**: only when every `.wasm` of the build is verified on the bucket does the script write
  `const cdnBase = 'https://cdn.xcsoftworks.com/';` into that build's `main.js`. Any failure, or no credentials,
  leaves `cdnBase` empty and the build loads from the site as before; the script never fails a deployment.
  `r2-sync.py <wwwroot> --off` switches a build back. It runs before `stamp.py` in `deploy.sh` /
  `deploy-guarded.sh` (AOT only; the interpreter build stays on the site).
- **Loader** (`main.js`, `engineFetch`): with `cdnBase` set, each `.wasm` is fetched from the CDN (`cors`, no
  credentials, same integrity hash as the runtime would use) and falls back to the site copy on any error, file by
  file. `dotnet.js`, the workers and every other file stay same-origin, as cross-origin isolation requires. The
  Cache Storage key of the resources assembly stays the site URL, so the move did not make anyone download it again.
- **Cloudflare side** (zone rules on the `cdn` host only): a cache rule making everything eligible for the edge
  cache, and a response-header rule setting `Access-Control-Allow-Origin` and `Timing-Allow-Origin` to the game's
  origin (the launcher's download readout needs the sizes) and `Cross-Origin-Resource-Policy: cross-origin`. The
  bucket also has a CORS policy for the same origin.
- **Credentials**: `~/.config/xc-osu/cloudflare.env` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`), outside the
  repository. A token limited to *Account → Workers R2 Storage → Edit* is enough for deployments.
- Checked in headless Chromium: 181 engine files from the CDN and a normal boot; with the CDN host blocked, 181
  fallbacks and the same boot.

## Overlay and menu stutters (2026-11-14, telemetry 2026-11-11 → 14)

AOT telemetry showed overlays being draw-bound (mod select ≈15 ms of draw per frame, beatmap listing 10–13, chat 12.5,
profile 9–11, settings 10, against 2.4 on the main menu) and update spikes when content arrives (settings first open
≈184 ms on average, profile ≈212 ms with a maximum of 889, beatmap listing ≈267 ms, song select entry ≈96 ms).

- **GL state cache** (`osu-framework/.../OpenGL/GLRenderer.cs`, `GLShader.cs`, `GLVertexBuffer.cs`,
  `GLUniformBuffer.cs`, `GLShaderStorageBufferObject.cs`): every masking change flushes the batch, so a masked
  scrolling list is several hundred draw calls a frame, and each draw call re-sent `uniformBlockBinding`,
  `bindBufferBase`, an `ARRAY_BUFFER` bind and a UBO unbind (each a wasm → JS call, with ANGLE re-validating the program
  on every `uniformBlockBinding`). The block → binding point is now cached per program and the indexed UBO bindings and
  array buffer are cached in the renderer, reset in `BeginFrame` and cleared when a buffer or VAO is deleted. Any new
  code that binds `ARRAY_BUFFER` or an indexed uniform buffer directly must go through the renderer, or the cache goes
  stale.
- **Staged attaches** (`FrameStagedDrawableQueue`, browser only): settings sections, profile subsection items and news
  cards are attached one per frame, as beatmap listing cards and mod panels already were. `Enqueue` appends (paged
  lists), `Replace` drops what is still pending.
- Not done yet: comments (the "more" counter reads the attached children), chat channel switching, song select entry,
  allocation rates in the beatmap listing, settings, PlayerLoader and gameplay (GC pauses of 28–68 ms).
- Checked: framework and osu.Game Release builds, the stutter-policy and performance-history tests, and an interpreter
  build in headless Chromium. Gains are to be read from the next AOT build's telemetry; none are claimed in advance.

## Mémoire, GC, update et AOT ciblé (2026-11-17/18, builds /wasmtest)

Mesuré avec `tools/perfbench.mjs` (scénario `?bench`, voir plus bas) ; build de test publié sur `/wasmtest/` (mot de passe des forks),
jamais à la racine. Détail des chiffres : voir la section « Résultats » du compte rendu de cette mission.

- **Pack de ressources** (`tools/respack`, `js/xc-respack.js`, `osu-framework/.../Platform/Web/WebResourcePack.cs`, `Native/xcweb.c`
  `xc_respack_read`) : le loader .NET copie chaque assembly entière dans le tas wasm (`_sbrk`, jamais rendu). osu.Game.Resources
  (130 Mo) est donc publié à part : un fichier `_framework/osu.Game.Resources.<hash>.xcpack` (« XCRP » | version | longueur d'index |
  index JSON | données), gardé par la page dans Cache Storage (`xc-respack-v1`), lu à la demande via `Blob.slice` sur le thread UI pendant
  que le thread .NET attend sur un futex (jamais de délai d'abandon : le JS écrirait plus tard dans un buffer libéré). Les entrées
  ≤ 64 Ko et les premières pages des polices (Torus/Venera/Inter, ~14 Mo en tout) sont gardées en mémoire JS dès l'ouverture, les plus
  grosses relues passent par un LRU de 24 Mo : les lectures synchrones des threads de jeu (skin, polices) prennent 0,1-1 ms.
  `GetStream` rend un flux en mémoire native (libéré au Dispose) : pas de gros `byte[]` sur le tas managé.
  - Le trimmer retire les ressources de l'assembly (`TrimmableAssembly` + substitutions générées par respack) mais **garde tout son
    code** (`XcTrim.osuGameResources.xml`, preserve="all") : les classes de localisation sont lues par réflexion (sans ça : crash
    « Member TypeCountry was not found in RankingsStrings »). Les tables `.resources` (localisation) restent dans l'assembly.
  - `aotpub.sh` construit le pack, copie pack + `js/xc-respack-manifest.js` dans la sortie ; `XC_RESPACK=0` = ancien comportement.
    **Changer de mode réutilise des objets AOT incompatibles** (GUID d'osu.Game.Resources, appdomain.c:188) : `aotpub.sh` mémorise
    le mode (`obj/aot/.respack-mode`) et purge tout obj/aot/net10.0 quand il change (le manifeste des assets statiques gardait sinon l'ancienne empreinte).
  - Build de dev (interpréteur) : la DLL garde ses ressources ; `XC_RESPACK_FIRST=1` force la lecture depuis le pack pour tester.
    Les P/Invoke appelés depuis du code interprété doivent avoir une signature présente dans la table m2n (un `double` en
    premier argument a planté : « CANNOT HANDLE INTERP ICALL SIG », aot-runtime-wasm.c:188) → `xc_respack_read(int, int, void*)`.
  - `r2-sync.py` envoie aussi les `.xcpack` sur le CDN (prune compris).
- **AOT des instanciations génériques** (`osu.Web/XcAotProfile.cs`, `tools/aot-profile/xc-osu.aotprofile`) : ~4000 méthodes
  retombaient dans l'interpréteur malgré l'AOT (Transform<Vector2>, Transform<float, DefaultEasingFunction, …>, Dictionary<struct,…>).
  Un build `tools/aotpub.sh -p:WasmProfilers=aot -p:EnableDiagnostics=false` + `?aotprofile` (perfbench `--aotprofile f`) enregistre
  ce que l'interpréteur exécute ; le build suivant reçoit `-p:XcAotProfile=f`, passé au compilateur en `profile=` **sans**
  `profile-only` (WasmAotProfilePath l'ajoute et rendrait tout le reste à l'interpréteur) : 3989 → 707 méthodes interprétées,
  +3 Mo de dotnet.native.wasm. Le déclencheur d'écriture doit avoir un nom unique et `NoInlining` (« Write » a matché
  Volatile.Write ; une méthode inlinée déclenche aussi l'écriture). À régénérer quand le code change beaucoup.
- **GC** : en fin de PlayerLoader, collecte complète dans le navigateur (`HighPerformanceSessionManager`, `XC_LOADER_GC=0` pour
  l'ancien `GC.Collect(0)`). Le tas managé monte ensuite par paliers pendant la map (déchets entre deux GC majeures, ~5 Mo/s alloués,
  dont ~1,7 Mo/s par l'update et ~1,4 Mo/s par le draw thread), pas une fuite : il retombe à la GC suivante.
- **Presets** (`xc-launcher.js`, OPTIONS_REV 3) : nursery 4 Mo supprimée de « Petite config » (et 16 Mo sur iPhone, migration des
  options enregistrées), plus de `maxUpdateHz: 500` ; option « Fréquence du thread audio » (`XC_AUDIO_HZ`, 250-1000, défaut 1000 ;
  500 dans « Petite config » et « Économie batterie ») ; bandeau qui *propose* « Petite config » sur iGPU / ≤4 threads / ≤4 Go, ou quand
  la session précédente a montré un thread update à plus de 85 % (archive locale de télémétrie). Jamais appliqué sans clic.
- **Télémétrie ajoutée** (fenêtres) : `mem` (wasm, sbrk, arène / utilisé / libre malloc, coût de mallinfo ; hors partie et une fois par
  minute car mallinfo prend ~5 ms sous le verrou malloc), `res` (lectures du pack, Mo, ms, max, lectures sur un thread de jeu `fg`),
  allocations par thread (`am` Mo, `ak` Ko max par frame), `js.fs` (fichiers / Mo du stockage IDBFS gardé en mémoire, durée de syncfs),
  `js.pack`, `js.bat` (secteur / batterie), canal `wasmtest`. `measureUserAgentSpecificMemory` a été essayé puis retiré : il compte la
  mémoire wasm partagée une fois par worker (~15 Go pour 45 workers).
- **Banc reproductible** : `?bench[=short]` (`XcBench.cs`) joue menu → réglages → import de « circle the halls » (christmas2024.osz, la
  seule intro jouable : 1312 objets) → autoplay skin par défaut → résultats → autoplay skin classique → menu. `tools/perfbench.mjs`
  (node 20, `--experimental-websocket`) intercepte la télémétrie, mesure le PSS de Chromium, découpe par phase ; `--profile <phase>
  --symbols <dotnet.native.js.symbols>` profile chaque worker par CDP, `--capture`, `--env`, `--opts`, `--log`.
  `tools/perfbench-compare.py a.json b.json` compare deux séries. SwiftShader : comparer update / GC / mémoire, pas le draw.
- Builds de test : `XC_AOT_OUT=out/<x>` (aotpub) pour ne jamais écraser `out/aot` ; publication `tools/deploy-wasmtest.sh out/<x>`
  (copies .br ; règle Apache dédiée à /wasmtest/ : la règle générique .br du vhost teste `%{REQUEST_FILENAME}`, qui à ce niveau n'est
  pas le fichier, et ne sert donc jamais les .br). Les scripts de prod excluent /wasmtest/, /iostest/, /memtest/.
- Pièges de build rencontrés : pas de swap sur le VPS et 11 Go → un banc Chromium (3 Go) pendant l'étape LLVM d'osu.Game fait tuer la
  compilation ; `XC_AOT_JOBS=2` est plus sûr. Ne jamais `pkill -f`/`pgrep -f` un motif présent dans sa propre ligne de commande.

## Crash après le code 2FA, chrono de chargement, coût WebGL des listes (2026-11-18)

- **Assertion Mono `interp.c:8299`** (`interp_set_resume_state`, `g_assert (context)`) : en llvm-only, chaque `catch` de code AOT
  reprend dans l'interpréteur, mais le contexte interpréteur du thread n'est créé que lorsqu'il exécute du code interprété. Un thread
  neuf (tâche `LongRunning`, p. ex. `APIAccess.PerformAsync`) qui attrape sa première exception tue donc le runtime. Pendant
  l'attente du code 2FA, le serveur répond 403 aux notifications et aux hubs : crash. Toujours présent dans dotnet/runtime main.
  Contournement : `osu.Web/Program.cs` abonne un handler vide à `AppDomain.FirstChanceException` ; osu.Web n'est jamais compilé AOT,
  Mono appelle le handler avant la recherche du `catch`, ce qui crée le contexte. Ne pas retirer ce handler ni AOT-compiler osu.Web.
  Repro : serveur de test + compte TOTP, login in-game, toute requête qui échoue sur un thread `LongRunning`.
- **Chrono de chargement** (`js/xc-boot.js`) : figé quand le bouton « cliquer pour jouer » apparaît ; `xc.lastBoot` et l'événement
  télémétrie `boot` utilisent ce temps-là, plus l'attente du clic.
- **Listes d'images (osu!direct, profil)** : trace Chrome sur le thread de dessin à l'ouverture d'osu!direct : `bufferData` ≈ 1,9 s,
  `createVertexArray` ≈ 0,6 s, `texImage2D` ≈ 0,5 s. `GLUniformBuffer` réallouait le UBO global par `bufferData` à chaque changement de
  masquage (chaque carte/couverture arrondie) : allocation unique puis `bufferSubData`. Les paires VAO/VBO libérées (batches des
  conteneurs à ≥ 8 enfants, libérés après 300 frames sans dessin) sont recyclées par `GLRenderer` (32 Mo max, navigateur seulement).
  `TextureMagFilter` recevait l'enum du framework (0/1) au lieu d'une constante GL (`GL_INVALID_ENUM` sous WebGL).

## Optimisations lot immédiat & promotion `dev-aot` (2026-11-28)

Télémétrie du 2026-11-18 au 2026-11-28 (`pacing1:f4b0e52bae:001b41d8c8`, 500 fenêtres propres) + `dev-aot` du 19 nov. (`pacing1:644bf0b0ca:2c75737050`).

- **Promotion des optimisations du 19 nov. en prod AOT** : command buffer WebGL (`WebGL.cs` / `xc_gl_submit`), cache d'état GL complet (`GLRenderer.cs`), downscale 0,5× des FBO de blur pur (`BufferedContainer.DrawNode.cs`), plafond update hors jeu 120–180 Hz + pacing des `DrawNode` (`WebGameHost.cs`), thread audio à 500 Hz par défaut (`XC_AUDIO_HZ`).
- **Initialisation d'atlas sans allocation (`GLTexture.cs` `initializeLevel`)** : quand `RuntimeInfo.IsBrowser` et `initialisationColour == (0,0,0,0)` (cas de `TextureAtlas.BackingAtlasTexture`), appel direct à `GL.TexImage2D(..., IntPtr.Zero)` (garanti initialisé à zéro par WebGL2) au lieu d'allouer `Image<Rgba32>` + `CreateReadOnlyPixelSpan()` (8 Mo sur le LOS Mono par page d'atlas 1024×1024).
- **Suppression d'`online.db` (86 Mo) sur navigateur (`LocalCachedBeatmapMetadataSource.cs`, `BackgroundDataStoreProcessor.cs`, `main.js`)** : `online.db` restait résident en RAM JS via IDBFS sur 100 % des sessions (`bigMb: 86`) et provoquait un pic mémoire de 100+ Mo au premier boot (critique sur iOS). Désactivé sur navigateur (les lookups passent par `APIBeatmapMetadataSource` vers le serveur xc-osu) + suppression automatique d'un éventuel `online.db`/`.bz2` existant au montage IDBFS.
- **Sync IDBFS paresseux & suspendu en jeu (`main.js`, `xc-ui.js`, `WebNative.cs` `UiOp.SetPlaying`, `WebGameHost.cs`)** : les mutations sous `/xc` posent `fsDirty`, `flush()` ignore le tick de 15 s s'il n'y a rien de sale ou pendant une partie (`isPlaying`), et diffère la synchro à 1,5 s après sortie de partie (ou immédiatement sur `onHidden`/`onExit`). Évite les `longtask` UI de 200–786 ms toutes les 15 s.
- **Correctif télémétrie (`osu.Web/Telemetry.cs`)** : `j.Raw("gc", gc.ToString())` déplacé après `gc.Num("hsz"/"frag"/"comm")` afin que ces 3 métriques soient bien émises.
- **Validation** : `osu.Framework` + `osu.Game` Release (0 erreur), `StutterPolicy`, `performance-history-test.py`, `stamp-test.py`, et smoke-test headless Chromium sur `out/aot/wwwroot` (`boot_complete=True`, `online_db_fetched=False`, `hsz`/`frag`/`comm` présents, 0 exception).

## OPFS, uploads natifs, direct rAF, 360 Hz & maps denses Niveau 1 (2026-12-03 → 2026-12-05)

- **Stockage OPFS (`WebOpfsStorage.cs`, `xc-opfs.js`, `xc-opfs-worker.js`, `main.js`)** : déporte les fichiers adressés par contenu (`/xc/xc-osu/files`) hors d’IDBFS vers OPFS sur disque, divisant le JS Heap par ~2 (215 Mo → ~104–123 Mo en télémétrie réelle) et réduisant `fs.walkMs` à 0–1 ms.
- **Uploads de textures hors tas managé (`TextureUpload.cs`, `MemoryAllocatorTextureUpload.cs`) & `GLRenderBuffer.cs`** : buffers d’upload alloués en mémoire native (`NativeMemory`) et suppression de la réallocation `RenderbufferStorage` à chaque frame sur WebGL2 (`IsEmbedded && !IsBrowser`). En télémétrie réelle : allocations Draw divisées par ~30–75 (17–27 Mo/10 s → 0,36–0,60 Mo/10 s), pauses GC divisées par 2–3, travail Draw réduit de 18–21 %.
- **Pacing & audio (`WebDrawWorker.cs`, `WebGameHost.cs`, `xc-audio-worklet.js`, `Telemetry.cs`)** : pompe rAF directe par défaut (`XC_DRAW_LEGACY=0`), plafond Update en jeu relevé à `Clamp(refresh, 240, 360)` (réduit `draw.empty` à 360 Hz de 36 % → ~20 %, jusqu’à 3–6 %), thread audio dynamique 1000 Hz en jeu / 500 Hz hors jeu (64 voix directes dans le worklet), stats mémoire O(1) (`xc_mem_stats_fast`), propagation de la stack d’exception des workers (`xc-worker-err`).
- **Maps denses / Niveau 1 (`HitObjectContainer.cs`, `StartTimeOrderedHitPolicy.cs`, `LegacyHitPolicy.cs`, `OsuPlayfield.cs`, `FollowPointRenderer.cs`, `FollowPointConnection.cs`)** : cache trié sur `HitObjectContainer.AliveObjects` (évite 3× `OrderBy` LINQ par cercle frappé), parcours sans allocation ni double balayage dans `StartTimeOrderedHitPolicy`, plafonds de pools relevés (`DrawableHitCircle` 100 → 500, `DrawableSlider`/head/tail 100 → 200, `FollowPointConnection` 200 → 600, `FollowPoint` 1000 → 2500), comparateur statique et délégué `refresh` mis en cache dans les follow points. Validation : 47/47 tests `TestSceneStartTimeOrderedHitPolicy` + `TestSceneLegacyHitPolicy` + `TestSceneFollowPoints`, `performance-history-test.py`, `stamp-test.py`.
