import { pathToFileURL } from "node:url";
import { UnrecoverableError, Worker } from "bullmq";
import { env } from "../config/env.js";
import { AppError, NON_RETRYABLE, isAppError } from "../lib/errors.js";
import { errorFields, logger } from "../lib/logger.js";
import { bullConnection, redis } from "../lib/redis.js";
import { cacheContent } from "../modules/documents/content-cache.js";
import { processRemoteDocument } from "../modules/documents/process.js";
import { DOCUMENT_QUEUE, type ExtractionJob, type ExtractionJobResult } from "../queues/document.queue.js";
import { CATALOG_QUEUE, scheduleCatalogSync } from "../queues/catalog.queue.js";
import { syncCatalog } from "../modules/legal/catalog.js";
import { ensureSources, getCatalogState } from "../modules/legal/document.repository.js";
import { NCAR_SOURCE } from "../modules/sources/ncar/ncar.provider.js";
import { prisma } from "../lib/prisma.js";

/** Processes one extraction job within JOB_TIMEOUT_MS; errors are reported as "CODE: message". */
export async function handleExtractionJob(job: ExtractionJob): Promise<ExtractionJobResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.JOB_TIMEOUT_MS);
  try {
    await job.updateProgress(10);
    const content = await processRemoteDocument(job.data, { signal: controller.signal });
    await job.updateProgress(90);
    const cached = await cacheContent(content);
    logger.info("extraction completed", { jobId: job.id, method: content.method, pages: content.pageCount, cached });
    // Without a cache entry the job result must carry the content, or every request would re-run the work.
    return cached ? { pageCount: content.pageCount, method: content.method } : content;
  } catch (err) {
    const appErr = isAppError(err)
      ? err
      : controller.signal.aborted
        ? new AppError("PROCESSING_TIMEOUT", "Document processing exceeded the time limit.")
        : new AppError("DOCUMENT_EXTRACTION_FAILED", "Unable to extract document content.");
    if (!isAppError(err)) logger.error("extraction crashed", { jobId: job.id, ...errorFields(err) });
    const message = `${appErr.code}: ${appErr.message}`;
    throw NON_RETRYABLE.has(appErr.code) ? new UnrecoverableError(message) : new Error(message);
  } finally {
    clearTimeout(timer);
  }
}

async function start(): Promise<void> {
  const worker = new Worker(DOCUMENT_QUEUE, handleExtractionJob, {
    connection: bullConnection,
    concurrency: env.OCR_CONCURRENCY,
    lockDuration: 120_000,
  });
  worker.on("failed", (job, err) => logger.warn("extraction failed", { jobId: job?.id, attempts: job?.attemptsMade, reason: err.message }));
  worker.on("error", (err) => logger.error("worker error", errorFields(err)));
  logger.info("document worker started", { queue: DOCUMENT_QUEUE, concurrency: env.OCR_CONCURRENCY });

  // Metadata catalog sync: its own queue and a single slot, so it never takes an OCR slot.
  const catalogWorker = new Worker(CATALOG_QUEUE, (job) => syncCatalog((pct) => job.updateProgress(pct)), {
    connection: bullConnection,
    concurrency: 1,
    lockDuration: 120_000,
  });
  catalogWorker.on("failed", (job, err) => logger.warn("catalog sync failed", { attempts: job?.attemptsMade, reason: err.message }));
  catalogWorker.on("error", (err) => logger.error("catalog worker error", errorFields(err)));
  await ensureSources();
  await scheduleCatalogSync((await getCatalogState(NCAR_SOURCE.code)).syncedAt);

  const shutdown = async (signal: string) => {
    logger.info("worker shutting down", { signal });
    await Promise.all([worker.close(), catalogWorker.close()]);
    await redis.quit().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

// Start only when executed as the worker entry point (tests import handleExtractionJob directly).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((err: unknown) => {
    logger.error("worker failed to start", errorFields(err));
    process.exit(1);
  });
}
