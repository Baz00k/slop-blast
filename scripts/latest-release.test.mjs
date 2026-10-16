import { test } from "node:test";
import assert from "node:assert/strict";
import { latestStableRelease } from "./latest-release.mjs";

const release = (tag_name, extra = {}) => ({
  tag_name,
  draft: false,
  prerelease: false,
  ...extra,
});
test("uses highest version, not release order or lexicographic ordering", () => {
  assert.equal(
    latestStableRelease([
      [release("v1.9.0"), release("v1.2.0")],
      [release("v1.10.0"), release("v1.1.1")],
    ]),
    "v1.10.0",
  );
});
test("old release runs cannot roll latest back", () => {
  assert.equal(
    latestStableRelease([[release("v1.2.0"), release("v1.1.0")]]),
    "v1.2.0",
  );
});
test("ignores drafts, prereleases and non-release refs", () => {
  assert.equal(
    latestStableRelease([
      [
        release("v9.0.0", { draft: true }),
        release("v8.0.0", { prerelease: true }),
        release("v7.0.0-rc.1"),
        release("main"),
        release("v1.2.0"),
      ],
    ]),
    "v1.2.0",
  );
});
test("fails closed without a published stable release", () => {
  assert.throws(
    () => latestStableRelease([[release("v1.2.0", { draft: true })]]),
    /No published/,
  );
});
