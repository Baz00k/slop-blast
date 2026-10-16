import { readFile, writeFile } from "node:fs/promises";
import { generateSW } from "workbox-build";
import handler from "../dist/server/server.js";
import { contentSecurityPolicy } from "../server/http.mjs";
import { workboxOptions } from "./workbox.mjs";

// Build an anonymous, theme-aware document, never a captured user's SSR page.
// App is compiler-isolated to the browser; this render must work without DOM or
// localStorage globals. The server continues to render / dynamically online.
const response = await handler.fetch(new Request("http://localhost/"));
if (response.status !== 200) {
  throw new Error(`Offline shell rendering failed: HTTP ${response.status}`);
}
let html = await response.text();
if (
  !html.includes('id="root"') ||
  !html.includes('data-game-shell=""') ||
  !html.includes('id="slop-theme"') ||
  /class="[^"]*\bapp-shell\b|role="grid"/.test(html)
) {
  throw new Error(
    "Expected anonymous Start document with client-only game shell",
  );
}

// Match the production bridge's strict script policy even when Workbox serves
// this static shell without an HTTP CSP header. Hash exact inline script bytes;
// never permit unsafe-inline JavaScript. frame-ancestors is header-only.
const policy = contentSecurityPolicy(html, { meta: true });
html = html.replace(
  /<head>/i,
  `<head><meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', "&quot;")}">`,
);
await writeFile("dist/client/offline.html", html);

// VitePWA's client-environment hook runs before Start's server is available.
// Rebuild its generated worker here so the final precache includes offline.html,
// every lazy browser game chunk, fonts, CSS, icons and the manifest.
const { count, size, warnings } = await generateSW({
  ...workboxOptions,
  swDest: "dist/client/sw.js",
  globIgnores: ["**/sw.js", "**/workbox-*.js"],
  skipWaiting: false,
  clientsClaim: false,
  mode: "production",
});
for (const warning of warnings) console.warn(warning);
// Fail rather than silently publishing an installable but non-offline build.
const worker = await readFile("dist/client/sw.js", "utf8");
if (!worker.includes("offline.html") || !worker.includes("game.client-")) {
  throw new Error("Offline precache is missing the shell or lazy game bundle");
}
console.log(
  `Offline shell and ${count} precached assets (${size} bytes) ready.`,
);
