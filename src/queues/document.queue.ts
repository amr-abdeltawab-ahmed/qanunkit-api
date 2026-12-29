import { Queue, type Job } from "bullmq";
import { env } from "../config/env.js";
import { AppError, isAppError, type ErrorCode } from "../lib/errors.js";
import { errorFields, logger } from "../lib/logger.js";
import { bullConnection } from "../lib/redis.js";
import type { ContentSource } from "../modules/legal/legal.schemas.js";
import type { ContentTarget, DocumentContent } from "../modules/documents/process.js";

export const DOCUMENT_QUEUE = "document-extraction";

export interface ExtractionJobData extends ContentTarget {
  source: ContentTarget["source"] & { fileUrl: string };
}

/** A summary when the content is in the cache; the full content when it could not be cached. */
export type ExtractionJobResult = DocumentContent | { pageCount: number | null; method: string };

export type ExtractionJob = Job<ExtractionJobData, ExtractionJobResult>;

/** Deterministic id: concurrent requests for the same document/source share one job. */
export const jobIdFor = (documentId: string, source: ContentSource) => `${documentId}.${source}`;

/** How long a failure is reported back before a new request retries the work. */
const FAILURE_MEMORY_MS = 10 * 60 * 1000;

let queue: Queue<ExtractionJobData, ExtractionJobResult> | undefined;
function documentQueue(): Queue<ExtractionJobData, ExtractionJobResult> {
  queue ??= new Queue<ExtractionJobData, ExtractionJobResult>(DOCUMENT_QUEUE, {
    connection: bullConnection,
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: env.JOB_RESULT_TTL_SECONDS },
      removeOnFail: { age: 24 * 3600 },
    },
  });
  return queue;
}

async function guard<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (err) {
    if (isAppError(err)) throw err;
    logger.error("queue operation failed", errorFields(err));
    throw new AppError("QUEUE_UNAVAILABLE", "The processing queue is currently unavailable.");
  }
}

export const getExtractionJob = (jobId: string): Promise<ExtractionJob | undefined> => guard(() => documentQueue().getJob(jobId));

/** Worker failures are stored as "CODE: message"; recover the public error from that. */
export function failureToError(failedReason: string | undefined): AppError {
  const [code, ...rest] = (failedReason ?? "").split(": ");
  const known: ErrorCode[] = [
    "NO_DOCUMENT_FILE",
    "UNSUPPORTED_FORMAT",
    "DOWNLOAD_TOO_LARGE",
    "DOWNLOAD_NOT_ALLOWED",
    "DOWNLOAD_FAILED",
    "DOCUMENT_EXTRACTION_FAILED",
    "OCR_FAILED",
    "PROCESSING_TIMEOUT",
  ];
  return known.includes(code as ErrorCode)
    ? new AppError(code as ErrorCode, rest.join(": ") || "Document processing failed.")
    : new AppError("DOCUMENT_EXTRACTION_FAILED", "Unable to extract document content.");
}

export type EnqueueOutcome = { kind: "queued"; jobId: string; state: string } | { kind: "completed"; content: DocumentContent };

/**
 * Starts (or joins) extraction for a document source.
 * - waiting/active job → reuse it;
 * - completed job carrying full content (cache disabled) → return it;
 * - recently failed job → surface its error instead of hammering the source;
 * - otherwise (stale completed / old failure / none) → enqueue fresh.
 */
export async function enqueueExtraction(data: ExtractionJobData): Promise<EnqueueOutcome> {
  const jobId = jobIdFor(data.documentId, data.source.kind);
  return guard(async () => {
    const existing = await documentQueue().getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === "completed" && existing.returnvalue && "text" in existing.returnvalue) {
        return { kind: "completed", content: existing.returnvalue };
      }
      if (state === "failed" && Date.now() - (existing.finishedOn ?? 0) < FAILURE_MEMORY_MS) {
        throw failureToError(existing.failedReason);
      }
      if (state === "completed" || state === "failed") await existing.remove();
      else return { kind: "queued", jobId, state };
    }
    // Backpressure: bound the backlog so a burst of distinct documents cannot queue unbounded OCR work.
    if ((await documentQueue().getWaitingCount()) >= env.MAX_QUEUED_JOBS) {
      throw new AppError("QUEUE_BUSY", "Too many documents are being processed. Please retry later.");
    }
    await documentQueue().add("extract", data, { jobId });
    return { kind: "queued", jobId, state: "waiting" };
  });
}

export async function closeDocumentQueue(): Promise<void> {
  await queue?.close();
}
