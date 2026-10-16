#!/usr/bin/env bash
# Promote an existing multi-platform index, never rebuild or replace release tags.
set -euo pipefail
: "${GITHUB_REPOSITORY:?Required}" "${GH_TOKEN:?Required}"
image="ghcr.io/${GITHUB_REPOSITORY,,}"
tag=$(gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/releases?per_page=100" | node scripts/latest-release.mjs)
source="$image:$tag"
descriptor=$(docker buildx imagetools inspect "$source" --format '{{json .Manifest}}')
digest=$(jq -er '.digest | select(test("^sha256:[a-f0-9]{64}$"))' <<< "$descriptor")
for architecture in amd64 arm64; do
  jq -e --arg architecture "$architecture" '.manifests | any(.platform.os == "linux" and .platform.architecture == $architecture)' <<< "$descriptor" > /dev/null
done
echo "Promoting $source@$digest to $image:latest"
previous=$(docker buildx imagetools inspect "$image:latest" --format '{{json .Manifest}}' | jq -er '.digest')
echo "Previous latest digest: $previous"
docker buildx imagetools create --tag "$image:latest" "$image@$digest"
actual=$(docker buildx imagetools inspect "$image:latest" --format '{{json .Manifest}}' | jq -er '.digest')
if [[ "$actual" != "$digest" ]]; then
  echo "latest digest mismatch: expected $digest, got $actual" >&2
  exit 1
fi
echo "Verified: $image:latest and $source both resolve to $digest (amd64 + arm64)."
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  echo "Verified **latest → $tag**: \`$image@$digest\` (amd64 + arm64). Version/SHA tags unchanged." >> "$GITHUB_STEP_SUMMARY"
fi
