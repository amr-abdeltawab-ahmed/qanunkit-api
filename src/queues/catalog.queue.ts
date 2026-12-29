import { Queue } from "bullmq";
import { env } from "../config/env.js";
import { bullConnection } from "../lib/redis.js";

export const CATALOG_QUEUE = "catalog-sync";
const SCHEDULER_ID = "ncar-catalog";

/**
 * Registers the periodic metadata catalog sync (idempotent) and, when the catalog is missing or
 * older than one interval, queues an immediate run. Called by the worker on start.
 */
export async function scheduleCatalogSync(lastSyncedAt: Date | null): Promise<void> {
  const queue = new Queue(CATALOG_QUEUE, { connection: bullConnection });
  try {
    if (env.CATALOG_SYNC_INTERVAL_HOURS === 0) {
      await queue.removeJobScheduler(SCHEDULER_ID);
      return;
    }
    const every = env.CATALOG_SYNC_INTERVAL_HOURS * 3600 * 1000;
    const opts = { attempts: 3, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: true, removeOnFail: { age: 7 * 24 * 3600 } };
    await queue.upsertJobScheduler(SCHEDULER_ID, { every }, { name: "sync", opts });
    if (!lastSyncedAt || Date.now() - lastSyncedAt.getTime() > every) {
      // Not kept after a failure: a job with the same id would stop the next start from trying again.
      await queue.add("sync", {}, { ...opts, jobId: "catalog-sync-startup", removeOnFail: true });
    }
  } finally {
    await queue.close();
  }
}
