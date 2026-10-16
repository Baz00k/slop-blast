# Development

Commands live in [`package.json`](../package.json); CI coverage lives in [the check workflow](../.github/workflows/ci.yaml).

## Server-only configuration

Keep account configuration server-side; reserve `VITE_*` variables for intentionally public build metadata. Keep private account identifiers and credential/session material out of frontend environment variables, URLs and logs.

## Physical-device validation

Use physical devices to check passkey providers, audio, haptics and installation; browser automation cannot establish those integrations. Phones opening a development machine's LAN address need trusted HTTPS: localhost's exception applies only on the device itself.

Before shipping an update, test browser-save survival through reload, server restart and a same-origin update, then offline launch on iOS and Android. Cover both an existing installed session and a fresh profile. Preserve site data when troubleshooting service-worker updates so the test also exercises save retention.
