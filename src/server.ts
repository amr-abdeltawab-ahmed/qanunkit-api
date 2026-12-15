import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { errorFields, logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { redis } from "./lib/redis.js";
import { ensureSources } from "./modules/legal/document.repository.js";
import { closeDocumentQueue } from "./queues/document.queue.js";

async function main(): Promise<void> {
  await ensureSources();
  const server = createApp().listen(env.PORT, () => {
    logger.info("api listening", { port: env.PORT, env: env.NODE_ENV });
  });

  const shutdown = (signal: string) => {
    logger.info("shutting down", { signal });
    server.close(async () => {
      await Promise.allSettled([closeDocumentQueue(), prisma.$disconnect(), redis.quit()]);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error("api failed to start", errorFields(err));
  process.exit(1);
});
