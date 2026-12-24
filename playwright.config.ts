import { defineConfig, devices } from "@playwright/test";

const ci = !!process.env.CI;

// Each worker starts its own server; see e2e/support/test.ts.
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/support/build.ts",
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: 4,
  timeout: 45_000,
  globalTimeout: ci ? 8 * 60_000 : undefined,
  // Shared runners stall for seconds at a time. Waiting only costs failing tests.
  expect: { timeout: 10_000 },
  outputDir: "test-results",
  reporter: [
    ["list"],
    ["html", { open: "never" }],
    // Annotates the run with flaky tests that a retry would otherwise hide.
    ...(ci ? [["github"] as const] : []),
  ],
  use: {
    serviceWorkers: "allow",
    trace: ci ? "on-first-retry" : "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Desktop runs everything except touch-only tests. Phone runs only what depends
  // on touch, viewport size or the mobile navigation.
  projects: [
    {
      name: "desktop-chromium",
      grepInvert: /@phone-only/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "phone-chromium",
      grep: /@phone/,
      use: { ...devices["Pixel 7"] },
    },
  ],
});
