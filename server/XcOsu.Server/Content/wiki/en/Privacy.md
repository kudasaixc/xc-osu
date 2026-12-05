# Privacy

What xc-osu! stores and processes about you, in plain words.

## Strictly necessary operational processing vs optional telemetry

xc-osu! separates data required to operate the service from optional performance telemetry:

- **Strictly necessary operational data**: account credentials, scores, replays, sessions, security audit logs, anti-abuse rate limiting, and short-lived web server access logs required to deliver online features and protect the platform.
- **Local device diagnostics**: browser and hardware checks shown on the launcher Status page (**"Your device — Local diagnostics"**). These stay strictly on your device and are never automatically transmitted or published.
- **Optional performance telemetry**: **disabled by default**. Nothing is sent unless you explicitly opt in, and turning it off never disables gameplay, accounts, rankings, multiplayer, beatmap downloads, or local diagnostics.

## Your account

Your username, e-mail address, a hash of your password (not the password itself), your country, your year of birth, and what you choose to put on your profile. Your scores, replays, friends list, team, comments and chat messages. If you turn on two-factor authentication, the secret your authenticator app shares with the server.

Your year of birth (only the year) is asked once, before chat, comments and other social features. xc-osu! is for players aged 13 or over; under 16, private messages are limited to friends. This follows the rules on children's data (GDPR article 8, COPPA).

Your e-mail address is not shown to other players. It is only used to confirm your account and to send password reset links, through the server's own mail system.

This data is kept for as long as your account exists. It is needed to provide the game's online features (GDPR article 6(1)(b), performance of the service you signed up for).

## Sessions and server logs

