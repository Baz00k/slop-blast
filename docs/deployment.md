# Deployment

One Node.js 24 process serves the TanStack Start app, built client assets and same-origin API. Accounts use SQLite; no separate database, identity provider, email service or Redis is required. The container does not include nginx or a TLS proxy. Use your existing Traefik. See the [README](../README.md) for local commands and the release/source-build distinction.

## Configure the stable origin

Confirm the hostname you intend to keep before enrolling real passkeys. For the existing deployment hostname:

```sh
export SLOP_BLAST_DOMAIN=slop-blast.buzuk.dev
export SLOP_PUBLIC_ORIGIN=https://slop-blast.buzuk.dev
export SLOP_RP_ID=slop-blast.buzuk.dev
export TRAEFIK_NETWORK=traefik
export TRAEFIK_ENTRYPOINT=websecure
```

Use your actual existing domain if different. `SLOP_PUBLIC_ORIGIN` is the exact browser-facing origin, including a nondefault port if applicable, with no path or trailing slash. `SLOP_RP_ID` defaults to its hostname and must equal it, without scheme, path or port. Neither is inferred from request or forwarded headers. Empty origin disables accounts; invalid nonempty configuration prevents startup. Settings are server-only, never `VITE_*` variables. Compose can read these non-secret settings from a deployment-host `.env`.

Production requires HTTPS at the site's root; subdirectory hosting is unsupported. HTTP is allowed only for local loopback development. Use `localhost` for local passkeys: IP-address RP IDs are rejected. A phone opening a host's LAN IP is not using localhost and needs trusted HTTPS.

Keep the scheme, host, port and RP ID stable. Changing origin separates browser storage. Changing the RP ID makes existing credentials unusable for the new RP and requires planned re-enrollment while the old deployment remains accessible. An origin change alone does not inherently invalidate a passkey if its RP ID remains valid and the new origin is explicitly allowed; this app requires RP ID and hostname to match. Plan how to preserve browser-local guest progress before any origin change; there is no manual backup flow in Settings. Recovery limits are in [Accounts and social play](accounts-and-social.md).

## Start behind existing Traefik

Traefik must already supply its Docker provider, HTTPS entrypoint, certificates, redirects and an external Docker network. Compose does not create that network or provision TLS. Build this source branch with:

```sh
docker compose -f compose.yaml -f compose.build.yaml -f compose.traefik.yaml config
docker compose -f compose.yaml -f compose.build.yaml -f compose.traefik.yaml up -d --build
docker compose -f compose.yaml -f compose.build.yaml -f compose.traefik.yaml ps
curl --fail "https://$SLOP_BLAST_DOMAIN/healthz"
curl --fail "https://$SLOP_BLAST_DOMAIN/api/health"
```

`compose.yaml` publishes no host ports. Traefik connects by HTTP to container port 8080. Do not expose that port publicly or mount the Docker socket into the app. If your Traefik needs a router-specific certificate resolver, add `traefik.http.routers.slop-blast.tls.certresolver: YOUR_EXISTING_RESOLVER` in your own override. Use unique router/service labels for multiple instances. DNS, certificate renewal, HSTS and public port configuration belong to Traefik.

For local Docker access use the README's `compose.local.yaml` command; `SLOP_BLAST_PORT` changes its loopback-only host port. If accounts are enabled, update `SLOP_PUBLIC_ORIGIN` to match that port. To rebuild with current base-image fixes, deliberately run `docker compose -f compose.yaml -f compose.build.yaml build --pull`. This does not rebuild published releases.

For a released image, omit `compose.build.yaml`, set `SLOP_BLAST_IMAGE` to the chosen version or digest, then run `pull` and `up -d --no-build` with the base and Traefik files. If GHCR is private, grant the deployment identity package-read access, including required organization SSO, then authenticate at the prompt:

```sh
docker login ghcr.io --username YOUR_GITHUB_USERNAME
```

Use a credential helper or secret manager; never put a token in Compose, URLs or source control. Private package visibility does not protect the game's public URL. Add proxy access controls if needed. Logs go to stdout/stderr and can contain challenge URLs; configure retention.

## SQLite ownership and persistence

