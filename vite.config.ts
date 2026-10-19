import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { VitePWA } from "vite-plugin-pwa";
import { generateSW, type GenerateSWOptions } from "workbox-build";

// The service worker's caching boundary. No runtime caching: API, RPC, future
// account pages and their responses remain network-only, and only `/` (with
// any seed query string) falls back offline.
const workboxOptions = {
  globDirectory: "dist/client",
  globPatterns: ["**/*.{js,css,html,svg,png,woff2,webmanifest}"],
  navigateFallback: "/offline.html",
  navigateFallbackAllowlist: [/^\/(?:\?.*)?$/],
  cleanupOutdatedCaches: true,
  runtimeCaching: [],
} satisfies Partial<GenerateSWOptions>;

/** Render the offline shell and generate the worker after both Start
 * environments build: the shell comes from the built server, never a captured
 * user's SSR page. */
function offlineShell(): Plugin {
  return {
    name: "slop-offline-shell",
    apply: "build",
    buildApp: {
      order: "post",
      async handler() {
        const server = pathToFileURL("dist/server/server.js").href;
        const { default: start, contentSecurityPolicy } = (await import(
          server
        )) as typeof import("./src/server");
        // App is compiler-isolated to the browser; this render must work
        // without DOM or localStorage globals.
        const response = await start.fetch(new Request("http://localhost/"));
        if (response.status !== 200)
          throw new Error(
            `Offline shell rendering failed: HTTP ${response.status}`,
          );
        let html = await response.text();
        if (
          !html.includes('id="root"') ||
          !html.includes('data-game-shell=""') ||
          !html.includes('id="slop-theme"') ||
          /class="[^"]*\bapp-shell\b|role="grid"/.test(html)
        )
          throw new Error(
            "Expected anonymous Start document with client-only game shell",
          );
        // Workbox serves this static shell without an HTTP CSP header, so embed
        // the production server's exact-hash script policy.
        const policy = contentSecurityPolicy(html, { meta: true });
        html = html.replace(
          /<head>/i,
          `<head><meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', "&quot;")}">`,
        );
        await writeFile("dist/client/offline.html", html);

        // Precache offline.html, every lazy browser game chunk, fonts, CSS,
        // icons and the manifest.
        const { count, size, warnings } = await generateSW({
          ...workboxOptions,
          swDest: "dist/client/sw.js",
          globIgnores: ["**/sw.js", "**/workbox-*.js"],
          skipWaiting: false,
          clientsClaim: false,
          mode: "production",
        });
        for (const warning of warnings) this.warn(warning);
        // Fail rather than silently publishing an installable but non-offline build.
        const worker = await readFile("dist/client/sw.js", "utf8");
        if (
          !worker.includes("offline.html") ||
          !worker.includes("game.client-")
        )
          throw new Error(
            "Offline precache is missing the shell or lazy game bundle",
          );
        this.info(
          `Offline shell and ${count} precached assets (${size} bytes) ready.`,
        );
      },
    },
  };
}

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [
    tailwindcss(),
    tanstackStart(),
    react({
      compiler: { target: "19", reportDiagnostics: true },
      // This imperative adapter reads mutable journal state, not React snapshots.
      exclude: [/\/node_modules\//, /\/social\/useGameSocial\.ts$/],
    }),
    VitePWA({
      // Start owns the document, so the root route links the manifest explicitly.
      injectRegister: false,
      registerType: "prompt",
      outDir: "dist/client",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Slop Blast",
        short_name: "Slop Blast",
        description: "Make a little room. An ad-free, offline block puzzle.",
        theme_color: "#141f46",
        background_color: "#141f46",
        display: "standalone",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/icon-maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      // offlineShell() regenerates the worker once the offline shell exists.
      workbox: workboxOptions,
    }),
    offlineShell(),
  ],
});
