import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

const admin = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://adm:adm@localhost:5432/adminimalist_test";
const app = process.env.TEST_DATABASE_URL ?? "postgres://adm_app:adm_app@localhost:5432/adminimalist_test";
export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30000,
    env: { DATABASE_URL: app, DATABASE_ADMIN_URL: admin, LOG_SILENT: "1" },
  },
});
