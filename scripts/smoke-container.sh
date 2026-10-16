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
  curl --fail --silent --show-error --retry 30 --retry-all-errors --retry-delay 1 --max-time 3 --retry-max-time 45 "$base/healthz"
}
ready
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
echo 'Node server, security headers, API routing and hashed assets passed the restart smoke test.'
