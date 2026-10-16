import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const configURL = new URL("../playwright.config.ts", import.meta.url).href;
const playwrightCLI = fileURLToPath(
  import.meta.resolve("@playwright/test/cli"),
);
const testModule = import.meta.resolve("@playwright/test");

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function stopFixtureServer(pidFile) {
  if (!existsSync(pidFile)) return;
  try {
    process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

for (const prebuilt of [false, true]) {
  test(
    `Playwright's configured server exits after the last passing test (prebuilt=${prebuilt})`,
    {
      // This regression covers POSIX process-group ownership, not Windows taskkill.
      skip: process.platform === "win32",
      timeout: 30_000,
    },
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), "slop-playwright-lifecycle-"));
      const pidFile = join(cwd, "server.pid");
      const shutdownFile = join(cwd, "server.stopped");
      const logFile = join(cwd, "runner.log");
      const port = await unusedPort();
      const buildFile = join(cwd, "built");
      let log;
      try {
        mkdirSync(join(cwd, "server"));
        writeFileSync(
          join(cwd, "package.json"),
          JSON.stringify({
            type: "module",
            scripts: {
              build: `node -e "require('fs').writeFileSync('built', 'yes')"`,
              start: "node server/index.mjs",
            },
          }),
        );
        writeFileSync(
          join(cwd, "server/index.mjs"),
          `
      import { createServer } from "node:http";
      import { writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      const server = createServer((request, response) => response.end("ok"));
      server.listen(Number(process.env.PORT), "127.0.0.1");
      process.on("SIGTERM", () => {
        server.close(() => {
          setTimeout(() => {
            writeFileSync(${JSON.stringify(shutdownFile)}, "drained");
          }, 100);
        });
      });
    `,
        );
        writeFileSync(
          join(cwd, "health.spec.mjs"),
          `
      import { test, expect } from ${JSON.stringify(testModule)};
      test("health", async ({ request }) => {
        expect((await request.get("/healthz")).status()).toBe(200);
      });
    `,
        );
        writeFileSync(
          join(cwd, "playwright.config.mjs"),
          `
      import config from ${JSON.stringify(configURL)};
      export default {
        ...config,
        testDir: ${JSON.stringify(cwd)},
        reporter: [["list"]],
        projects: [{ name: "lifecycle" }],
        webServer: { ...config.webServer, cwd: ${JSON.stringify(cwd)} },
      };
    `,
        );
        log = openSync(logFile, "w");
        // Real CLI + real webServer command: an assertion-only unit test misses
        // teardown hangs. File-backed output lets the deadline fire even if an
        // escaped server keeps inherited stdout/stderr open.
        const result = spawnSync(
          process.execPath,
          [
            playwrightCLI,
            "test",
            "--config",
            join(cwd, "playwright.config.mjs"),
          ],
          {
            cwd,
            env: {
              ...process.env,
              PLAYWRIGHT_PORT: String(port),
              PLAYWRIGHT_SKIP_BUILD: prebuilt ? "1" : "0",
            },
            stdio: ["ignore", log, log],
            timeout: 20_000,
            killSignal: "SIGKILL",
          },
        );
        const output = readFileSync(logFile, "utf8");
        assert.equal(
          result.error,
          undefined,
          `Playwright did not exit: ${result.error}\n${output}`,
        );
        assert.equal(result.status, 0, output);
        assert.match(output, /1 passed/);
        assert.equal(
          existsSync(buildFile),
          !prebuilt,
          "only local runs should build",
        );
        assert.equal(readFileSync(shutdownFile, "utf8"), "drained");
        const pid = Number(readFileSync(pidFile, "utf8"));
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        // The server is confirmed gone; don't signal a potentially recycled PID
        // again in the failure-cleanup path.
        rmSync(pidFile);
      } finally {
        if (log !== undefined) closeSync(log);
        // Only clean up the exact fixture server if the regression times out.
        stopFixtureServer(pidFile);
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
