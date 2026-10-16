# Development

Commands live in [`package.json`](../package.json); CI coverage lives in [the check workflow](../.github/workflows/ci.yaml).

## React Compiler and Oxc

[`vite.config.ts`](../vite.config.ts) enables React Compiler through `@vitejs/plugin-react` and the native `oxc-transform-react` package, targeting React 19's built-in compiler runtime. Vite 8 handles TypeScript/JSX transforms and minification with Oxc; Oxfmt and type-aware Oxlint handle formatting and linting. No Babel compiler plugin is needed.

The native compiler integration is experimental. Keep `oxc-transform-react` pinned within the React plugin's supported peer range and review compiler diagnostics when upgrading. Diagnostics are enabled for development and production client bundles so skipped optimizations remain visible; the React plugin does not compile server renders.

`useGameSocial` has a deliberate `"use no memo"` boundary and is excluded from the React plugin's transforms and ref lint rule: its coordinator mutates external state and performs synchronous journal operations. It retains lazy ref initialization because StrictMode double-invokes state initializers, and constructing a discarded coordinator would write journal ownership records. Do not remove these exceptions without replacing its render-time reads with a subscribed, immutable snapshot. Other components and hooks use automatic compilation; keep render pure and update imperative refs after commit, not during render.

## Server-only configuration

Keep account configuration server-side; reserve `VITE_*` variables for intentionally public build metadata. Keep private account identifiers and credential/session material out of frontend environment variables, URLs and logs.

## Physical-device validation

Use physical devices to check passkey providers, audio, haptics and installation; browser automation cannot establish those integrations. Phones opening a development machine's LAN address need trusted HTTPS: localhost's exception applies only on the device itself.

Before shipping an update, test browser-save survival through reload, server restart and a same-origin update, then offline launch on iOS and Android. Cover both an existing installed session and a fresh profile. Preserve site data when troubleshooting service-worker updates so the test also exercises save retention.
