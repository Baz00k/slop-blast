# Releases

## Publish a version

Review database and browser-save compatibility using the [upgrade guidance](deployment.md#persistence-and-upgrades).

Update the version in `package.json`, the only place it is set. The release tag must match it, and CI rejects a tag that does not. Source builds label their image `unknown` unless `APP_VERSION` is set to that same version.

Pushing the stable version tag initiates publication; branch pushes and manual check-workflow runs do not. Publication automation lives in the [workflow](../.github/workflows/ci.yaml).

Keep version/SHA publication and `latest` promotion under the same lock, with pending work queued rather than replaced. Acquire the lock after event filtering so irrelevant completions stay out of the publication queue. Release builds may push untagged digests in parallel; public tags are assembled only after both native images pass smoke tests.

If publication partially succeeds, inspect registry state before retrying. Preserve published version/SHA tags rather than deleting or reusing them. Restrict registry writers: workflow checks do not enforce immutability against an administrator.

## Promote the stable channel

Create the GitHub release deliberately after version publication. Title it with the tag, for example `v3.1.0`; its notes are the changelog. If channel promotion fails, retry **Promote latest release** on the default branch; its [workflow](../.github/workflows/latest.yaml) promotes an existing manifest rather than rebuilding.
