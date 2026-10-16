import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { VitePWA } from "vite-plugin-pwa";
import { workboxOptions } from "./runtime/workbox.mjs";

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
      // nub run build finalizes this worker AFTER both Start environments build
      // and the anonymous offline shell is rendered (runtime/build-offline.mjs).
      workbox: workboxOptions,
    }),
  ],
});
