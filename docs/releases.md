# Releases

## Publish a version

Review database and browser-save compatibility using the [upgrade guidance](deployment.md#persistence-and-upgrades). Validate the release version with `node scripts/check-release.mjs vX.Y.Z`. Pushing the stable version tag initiates publication; branch pushes and manual check-workflow runs do not. Publication automation lives in the [workflow](../.github/workflows/ci.yaml).

If publication partially succeeds, inspect registry state before retrying. Preserve published version/SHA tags rather than deleting or reusing them. Restrict registry writers: workflow checks do not enforce immutability against an administrator.

## Promote the stable channel

Create the GitHub release deliberately after version publication. If channel promotion fails, retry **Promote latest release** on the default branch; its [workflow](../.github/workflows/latest.yaml) promotes an existing manifest rather than rebuilding.

Deployments must still pull and recreate containers to adopt a new image. Use digest pins when an update must be deliberate.
