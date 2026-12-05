# Smoother, lighter, and ready for 360 Hz

Over the past two weeks we shipped a large series of engine and storage improvements focused on smoothness, memory usage, and high-refresh gameplay. Everything is now live on the main site.

## Half the browser memory with disk-backed storage

Until now, your imported beatmaps, skins and replays stayed loaded inside the browser's JavaScript memory. They now live in your browser's private disk storage (OPFS) and are read only when needed. On our test machines with real libraries, browser JavaScript memory dropped by roughly half, and an unused 86 MB metadata database is no longer kept in memory either.

Your existing files migrate automatically the first time you launch after this update (this one-time step can take a few seconds if you have a large library). Local saves also only run when something has actually changed, and are paused while you are playing a map.

## Much lighter graphics and far fewer memory pauses

We batched more WebGL2 rendering work, cached graphics state, lightened blur passes, and moved texture uploads out of managed memory. Combined with keeping WebGL renderbuffers instead of recreating them each frame, memory churn during menus, song select and gameplay drops dramatically — cutting garbage-collection pauses down to a fraction of what they were.

## Direct display pacing, 360 Hz gameplay, and dynamic audio

- **Direct frame pacing**: frames are now drawn directly inside the browser's display refresh callback instead of going through an extra scheduling hop.
- **Up to 360 Hz in gameplay**: on high-refresh monitors, gameplay logic now scales up to 360 Hz instead of staying capped at 240 Hz, cutting repeated frames noticeably on 240–360 Hz screens while keeping menus light to leave headroom for your GPU.
- **Automatic audio rate**: the audio thread now idles at 500 Hz in menus to save CPU, and automatically switches to 1000 Hz during active gameplay (with up to 64 simultaneous direct sound voices) so hit sounds stay sharp without draining laptops outside of play.
- **Dense beatmaps**: hit ordering and object pools were tuned so very dense streams and replays allocate much less and feel steadier.

As always, if you run into a regression or anything feels off on your setup, let us know through [Reporting a problem](/wiki/Reporting_a_problem).
