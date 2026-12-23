import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const fullPlan = () => ({
  checks: true,
  audit: true,
  browser: true,
  container: true,
  compose: true,
});

// Unknown paths deliberately select everything. Only known non-runtime paths
// are exempt, so adding a new build input cannot silently bypass validation.
export function planChanges(paths, { full = false } = {}) {
  if (full) return fullPlan();
  const plan = {
    checks: false,
    audit: false,
    browser: false,
    container: false,
    compose: false,
  };
  for (const path of paths) {
    if (path === "scripts/ci-plan.mjs" || path === "scripts/ci-plan.test.mjs")
      return fullPlan();
    if (
      /^(docs\/|(README|CONTRIBUTING|SECURITY)\.md$|\.github\/(dependabot\.yml$|pull_request_template\.md$|ISSUE_TEMPLATE\/))/.test(
        path,
      )
    )
      continue;
    if (/^compose(?:\.[^/]+)?\.yaml$/.test(path) || path === ".env.example") {
      plan.compose = true;
    } else if (path === "Dockerfile" || path === ".dockerignore") {
      plan.container = true;
    } else if (path.startsWith("scripts/")) {
      plan.checks = plan.container = true;
    } else if (path.startsWith("e2e/") || /^playwright.*\.ts$/.test(path)) {
      plan.checks = plan.browser = true;
    } else {
      return fullPlan();
    }
  }
  return plan;
}

export function changedPaths(
  event,
  eventName,
  git = (...args) => execFileSync("git", args),
) {
  const base =
    eventName === "pull_request" ? event.pull_request?.base.sha : event.before;
  if (!base || !/^[a-f0-9]{40}$/.test(base) || /^0+$/.test(base)) return null;
  try {
    return git("diff", "--name-only", "--no-renames", "-z", base, "HEAD")
      .toString()
      .split("\0")
      .filter(Boolean);
  } catch {
    // Missing/deleted history or an inaccessible base must cost time, not coverage.
    return null;
  }
}

export function lastSuccessfulPush(
  repository,
  branch,
  api = (endpoint) =>
    JSON.parse(execFileSync("gh", ["api", endpoint], { encoding: "utf8" })),
) {
  try {
    const runs = api(
      `repos/${repository}/actions/workflows/ci.yaml/runs?branch=${encodeURIComponent(branch)}&event=push&status=success&per_page=1`,
    );
    return runs.workflow_runs?.[0]?.head_sha ?? null;
  } catch {
    return null;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const eventName = process.env.GITHUB_EVENT_NAME;
  const force =
    eventName === "workflow_dispatch" ||
    process.env.GITHUB_REF?.startsWith("refs/tags/");
  if (eventName === "push" && !force) {
    // A docs-only push may cancel an in-flight application run. Carry forward
    // ALL changes since the last green push, rather than losing that coverage.
    event.before = lastSuccessfulPush(
      process.env.GITHUB_REPOSITORY,
      process.env.GITHUB_REF_NAME,
    );
  }
  const paths = force ? null : changedPaths(event, eventName);
  const plan = planChanges(paths ?? [], { full: force || paths === null });
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(plan)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  );
  console.log(JSON.stringify({ paths, plan }, null, 2));
}
