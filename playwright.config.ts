import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PLAYWRIGHT_PORT must be an integer between 1 and 65535.");
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  timeout: 30_000,
  globalTimeout: process.env.CI ? 8 * 60_000 : undefined,
  expect: { timeout: 5_000 },
  outputDir: "test-results",
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    serviceWorkers: "allow",
    trace: process.env.CI ? "on-first-retry" : "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "phone-chromium", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    // CI downloads the exact build from this run; local runs still build first.
    command:
      process.env.PLAYWRIGHT_SKIP_BUILD === "1"
        ? "nub run start"
        : "nub run build && nub run start",
    // Nub forwards SIGTERM to its script's process group. Playwright's default
    // SIGKILL cannot be forwarded, so request bounded graceful shutdown first.
    // Leave margin beyond srvx's own five-second graceful drain period.
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    env: {
      PORT: String(port),
      HOST: "127.0.0.1",
      PUBLIC_ORIGIN: baseURL,
      RP_ID: "localhost",
      DB_PATH: `/tmp/slop-social-e2e-${process.pid}.sqlite`,
    },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
