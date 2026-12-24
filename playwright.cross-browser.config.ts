import { defineConfig, devices } from "@playwright/test";
import config from "./playwright.config";

// The main suite already runs these tests in Chromium. Keep WebAuthn/CDP-specific
// tests there; add the other engines here, with Safari at its phone size.
export default defineConfig({
  ...config,
  testMatch: ["cross-browser.spec.ts", "move.spec.ts"],
  projects: [
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "phone-webkit", use: { ...devices["iPhone 13"] } },
  ],
});
