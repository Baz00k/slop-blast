# Deployment

## Quick start

Try a release on your own machine with Docker Compose. Check out the release's tag so the Compose files match the image:

```sh
git clone --branch v3.1.0 https://github.com/Baz00k/slop-blast.git
cd slop-blast
export APP_IMAGE=ghcr.io/baz00k/slop-blast:v3.1.0
export PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost
docker compose -f compose.yaml -f compose.local.yaml up -d --no-build
```

Open <http://localhost:8080>. Before hosting it for other people, read the rest of this guide.

## Origin and HTTPS

Choose a stable hostname before enrolling real passkeys. Set the browser-facing `PUBLIC_ORIGIN` and optional `RP_ID` using [`.env.example`](../.env.example). Compose reads a deployment-host `.env`.

Terminate HTTPS at the hosting layer and route the site's root to container port 8080. Keep the app and API on the same origin, preserve request paths and the app's cache headers, and configure HSTS at the HTTPS endpoint. Subdirectory hosting is unsupported.

Hosting and proxy logs can contain challenge URLs even though the app has no analytics, so set an appropriate retention policy.

Browsers keep saves per origin and passkeys per hostname, so follow the next section to change the address later. See [account recovery](accounts-and-social.md#recovery-and-deletion) for guest storage and ownership limits.

### Move to a new address

One deployment can serve its old and new address together, so players keep their games and passkeys. Choose a new hostname under the same registrable domain, as in `old.example.com` to `new.example.com`: browsers block the saves transfer between unrelated sites.

1. Route the new hostname to the same container and keep the old route. Both need HTTPS, and the proxy must pass the `Host` header on unchanged, because the app tells the two addresses apart by it.
2. Set these and restart. Leave `RP_ID` empty or on the old hostname:

   ```sh
   PUBLIC_ORIGIN=https://new.example.com
   PREVIOUS_ORIGIN=https://old.example.com
   ```

3. Check that `https://old.example.com/.well-known/webauthn` lists the new address, that opening the old address leads to the new one with your games, and that an existing passkey signs in there.

What players see:

- **In a browser:** old links open the same page at the new address, and saves on the device are copied over. If someone has played at both addresses since, the app asks which games to keep.
- **Accounts:** sessions do not move, so everyone signs in once more with the passkey they have. This takes a browser with Related Origin Requests: Chrome or Edge 128, Safari 18, or Firefox 152. Older ones are told to update.
- **Installed apps:** they keep working at the old address. Once updated, they explain the move and link to the new address, where the app has to be installed again. Chrome and Edge 149 and newer can offer to move the installed app themselves.
- **Installed apps on iPhone, iPad and Safari on a Mac:** each has its own storage, so a guest's games cannot be copied. The app suggests creating an account first, which carries over the current game but not records kept on the device.

Keep the old address running for as long as anyone has an account: every passkey, including new ones, belongs to its hostname. Removing `PREVIOUS_ORIGIN` or letting the old domain lapse locks accounts out.

## Compose

To build and run the container from source:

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

The game's URL is open to anyone who can reach it; use proxy access controls for private deployments.

## Persistence and upgrades

Run one app instance per SQLite directory. Keep the database, WAL and shared-memory files together. For bind mounts, provision ownership for UID/GID 1000 with directory mode 0700 and file mode 0600. Retain the same data volume across container replacements; `docker compose down -v` deletes it.

Before updating, take an [online backup](backups.md) and record the database's applied migrations alongside it. List them with:

```sh
docker compose exec slop-blast node --input-type=module -e \
  'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true }); console.table(db.prepare("SELECT name, applied_at FROM __drizzle_migrations ORDER BY id").all()); db.close();'
```

The app applies pending migrations from its image's `drizzle/` folder at startup and refuses to open a database that has a migration it does not know. Code rollback is not a database downgrade. Restore the pre-upgrade snapshot into a new volume with its matching image rather than pointing older code at an upgraded database. Even with unchanged schema, check release compatibility: older code may not understand newer browser saves.

After deployment, check `/healthz` and `/api/health`, then real passkey sign-in and a known save. Health endpoints alone do not establish account or recovery readiness. Follow [physical-device validation](development.md#physical-device-validation) before shipping browser-facing changes.

### Upgrade to the multi-game schema

The first release that can host several games adds a `game_id` column to runs, saves and scores and rebuilds those tables. Existing rows become Slop Blast's, and browsers still running an older version keep working. Rehearse it on a copy, as the rebuild takes longer on a larger database:

1. [Back up](backups.md) the database and restore the snapshot into a scratch volume.
2. Start the new image on that volume. Check `/healthz`, a sign-in, the leaderboard and a known save, then restart it once.
3. Upgrade the real deployment.

Migrations commit before the foreign-key check that follows them. If that check stops the app from starting, the database has already been upgraded: go back to the snapshot and the previous image together, never to the previous image alone.

The same release removes Slop Blast's Daily mode. The server still accepts Daily games from browsers that have not updated, and keeps existing Daily scores and saves in the database. Old Daily links open the same game as a challenge, or Classic when they name none.

Each account keeps at most 100 runs across all games. Starting another removes its oldest abandoned one, whichever game it belongs to.

### One-off upgrade from schema version 4

Earlier releases tracked the schema in `PRAGMA user_version`, ending at version 4; the first Drizzle release refuses to start on such a database. Convert it once, offline, with the new image:

1. Stop the app, so the backup holds every write: `docker compose stop slop-blast`.
2. Pull or build the new image, then back up the database and convert the backup into a new file:

   ```sh
   docker compose run --rm slop-blast node scripts/backup.mjs /data/backups/pre-drizzle.sqlite
   docker compose run --rm slop-blast node scripts/convert-legacy.mjs /data/backups/pre-drizzle.sqlite /data/slop.next.sqlite
   ```

3. Move the old database files aside, swap the converted file in and start the app:

   ```sh
   docker compose run --rm --entrypoint sh slop-blast -c \
     'cd /data && for f in slop.sqlite*; do mv "$f" "slop.v4${f#slop}"; done && mv slop.next.sqlite slop.sqlite'
   docker compose up -d
   ```

Then check passkey sign-in, the leaderboard, friends and a known save. Keep `pre-drizzle.sqlite` off-host as the rollback point for the previous image. A later release removes `convert-legacy.mjs`.

## Abuse controls before public registration

App quotas are not DDoS or Sybil protection. Cheap new accounts can exhaust shared budgets and upload slots; visitors also share preauth capacity. Configure per-IP limits at the hosting layer for registration, session creation and signed-in requests, plus connection/body timeouts and request-body limits. Extract IPs only through the trusted proxy chain. Monitor quota failures, latency and database/disk growth before widening access.

## Related guides

- [Backups and restore](backups.md): snapshot retention, disaster recovery and restored-volume cutover.
- [Account recovery and stored data](accounts-and-social.md): what operators must handle.
- [Releases](releases.md): version publication, partial-publish recovery and channel promotion.
