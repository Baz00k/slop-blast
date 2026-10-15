#!/usr/bin/env bash
# Check stateless serving across a real restart; not a browser-save durability test.
set -euo pipefail
image=${1:-slop-blast:ci}
name="slop-blast-smoke-$$"
scratch=$(mktemp -d)
cleanup() {
  docker logs "$name" || true
  docker rm --force "$name" >/dev/null || true
  rm -f "$scratch"/*
  rmdir "$scratch"
}
trap cleanup EXIT
docker run --detach --name "$name" --read-only \
  --tmpfs /tmp:rw,size=32m,mode=1777 --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --publish 127.0.0.1::8080 "$image" >/dev/null
endpoint() {
  port=$(docker port "$name" 8080/tcp | head -n1 | awk -F: '{print $NF}')
  base="http://127.0.0.1:$port"
}
endpoint
ready() {
  curl --fail --silent --show-error --retry 30 --retry-connrefused --retry-delay 1 "$base/healthz"
}
ready
curl --fail --silent "$base/" > "$scratch/before.html"
asset=$(grep -oE '/assets/[^" ]+\.js' "$scratch/before.html" | head -n1)
test -n "$asset"
curl --fail --silent "$base$asset" > "$scratch/before.js"
curl --fail --silent --head "$base/" | grep -qi 'cache-control: no-store'
curl --fail --silent --head "$base/sw.js" | grep -qi 'cache-control: no-store'
curl --fail --silent --head "$base$asset" | grep -qi 'cache-control:.*immutable'
curl --fail --silent "$base/a/shared/challenge" > /dev/null
curl --fail --silent "$base/icon-192.png" > /dev/null
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "$base/assets/missing.js")" = 404
docker restart "$name" >/dev/null
endpoint
ready
curl --fail --silent "$base/" > "$scratch/after.html"
curl --fail --silent "$base$asset" > "$scratch/after.js"
cmp "$scratch/before.html" "$scratch/after.html"
cmp "$scratch/before.js" "$scratch/after.js"
echo 'Container restart preserved the app shell and hashed asset bytes.'
