# Development

Commands live in [`package.json`](../package.json); CI coverage lives in [the check workflow](../.github/workflows/ci.yaml).

## Browser-only imports

Keep browser storage, audio, installation and game UI behind the client-only lazy boundary. Wrapping an eager browser-only import in `ClientOnly` does not make its module initialization server-safe.

## Physical-device validation

Use physical devices to check passkey providers, audio, haptics and installation; browser automation cannot establish those integrations. Phones opening a development machine's LAN address need trusted HTTPS: localhost's exception applies only on the device itself.

Before shipping an update, test browser-save survival through reload, server restart and a same-origin update, then offline launch on iOS and Android. Cover both an existing installed session and a fresh profile. Preserve site data when troubleshooting service-worker updates so the test also exercises save retention.
