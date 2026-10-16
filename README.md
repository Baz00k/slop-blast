<img src="public/icon.svg" width="88" height="88" alt="Slop Blast mint block S icon">

# Slop Blast

Make a little room. A free, ad-free block puzzle for your browser and home screen, built with React, TypeScript, TanStack Start, Tailwind CSS and shadcn/ui. Play offline after the first successful load. Guest progress stays on your device. Optional passkey accounts add usernames, cloud continuation, friends and replay-verified leaderboards when enabled by the operator.

These account features are source-only until the next deliberate release. The published 1.3.0 image remains unchanged.

## Play

Place pieces on the board to complete rows and columns. Each placed block earns **1 point**. Clearing lines adds **10 × lines² × combo**, and clearing the entire board adds **100 points**. Your combo extends when you clear again within three moves.

**Under Rules 3, every fresh Classic tray has a solution.** The dealer proposes varied, size-weighted triples and accepts only a verified placement sequence, with a bounded constructive fallback. This reduces the old small-piece bias without dropping the fairness guarantee. It never uses score, session length, spending, or performance targets. Your choices can still block the remaining pieces. This is our contract, not a claim to reproduce the original's unpublished algorithm.

**Daily challenge** is endless Classic play with a forced UTC-date seed. Everyone starts with the same three pieces; identical boards and moves produce identical future trays. There is no gameplay move limit or simple finite puzzle. Replay the same day or share its seed with a friend. Ordinary shared scores remain self-reported; ranked Daily runs require a server-issued binding and verified replay.

Eleven original **block skins** change the blocks themselves, independently of the three overall themes: Gems, Jellies, Candy, Pixels, Cheese, Fuzzy, Glass, Slime, Single color, Rainbow, and Leather. A clean sweep cycles skins automatically; disable this in Settings or choose a fixed skin at any time without altering the run.

**Alpha reset:** 1.2 starts a fresh Rules 3 save namespace and accepts only current-format backups. There is no legacy migration. Old browser entries are not deleted, but are not loaded. This deliberately simplifies alpha development; prior scores/runs do not carry into this version.

Version 1.3 retains 1.2 Classic saves, records, and preferences. Obsolete finite Daily positions are not resumed as endless games; Daily starts fresh with the selected date's seed.

## Sound, haptics and controls

Enable sound in Settings or the game toolbar. Enabling it plays a short preview. Audio unlocks directly from user gestures and schedules after the audio context resumes. Physical output still depends on browser/device audio policy and volume.

Android browsers with Vibration API support can vibrate on placement. **iPhone Safari does not support web vibration**, including installed web apps; its haptic option is disabled with an explanation. No unsupported workaround is presented as working haptics.

Touch dragging has a 1.5× movement gain; mouse remains 1:1. Completed rows and columns are highlighted before placement, independently of the active skin. Score digits roll vertically like an odometer, with instant updates under reduced motion. Main mobile gameplay is a fixed viewport, with scrolling restricted to secondary dialogs. Page theme (Arcade, Bloom, Midnight) styles the whole app, including dialogs; block skins remain independent. Install controls hide in standalone/installed windows and after the browser reports installation.

## Install on your home screen

Open the deployed app over **HTTPS** first and let it finish loading.

- **iPhone / iPad:** open in Safari, tap Share, then **Add to Home Screen** (you may need to scroll the share sheet), and confirm **Add**.
- **Android:** open in Chrome, use **Install app** or **Add to Home screen** in the browser menu, and confirm. Browser wording varies.
- **Desktop:** use the browser's install icon in the address bar or its install-app menu, where supported.

The installed app opens in its own window. Once cached, the game works without a connection; loading a shared link on a new device still requires a first online visit. Install availability varies by browser. If the install option is missing, you can still play in the browser.

Local saves belong to the browser profile and this exact site origin. **Server/container restarts do not erase them.** Clearing site data, using a private session, changing the domain, or the browser reclaiming storage can remove progress. Settings provides **Export saves / Import saves** for portable backups. Import validates data and asks before replacing matching saves. A share link shares a challenge, not your local save. The app has no analytics; your hosting provider or reverse proxy may still keep ordinary access logs.

## Accounts, cloud saves and friends

