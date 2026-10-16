// The service worker's caching boundary. runtime/build-offline.mjs generates
// the worker once the offline shell exists, after both Start environments build.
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
