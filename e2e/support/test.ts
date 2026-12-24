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

/** Runs a production server with an empty database until `use` returns. */
export async function withServer(
  configure: (port: number) => { PUBLIC_ORIGIN: string } & NodeJS.ProcessEnv,
  use: (origin: string) => Promise<void>,
) {
  const port = await freePort();
  const env = configure(port);
  const directory = mkdtempSync(join(tmpdir(), "slop-e2e-"));
  let output = "";
  const server = spawn(process.execPath, ["dist/server/server.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DB_PATH: join(directory, "slop.sqlite"),
      ...env,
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
      !(await fetch(`http://127.0.0.1:${port}/api/health`).then(
        (response) => response.ok,
        () => false,
      ))
    ) {
      if (server.exitCode !== null || Date.now() > deadline)
        throw new Error(`The app server did not start:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await use(env.PUBLIC_ORIGIN);
  } finally {
    process.off("exit", kill);
    if (server.exitCode === null) {
      const exited = once(server, "exit");
      kill();
      await exited;
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

// Every worker gets its own production server and database. Rate limits and the
// single replay-verification slot are process-wide, so tests sharing a server
// could fail each other.
export const test = base.extend<object, { appServer: string }>({
  appServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) =>
      withServer(
        (port) => ({
          PUBLIC_ORIGIN: `http://localhost:${port}`,
          RP_ID: "localhost",
        }),
        use,
      ),
    { scope: "worker", timeout: 30_000 },
  ],
  baseURL: async ({ appServer }, use) => use(appServer),
});
