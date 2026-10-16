import { defineConfig, devices } from "@playwright/test";
import config from "./playwright.config";

// The main suite already runs these tests in desktop and phone Chromium.
// Keep WebAuthn/CDP-specific tests there; add the other engines here.
export default defineConfig({
  ...config,
  testMatch: "cross-browser.spec.ts",
  projects: [
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "phone-webkit", use: { ...devices["iPhone 13"] } },
  ],
});
