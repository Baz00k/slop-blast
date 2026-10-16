import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
export { initializeSocial } from "./server/social.server";

// Keep Start's standard request pipeline (including server-function CSRF
// protection). The production Node bridge only serves assets and forwards fetch.
export default createServerEntry({ fetch: handler.fetch });
