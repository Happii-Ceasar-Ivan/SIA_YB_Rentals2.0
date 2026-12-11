import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  testMatch: /(authorization|viewer)\.real\.spec\.ts/,
  outputDir: ".cache/test-results-real",
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3200",
  },
  webServer: {
    command: "npm run dev -- --port 3200",
    url: "http://localhost:3200",
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_USE_MOCKS: "false",
      API_ORIGIN: process.env.F3_API_ORIGIN ?? "http://127.0.0.1:8080",
    },
    timeout: 120_000,
  },
});
