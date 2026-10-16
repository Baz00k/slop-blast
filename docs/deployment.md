# Deploying Slop Blast

Slop Blast uses TanStack Start with a non-root **Node.js 24 HTTP server**. One container serves built client assets, anonymous server-rendered document shells and same-origin Start server routes. Optional passkey accounts, cloud continuation, friends and rankings use SQLite in a local volume; no separate database service is required. Use your existing Traefik for HTTPS and public routing; no nginx, second reverse proxy or TLS service is bundled. Guest gameplay still runs locally in the browser.

This migration is source-only until a new release is explicitly published. The default published `v1.3.0` image still uses the previous static runtime. Use the source-build override below to test the new server; do not assume pulling `latest` installs untagged source changes.

## Production: existing Traefik

The default image is `ghcr.io/baz00k/slop-blast:v1.3.0`. The `v` prefix is intentional and matches the Git release tag. Production `compose.yaml` has no build and publishes **no host ports**. Source-built containers run as the Node image's non-root `node` user (UID/GID 1000), with a read-only root filesystem, temporary `/tmp`, all capabilities dropped, and privilege escalation disabled. The `slop-data` named volume mounts `/data`, including SQLite WAL files. Do not delete the volume during updates. See [account operations](accounts-and-social.md) before enabling registrations: configure the exact public origin/RP ID and establish off-host backups.

Your Traefik must already have its Docker provider, HTTPS entrypoint, certificates, and HTTP-to-HTTPS redirect configured. Set the external network to the actual Docker network shared with Traefik; Compose does not create it. The domain is a hostname, without a scheme or path.

```sh
export SLOP_BLAST_DOMAIN=play.example.com
export TRAEFIK_NETWORK=traefik
export TRAEFIK_ENTRYPOINT=websecure
docker compose -f compose.yaml -f compose.traefik.yaml config
docker compose -f compose.yaml -f compose.traefik.yaml pull
docker compose -f compose.yaml -f compose.traefik.yaml up -d --no-build
docker compose -f compose.yaml -f compose.traefik.yaml ps
curl --fail https://play.example.com/healthz
```

You can put these non-secret settings in a deployment-host `.env` file instead. The example enables TLS routing but does not provision certificates. If your Traefik requires a router-specific certificate resolver rather than an entrypoint default, add `traefik.http.routers.slop-blast.tls.certresolver: YOUR_EXISTING_RESOLVER` in your own override. Router/service names in this example assume one Slop Blast instance per Traefik; use unique labels for multiple instances. The backend uses HTTP on container port 8080 over the shared Docker network. Do not publish 8080 publicly or mount the Docker socket into this app.

Serve the site at the root of a stable HTTPS origin, such as `https://play.example.com/`; root-relative manifest URLs and scope `/` do not support subdirectory hosting. Service workers require HTTPS except on localhost. A phone opening `http://192.168.x.x:8080` is not using localhost. DNS, public ports, certificate issuance, renewal, redirects, and optional HSTS belong to your existing Traefik configuration, outside this project.

### Private GHCR access

The workflow does not change package visibility. If the package is private, grant the deployment identity access and authenticate with a token permitted to read packages (including organization SSO where required). Enter the token through the terminal prompt or a secret manager, never in Compose, a URL, or source control:

```sh
docker login ghcr.io --username YOUR_GITHUB_USERNAME
```

Use a Docker credential helper. A private image does not make the deployed game URL private. Add access control in your existing proxy if needed. Container request logs go to stdout/stderr and may contain challenge URLs; configure host log retention accordingly.

## Local source build and optional loopback port

Source builds are explicitly opt-in. `compose.build.yaml` selects `slop-blast:local`, while `compose.local.yaml` adds only a loopback host port:

```sh
docker compose -f compose.yaml -f compose.build.yaml -f compose.local.yaml up -d --build
curl --fail http://127.0.0.1:8080/healthz
```

Set `SLOP_BLAST_PORT` to choose another loopback port. For local access to the published image, omit `-f compose.build.yaml`. For a source build behind Traefik, use the build and Traefik overrides without the local override. Base images use maintained tags rather than digest pins; use `docker compose -f compose.yaml -f compose.build.yaml build --pull` when deliberately rebuilding for base-image security fixes. Previously published release images are not rebuilt in place.

