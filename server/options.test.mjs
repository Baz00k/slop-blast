import assert from "node:assert/strict";
import test from "node:test";
import { serve } from "srvx";
import { serverOptions } from "./options.mjs";

test("srvx invokes the secured production error handler on unhandled errors", async (t) => {
  const options = serverOptions({
    hostname: "127.0.0.1",
    port: 0,
    silent: true,
    fetch() {
      throw new Error("Internal test detail must not escape");
    },
  });
  assert.deepEqual(options.gracefulShutdown, { gracefulTimeout: 5 });
  const server = serve({ ...options, gracefulShutdown: false });
  t.after(() => server.close(true));
  await server.ready();
  const response = await fetch(server.url);
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.ok(response.headers.get("Content-Security-Policy"));
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(await response.text(), "Internal server error\n");
});
