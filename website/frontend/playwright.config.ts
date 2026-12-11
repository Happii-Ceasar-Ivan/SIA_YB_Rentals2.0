import { defineConfig, devices } from "@playwright/test";

// Two servers: "dev" (next dev, port 3000) for page flows, and "prod"
// (next build + next start, port 3100) for what only a production build does,
// such as the service worker's offline fallback (FR-WEB-006).
export default defineConfig({
  testDir: "e2e",
  outputDir: ".cache/test-results",
  globalSetup: "./e2e/warm-dev.ts",
  reporter: "list",
  webServer: [
    {
      command: "npm run dev",
      port: 3000,
      reuseExistingServer: true,
    },
    {
      command: "npm run build && npm run start -- -p 3100",
      port: 3100,
      reuseExistingServer: true,
      timeout: 300_000,
      env: { NEXT_PUBLIC_USE_MOCKS: "true" },
    },
  ],
  projects: [
    {
      name: "dev",
      testIgnore: /(offline|\.prod)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3000" },
    },
    {
      name: "prod",
      testMatch: /(offline|\.prod)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: "http://localhost:3100" },
    },
  ],
});
