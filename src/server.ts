import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { serveApp } from "./server/serve.server";
export { contentSecurityPolicy } from "./server/serve.server";

const start = createServerEntry({ fetch: handler.fetch });
export default start;

if (import.meta.main)
  await serveApp(start, new URL("../client/", import.meta.url));
