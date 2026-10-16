#!/usr/bin/env bash
# Check serving and SQLite session persistence across restart/replacement. This
# is not a browser-save durability or physical-authenticator test.
set -euo pipefail
image=${1:-slop-blast:ci}
scratch=$(mktemp -d)
owner="slop-smoke-$(cat /proc/sys/kernel/random/uuid)"
name=""
probe=""
volume=""
cleanup() {
  if [ -n "$name" ]; then
    docker logs "$name" || true
    docker rm --force "$name" >/dev/null || true
  fi
  if [ -n "$probe" ]; then docker rm --force "$probe" >/dev/null || true; fi
  if [ -n "$volume" ] && [ "$(docker volume inspect --format '{{index .Labels "slop.smoke.owner"}}' "$volume")" = "$owner" ]; then
    docker volume rm "$volume" >/dev/null || true
  fi
  rm -f "$scratch"/*
  rmdir "$scratch"
}
trap cleanup EXIT
volume=$(docker volume create --label "slop.smoke.owner=$owner")
start() {
  name=$(docker run --detach --read-only \
  --tmpfs /tmp:rw,size=32m,mode=1777 --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --mount "type=volume,source=$volume,target=/data" \
  --env SLOP_PUBLIC_ORIGIN=https://smoke.example.invalid \
  --env SLOP_RP_ID=smoke.example.invalid \
  --publish 127.0.0.1::8080 "$image")
}
start
endpoint() {
  port=$(docker port "$name" 8080/tcp | head -n1 | awk -F: '{print $NF}')
  base="http://127.0.0.1:$port"
}
endpoint
ready() {
  curl --fail --silent --show-error --retry 30 --retry-all-errors --retry-delay 1 --max-time 3 --retry-max-time 45 "$base/healthz"
}
ready
curl --fail --silent --request POST \
  --header 'Origin: https://smoke.example.invalid' \
  --header 'Content-Type: application/json' --data '{}' \
  --dump-header "$scratch/session-headers" "$base/api/social/session" > "$scratch/session-before.json"
grep -q '"enabled":true' "$scratch/session-before.json"
grep -qi 'set-cookie: __Host-' "$scratch/session-headers"
grep -qi 'httponly' "$scratch/session-headers"
grep -qi 'secure' "$scratch/session-headers"
cookie=$(sed -nE 's/^[Ss]et-[Cc]ookie: ([^;]+).*/\1/p' "$scratch/session-headers" | tr -d '\r' | head -n1)
test -n "$cookie"
curl --fail --silent "$base/" > "$scratch/before.html"
asset=$(grep -oE '/assets/[^" ]+\.js' "$scratch/before.html" | head -n1)
test -n "$asset"
curl --fail --silent "$base$asset" > "$scratch/before.js"
curl --fail --silent --head "$base/" | grep -qi 'cache-control: no-store'
curl --fail --silent --head "$base/sw.js" | grep -qi 'cache-control: no-store'
curl --fail --silent --head "$base$asset" | grep -qi 'cache-control:.*immutable'
curl --fail --silent "$base/api/health" | grep -q '"status":"ok"'
curl --fail --silent --head "$base/api/health" | grep -qi 'cache-control: no-store'
curl --fail --silent --dump-header "$scratch/headers" "$base/" > /dev/null
grep -qi 'content-security-policy:.*sha256-' "$scratch/headers"
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/a/unknown/page")" = 404
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/api/missing")" = 404
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/_serverFn/missing")" != 200
curl --fail --silent "$base/icon-192.png" > /dev/null
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/assets/missing.js")" = 404
docker restart "$name" >/dev/null
endpoint
ready
curl --fail --silent "$base/" > "$scratch/after.html"
curl --fail --silent "$base$asset" > "$scratch/after.js"
# SSR bootstrap identifiers may legitimately differ per request; the built assets may not.
grep -q 'Slop Blast' "$scratch/after.html"
cmp "$scratch/before.js" "$scratch/after.js"
curl --fail --silent --header "Cookie: $cookie" "$base/api/social/session" > "$scratch/session-after.json"
cmp "$scratch/session-before.json" "$scratch/session-after.json"
# Recreate the container: persistence must come from the named volume, not its
# writable layer. Never use `compose down -v` as an update operation.
docker rm --force "$name" >/dev/null
name=""
start
endpoint
ready
curl --fail --silent --header "Cookie: $cookie" "$base/api/social/session" > "$scratch/session-replaced.json"
cmp "$scratch/session-before.json" "$scratch/session-replaced.json"
docker exec "$name" node server/backup.mjs /data/backups/smoke.sqlite
docker exec "$name" node server/restore.mjs /data/backups/smoke.sqlite /data/backups/restored.sqlite
probe=$(docker run --detach --read-only \
  --tmpfs /tmp:rw,size=32m,mode=1777 --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --env SLOP_PUBLIC_ORIGIN=http://public.example.invalid \
  "$image")
if ! timeout 15 docker wait "$probe" > "$scratch/invalid-config-exit"; then
  echo 'Invalid public HTTP account configuration did not terminate within 15 seconds.' >&2
  exit 1
fi
test "$(cat "$scratch/invalid-config-exit")" != 0
docker logs "$probe" > "$scratch/invalid-config.log" 2>&1
grep -q 'HTTPS' "$scratch/invalid-config.log"
echo 'Node server, security headers, API routing, assets and SQLite session persistence passed restart/replacement checks.'
