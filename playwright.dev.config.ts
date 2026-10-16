import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

const baseURL = config.use!.baseURL!;
const webServer = config.webServer;
if (!webServer || Array.isArray(webServer))
  throw new Error("Expected one production server configuration to inherit.");

// Production e2e cannot exercise StrictMode's development-only double invokes.
export default defineConfig({
  ...config,
  testDir: "./e2e-dev",
  projects: config.projects!.filter(({ name }) => name === "desktop-chromium"),
  webServer: {
    ...webServer,
    command: `nub run dev --port ${new URL(baseURL).port} --strictPort`,
  },
});
