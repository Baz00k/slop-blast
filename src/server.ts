import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { serveApp } from "./server/serve.server";
export { contentSecurityPolicy } from "./server/serve.server";

// Keep Start's standard request pipeline (including server-function CSRF
// protection). The production Node server only serves assets and forwards fetch.
const start = createServerEntry({ fetch: handler.fetch });
export default start;

// `node dist/server/server.js` runs the production server. Importing the bundle
// (the offline-shell build step) and Vite's dev server never start one.
if (import.meta.main)
  await serveApp(start, new URL("../client/", import.meta.url));