Accounts are optional and use **passkeys**, not email or passwords. Choose a public username, add a second passkey for safety and sign in on another device using your browser's passkey picker. There is no email reset: losing all passkeys and provider recovery paths means losing account access.

Cloud continuation is separately opt-in and syncs the active game, not every historical record or preference. Conflicts preserve both versions for an explicit choice. Signing in does not silently upload guest data. Mutual friend requests use exact usernames; blocking and removal are available without chat or contact discovery.

Start a ranked Classic or Daily run to enter global or friend leaderboards. The server computes its score by replaying legal placements from a server-issued seed. Legacy saves, guest games and shared challenge scores remain unranked. Replay verification is not bot detection. The initial ranking proof is capped at 2,000 moves; longer games remain playable and saveable.

See [Accounts and social play](docs/accounts-and-social.md) for setup, privacy, recovery limits, conflict behavior and backup requirements.

## Run locally

Requires Node.js 24 and npm (`.nvmrc` selects 24).

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. To build and run the production Node server:

```sh
npm test
npm run build
npm start
```

Install Chromium and run the desktop and phone browser suites:

```sh
npx playwright install chromium
npm run test:e2e
```

These are commands to run, not a claim that tests have passed in your environment. `npm start` serves the production build on port 8080; `HOST` and `PORT` configure the bind address. `npm run preview` is an alias for the same production server, not Vite's static preview.

## Run with Docker

Requires Docker with the Compose plugin.

```sh
docker compose -f compose.yaml -f compose.build.yaml -f compose.local.yaml up --build -d
curl --fail http://localhost:8080/healthz
```

Open <http://localhost:8080>. The local override binds only to loopback. For production, the base Compose file pins `ghcr.io/baz00k/slop-blast:v1.3.0` and publishes no ports. Attach your existing **Traefik** with `compose.traefik.yaml`; no reverse proxy is bundled. HTTPS is required on real phones for offline/PWA features. Localhost is a browser exception.

Source builds run a non-root Node.js 24 server on port 8080, serving both the Start application and built client assets. No nginx or second reverse proxy is bundled. SQLite persists account data in the `slop-data` volume at `/data`; back it up separately. Configure `SLOP_PUBLIC_ORIGIN` to the exact stable HTTPS origin to enable accounts, or leave it empty for guest-only play. `/healthz` checks the HTTP runtime; `/api/health` exercises a Start server route. See [Deployment](docs/deployment.md) for Traefik, private GHCR authentication, immutable version/digest pins, rollback, restart tests, and verification. The published 1.3.0 image predates the backend; use the source-build override to test this branch.

Prefer the pinned release for controlled upgrades. To follow new stable releases automatically on your next pull, set `SLOP_BLAST_IMAGE=ghcr.io/baz00k/slop-blast:latest`. The `latest` channel is verified against the highest published stable version; pulling and recreating the container is still required. Settings shows the app version, and an installed PWA may need its pending update accepted.

## Fidelity and verification

The familiar 8×8 / three-piece / simultaneous-clear / no-rotation loop is retained. Our scoring is explicit rather than claimed identical to the original. [Gameplay research](docs/gameplay-fidelity.md) distinguishes publisher evidence from unpublished or version-dependent rules, including adaptive generation and automatic skin swaps. Skins are original artwork/CSS, not extracted assets.

Unit tests cover generator witnesses, adversarial boards, scoring, replay rejection, audio lifecycle, backup/restore and account validation. Browser tests cover production offline play, Chromium touch input, rolling digits, clear previews, installed display modes, daily seeds, phone scroll lock, themes, skins, saves, dialogs and real WebAuthn assertions using a virtual authenticator. Physical-device testing remains separate; emulation is not a claim of physical audio/haptic output or passkey-provider interoperability.

Dependabot checks npm, Docker and GitHub Actions weekly. The app uses the stable TypeScript 7/Vite 8/React 19 toolchain; Node types track the deployed Node 24 LTS runtime. [Backend foundation](docs/backend-foundation.md) explains the client/server boundary, UI conventions, offline caching and remaining account work.

## Original work

Slop Blast uses familiar block-placement and line-clearing ideas with its own presentation and original mint-block icon artwork. It does not include copied game branding or copyrighted game assets. Built in [T3 Code](https://t3.codes).
