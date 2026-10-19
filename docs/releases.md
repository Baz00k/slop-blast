# Releases

## Publish a version

Review database and browser-save compatibility using the [upgrade guidance](deployment.md#persistence-and-upgrades).

Update `package.json`, both `ARG VERSION` defaults in `Dockerfile`, the `APP_VERSION` default in `compose.build.yaml` and its `.env.example` example together. `nub version` prints the version the release tag must match. Release validation and CI do not check these defaults; stale build defaults can fail local source builds even when CI passes.

Pushing the stable version tag initiates publication; branch pushes and manual check-workflow runs do not. Publication automation lives in the [workflow](../.github/workflows/ci.yaml).

Keep version/SHA publication and `latest` promotion under the same lock, with pending work queued rather than replaced. Acquire the lock after event filtering so irrelevant completions stay out of the publication queue. Release builds may push untagged digests in parallel; public tags are assembled only after both native images pass smoke tests.

If publication partially succeeds, inspect registry state before retrying. Preserve published version/SHA tags rather than deleting or reusing them. Restrict registry writers: workflow checks do not enforce immutability against an administrator.

## Promote the stable channel

Create the GitHub release deliberately after version publication. If channel promotion fails, retry **Promote latest release** on the default branch; its [workflow](../.github/workflows/latest.yaml) promotes an existing manifest rather than rebuilding.