## Saves, restarts, updates, and rollback

Local saves and preferences live in **that browser's storage for that origin**, not in the container. Restarting or replacing the container does not touch them. Opted-in active games also have a private cloud copy in SQLite; replacing the container retains it only if the same data volume is attached. Same-origin updates normally retain browser storage, but **alpha 1.2 intentionally starts a new Rules 3 namespace**, without migrating prior games/scores/settings. Prior entries are left untouched but not loaded; current backup imports accept only the new format. Browser cleanup, private browsing, eviction, device loss, or clearing site data can still lose unsynced progress. Passkey account recovery has no email fallback. Ordinary shared scores remain self-reported; only server-issued and replay-verified runs qualify for rankings.

Version 1.3 keeps the Rules 3 namespace and preserves 1.2 Classic runs, records, and preferences. Its endless Daily mode rejects obsolete finite-puzzle saves and starts from the selected UTC-date seed instead. Backups containing those removed finite Daily positions are rejected; export a new backup after updating.

Keep the scheme, hostname, and port stable. Moving from HTTP to HTTPS, changing a subdomain, or changing the port creates a different origin and does not transfer existing saves. Before changing origin or rolling back across save-format changes, use any available in-app export/backup feature and retain the export separately; this deployment does not supply a server backup service. A container volume cannot back up browser storage.

### Pin and update

Choose a channel deliberately: the base Compose file pins a version for predictable upgrades. `ghcr.io/baz00k/slop-blast:latest` is also supported and tracks the highest published stable SemVer release. It is a moving tag: you must pull it and recreate the container to receive an update. For reproducible deployments and rollback, pin the exact version or registry manifest digest.

```sh
export SLOP_BLAST_IMAGE=ghcr.io/baz00k/slop-blast:v1.3.0
# Alternatively: export SLOP_BLAST_IMAGE=ghcr.io/baz00k/slop-blast@sha256:YOUR_MANIFEST_DIGEST
docker compose -f compose.yaml -f compose.traefik.yaml pull
docker compose -f compose.yaml -f compose.traefik.yaml up -d --no-build
```

Record the previous image digest before updating. To roll back, set `SLOP_BLAST_IMAGE` to that known-good version/digest and run the same two commands. Keep the same public origin. **Do not clear site data, rewrite saves, or remove browser storage as a deployment step.** Rolling back an application image neither rolls back browser saves nor guarantees that an older app understands a newer save format. Check release compatibility notes and keep a browser export before risky rollbacks. Existing tabs can still run a cached app version until the prompted service-worker update is accepted or the browser activates a new worker. Check both an already-installed session and a fresh profile.

