# Development

Commands live in [`package.json`](../package.json); CI coverage lives in [the check workflow](../.github/workflows/ci.yaml).

## React Compiler and Oxc

When upgrading the experimental native compiler, keep `oxc-transform-react` within the React plugin's peer range and check client compiler diagnostics; server renders are uncompiled.

`useGameSocial` stays outside compilation until its mutable coordinator exposes subscribed immutable snapshots. Preserve lazy ref initialization: StrictMode double-invokes state initializers, and a discarded coordinator would write journal ownership records.

## Changing CI

For change-selection rules, edit [`scripts/ci-plan.mjs`](../scripts/ci-plan.mjs) and add a regression test for each exemption. Unknown inputs and unavailable history select full coverage. Main compares against the last successful push run: comparing only adjacent commits would let a docs push cancel an unfinished application check and then skip its work. Preserve `check` as the aggregate gate, including when optional jobs are skipped.

Use `PLAYWRIGHT_SKIP_BUILD=1` only with the build from the same checkout/run. The shared artifact avoids repeated builds; it is not a reusable build cache. The main suite already covers the shared browser specs in Chromium, so the cross-browser config adds the other engines.

Browser downloads follow [Playwright's uncached-install recommendation](https://playwright.dev/docs/ci#caching-browsers): restoration can cost about as much as downloading and cannot restore Linux system dependencies. Measure cache transfer time before adding a browser cache or more shards; extra runners repeat setup and trade runner-minutes for elapsed time.

For publication changes or partial-publication retries, read [Releases](releases.md).

## Schema changes

[`src/server/db/schema.ts`](../src/server/db/schema.ts) is the source of truth for the social database; services reach it only through [the repositories](../src/server/db/repositories/). After editing the schema, generate a migration and commit the `drizzle/` folder with it:

```sh
nub exec drizzle-kit generate --name <change>
```

Treat generated migrations as read-only: on a clean checkout, `generate` reports no schema changes. Startup applies migrations with foreign keys off, so table rebuilds do not trigger cascading deletes, then runs `foreign_key_check` before serving.

## Server-only configuration

Keep account configuration server-side; reserve `VITE_*` variables for intentionally public build metadata. Keep private account identifiers and credential/session material out of frontend environment variables, URLs and logs.

## Physical-device validation

Use physical devices to check passkey providers, audio, haptics and installation; browser automation cannot establish those integrations. Phones opening a development machine's LAN address need trusted HTTPS: localhost's exception applies only on the device itself.

Before shipping an update, test browser-save survival through reload, server restart and a same-origin update, then offline launch on iOS and Android. Cover both an existing installed session and a fresh profile. Preserve site data when troubleshooting service-worker updates so the test also exercises save retention.
