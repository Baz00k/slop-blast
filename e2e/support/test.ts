import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

// Every worker gets its own production server and database. Rate limits and the
// single replay-verification slot are process-wide, so tests sharing a server
// could fail each other.
export const test = base.extend<object, { appServer: string }>({
  appServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const port = await freePort();
      const origin = `http://localhost:${port}`;
      const directory = mkdtempSync(join(tmpdir(), "slop-e2e-"));
      let output = "";
      const server = spawn(process.execPath, ["dist/server/server.js"], {
        env: {
          ...process.env,
          PORT: String(port),
          HOST: "127.0.0.1",
          PUBLIC_ORIGIN: origin,
          RP_ID: "localhost",
          DB_PATH: join(directory, "slop.sqlite"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const stream of [server.stdout, server.stderr])
        stream.on("data", (chunk) => (output += chunk));
      const kill = () => server.kill("SIGKILL");
      process.once("exit", kill);
      try {
        const deadline = Date.now() + 20_000;
        while (
          !(await fetch(`${origin}/api/health`).then(
            (response) => response.ok,
            () => false,
          ))
        ) {
          if (server.exitCode !== null || Date.now() > deadline)
            throw new Error(`The app server did not start:\n${output}`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await use(origin);
      } finally {
        process.off("exit", kill);
        if (server.exitCode === null) {
          const exited = once(server, "exit");
          kill();
          await exited;
        }
        rmSync(directory, { recursive: true, force: true });
      }
    },
    { scope: "worker", timeout: 30_000 },
  ],
  baseURL: async ({ appServer }, use) => use(appServer),
});
