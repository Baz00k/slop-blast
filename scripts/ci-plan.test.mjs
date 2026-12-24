import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { changedPaths, lastSuccessfulPush, planChanges } from "./ci-plan.mjs";

const none = {
  checks: false,
  audit: false,
  browser: false,
  container: false,
  compose: false,
};
const all = Object.fromEntries(Object.keys(none).map((key) => [key, true]));

test("documentation changes only need the unconditional formatting check", () => {
  assert.deepEqual(
    planChanges([
      "README.md",
      "CONTRIBUTING.md",
      "SECURITY.md",
      "docs/development.md",
      ".github/dependabot.yml",
      ".github/pull_request_template.md",
      ".github/ISSUE_TEMPLATE/bug.yml",
    ]),
    none,
  );
  assert.deepEqual(planChanges([]), none);
});

test("select narrow checks for known isolated inputs", () => {
  assert.deepEqual(planChanges(["compose.local.yaml", ".env.example"]), {
    ...none,
    compose: true,
  });
  assert.deepEqual(planChanges([".dockerignore"]), {
    ...none,
    container: true,
  });
  for (const path of [
    // Script tests compare its Node version with .nvmrc.
    "Dockerfile",
    "scripts/backup.mjs",
    "scripts/smoke-container.sh",
  ])
    assert.deepEqual(planChanges([path]), {
      ...none,
      checks: true,
      container: true,
    });
  assert.deepEqual(
    planChanges(["e2e/social.spec.ts", "playwright.config.ts"]),
    { ...none, checks: true, browser: true },
  );
});

test("runtime, dependency, workflow and unknown inputs fail closed", () => {
  for (const path of [
    "src/main.tsx",
    "src/server.ts",
    "public/sw.js",
    "assets/icon.svg",
    "package.json",
    "nub.lock",
    "nub.jsonc",
    ".nvmrc",
    // Copied into the image.
    "LICENSE",
    "vite.config.ts",
    ".github/workflows/ci.yaml",
    "scripts/ci-plan.mjs",
    "scripts/ci-plan.test.mjs",
    "new-build-input",
  ]) {
    assert.deepEqual(planChanges([path]), all, path);
  }
  assert.deepEqual(planChanges(["docs/development.md"], { full: true }), all);
});

test("diff includes deleted and both sides of renamed paths, without filename splitting", () => {
  const base = "a".repeat(40);
  const calls = [];
  const paths = changedPaths(
    { pull_request: { base: { sha: base } } },
    "pull_request",
    (...args) => {
      calls.push(args);
      return Buffer.from("src/deleted.ts\0docs/renamed file.md\0");
    },
  );
  assert.deepEqual(paths, ["src/deleted.ts", "docs/renamed file.md"]);
  assert.deepEqual(calls[0], [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    "HEAD",
  ]);
});

test("missing history selects a full run without an unauthenticated fetch", () => {
  const base = "b".repeat(40);
  const calls = [];
  assert.equal(
    changedPaths({ before: base }, "push", (...args) => {
      calls.push(args);
      throw new Error("shallow checkout");
    }),
    null,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "diff");
  assert.equal(
    changedPaths({ before: base }, "push", () => {
      throw new Error("unavailable");
    }),
    null,
  );
  assert.equal(changedPaths({ before: "0".repeat(40) }, "push"), null);
  assert.equal(changedPaths({}, "workflow_dispatch"), null);
});

test("push baseline is the last green run, not a possibly unvalidated previous commit", () => {
  const base = "c".repeat(40);
  assert.equal(
    lastSuccessfulPush("owner/repo", "main", (endpoint) => {
      assert.equal(
        endpoint,
        "repos/owner/repo/actions/workflows/ci.yaml/runs?branch=main&event=push&status=success&per_page=1",
      );
      return { workflow_runs: [{ head_sha: base }] };
    }),
    base,
  );
  assert.equal(
    lastSuccessfulPush("owner/repo", "main", () => ({ workflow_runs: [] })),
    null,
  );
  assert.equal(
    lastSuccessfulPush("owner/repo", "main", () => {
      throw new Error("API unavailable");
    }),
    null,
  );
});

test("real Git diff retains application coverage after a rename into docs", () => {
  const cwd = mkdtempSync(join(tmpdir(), "slop-ci-plan-"));
  const git = (...args) => execFileSync("git", args, { cwd });
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=CI fixture",
      "-c",
      "user.email=ci@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    );
    return git("rev-parse", "HEAD").toString().trim();
  };
  try {
    git("init", "--quiet");
    mkdirSync(join(cwd, "src"));
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "src/input.ts"), "export const input = 1;\n");
    const base = commit();
    renameSync(join(cwd, "src/input.ts"), join(cwd, "docs/renamed file.md"));
    commit();
    const paths = changedPaths({ before: base }, "push", git);
    assert.deepEqual(paths, ["docs/renamed file.md", "src/input.ts"]);
    assert.deepEqual(planChanges(paths), all);
    writeFileSync(join(cwd, "docs/another.md"), "docs follow-up\n");
    const beforeDocs = git("rev-parse", "HEAD").toString().trim();
    commit();
    assert.deepEqual(
      planChanges(changedPaths({ before: beforeDocs }, "push", git)),
      none,
    );
    // Cancelling the rename's run must retain its application changes.
    assert.deepEqual(
      planChanges(changedPaths({ before: base }, "push", git)),
      all,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
