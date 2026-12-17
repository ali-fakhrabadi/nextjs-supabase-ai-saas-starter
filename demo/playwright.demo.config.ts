import { defineConfig, devices } from "@playwright/test";

// Records the README demo: `npx playwright test -c demo/playwright.demo.config.ts`.
export default defineConfig({
  testDir: ".",
  testMatch: "record-demo.spec.ts",
  timeout: 15 * 60_000,
  workers: 1,
  reporter: "list",
  outputDir: "../test-results/demo",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
    viewport: { width: 1200, height: 760 },
    video: { mode: "on", size: { width: 1200, height: 760 } },
    launchOptions: { slowMo: 120 },
  },
});
