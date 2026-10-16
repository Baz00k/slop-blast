# Worker generation ownership

## Finding

**The current full build generates the service worker once, not twice.** Keep `runtime/build-offline.mjs` as the generator and do not switch to `injectManifest` to remove work that is not currently happening.

The comments describing an interim VitePWA worker were stale. No functional configuration change is needed for the installed Vite 8.3.4, TanStack Start 1.169.2 and vite-plugin-pwa 2.0.0 combination.

## Build evidence

Investigated with Node 24.22.0 and the frozen `nub.lock` dependencies:

- A temporary preload wrapped the actual `workbox-build.generateSW` export. `nub run build` made exactly one call, targeting `dist/client/sw.js`, with 15 precached assets (722,093 bytes). The call took about 745 ms in that run; this is not a benchmark.
- Running `vite build` alone cleared the previous client output and produced the manifest, icons and browser assets, but no `sw.js`, Workbox runtime or `offline.html`. The wrapper recorded no generation call.
- A temporary config wrapper traced VitePWA's `configResolved` and `closeBundle` hooks. Config resolution ran with `build.ssr` values `false`, `false`, then `true`. Both the client and SSR `closeBundle` hooks subsequently saw the last resolved config with `build.ssr: true`.

This matches the [v2.0.0 main plugin][main], which stores the resolved config in shared context, and the [build plugin][build], which checks `ctx.viteConfig.build.ssr` before generating a worker. It does not check the active environment instead. The observed skip depends on the current environment/config lifecycle; it is **not a supported manifest-only mode** and should be rechecked after build-tool upgrades.

The full build then renders an anonymous SSR document, validates the client-only shell, adds its CSP and writes `offline.html` before calling `generateSW`. That order is necessary: generation during the client build would be too early to include this shell. See [`runtime/build-offline.mjs`](../runtime/build-offline.mjs) and [`package.json`](../package.json).

## Options if duplicate generation appears later

The [v2.0.0 options][types] do not expose a supported manifest-only switch:

- `generateSW: false` is not an option. The public API has a method named `generateSW()`, not a boolean setting.
- `injectRegister: false` disables automatic registration injection, not worker generation. Preserve it: the app imports `virtual:pwa-register/react` and owns its update UI.
- `disable: true` also suppresses [manifest emission][api] and changes [virtual registration loading][main]; it is not suitable here.
- `pwaAssets` configures image generation, not worker generation.
- `integration.closeBundleOrder` only reorders the hook. `beforeBuildServiceWorker` is a preparation callback, not a cancellation hook; [`generateSW` follows it unconditionally][modules]. Neither moves generation past a separate command launched after Vite exits.

If a future upgrade starts generating an interim worker, first reproduce it with a clean output and actual Workbox-call tracing. A version-sensitive adapter could omit only `vite-plugin-pwa:build`'s `closeBundle` hook while preserving `generateBundle` manifest emission and virtual registration modules. That is private-hook coupling, also suppresses optional image generation, and would need explicit compatibility tests. Removing the whole build plugin or tricking the SSR flag would be broader and riskier. Do not add this adapter without an observed need.

## Keep `injectManifest` separate

[`injectManifest`][inject] compiles a user-authored worker and injects precache entries into `self.__WB_MANIFEST`. It uses the [same plugin generation hook][build], so changing strategy alone does not solve generation timing. Setting `injectionPoint: undefined` skips injection, not compilation. Leaving the post-build `generateSW` call would overwrite the custom worker.

A separately tested migration would need to:

1. Compile the custom worker and perform final manifest injection only after the SSR shell exists.
2. Preserve precaching of the shell, lazy game chunks, CSS, fonts, icons and manifest; outdated-cache cleanup; root-only navigation fallback including seed queries; and network-only API/RPC/account traffic.
3. Preserve prompt-mode updates. The custom worker needs the documented `SKIP_WAITING` message listener, without unconditional `skipWaiting()` or `clientsClaim()`.
4. Test build A to build B on the same origin: keep a saved game and an existing tab, observe the update prompt without unsolicited activation/reload, accept it, then verify save retention and offline play. Also test a fresh profile and retain the [physical-device checks](development.md).

## Validation

Executed for this investigation:

- `nub run check`: formatting, lint, 492 unit tests, 18 server tests, 7 script tests, production build and TypeScript passed.
- `nub run test:e2e --grep 'production service worker|warmed production worker'`: all four desktop/phone Chromium cases passed. These cover offline reload/play/save, unvisited seed URLs, and API fetch/navigation isolation.

The tracing wrappers were temporary files outside the repository, not production instrumentation. No `injectManifest` implementation or same-origin update experiment was performed. Future generation changes should additionally inspect the final precache URL coverage and referenced runtime files, rather than relying on build log messages or byte-for-byte HTML/worker comparisons: rendered HTML and its revision can vary between builds.

Version-specific findings use the official v2.0.0 source. Context7 was attempted but its monthly quota was exhausted; hosted documentation was supplemented with pinned source rather than assumed to match the installed version.

[main]: https://github.com/vite-pwa/vite-plugin-pwa/blob/v2.0.0/src/plugins/main.ts
[build]: https://github.com/vite-pwa/vite-plugin-pwa/blob/v2.0.0/src/plugins/build.ts
[types]: https://github.com/vite-pwa/vite-plugin-pwa/blob/v2.0.0/src/types.ts
[api]: https://github.com/vite-pwa/vite-plugin-pwa/blob/v2.0.0/src/api.ts
[modules]: https://github.com/vite-pwa/vite-plugin-pwa/blob/v2.0.0/src/modules.ts
[inject]: https://vite-pwa-org.netlify.app/guide/inject-manifest.html
