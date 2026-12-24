import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { VitePWA } from "vite-plugin-pwa";
import { generateSW, type GenerateSWOptions } from "workbox-build";
import { APP_NAME } from "./src/app-name.ts";
import { gameChunks } from "./src/games/chunks.ts";

const games = gameChunks();

const workboxOptions = {
  globDirectory: "dist/client",
  // A file a game emits in any other format fails the build below.
  globPatterns: [
    "**/*.{js,css,html,svg,png,webp,woff2,json,mp3,m4a,ogg,wav,webmanifest}",
  ],
  // Only the browser's install sheet shows the screenshots. It also reads the
  // manifest, which differs by address, so that always comes from the server.
  globIgnores: ["screenshots/**", "manifest.webmanifest"],
  navigateFallback: "/offline.html",
  // Every app page falls back to the offline shell; the client router then
  // loads whichever page the shell was not rendered for.
  navigateFallbackAllowlist: [
    /^\/(?:daily|leaderboards|friends|records|account|settings|challenge\/\d{1,10}|play\/[a-z][a-z0-9-]*)?(?:\?.*)?$/,
  ],
  cleanupOutdatedCaches: true,
  runtimeCaching: [],
} satisfies Partial<GenerateSWOptions>;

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
        const policy = contentSecurityPolicy(html, { meta: true });
        html = html.replace(
          /<head>/i,
          `<head><meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', "&quot;")}">`,
        );
        await writeFile("dist/client/offline.html", html);

        const { count, size, warnings } = await generateSW({
          ...workboxOptions,
          swDest: "dist/client/sw.js",
          globIgnores: [
            ...workboxOptions.globIgnores,
            "**/sw.js",
            "**/workbox-*.js",
          ],
          skipWaiting: false,
          clientsClaim: false,
          mode: "production",
        });
        for (const warning of warnings) this.warn(warning);
        const worker = await readFile("dist/client/sw.js", "utf8");
        if (
          !worker.includes("offline.html") ||
          !worker.includes("assets/shell-")
        )
          throw new Error(
            "Offline precache is missing the shell or lazy game bundle",
          );
        const missing = await games.missingFrom(worker, "dist/client/assets");
        if (missing.length)
          throw new Error(`Offline precache is missing ${missing.join(", ")}`);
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
        id: "/",
        name: APP_NAME,
        short_name: APP_NAME,
        description: "Quick, ad-free games to play with friends, even offline.",
        // Chrome on Android paints an installed app's navigation bar with this
        // and never updates it per theme, so it matches the default Classic page.
        theme_color: "#0e1730",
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
        // Chromium shows a richer install sheet when it has screenshots.
        screenshots: [
          {
            src: "/screenshots/narrow.png",
            sizes: "780x1560",
            type: "image/png",
            form_factor: "narrow",
            label: "A Classic game on a phone",
          },
          {
            src: "/screenshots/wide.png",
            sizes: "1280x1000",
            type: "image/png",
            form_factor: "wide",
            label: "A Classic game on a desktop",
          },
        ],
      },
      workbox: workboxOptions,
    }),
    games.plugin,
    offlineShell(),
  ],
});
