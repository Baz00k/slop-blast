<img src="public/icon.svg" width="88" height="88" alt="Slop Blast mint block S icon">

# Slop Blast

Make a little room. A free, ad-free block puzzle for your browser and home screen, built with React, TypeScript, and Vite. Play offline after the first successful load. No accounts, analytics, or game server: your progress and preferences are saved locally on your device.

## Play

Place pieces on the board to complete rows and columns. Each placed block earns **1 point**. Clearing lines adds **10 × lines² × combo**, and clearing the entire board adds **100 points**. Your combo extends when you clear again within three moves.

Pieces come from a seeded random sequence, independent of the board. Planning matters, but the game is **not luck-free**: it does not secretly choose pieces to fit the spaces you have left.

The daily challenge gives players a shared seed, and share links let friends try the same challenge. Shared scores are self-reported, not verified by a server or an authoritative leaderboard. A matching seed means a matching piece sequence, not a guarantee of a winning run.

## Install on your home screen

Open the deployed app over **HTTPS** first and let it finish loading.

- **iPhone / iPad:** open in Safari, tap Share, then **Add to Home Screen** (you may need to scroll the share sheet), and confirm **Add**.
- **Android:** open in Chrome, use **Install app** or **Add to Home screen** in the browser menu, and confirm. Browser wording varies.
- **Desktop:** use the browser's install icon in the address bar or its install-app menu, where supported.

The installed app opens in its own window. Once cached, the game works without a connection; loading a shared link on a new device still requires a first online visit. Install availability varies by browser. If the install option is missing, you can still play in the browser.

Saves belong to the browser profile and this exact site origin. They do not sync between devices. Clearing site data, using a private session, changing the domain, or the browser reclaiming storage can remove progress. A share link shares a challenge, not your local save. The app has no analytics; your hosting provider or reverse proxy may still keep ordinary access logs.

## Run locally

Requires Node.js 22 and npm.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. For production output:

```sh
npm test
npm run build
npm run preview
```

Install Chromium and run the desktop and phone browser suites:

```sh
npx playwright install chromium
npm run test:e2e
```

These are commands to run, not a claim that tests have passed in your environment. Vite's preview server is for checking a build, not production hosting.

## Run with Docker

Requires Docker with the Compose plugin.

```sh
docker compose up --build -d
curl --fail http://localhost:8080/healthz
```

Open <http://localhost:8080>. The included Compose configuration binds only to loopback. For real phones or public hosting, put an **HTTPS reverse proxy** in front of the container; plain HTTP on a LAN IP does not provide the secure context needed for service workers and reliable PWA installation. Localhost is a browser exception.

The image builds with Node.js 22, then serves only static files using unprivileged nginx on port 8080. There is no database or persistent server volume. See [Deployment](docs/deployment.md) for HTTPS, private GHCR authentication, updates, cache rules, and verification.

## Original work

Slop Blast uses familiar block-placement and line-clearing ideas with its own presentation and original mint-block icon artwork. It does not include copied game branding or copyrighted game assets. Built in [T3 Code](https://t3.codes).
