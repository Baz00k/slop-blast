// The single source of the service worker's caching boundary. VitePWA writes an
// interim worker during `vite build`; runtime/build-offline.mjs then regenerates
// the final one with these same options once the offline shell exists.
// No runtime caching: API, RPC, future account pages and their responses remain
// network-only, and only `/` (with any seed query string) falls back offline.
export const workboxOptions = {
  globDirectory: "dist/client",
  globPatterns: ["**/*.{js,css,html,svg,png,woff2,webmanifest}"],
  navigateFallback: "/offline.html",
  navigateFallbackAllowlist: [/^\/(?:\?.*)?$/],
  cleanupOutdatedCaches: true,
  runtimeCaching: [],
};
