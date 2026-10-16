<img src="public/icon.svg" width="88" height="88" alt="Slop Blast mint block S icon">

# Slop Blast

A free, ad-free block puzzle for your browser and home screen. Play as a guest, offline after the first successful load, with no analytics. Optional passkey accounts add public usernames, cross-device continuation, friends and replay-verified rankings.

The account-enabled Node server is source-only until the next deliberate release; the published `v1.3.0` image remains unchanged. Use the source-build commands below for this branch.

## Play

Place the three pieces on an 8×8 board to complete rows and columns. Pieces cannot be rotated. Each placed block earns 1 point; clearing lines adds `10 × lines² × combo`, and clearing the board adds 100. A clearing move increases the combo; three consecutive non-clearing placements reset it.

Every fresh Classic tray has a solution in some order, including clears between placements. The dealer checks its proposed pieces and uses a witnessed fallback when needed. Your placements can still block the remaining pieces. It does not adjust difficulty to your score or session length.

Daily is endless Classic with a UTC-date seed. The same boards and moves produce the same future trays. There is no gameplay move limit. Challenge links share a seed and self-reported score, not a save or verified leaderboard result. See [Gameplay rules and evidence](docs/gameplay-fidelity.md) for the full contract and primary sources.

Eleven block skins are independent of the Arcade, Bloom and Midnight page themes. Change skins without restarting; optional automatic skin cycling follows an all-clear. Sound has a preview when enabled. Android vibration works where the browser supports it; iPhone Safari has no web vibration, including installed apps. Touch dragging has a 1.5× movement gain; mouse input stays 1:1. Clear previews show completed lines before you drop a piece, and reduced motion disables rolling score animation.

## Install and keep your saves

Load the deployed app over HTTPS and let it finish loading before going offline.

- iPhone/iPad: in Safari, choose Share, then **Add to Home Screen**, then **Add**.
- Android: use **Install app** or **Add to Home screen** in the browser menu.
- Desktop: use the browser's install icon or install-app menu, where available.

Installation is optional and browser support varies. A first visit on a new device needs a connection. Install controls hide after installation and in standalone windows.

Guest saves belong to this browser profile and site origin, not the container. Restarts do not erase them, but clearing site data, private browsing, storage eviction or changing the domain can lose guest progress. Signed-in games save automatically across devices, with separate Classic, Daily and Challenge slots. Account records are retained on the server; preferences remain device-local.

Accounts use passkeys rather than email or passwords. Add another passkey from an independent provider or security key while you have access: there is no email recovery. Friends require mutual acceptance. Fresh signed-in Classic and Daily games enter their leaderboards automatically when completed, without a total move cutoff. Replay verification establishes legal play, not that a human played it. [Accounts and social play](docs/accounts-and-social.md) covers recovery, privacy and save ownership. Hosting providers and reverse proxies may keep access logs even though the game has no analytics.

## Run locally

Use Node.js 24 and npm; `.nvmrc` selects 24. From the repository root:

```sh
npm ci
npm run build
SLOP_PUBLIC_ORIGIN=http://localhost:8080 SLOP_RP_ID=localhost npm start
```

Open <http://localhost:8080>. This enables local passkey accounts. Use `localhost`, not `127.0.0.1`, so the browser can use the RP ID. To run guest-only, omit both `SLOP_*` variables. `npm start` requires the preceding build: a missing `dist/server/server.js` error means you need to run `npm run build`. Rebuild after source changes. The Node server reads process environment variables; it does not load `.env` automatically.

For the development server instead:

```sh
SLOP_PUBLIC_ORIGIN=http://localhost:5173 SLOP_RP_ID=localhost npm run dev
```

Keep the configured origin's port identical to the URL Vite prints. Production defaults to port 8080; `HOST` and `PORT` change its bind address. `npm run preview` is an alias for `npm start`, not a static Vite preview. Local npm accounts use `data/slop.sqlite` unless `SLOP_DB_PATH` is set.

## Run with Docker

Requires Docker with the Compose plugin. To build this checkout and expose a loopback-only port:

```sh
SLOP_PUBLIC_ORIGIN=http://localhost:8080 SLOP_RP_ID=localhost \
  docker compose -f compose.yaml -f compose.build.yaml -f compose.local.yaml up --build -d
curl --fail http://localhost:8080/healthz
```

Open <http://localhost:8080>. Omit the two environment variables for guest-only play. One non-root Node 24 container serves the app and API; SQLite lives in the `slop-data` volume at `/data`. There are no external database, identity or email services. Production Compose publishes no host ports and uses your existing Traefik for HTTPS. See [Deployment](docs/deployment.md) for configuration, backups, restore, abuse limits and releases. Phones accessing a LAN address need trusted HTTPS for passkeys and offline/PWA features; localhost's exception applies only on the device itself.

## Development

```sh
npm run check
npx playwright install chromium
npm run test:e2e
```

The app uses React, TypeScript, TanStack Start, Tailwind and owned shadcn/ui primitives. `src/game/engine.ts` is platform-independent and shared with replay verification. Routes own the server-safe shell; browser storage, audio, installation and the game UI stay behind the client-only lazy boundary. Wrapping an eager browser-only import in `ClientOnly` does not make its module initialization server-safe. Shared UI primitives live in `src/components/ui`; the board and drag geometry keep their specialized CSS.

Browser automation uses Chromium, including its virtual WebAuthn authenticator. Check real passkey providers, audio, haptics and installation on physical devices separately. Service-worker updates prompt before activation; do not clear site data to refresh the app.

Slop Blast uses original branding, mint-block icon artwork and block skins, without extracted game assets. Built in [T3 Code](https://t3.codes).
