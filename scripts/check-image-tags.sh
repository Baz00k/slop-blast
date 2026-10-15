#!/usr/bin/env bash
# Fail closed on registry/auth errors; only a genuine 404 permits a new tag.
set -euo pipefail
image=${1#ghcr.io/}
shift
: "${GHCR_USER:?Required}" "${GHCR_TOKEN:?Required}"
token=$(curl --fail --silent --show-error --user "$GHCR_USER:$GHCR_TOKEN" \
  "https://ghcr.io/token?service=ghcr.io&scope=repository:$image:pull,push" \
  | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const t=JSON.parse(s).token;if(!t)process.exit(1);process.stdout.write(t)})')
for tag in "$@"; do
  status=$(curl --silent --show-error --head --output /dev/null --write-out '%{http_code}' \
    --header "Authorization: Bearer $token" \
    --header 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json' \
    "https://ghcr.io/v2/$image/manifests/$tag")
  case "$status" in
    404) echo "Available: ghcr.io/$image:$tag" ;;
    200) echo "Refusing to overwrite ghcr.io/$image:$tag" >&2; exit 1 ;;
    *) echo "Registry returned HTTP $status for $tag; refusing to publish" >&2; exit 1 ;;
  esac
done
