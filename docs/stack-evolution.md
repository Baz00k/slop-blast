# Stack evolution: historical evaluation

Status: superseded by the approved [backend foundation](backend-foundation.md) migration. The evaluation below records the earlier staged proposal and its research, not the current implementation. TanStack Start, Tailwind and shadcn/ui are now being adopted together; accounts remain separate. Retrieved package versions and runtime descriptions below are historical.

## Decision

**Modernize the existing React/Vite game now; defer TanStack Start until optional profiles and leaderboard work is approved.** Start is now stable, not an alpha/RC recommendation. It is a credible future full-stack choice, but the current single-screen, offline game gains little from server rendering or RPC today. Tailwind/shadcn do not require Start. [1, 2]

Concrete stages:

1. **Next maintenance release:** upgrade the stable toolchain below, keeping the static nginx image, Node 24 build, existing CSS, saves, service-worker update prompt, and offline guest play. Upgrade TypeScript separately from Vite/PWA so failures are attributable. Do not add a router merely to host the existing modal panels.
2. **Next UI feature:** adopt Tailwind 4 plus selected shadcn components for settings/profile dialogs and account/leaderboard screens. Keep the board, drag handling, animation and skin CSS bespoke. Review generated source/dependencies rather than replacing the current UI wholesale.
3. **When accounts become real:** first implement the optional same-origin Node 24 API and persisted SQLite described in [passkey-profiles.md](passkey-profiles.md). Keep the static game independently deployable. Prefer a time-boxed Start spike for the new account/ranking application if its shared routing/server functions justify consolidation; adopt only after the SSR/PWA/runtime gates below pass. If not, ship the separate API without migrating the game. This preserves the existing ADR rather than silently making guest play depend on a server.

This is a staged modernization proposal, not a blanket rejection of Start or authorization to implement profiles.

## Repository baseline

- [package.json](../package.json) requests React 19, Vite 7, TypeScript 5.9, plugin-react 5 and PWA plugin 1. The lockfile currently resolves React/React DOM **19.3.1**, Vite **7.3.7**, TypeScript **5.9.3**, plugin-react **5.2.0**, and vite-plugin-pwa **1.3.0**. React is already at the retrieved latest; changing its range is not itself an upgrade.
- [vite.config.ts](../vite.config.ts) generates the manifest/Workbox cache and uses prompted updates; `/api/` is already excluded from navigation fallback. There is no Tailwind, shadcn, router, API, authentication service or database dependency.
- [Dockerfile](../Dockerfile) builds with Node 24 but runs only unprivileged nginx. [Deployment](deployment.md) and [Traefik configuration](../compose.traefik.yaml) describe a static HTTPS root-origin PWA. Browser-local saves are not container data.
- [App.tsx](../src/App.tsx) owns the game and panels; the deterministic [engine](../src/game/engine.ts) is already separate. Preserve that separation for future server-side replay checks.

## Stable package target, not “install latest blindly”

These are live registry `dist-tags.latest` values retrieved across 2026-10-15/16 UTC; all table targets have non-prerelease versions. Recheck at implementation time and commit the reviewed lockfile. Registry peer compatibility is evidence for a candidate set, **not proof that this repository builds or that every transitive dependency is compatible**. [3]

| Package | Retrieved stable target | Compatibility / action |
| --- | --- | --- |
| TypeScript | **7.0.2** | A real stable registry release, not a proposed nightly. Major compiler migration from 5.9; retain a separate type-check step and review config/build-mode changes before accepting. No declared TS peer range in the packages below proves TS 7 support. |
| Vite | **8.3.4** | Node `^20.19.0 \|\| >=22.12.0`; upgrade with its React plugin. |
| `@vitejs/plugin-react` | **6.1.2** | Peer Vite `^8.0.0`; do not put this plugin on current Vite 7. No need to enable React Compiler as part of this migration. |
| `react`, `react-dom` | **19.3.1**, **19.3.1** | Already resolved locally; keep matching versions. DOM requires React `^19.3.1`. |
| `vite-plugin-pwa` | **2.0.0** | Peer includes Vite 8; Workbox build/window peers `^7.4.1`. Treat v1→v2 as a migration, not a transparent patch. |
| `tailwindcss`, `@tailwindcss/vite` | **4.3.3**, **4.3.3** | Vite plugin peer includes Vite 5.2/6/7/8, so UI adoption need not wait for Start. |
| `shadcn` CLI | **4.21.5** | Node `>=20.18.1`; generated components are owned source, not a single versioned UI runtime. Review the actual generated dependency set. |
| `@tanstack/react-start` | **1.169.2** | Node `>=22.12.0`, Vite `>=8.0.0`; React/DOM peers accept 18 and 19. Current Vite 7 is not its supported Vite target. |
| `@tanstack/react-router` | **1.170.44** | Start 1.169.2 directly depends on this version. Do not force Start and Router to share the same numeric release. |
| `@simplewebauthn/server` | **14.0.3** | Future API only; Node `>=20`. Select/check its browser companion when implementing the existing passkey ADR. |

