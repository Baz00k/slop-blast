# Backups and restore

Use the deployment's complete Compose file set for every command below, as described in [Deployment](deployment.md#compose).

## Online backup

Before opening registration, assign a backup owner, retention period and acceptable data-loss window. Keep encrypted off-host copies and rehearse a restore. Snapshots contain private saves, credential metadata and session material; restrict access and keep them outside the app's served files.

Record the running image digest or local image ID alongside each snapshot and retain that image for recovery.

```sh
umask 077
docker compose exec slop-blast node scripts/backup.mjs /data/backups/pre-update.sqlite
docker compose cp slop-blast:/data/backups/pre-update.sqlite ./pre-update.sqlite
```

Use a unique destination each time. The online backup includes committed WAL changes; copying only a live `.sqlite` file does not. Move the completed snapshot off-host: `/data/backups` on the database volume is not disaster recovery.

## Restore and cutover

Restore into a new volume, retaining the old one unchanged. Select the image recorded alongside the snapshot; `slop-blast:local` below is only an example. On a Linux Docker host, prepare snapshot permissions for UID 1000:

```sh
export RESTORE_IMAGE=slop-blast:local
export RESTORE_VOLUME="slop-blast-restore-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -m 700 ./restore-input
install -m 600 ./pre-update.sqlite ./restore-input/pre-update.sqlite
sudo chown -R 1000:1000 ./restore-input
docker volume create "$RESTORE_VOLUME"
docker compose stop slop-blast
docker run --rm --user 1000:1000 --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --mount "type=bind,source=$(pwd)/restore-input,target=/restore,readonly" \
  --mount "type=volume,source=$RESTORE_VOLUME,target=/data" \
  "$RESTORE_IMAGE" \
  node scripts/restore.mjs /restore/pre-update.sqlite /data/slop.sqlite
```

Create a deployment-host `compose.restore.yaml`:

```yaml
volumes:
  slop-data:
    external: true
    name: ${RESTORE_VOLUME:?Set the new restore volume}
```

Keep the original public origin and RP ID. Update `COMPOSE_FILE` to include every hosting override and the restore override, excluding the build override. In this Linux example, replace `compose.hosting.yaml` with your actual hosting override file(s):

```sh
export APP_IMAGE="${RESTORE_IMAGE:?Set the matching restore image}"
export COMPOSE_FILE=compose.yaml:compose.hosting.yaml:compose.restore.yaml
docker compose config
docker compose up -d --no-build --pull never
```

Persist `APP_IMAGE`, `RESTORE_VOLUME` and the updated `COMPOSE_FILE` in deployment configuration. Shell exports alone will not protect the next restart from choosing a different image or volume. Keep the matching image pinned until a deliberate upgrade, and the restore override until its volume selection is permanent.

Restrict public traffic during recovery. Reopen only after health checks, real passkey sign-in and a known save, friendship and score succeed. Communicate the loss of changes since the snapshot. Unsynced browser progress is outside the database backup.
