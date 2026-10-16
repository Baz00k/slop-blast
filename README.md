<img src="public/icon.svg" width="88" height="88" alt="Slop Blast mint block S icon">

# Slop Blast

A free, ad-free block puzzle for your browser and home screen. Play as a guest, offline after the first successful load, with no analytics. Optional passkey accounts add public usernames, cross-device continuation, friends and replay-verified rankings.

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

Accounts use passkeys rather than email or passwords. Fresh signed-in Classic and Daily games enter their leaderboards automatically when completed, without a total move cutoff. Score notifications show available positions among friends and everyone. Read [Accounts and social play](docs/accounts-and-social.md) for passkey recovery, save conflicts, friendships and privacy, and [Ranking trust limits](docs/accounts-and-social.md#ranking-trust-limits) for seed selection, repeated attempts and bots. Hosting providers and reverse proxies may keep access logs even though the game has no analytics.

## Run locally

Use Node.js 24 and [Nub](https://nubjs.com) 0.9.6; `.nvmrc` selects 24 and
`packageManager` pins Nub. Install Nub with `mise use -g nub@0.9.6` or
`npm install -g @nubjs/nub@0.9.6`. From the repository root:

```sh
nub ci
nub run build
PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost nub run start
```

Open <http://localhost:8080>. This enables local passkey accounts. Use `localhost`, not `127.0.0.1`, so the browser can use the RP ID. To run guest-only, omit `PUBLIC_ORIGIN` and `RP_ID`. `nub run start` requires the preceding build: a missing `dist/server/server.js` error means you need to run `nub run build`. Rebuild after source changes. The Node server reads process environment variables; it does not load `.env` automatically. `nub.jsonc` keeps plain-Node runtime behavior, avoiding augmentation differences between development, tests and production.

For the development server instead:

```sh
PUBLIC_ORIGIN=http://localhost:5173 RP_ID=localhost nub run dev
```

Keep the configured origin's port identical to the URL Vite prints. Production defaults to port 8080; `HOST` and `PORT` change its bind address. `nub run preview` is an alias for `nub run start`, not a static Vite preview. Local accounts use `data/slop.sqlite` unless `DB_PATH` is set.

## Run with Docker

Requires Docker with the Compose plugin. To build this checkout and expose a loopback-only port:

```sh
PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost \
  docker compose -f compose.yaml -f compose.build.yaml -f compose.local.yaml up --build -d
curl --fail http://localhost:8080/healthz
```

Open <http://localhost:8080>. Omit the two environment variables for guest-only play. One non-root Node 24 container serves the app and API; SQLite lives in the `slop-data` volume at `/data`. There are no external database, identity or email services. The base Compose file publishes no host ports; production HTTPS routing is configured separately. See [Deployment](docs/deployment.md) for configuration, backups, restore, abuse limits and releases. Phones accessing a LAN address need trusted HTTPS for passkeys and offline/PWA features; localhost's exception applies only on the device itself.

## Development

[Oxfmt](https://oxc.rs/docs/guide/usage/formatter.html) formats the repository;
[Oxlint](https://oxc.rs/docs/guide/usage/linter.html) checks correctness, React
hooks, accessibility and TypeScript types using its native Go type-aware engine.
Generated routes and build outputs are excluded. CI rejects formatting drift,
lint errors and warnings, then runs tests and the production build.

- `nub run format` / `nub run format:check`: write / verify formatting.
- `nub run lint` / `nub run lint:fix`: check / apply safe lint fixes.
- `nub run check`: formatting, lint, unit/server/script tests and build.

`nub.lock` is the only dependency lockfile. Update dependencies with `nub update`
and commit the lockfile; clean CI/container installs use `nub ci`. Dependabot does
not yet support Nub lockfiles, so it only updates Actions and Docker images here.
CI runs `nub audit --prod` to check runtime dependencies for known advisories.
Nub's production install currently also retains optional peer build tools from
TanStack Start; removing those unused packages is a separate image-size follow-up.
React Compiler rules are deferred in `.oxlintrc.jsonc`; existing effects that
intentionally depend on identity transitions have documented inline exceptions.

```sh
nub run check
nub exec playwright install --with-deps chromium firefox webkit
nub run test:e2e
nub run test:cross-browser
```

If another checkout uses the default test port 4173, run
`PLAYWRIGHT_PORT=4273 nub run test:e2e`. Playwright starts its own production
server and refuses to reuse an existing one. Playwright stops Nub with bounded
SIGTERM shutdown so it can forward the signal to its child
process group and let the test command exit.

The app uses React, TypeScript, TanStack Start, Tailwind and owned shadcn/ui primitives. `src/game/engine.ts` is platform-independent and shared with replay verification. Routes own the server-safe shell; browser storage, audio, installation and the game UI stay behind the client-only lazy boundary. Wrapping an eager browser-only import in `ClientOnly` does not make its module initialization server-safe. Shared UI primitives live in `src/components/ui`; the board and drag geometry keep their specialized CSS.

Source layout and focused checks:

- `src/components/game/`: typed game panels, shared settings rows, records and piece rendering. `App.tsx` coordinates gameplay and navigation; specialized board geometry remains in CSS.
- `src/components/ui/`: shadcn/ui Button, Dialog, Input, Switch and Tabs components, styled with Tailwind and shared theme tokens.
- `src/social/`: account, friends and leaderboard UI, cancellable reads, session lifecycle and bounded game-sync journals.
- `src/startup*.tsx`: the anonymous loading shell and recoverable startup errors, independent of browser-only game imports.
- `nub run typecheck` checks application code, unit/browser tests and TypeScript configuration files with strict typing and unused-code checks.
- `src/server/`: runtime configuration, passkey authentication, SQLite migrations, saves, friendships and replay verification; run `nub run test src/server`.
- `server/`: production HTTP adapter and online database backup/restore tools; run `nub run test:server`.
- `runtime/`: anonymous offline-shell build and service-worker policy. `nub run build` builds both client/server output, generates the offline shell and type-checks TypeScript.
- `e2e/`: browser gameplay, account and release checks. Playwright builds and starts its own server on port 4173 with `PUBLIC_ORIGIN`, `RP_ID` and a per-run temporary `DB_PATH`; it does not use your normal local database.
- `scripts/`: release validation, registry channel promotion and container smoke checks. `nub run check` includes script tests, formatting and lint; browser tests run separately.

The full browser suite uses desktop and phone Chromium, including its virtual WebAuthn authenticator. The cross-browser smoke suite checks board layout, rolling scores, themed dialogs and switches in Chromium, Firefox, desktop WebKit and phone WebKit. Check real passkey providers, audio, haptics and installation on physical devices separately. Service-worker updates prompt before activation; do not clear site data to refresh the app.

Slop Blast uses original branding, mint-block icon artwork and block skins, without extracted game assets. Built in [T3 Code](https://t3.codes).
