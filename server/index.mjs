import { fileURLToPath } from "node:url";
import { serve } from "srvx";
import { createAppHandler } from "./http.mjs";
import { serverOptions } from "./options.mjs";

// New database/WAL files contain credentials and saves. Restrict their default
// permissions before the application opens them.
process.umask(0o077);
const { default: start, initializeSocial } =
  await import("../dist/server/server.js");
if (typeof initializeSocial !== "function")
  throw new Error("Built server is missing its account initialization hook.");
await initializeSocial();
const fetch = await createAppHandler({
  clientDirectory: fileURLToPath(new URL("../dist/client", import.meta.url)),
  startHandler: (request) => start.fetch(request),
});
const server = serve(
  serverOptions({
    hostname: process.env.HOST ?? "0.0.0.0",
    port: Number(process.env.PORT ?? 8080),
    fetch,
  }),
);
await server.ready();
console.log(`Slop Blast listening at ${server.url}`);
