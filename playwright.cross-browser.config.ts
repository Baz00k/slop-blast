import { defineConfig, devices } from "@playwright/test";
import config from "./playwright.config";

// Keep WebAuthn/CDP-specific tests in Chromium; exercise shared rendering and
// native-control behavior in all three browser engines here.
export default defineConfig({
  ...config,
  testMatch: "cross-browser.spec.ts",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "phone-webkit", use: { ...devices["iPhone 13"] } },
  ],
});