For account-enabled builds, also record the SQLite schema version and take an online database snapshot **before** updating. Schema 2 adds materialized rankings and compacts save receipts; a schema-1-only image cannot open the migrated database. Database rollback requires a pre-upgrade snapshot restored into a new volume with its matching image, losing changes since that snapshot. Never delete `slop-data` or run `docker compose down -v` as an update or rollback step. See [backup and restore](accounts-and-social.md#backups-and-restore).

To follow the stable channel, set `SLOP_BLAST_IMAGE=ghcr.io/baz00k/slop-blast:latest`, then run `pull` and `up -d --no-build` as above. Existing containers do not update merely because the registry tag moved. Check the app version in Settings after accepting any pending PWA update; do not clear browser data to refresh the app.

## Release process

`.github/workflows/ci.yaml` runs on PRs, pushes to `main`, `v*` tags, and manual dispatch. It runs `npm ci`, formatting, unit tests, production build, **all configured Playwright projects**, Compose validation, and a hardened container smoke test including `docker restart`. Chromium is installed for the current Chromium-based projects; add the corresponding browser install if adding other engines. All external Actions are pinned to official release commit SHAs whose action runtime is Node 24. CI and the Docker build use Node 24 too. Update pins deliberately against official releases; self-hosted runners must support these modern Actions.

Only a pushed stable release tag publishes images, after checks pass. A tag such as `v1.1.0` must exactly match `1.1.0` in `package.json` and both root version entries in `package-lock.json`. The validation script rejects prereleases, malformed tags, and mismatches. No branch/PR/manual-dispatch publication, automatic version bump, or GitHub release creation happens here.

For a maintainer preparing a release (these commands are intentional manual actions):

1. Choose a SemVer version: patch for compatible fixes, minor for compatible features, major for breaking compatibility. Review save-format compatibility separately from deployment compatibility.
2. Update the package and lockfile versions together, for example `npm version 1.1.0 --no-git-tag-version`. Keep the production Compose default and Docker/build-override version defaults aligned with the new release. The app's visible version should import the package version rather than maintain a separate string.
3. Run `node scripts/check-release.mjs v1.1.0`, `npm run check`, `npm run test:e2e`, and the Docker smoke test below. Review/commit the release changes and let CI pass.
4. Create an annotated tag on that reviewed commit with `git tag -a v1.1.0 -m 'Slop Blast v1.1.0'`, then explicitly push it with `git push origin v1.1.0`. Do not move or reuse published tags. Apply repository tag rules limiting release-tag creation, update, and deletion to maintainers.
5. Confirm the publish job succeeds and record the manifest digest in release/deployment notes. Document user-visible changes and any save compatibility limits.

The build workflow uses `GITHUB_TOKEN` with job-scoped `packages: write` and publishes a multi-platform manifest for **linux/amd64 and linux/arm64**, tagged with the exact version and `sha-<full-40-character-commit>`. There are no mutable major/minor aliases. `VERSION` and `REVISION` set OCI labels and must match the package; the app imports the package version for display.

`.github/workflows/latest.yaml` runs on a published GitHub release, a successful tag-publication workflow, or manual dispatch. Under the same publication lock, it selects the highest **published, non-draft, non-prerelease** SemVer release and copies its existing multi-platform manifest to `latest` without rebuilding. It verifies both CPU architectures and that `latest` resolves to the exact source digest. An older release finishing later cannot roll the channel backward. It never overwrites version/SHA tags; registry/auth failures fail the job instead of claiming success. If channel promotion needs retrying, dispatch **Promote latest release** from the default branch.

Publication is serialized and fails closed if either release/SHA image tag already exists or the registry cannot verify its absence. This prevents workflow reruns from overwriting published images. GHCR tags themselves are not an immutability boundary against an administrator or another writer: restrict package write access and pin **digests** for registry-enforced content identity. A failed job after a successful push is investigated, not solved by deleting/replacing the tag; publish a new patch release if necessary.

## Verification and cache behavior

```sh
docker build --build-arg VERSION=1.3.0 --build-arg REVISION="$(git rev-parse HEAD)" -t slop-blast:ci .
bash scripts/smoke-container.sh slop-blast:ci
```

The smoke test creates a temporary, hardened container and volume with a randomly assigned loopback port. It checks health, cache/security headers, unknown-route and missing-asset 404s, restarts and replaces the container, compares hashed JavaScript bytes, verifies that an anonymous account session survived on the volume and takes an online database backup. SSR bootstrap data may differ per response. It does **not** claim to test browser-save persistence, physical passkeys or ARM hardware execution. Test a real browser save, reload, restart, and same-origin upgrade on the deployed HTTPS site; also test passkeys, installation and offline use on physical iOS and Android devices.

- HTML, manifests, service-worker scripts, registration scripts, and Workbox runtime scripts receive `Cache-Control: no-store`.
- Content-hashed `/assets/` files receive a one-year immutable cache policy; other static files revalidate.
- `/` is handled by Start. Unknown page routes and missing static assets return 404 rather than a successful game fallback. Seed-sharing URLs remain query parameters on `/`.
- `/healthz` returns `200 ok` independently of application state and browser storage.
- `/api/health` returns JSON from a Start server route. API and server-function responses are `no-store` and excluded from service-worker navigation caches, including unknown routes.
- Responses include CSP, MIME-sniffing protection, framing denial, a referrer policy, and disabled camera/microphone/location permissions. The Node adapter buffers HTML to hash Start's inline bootstrap scripts; arbitrary inline scripts remain disallowed. The offline shell has matching build-time script hashes. Streaming SSR needs a deliberate nonce-based policy before it is enabled. HSTS belongs at Traefik.

Do not override these cache rules at a CDN. HTTP `no-store` does not disable the PWA's intentional offline cache. Load once online before expecting offline play. Never recommend clearing site data as routine update troubleshooting: that can erase saves.
