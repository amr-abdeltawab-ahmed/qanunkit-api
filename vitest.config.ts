import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Integration tests share one Postgres database and Redis instance.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://qanunkit:qanunkit@localhost:5432/qanunkit_test?schema=public",
      REDIS_URL: process.env.REDIS_URL ?? "redis://localhost:6379/1",
      RATE_LIMIT_MAX: "0",
      NCAR_MAX_RPS: "1000",
      // The content pipeline is off by default (authorization); tests exercise it explicitly.
      CONTENT_EXTRACTION_ENABLED: "true",
    },
  },
});
