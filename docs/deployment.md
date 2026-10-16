# Deployment

## Origin and HTTPS

Choose a stable hostname before enrolling real passkeys. Set the browser-facing `PUBLIC_ORIGIN` and optional `RP_ID` using [`.env.example`](../.env.example). Compose reads a deployment-host `.env`; direct server runs need process environment variables.

Terminate HTTPS at the hosting layer and route the site's root to container port 8080. Keep the app and API on the same origin, preserve request paths and the app's cache headers, and configure HSTS at the HTTPS endpoint. Subdirectory hosting is unsupported. The base Compose file publishes no host ports.

Changing origin separates browser storage. Changing RP ID requires credential re-enrollment while the old deployment remains accessible; this app requires RP ID to equal the origin hostname. Plan migration before changing either. See [account recovery](accounts-and-social.md#recovery-and-deletion) for guest storage and ownership limits.

## Compose

For a local container check:

```sh
PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost \
  docker compose -f compose.yaml -f compose.build.yaml -f compose.local.yaml up --build -d
```

For production, replace the local-port override with your routing/network override. Use the same Compose project and complete file set for every operation, including backups and restores. Set `COMPOSE_FILE` on the deployment host to make that set the default. Omitting an override can remove routing or reconnect an old database volume.

For release images, omit the build override, set `APP_IMAGE` to a version or preferably a registry manifest digest, and use the configuration files from that release:

```sh
docker compose config
docker compose pull
docker compose up -d --no-build
```

For source builds needing current base-image fixes, explicitly rebuild with `build --pull`; pulling a release image does not rebuild it.

## Persistence and upgrades

Run one app instance per SQLite directory. Keep the database, WAL and shared-memory files together. For bind mounts, provision ownership for UID/GID 1000 with directory mode 0700 and file mode 0600. Retain the same data volume across container replacements; `docker compose down -v` deletes it.

Before updating, record the image digest and database schema version and take an [online backup](backups.md). Read the running schema with:

```sh
docker compose exec slop-blast node --input-type=module -e \
  'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true }); console.log(db.prepare("PRAGMA user_version").get()); db.close();'
```

Code rollback is not a database downgrade. Restore the pre-upgrade snapshot into a new volume with its matching image rather than pointing older code at an upgraded database. Even with unchanged schema, check release compatibility: older code may not understand newer browser saves.

After deployment, check `/healthz` and `/api/health`, then real passkey sign-in and a known save. Health endpoints alone do not establish account or recovery readiness. Follow [physical-device validation](development.md#physical-device-validation) before shipping browser-facing changes.

## Abuse controls before public registration

App quotas are not DDoS or Sybil protection. Cheap new accounts can exhaust shared budgets and upload slots; visitors also share preauth capacity. Configure per-IP limits at the hosting layer for registration, session creation and signed-in requests, plus connection/body timeouts and request-body limits. Extract IPs only through the trusted proxy chain. Monitor quota failures, latency and database/disk growth before widening access.

Private registry visibility does not protect the game's public URL; use proxy access controls for private deployments. Hosting and proxy logs can contain challenge URLs even though the app has no analytics, so set an appropriate retention policy.

## Operational branches

- [Backups and restore](backups.md): snapshot retention, disaster recovery and restored-volume cutover.
- [Releases](releases.md): version publication, partial-publish recovery and channel promotion.
