import { fileURLToPath } from "node:url";
import { serve } from "srvx";
import { createAppHandler } from "./http.mjs";
import { serverOptions } from "./options.mjs";

const { default: start } = await import("../dist/server/server.js");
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