When you sign in, the server keeps a session that expires after 90 days at most, or as soon as you sign out or change your password. You can see your signed-in devices and sign any of them out in [Settings](/home/account/edit#sessions).

Security events of your account (password or e-mail changes, two-factor authentication turned on or off, sessions ended, moderation decisions, account deletion) are written to a security log with the time and a shortened form of the address that made the request. It is kept for one year, to investigate account takeovers and to meet data-breach reporting duties. It is included in your data export. When an account is deleted, the address and details of its entries are erased.

The reverse proxy web server logs the IP address, requested path (query strings and Referer headers are omitted so tokens are never logged), HTTP status, and timestamp to diagnose outages and defend against abuse. These access logs are deleted after 14 days. Request bodies, passwords and tokens are not logged.

## Your browser's storage and local diagnostics

Beatmaps, skins, settings and the game's local database are stored by your browser on your device (IndexedDB and Origin Private File System). They are not uploaded.

The launcher's **"Your device — Local diagnostics"** panel reads browser capabilities (GPU renderer, CPU thread count, device memory estimate, browser version, display resolution and refresh rate, WebGL2, SharedArrayBuffer, cross-origin isolation, storage quota, startup time, local frame timing, and audio diagnostics) locally inside your browser. Displaying these values never sends them to the server. If you use **Copy diagnostics** or **Export**, you can inspect the exact sanitized text/JSON before copying or saving it; credentials, tokens, account identifiers, and private query URLs are excluded.

## Optional performance telemetry

**Disabled by default.** Optional performance telemetry is only collected and transmitted if you explicitly enable it in the launcher (**Options → Diagnostics** or **Status → Privacy**) or in [Settings](/home/account/edit#telemetry). You can withdraw consent at any time; withdrawal takes effect immediately, halts active transmission, and erases any queued telemetry waiting in your browser.

**What is sent (only when opted in):**
- Frame-time histograms (per-thread draw/update/audio/input timing buckets), stutter timings, GC pauses, and startup durations.
- Normalized browser name and major version (not the full raw user-agent string), coarse OS family, graphics renderer string, logical core count, device memory estimate, display dimensions/refresh rate, and technical launcher rendering options.
- Active game screen/overlay name, scrubbed engine error messages, and after a crash the last lines of the engine log (URLs, e-mails, JWTs, and tokens are redacted before leaving your browser).

**Never sent or associated with telemetry:**
- Your account ID, username, e-mail address, password, session tokens, chat messages, beatmap contents, battery state, or anything you type.
- Persistent device or installation identifiers: sessions are not linked across restarts.
- Your IP address is never written to telemetry tables. During ingestion, the server derives a short-lived, weekly-rotating, keyed one-way bucket (using an ephemeral server salt destroyed after the weekly window closes) solely to count distinct contributors within a single fixed aggregation window without introducing persistent device fingerprinting.

**Public statistics & official benchmarks:**
- **Official benchmarks** shown on the Status page are controlled tests conducted and published by xc softworks on known test hardware, completely separate from community telemetry.
- **Public community performance statistics** are strictly aggregated over fixed weekly windows, delayed by at least **24 hours** after the window closes, limited to broad hardware and display categories, and published only when a cohort meets both **at least 10 distinct contributors** and **at least 30 qualifying sessions** (with complementary suppression against aggregate differencing and rounded sample-size ranges). Rare or small cohorts are never published publicly.
- Raw opt-in telemetry is restricted to authorized administrators (enforced server-side with two-factor authentication and audit logging) for debugging and regression analysis.

**Legal basis and notice:** Optional performance telemetry relies on your explicit opt-in consent before collection begins (GDPR article 6(1)(a) and applicable ePrivacy rules for non-essential client-side telemetry storage/access). Offering a consent toggle and technical safeguards is part of our privacy engineering, not a claim of formal legal certification.

**Retention:**
- Raw optional performance telemetry and private diagnostic records: **30 days** (automatically purged by scheduled server cleanup).
- Ephemeral weekly contributor-counting salts: destroyed automatically once the weekly window closes and its delay passes.
- Sufficiently anonymized aggregate community statistics: up to **12 months**.

## Backups and deletion limitations

The server creates encrypted daily database and file backups kept for **7 days**, after which they are automatically deleted. When you delete your account or when telemetry expires, live database records are erased immediately, but existing encrypted backup snapshots cannot be selectively edited; those snapshots naturally age out and disappear within 7 days.

## Beatmap mirrors

Beatmap searches and downloads are made by the xc-osu! server on your behalf. Cover images and audio previews are loaded directly by your browser from the hosts that serve them.

Images that players put in their profile text are fetched by the xc-osu! server, not by your browser: whoever hosts them does not learn who looks at a profile.

## Password checks

When you choose a password, the server checks it is not a known leaked password, with the [Have I Been Pwned](https://haveibeenpwned.com/Passwords) service. Only the first 5 characters of a fingerprint (SHA-1) of the password are sent; neither the password, nor its full fingerprint, nor anything about your account.

## Official osu! servers

xc-osu! does not send your account, your scores or your activity to the official osu! servers.

## Your rights

You can, at any time and without giving a reason:

- **Get a copy of your data.** In [Settings](/home/account/edit#data), *Download my data* gives you everything kept about your account (profile, scores, comments, messages, friends…) as a JSON file you can reuse elsewhere.
- **Correct it.** Your profile and password can be changed in Settings. To change your e-mail address, ask kudasaixc (see below).
- **Delete your account.** In Settings, *Delete my account* erases your account, scores, replays, screenshots, friends, private conversations and the messages you sent, immediately. A comment that received replies stays in place as an empty "deleted" entry so the conversation still makes sense. Encrypted daily backups expire within 7 days.
- **Withdraw telemetry consent** at any time in the launcher or in [Settings](/home/account/edit#telemetry), with immediate effect and no loss of functionality.

For anything else (a question, a restriction, a request you cannot make yourself), send a private message to **kudasaixc**, who runs xc-osu! (xc softworks). Requests are answered within one month.

If you think your data is mishandled, you can also complain to your data protection authority. In France, it is the [CNIL](https://www.cnil.fr/fr/plaintes).
