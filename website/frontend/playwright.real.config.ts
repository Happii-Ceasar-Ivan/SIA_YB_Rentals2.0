import { defineConfig, devices } from "@playwright/test";

// Real-stack run against a PRODUCTION build, so the real CSP (src/proxy.ts) is exercised.
// UPLOAD_ORIGIN must be the host the presigned upload URL really uses (localhost:9000).
export default defineConfig({
  testDir: "e2e",
  testMatch: /\.real\.spec\.ts$/,
  outputDir: ".cache/test-results-real",
  reporter: "list",
  timeout: 120_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:3200",
  },
  webServer: {
    command: "npm run build && npm run start -- --port 3200",
    url: "http://localhost:3200",
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_USE_MOCKS: "false",
      API_ORIGIN: process.env.F3_API_ORIGIN ?? "http://127.0.0.1:8080",
      UPLOAD_ORIGIN: process.env.F6_UPLOAD_ORIGIN ?? "http://localhost:9000",
    },
    timeout: 300_000,
  },
});
