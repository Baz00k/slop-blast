# Backend foundation

This document records the completed framework migration. The subsequent authorized account phase is described in [Accounts and social play](accounts-and-social.md); statements below about features not yet implemented describe the migration boundary, not the current account branch.

## Scope

Adopt TanStack Start, Tailwind CSS 4 and selected shadcn/ui primitives while retaining the existing game. This is the foundation for future accounts, saves and leaderboards, not their implementation. No sign-in UI, database, cloud synchronization or score-submission endpoint is added.

The game engine, Rules 3 scoring/dealing, `slop:alpha3:` browser storage, backup format, seeds, themes, skins and fixed mobile viewport remain unchanged. Existing challenge links stay on `/` with query parameters.

## Application boundaries

- `src/router.tsx` and `src/routes/` own typed routing and the server-safe document shell.
- The game is loaded through a client-only lazy boundary. Browser-dependent modules such as `App`, storage, audio, installation and PWA registration must never be eagerly imported by a server route or root document. Rendering a statically imported unsafe component inside `ClientOnly` does not protect its module initialization.
- `src/game/engine.ts` stays platform-independent. Future server-side replay verification can reuse it without importing browser storage or UI code.
- `/api/health` is a minimal Start server route. `/healthz` checks the HTTP runtime. Unknown pages return real 404s. Unknown API routes, and API routes without a handler for the request method, never return the game document. API and server-function handlers must not respond with HTML.
- Start server functions are available for later work, but are not authentication or authorization. Keep Start's default server-function CSRF protection; custom middleware must preserve it. Future account routes still need explicit authentication, authorization, validation, rate limits and origin policy.

## UI conventions

Tailwind supplies utilities and semantic design tokens; shadcn components are owned source in `src/components/ui`, with shared class composition in `src/lib`. Their appearance is adapted to Slop Blast rather than applying a stock dashboard theme.

Keep board materials, clear previews, drag geometry, odometer animation and intricate mobile breakpoints as specialized CSS. A wholesale utility rewrite adds risk without helping account implementation. The original reset is retained instead of allowing Tailwind Preflight to change every control. New account/social screens should use the shared primitives and semantic tokens. Dialogs must preserve theme inheritance, focus return, Escape behavior and internal scrolling.

## Production runtime

The Node 24 container replaces the static nginx runtime. It uses stable `srvx` as the HTTP-to-Fetch bridge and calls the built Start handler. This avoids introducing the prerelease Nitro adapter from the current hosting examples.

`npm run build` produces client and server output under `dist`; `npm start` runs `server/index.mjs`. The runtime serves only known files from the client build. Dynamic responses default to `Cache-Control: no-store`; content-hashed assets are immutable. Source maps and dotfiles are not served. Security headers are applied centrally in `server/http.mjs`.

Start needs inline hydration/bootstrap scripts. The runtime buffers each HTML response and hashes its actual scripts for CSP rather than permitting arbitrary inline JavaScript. This is suitable for the small shell here; switch to request-scoped nonces before introducing streaming SSR or large documents. The offline shell also includes build-time script hashes. No proxy-derived origin is trusted as an account/RP-ID configuration.

The container remains non-root and read-only, with private port 8080, a temporary `/tmp`, dropped capabilities and no bundled reverse proxy. Existing Traefik routing and the public origin do not change. No persistent server volume is required until persistence is implemented. Published 1.3.0 images are unchanged; this branch requires a source build until released.

## Offline and updates

The PWA caches the actual client build, lazy game chunks, local fonts, icons and generated offline shell. Offline navigation fallback is restricted to the game's `/` path, including seed query strings. `/api`, `/_serverFn`, unknown routes and private data are never given the offline game shell or cached API responses. Server functions cannot execute offline.

Retain prompted service-worker updates; never force a mid-run reload or recommend clearing browser storage. Test both a warmed fresh installation and an old worker upgrading to the new output. Browser saves are independent of container restarts. They are not yet synchronized or server-verified.

## Next account phase

The [passkey proposal](passkey-profiles.md) remains the starting point, subject to user approval. Before implementing it, settle:

- Stable HTTPS origin/RP ID and account recovery expectations.
- Persistent schema, migrations, SQLite directory volume or alternative database, off-host backups and restore testing.
- Session cookies, CSRF/origin protection, authorization and abuse controls.
- Opt-in synchronization, revision conflicts and guest-data ownership on shared devices.
- A versioned, bounded move-log protocol for replay-verified scores. Signing in does not make a client-submitted score honest; offline/imported scores remain self-reported.

Keep guest play available without an account or working API. No fake account buttons, placeholder rankings or implicit uploads are part of this migration.

Before adding login, configure an explicit trusted public HTTPS origin for server-side origin checks behind Traefik. The internal HTTP request URL does not itself represent the public TLS origin; do not solve this by trusting arbitrary forwarded headers. Account-specific SSR must also use separate network-only routes rather than the service worker's anonymous root shell.

No release or container publication is planned until login and social features are implemented. Merging this foundation does not change the existing published image or live deployment.

## Verification

The migration was checked with 125 game/unit tests, eight Node HTTP/runtime tests, four stable-release selection tests and 80 passing Chromium desktop/phone tests (six intentionally platform-specific skips). Browser coverage includes the SSR document, real health route, true 404s, preserved saves and seed links, portaled theme inheritance, offline API isolation, controls, dialogs, all eleven skins and portrait/landscape viewport limits.

A same-origin upgrade check served the actual old 1.3.0 client/worker, switched to the new Start runtime, accepted its update prompt and confirmed the seeded save survived both activation and an offline reload, without browser errors. Desktop/phone/landscape screenshots were compared with the pre-migration build. The hardened Node container passed health, routing, cache/security headers and restart checks. These checks do not replace physical iPhone/Android testing or prove account security for features not yet built.
