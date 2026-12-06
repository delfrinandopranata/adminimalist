import { defineConfig } from "@playwright/test";

// Runs against an already-started app + worker (see README "End-to-end"), so the real stack is exercised.
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  // One retry; a retried pass is reported as "flaky" in the output and must be tracked in docs/release/readiness.md.
  retries: 1,
  timeout: 60000,
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", trace: "retain-on-failure" },
});