Keep **Node 24 LTS** (official current 24.x release: **24.22.0**) for CI/build and any future API runtime; Node 26 is currently Current, not the production-LTS choice. Align `@types/node` to the 24.x line rather than registry latest 26.x; retrieved 24.x tag is **24.19.2**. React type packages retrieved latest are **19.3.0** each. Pin/review image digests for releases. [3, 4]

**Important stable-only trap:** Start's current Vite/Node hosting guide recommends `nitro` with `nitro/vite`, but the registry's `nitro` latest is **3.0.260903-beta**. Do not copy `npm install nitro` into this stable-only proposal. Stable `nitropack` **2.13.4** is a different package and is not evidence that the documented `nitro/vite` integration works with it. Do not promise `.output/server/index.mjs` unless the selected adapter actually emits it. A supported stable adapter/custom Node fetch bridge needs its own spike; otherwise defer consolidation. Stable `srvx` **1.0.5** exists, but the official guide's concrete srvx command is for Rsbuild output, not a verified drop-in Vite recipe. [3, 5]

## What Start would change

Start adds typed routes/search parameters, loaders, server routes/functions, client/server builds and optional SSR. It does **not** provide passkey enrollment, durable sessions, a database schema, score validation, anti-cheat, sync conflict handling or offline API execution automatically. Server functions are network calls from the browser. Keep these as explicit backend work; React Server Components remain experimental and are out of this stable-only plan. [1, 6]

### Isolate the game before introducing SSR

The immediate hazard is import-time browser execution, not simply a missing `typeof window` check:

- `App.tsx:92` calls `challengeSeed()` at module scope; [storage.ts](../src/storage.ts) reads **`location.search`** unguarded. Module-scope session initialization also reads `localStorage` (caught on failure), and render initializers read settings/saves and choose date/random seeds. These can crash a server import or produce divergent state. There is no literal module-scope `window` access in App today; its window listeners are effects. Do not misdiagnose all browser APIs as import-time bugs.
- `App.tsx` statically imports `virtual:pwa-register/react`. Keep registration/update UI browser-only; effects and event handlers for audio, pointer capture, install prompts, sharing, clipboard and downloads also stay on the client. The PWA docs specifically warn about SSR/SSG virtual-module imports. [7]
- Proposed boundary: browser-only game module, dynamically imported **after mount** behind an SSR-safe placeholder; move challenge/session initialization into browser boot rather than module globals. Use Start's `ssr: false` on the game route and an appropriate `ClientOnly`/lazy boundary. Neither `ssr: false` nor wrapping an already statically imported unsafe module in `ClientOnly` prevents its top-level evaluation. Validate the actual server import graph. Keep root shell, errors and loaders free of game/storage imports. [6, 8]
- Keep `slop:*` keys, save formats, challenge query links, root origin and exports unchanged. Never send a guest save to an account automatically. Retain the pure engine as shared code; do not import App/storage/audio from server replay verification.

### SPA mode is useful, but not a PWA/server shortcut

Start supports `tanstackStart({ spa: { enabled: true } })`; it prerenders an SSR-built root shell (default **`/_shell.html`**) and renders matched routes on the client. Thus even SPA mode needs a safe root/import graph at build time. Static hosting is possible when only static/client features are used; live server functions/routes still need a server. `ssr: false` alone is not static export. [2, 8]

There is no verified turnkey Start/PWA integration in this investigation. Retaining a Vite plugin is plausible, not proof that its output is correct under Start's multi-environment build. A migration must:

1. Generate/precache the **actual client output and shell**, manifest, fonts, icons and lazy game chunks, not assume today's `dist/index.html`. Load once online, then test offline launch and direct/reloaded challenge routes.
2. Align Workbox navigation fallback and nginx fallback with the emitted shell. Preserve missing-asset 404s and immutable hashed assets. Explicitly exclude `/api` and `/api/…`; if used, also exclude Start's default **`/_serverFn/`** endpoints. Do not let a failed API request return cached HTML. [2, 7]
3. Keep auth/session/private responses `no-store` and out of runtime caches; no service-worker upload queue for passkey ceremonies. Keep offline guest play functional when logged out or the API is unavailable.
4. Preserve prompted updates so a game is not interrupted by forced refresh. Test an installed old worker upgrading to the new shell, not just a fresh browser. Do not use clearing site data as a migration step.

## Runtime and account-stage boundaries

**Recommended first backend deployment:** existing nginx PWA plus one optional, non-root **Node 24 API** container. Existing Traefik handles HTTPS and explicit higher-priority same-host `/api` routing; no public API host port or second bundled proxy. A future consolidated Start image would instead need a real Node runtime, health endpoint and deliberate static/cache/security headers—the current nginx-only image cannot execute server functions. Preserve the same public origin/RP ID across either layout. [5; local deployment ADR]

