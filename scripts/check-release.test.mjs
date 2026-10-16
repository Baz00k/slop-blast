import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./check-release.mjs", import.meta.url));

function check(tag) {
  const cwd = mkdtempSync(join(tmpdir(), "slop-release-"));
  try {
    // A Nub lockfile has no application version; only package.json owns it.
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ version: "1.3.0" }),
    );
    return spawnSync(process.execPath, [script, ...tag], {
      cwd,
      encoding: "utf8",
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("validates the matching release without an npm lockfile", () => {
  const result = check(["v1.3.0"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Validated release v1\.3\.0/);
});

test("rejects a tag that differs from the application version", () => {
  const result = check(["v1.3.1"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must match package\.json/);
});

test("rejects missing, malformed and prerelease tags", () => {
  for (const tag of [[], ["1.3.0"], ["v01.3.0"], ["v1.3.0-rc.1"]]) {
    const result = check(tag);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Release tags must be stable SemVer/);
  }
});