Use one app instance with its own SQLite directory. Compose mounts `slop-data` at `/data`, with the database at `/data/slop.sqlite`. Keep the database, WAL and shared-memory files together. Fresh volumes inherit UID/GID 1000 ownership and mode 0700 from the image; database files use mode 0600 and the process starts with umask 0077. For a bind mount, provision its ownership and restrictive permissions before startup. Do not run as root to hide permission errors.

The runtime uses the non-root `node` user, a read-only root filesystem, temporary `/tmp`, dropped capabilities and disabled privilege escalation. A container replacement retains account data only when the same volume is attached. Never use `docker compose down -v` or delete `slop-data` during an update or rollback. A [Docker volume](https://docs.docker.com/engine/storage/volumes/) is persistence, not a backup; browser-local guest saves live elsewhere.

## Backups and restore

Choose a backup owner, retention period and acceptable data-loss window before opening registration. Keep encrypted off-host copies and rehearse a restore. A snapshot contains public keys, usernames, private saves and session material; restrict access, and never commit it or serve it through the app.

Create a consistent snapshot while the app runs:

```sh
umask 077
docker compose exec slop-blast node server/backup.mjs /data/backups/pre-update.sqlite
docker compose cp slop-blast:/data/backups/pre-update.sqlite ./pre-update.sqlite
```

Use a unique destination each time; the tool refuses overwrite and checks integrity. It uses [SQLite's online backup API](https://www.sqlite.org/backup.html) to include committed WAL changes, then produces a self-contained rollback-journal snapshot. Do not copy just the live `.sqlite` file. Copy the completed snapshot off-host; `/data/backups` on the same volume is not disaster recovery.

Restore into a new volume while retaining the old volume unchanged. Use a compatible account-enabled image, not a static release image. This example uses the source-built `slop-blast:local`; replace it with the recorded matching image/digest for a real recovery. On a Linux Docker host, prepare a read-only snapshot mount readable by UID 1000:

```sh
export SLOP_RESTORE_IMAGE=slop-blast:local
export SLOP_RESTORE_VOLUME="slop-blast-restore-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 ./restore-input
install -m 600 ./pre-update.sqlite ./restore-input/pre-update.sqlite
sudo chown -R 1000:1000 ./restore-input
docker volume create "$SLOP_RESTORE_VOLUME"
docker compose stop slop-blast
docker run --rm --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --mount "type=bind,source=$(pwd)/restore-input,target=/restore,readonly" \
  --mount "type=volume,source=$SLOP_RESTORE_VOLUME,target=/data" \
  "$SLOP_RESTORE_IMAGE" \
  node server/restore.mjs /restore/pre-update.sqlite /data/slop.sqlite
```

The image initializes the fresh `/data` volume's non-root ownership. The tool refuses an existing destination, validates schema/integrity and foreign keys, and invalidates restored sessions and pending authentication challenges. It leaves the original snapshot untouched. Existing passkeys remain valid. Do not run it against a live database or a file with an outstanding WAL.

Create a deployment-host `compose.restore.yaml` override to select that new volume and matching image:

```yaml
services:
  slop-blast:
    image: ${SLOP_RESTORE_IMAGE:?Set the matching restore image}
volumes:
  slop-data:
    external: true
    name: ${SLOP_RESTORE_VOLUME:?Set the new restore volume}
```

Start without the build override, keeping the original public origin and RP ID configuration:

```sh
docker compose -f compose.yaml -f compose.traefik.yaml -f compose.restore.yaml \
  up -d --no-build --pull never
```

Restrict public traffic at Traefik during the recovery rehearsal. Verify health, real passkey sign-in and a known save, friendship and score before reopening access. Keep the restore override in subsequent deployment commands until the volume selection is made permanent. Restoring loses all changes since the snapshot; communicate that loss window. Unsynced guest progress remains in browser storage and is not in a database snapshot.

## Upgrades and schema rollback

Before updating, record the current image digest and database schema version, take the online snapshot above and keep the compatible pair. To read the schema from the running container:

```sh
docker compose exec slop-blast node --input-type=module -e \
  'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.SLOP_DB_PATH, { readOnly: true }); console.log(db.prepare("PRAGMA user_version").get()); db.close();'
```

The current schema is 3. Startup migrations are numbered and transactional, run before listening and refuse newer schemas. Schema 2 materializes best-per-player rankings and compacts save retry receipts. Schema 3 adds incremental verified game checkpoints, per-mode saves and account records; allow time for backfill. The restore tool accepts schema 1, 2 and 3 snapshots, and the current app migrates an older restored snapshot on startup.

A schema-2-only image cannot open schema 3. Rolling back code is not a database downgrade: restore the pre-upgrade snapshot into a new volume and use its matching image. Never point older code at the upgraded volume. Even with unchanged schema, check release compatibility before downgrading.

For released-image updates, pin a version or preferably a registry manifest digest:

```sh
export SLOP_BLAST_IMAGE=ghcr.io/baz00k/slop-blast@sha256:YOUR_MANIFEST_DIGEST
docker compose -f compose.yaml -f compose.traefik.yaml pull
docker compose -f compose.yaml -f compose.traefik.yaml up -d --no-build
```

`ghcr.io/baz00k/slop-blast:latest` follows the highest published stable release; pulling and recreating is still required. Record the previous digest for rollback. Image rollback also does not roll back browser saves or guarantee old code understands a new save format. Accept any prompted PWA update and check Settings for the running version; test both an existing installed session and a fresh profile without clearing site data.

## Abuse controls before public registration

Persisted app quotas bound session creation, passkey ceremonies, saves, ranking work and request concurrency. Per-actor quotas are checked before shared quotas, and anonymous leaderboard reads have separate capacity from authenticated work. The app does not trust client-supplied forwarded IP headers.

These limits are not DDoS or Sybil protection. Cheap new accounts can exhaust shared budgets or upload slots; new visitors also share preauth capacity. Configure trusted-proxy per-IP limits at Traefik for registration, session creation and signed-in requests, plus connection/body timeouts and request-body limits. Configure IP extraction for your actual trusted proxy chain, not arbitrary forwarded headers. Monitor quota failures, latency and database/disk growth before widening access. Do not weaken origin/RP-ID checks to solve proxy problems.

## HTTP, caching and deployment checks

- `/healthz` checks the HTTP runtime; `/api/health` exercises a Start route. A healthy response does not prove passkeys or backups work.
- HTML, manifest, service-worker and registration/runtime scripts use `Cache-Control: no-store`; content-hashed `/assets/` files are immutable for a year. Other static files revalidate. Do not override these policies at a CDN.
- API and server-function responses are network-only and `no-store`. The intentional offline cache covers the anonymous game, not private data. Unknown pages and missing assets return 404 rather than a successful game shell.
- Responses include CSP, framing denial, MIME-sniffing protection, referrer policy and disabled camera/microphone/location permissions. The Node adapter buffers HTML to hash Start's inline bootstrap scripts; streaming SSR needs a deliberate nonce-based policy first. HSTS belongs at Traefik.

For a source-built image, run the existing hardened smoke check when preparing a deployment:

```sh
docker build --build-arg VERSION=1.3.0 --build-arg REVISION="$(git rev-parse HEAD)" -t slop-blast:ci .
bash scripts/smoke-container.sh slop-blast:ci
```

The version argument must match `package.json`. Verify browser-save survival through reload, restart and same-origin update; then test offline launch, installation and real passkeys on physical iOS and Android devices. Chromium's virtual authenticator and container smoke checks cannot establish provider interoperability, physical audio/haptics or an off-host restore on your deployment host.

## Release controls

`.github/workflows/ci.yaml` checks formatting, unit/server/browser tests, the production build, Compose and hardened-container behavior. Only an explicitly pushed stable `vX.Y.Z` tag publishes after checks pass. The tag must match `package.json` and both root lockfile versions; `node scripts/check-release.mjs vX.Y.Z` validates it. Update the package, lockfile and Compose/build version defaults together, review compatibility and let checks pass before tagging. Tags are maintainer actions; no branch push or manual CI dispatch publishes a release automatically.

Publication produces linux/amd64 and linux/arm64 manifests with exact version and full-commit SHA tags. Publication is serialized and refuses existing tags or unverifiable registry state. Do not delete/reuse tags to retry a partially successful publish. Restrict registry writers and use digest pins; tag immutability is not enforced against an administrator.

`.github/workflows/latest.yaml` copies the highest published, non-draft, non-prerelease release's existing manifest to `latest`, verifies both architectures and digest equality, and does not rebuild or alter version/SHA tags. An older release finishing later cannot move the channel backward. Retry channel promotion through **Promote latest release** on the default branch if needed. Creating a GitHub release and publishing new versions remain deliberate maintainer actions.