Mount a dedicated SQLite **directory** volume for DB/WAL/journals; keep the remaining container filesystem read-only where possible. One writer/API instance initially, explicit transactional migrations, consistent off-host backups and a tested fresh-volume restore. A Docker volume is not a backup. Do not place SQLite in the image layer or confuse it with browser save storage. [9, 10]

Follow [passkey-profiles.md](passkey-profiles.md) for stable HTTPS hostname/RP ID, one-time challenges, user verification, secure server-side sessions, CSRF defenses, multi-passkey recovery limitations and opt-in sync. Use maintained SimpleWebAuthn rather than handwritten cryptography. Passkeys establish account control, **not score honesty**: retain self-reported/offline scores separately; replay verification requires a new bounded move-log/run protocol and server engine validation, not merely a signed-in `POST score`. None of those endpoints exists today. [11; local passkey ADR]

## Effort and acceptance gates

Planning estimates, not measured delivery promises: stable toolchain refresh **1–2 developer days**; incremental Tailwind/shadcn shell **1–3 days** depending on visual regressions; Start migration/parity spike **3–5 days**, excluding account/backend implementation. Main migration work is route/document bootstrap, browser initialization, generated routes/types, PWA output and Docker/CI tests—not rewriting the engine. Accounts, security review and replay ranking remain a separate multi-step feature project.

Before shipping any upgrade: type-check, unit tests, production build, all Playwright projects, Docker smoke test; verify existing saves/export/import, pointer/keyboard play, real mobile install/offline and prompted upgrades. Before adopting Start: additionally prove server imports cannot touch browser state, no hydration warnings or save overwrites, deep-link/offline shell parity, correct API 401/404 handling, stable-only dependency tree and working hardened Node 24 runtime on amd64/arm64. **If these fail, keep the modernized Vite PWA and separate API.** No reason to block gameplay improvements on a framework migration.

## Primary sources

1. [Start overview and stable status](https://tanstack.com/start/latest/docs/framework/react/overview.md).
2. [Start SPA mode](https://tanstack.com/start/latest/docs/framework/react/guide/spa-mode.md), checked directly and through Context7.
3. Official npm registry metadata: [TypeScript](https://registry.npmjs.org/typescript), [Vite](https://registry.npmjs.org/vite), [React plugin](https://registry.npmjs.org/@vitejs%2fplugin-react), [React](https://registry.npmjs.org/react), [React DOM](https://registry.npmjs.org/react-dom), [PWA](https://registry.npmjs.org/vite-plugin-pwa), [Tailwind](https://registry.npmjs.org/tailwindcss), [Tailwind Vite](https://registry.npmjs.org/@tailwindcss%2fvite), [shadcn](https://registry.npmjs.org/shadcn), [Start](https://registry.npmjs.org/@tanstack%2freact-start), [Router](https://registry.npmjs.org/@tanstack%2freact-router), [SimpleWebAuthn](https://registry.npmjs.org/@simplewebauthn%2fserver), [Nitro](https://registry.npmjs.org/nitro), [nitropack](https://registry.npmjs.org/nitropack), [srvx](https://registry.npmjs.org/srvx), [Node types](https://registry.npmjs.org/@types%2fnode), [React types](https://registry.npmjs.org/@types%2freact), [DOM types](https://registry.npmjs.org/@types%2freact-dom). Version claims above are retrieval-time metadata, not evergreen pins.
4. [Node release status](https://nodejs.org/en/about/previous-releases).
5. [Start hosting: Vite, Nitro, Node/Docker and custom fetch servers](https://tanstack.com/start/latest/docs/framework/react/guide/hosting.md), checked directly and through Context7.
6. [Start execution model and client/server boundaries](https://tanstack.com/start/latest/docs/framework/react/guide/execution-model.md), checked directly and through Context7.
7. [Vite PWA SSR/SSG caveats](https://vite-pwa-org.netlify.app/guide/faq.html#navigator-window-is-undefined), queried through Context7 against the official docs repository.
8. [Start selective SSR](https://tanstack.com/start/latest/docs/framework/react/guide/selective-ssr.md).
9. [Docker volume lifecycle](https://docs.docker.com/engine/storage/volumes/).
10. [SQLite consistent backups](https://www.sqlite.org/backup.html).
11. [SimpleWebAuthn server](https://simplewebauthn.dev/docs/packages/server) and [WebAuthn specification](https://www.w3.org/TR/webauthn-3/).

UI adoption references: [shadcn existing Vite setup](https://ui.shadcn.com/docs/installation/vite), [Tailwind Vite setup](https://tailwindcss.com/docs/installation/using-vite), [browser compatibility](https://tailwindcss.com/docs/compatibility). Tailwind 4 targets Safari 16.4+, Chrome 111+, Firefox 128+; its Preflight/theme changes need regression checks against the existing game CSS. Do not follow scaffold instructions that replace the stylesheet wholesale. Tailwind compatibility was also checked through Context7.
