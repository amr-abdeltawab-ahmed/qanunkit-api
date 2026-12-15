import { env } from "../../config/env.js";
import { AppError, isAppError } from "../../lib/errors.js";
import { errorFields, logger } from "../../lib/logger.js";
import { redis } from "../../lib/redis.js";
import { enqueueExtraction, failureToError, getExtractionJob } from "../../queues/document.queue.js";
import { cacheContent, getCachedContent } from "../documents/content-cache.js";
import { processInlineHtml, processRemoteDocument, type ContentTarget, type DocumentContent } from "../documents/process.js";
import { isImage, placeholderError } from "../documents/detect.js";
import { probeFile } from "../documents/download.js";
import * as ncar from "../sources/ncar/ncar.provider.js";
import {
  findDocumentById,
  getCatalogState,
  searchCatalog,
  unsupportedCatalogFilters,
  updateFromDetails,
  upsertSummaries,
  type DocumentRow,
} from "./document.repository.js";
import type { ContentSource } from "./legal.schemas.js";
import type { ApprovalTool, DocumentFiles, FilterOptions, SearchFilters, SourceDocumentDetails } from "./legal.types.js";

const SOURCE = { code: ncar.NCAR_SOURCE.code, name: ncar.NCAR_SOURCE.name, nameEn: ncar.NCAR_SOURCE.nameEn };

/** Preference when the client does not choose: cheapest faithful text first, scanned original last. */
const CONTENT_PREFERENCE: ContentSource[] = ["html", "word", "printed", "original"];

// ---------- shapes returned to clients ----------

export function toDocumentSummary(row: DocumentRow) {
  return {
    id: row.id,
    title: row.title,
    titleEn: row.titleEn,
    documentNumber: row.documentNumber,
    approvalTools: row.approvalTools as unknown as ApprovalTool[],
    hijriDate: row.hijriDate,
    publicationDate: row.publicationDate?.toISOString().slice(0, 10) ?? null,
    status: row.status,
    statusLabel: row.statusLabel,
    categories: row.documentCategory,
    documentUrl: row.documentUrl,
    source: SOURCE.code,
  };
}

function availableSources(details: SourceDocumentDetails | null, files: DocumentFiles): ContentSource[] {
  return CONTENT_PREFERENCE.filter((s) => (s === "html" ? Boolean(details?.htmlContent) : Boolean(files[s])));
}

function toDocumentDetails(row: DocumentRow, details: SourceDocumentDetails | null) {
  const files = (row.files ?? {}) as DocumentFiles;
  return {
    ...toDocumentSummary(row),
    issuingAuthority: details?.issuingAuthority ?? (row.issuingAuthority ? { nameAr: row.issuingAuthority, nameEn: null } : null),
    gazette: details?.gazette ?? (row.gazetteIssue ? { issue: row.gazetteIssue, hijriDate: null, publishDate: null, fileUrl: null } : null),
    summary: details?.summary ?? null,
    tags: details?.tags ?? [],
    files,
    availableContent: availableSources(details, files),
    relations: details?.relations ?? [],
    sourceInfo: { code: SOURCE.code, name: SOURCE.name, nameEn: SOURCE.nameEn, documentUrl: row.documentUrl },
    lastVerifiedAt: row.lastVerifiedAt.toISOString(),
    /** False when the live source could not be reached and stored metadata is returned. */
    detailsAvailable: details !== null,
  };
}

// ---------- search & filters ----------

/** Set while NCAR's search endpoint is failing, so "auto" goes straight to the catalog. */
const SEARCH_DOWN_KEY = "ncar:search-down:v1";
const SEARCH_DOWN_SECONDS = 600;
const FALLBACK_CODES = new Set(["SOURCE_RESPONSE_INVALID", "SOURCE_UNAVAILABLE"]);

function searchResponse(filters: SearchFilters, rows: DocumentRow[], total: number, backend: object) {
  return {
    items: rows.map(toDocumentSummary),
    pagination: { page: filters.page, limit: filters.limit, total, totalPages: Math.ceil(total / filters.limit) },
    source: { code: SOURCE.code, name: SOURCE.name, url: env.NCAR_BASE_URL },
    backend,
  };
}

async function sourceSearch(filters: SearchFilters) {
  const result = await ncar.searchDocuments(filters);
  const rows = await upsertSummaries(SOURCE.code, result.items);
  return searchResponse(filters, rows, result.total, { type: "source" });
}

/** Search over the locally synced metadata catalog (titles, numbers, dates). */
async function catalogSearch(filters: SearchFilters) {
  const state = await getCatalogState(SOURCE.code);
  if (!state.syncedAt) throw new AppError("SEARCH_UNAVAILABLE", "Search is temporarily unavailable: the source search failed and the metadata catalog has not been built yet.");
  const unsupported = unsupportedCatalogFilters(filters);
  if (unsupported.length > 0) {
    throw new AppError(
      "UNSUPPORTED_FILTER",
      "These filters need the source's search, which is currently unavailable.",
      unsupported.map((path) => ({ path, message: "not available in catalog search" })),
    );
  }
  const { rows, total } = await searchCatalog(SOURCE.code, filters);
  return searchResponse(filters, rows, total, { type: "catalog", syncedAt: state.syncedAt.toISOString(), documents: state.total });
}

export async function search(filters: SearchFilters) {
  if (env.SEARCH_BACKEND === "catalog") return catalogSearch(filters);
  if (env.SEARCH_BACKEND === "auto" && (await redis.exists(SEARCH_DOWN_KEY).catch(() => 0))) return catalogSearch(filters);
  try {
    return await sourceSearch(filters);
  } catch (err) {
    if (env.SEARCH_BACKEND === "source" || !(isAppError(err) && FALLBACK_CODES.has(err.code))) throw err;
    logger.warn("source search failed, using metadata catalog", { code: err.code });
    await redis.set(SEARCH_DOWN_KEY, err.code, "EX", SEARCH_DOWN_SECONDS).catch(() => undefined);
    return catalogSearch(filters);
  }
}

const FILTERS_KEY = "ncar:filters:v1";
const FILTERS_TTL_SECONDS = 24 * 3600;

export async function getFilters(): Promise<FilterOptions> {
  const cached = await redis.get(FILTERS_KEY).catch(() => null);
  if (cached) return JSON.parse(cached) as FilterOptions;
  const options = await ncar.getFilterOptions();
  await redis.set(FILTERS_KEY, JSON.stringify(options), "EX", FILTERS_TTL_SECONDS).catch((err) => logger.warn("filters cache write failed", errorFields(err)));
  return options;
}

// ---------- document metadata ----------

async function requireDocument(id: string): Promise<DocumentRow> {
  const row = await findDocumentById(id);
  if (!row) throw new AppError("DOCUMENT_NOT_FOUND", "Document not found.");
  return row;
}

const detailsKey = (id: string) => `details:v1:${id}`;

/** Live details (temporarily cached for METADATA_TTL_HOURS); refreshes the stored metadata row. */
async function loadDetails(row: DocumentRow): Promise<{ row: DocumentRow; details: SourceDocumentDetails }> {
  const cached = await redis.get(detailsKey(row.id)).catch(() => null);
  if (cached) return { row, details: JSON.parse(cached) as SourceDocumentDetails };
  const details = await ncar.getDocumentDetails(row.externalRef);
  const updated = await updateFromDetails(row.id, details);
  const ttl = Math.max(60, env.METADATA_TTL_HOURS * 3600);
  await redis.set(detailsKey(row.id), JSON.stringify(details), "EX", ttl).catch(() => undefined);
  return { row: updated, details };
}

export async function getDocument(id: string) {
  const row = await requireDocument(id);
  try {
    const loaded = await loadDetails(row);
    return toDocumentDetails(loaded.row, loaded.details);
  } catch (err) {
    // Metadata is still useful when NCAR is unreachable; say so explicitly instead of failing.
    if (isAppError(err) && err.code === "SOURCE_UNAVAILABLE") return toDocumentDetails(row, null);
    throw err;
  }
}

// ---------- content ----------

export type ContentOutcome =
  | { kind: "ready"; content: DocumentContent & { cached: boolean } }
  | { kind: "queued"; jobId: string; state: string };

function contentTarget(row: DocumentRow, kind: ContentSource, fileUrl: string | null): ContentTarget {
  return {
    documentId: row.id,
    title: row.title,
    source: { code: SOURCE.code, name: SOURCE.name, documentUrl: row.documentUrl, fileUrl, kind },
  };
}

export async function getContent(id: string, requested?: ContentSource): Promise<ContentOutcome> {
  if (!env.CONTENT_EXTRACTION_ENABLED) {
    throw new AppError("CONTENT_DISABLED", "Content extraction is disabled on this server. Use the source document URL.");
  }
  const stored = await requireDocument(id);

  for (const kind of requested ? [requested] : CONTENT_PREFERENCE) {
    const hit = await getCachedContent(stored.id, kind);
    if (hit) return { kind: "ready", content: { ...hit, cached: true } };
  }

  const { row, details } = await loadDetails(stored);
  const options = availableSources(details, details.files);
  if (requested && !options.includes(requested)) {
    throw new AppError("NO_DOCUMENT_FILE", `The source does not provide a '${requested}' version of this document.`);
  }

  // Without an explicit source, versions NCAR lists but does not actually serve are skipped.
  for (const kind of requested ? [requested] : options) {
    try {
      return await contentFrom(row, details, kind);
    } catch (err) {
      if (requested || !(isAppError(err) && err.code === "NO_DOCUMENT_FILE")) throw err;
      logger.info("source version missing, trying the next one", { documentId: row.id, kind });
    }
  }
  throw new AppError("NO_DOCUMENT_FILE", "The source provides no readable file for this document.");
}

async function contentFrom(row: DocumentRow, details: SourceDocumentDetails, kind: ContentSource): Promise<ContentOutcome> {
  if (kind === "html") {
    const content = processInlineHtml(contentTarget(row, "html", null), details.htmlContent ?? "");
    await cacheContent(content);
    return { kind: "ready", content: { ...content, cached: false } };
  }

  const fileUrl = details.files[kind]!;
  await assertRealFile(row.id, kind, fileUrl);
  const base = contentTarget(row, kind, fileUrl);
  const target = { ...base, source: { ...base.source, fileUrl } };

  // Small Word files are cheap to extract in-request; everything else goes to the worker.
  if (kind === "word") {
    try {
      const content = await processRemoteDocument(target, { maxBytes: env.INLINE_MAX_BYTES });
      await cacheContent(content);
      return { kind: "ready", content: { ...content, cached: false } };
    } catch (err) {
      if (!(isAppError(err) && err.code === "DOWNLOAD_TOO_LARGE")) throw err;
    }
  }

  const outcome = await enqueueExtraction(target);
  return outcome.kind === "completed"
    ? { kind: "ready", content: { ...outcome.content, cached: true } }
    : { kind: "queued", jobId: outcome.jobId, state: outcome.state };
}

/**
 * NCAR lists links for versions it does not have and serves its logo there. A 16-byte probe
 * (remembered for METADATA_TTL_HOURS) catches that before any download or job.
 * Probe failures are not decisive: the real download reports them.
 */
async function assertRealFile(documentId: string, kind: ContentSource, fileUrl: string): Promise<void> {
  const key = `filecheck:v1:${documentId}:${kind}`;
  const known = await redis.get(key).catch(() => null);
  if (known === "ok") return;
  if (known === "placeholder") throw placeholderError();
  let head: Buffer;
  try {
    head = await probeFile(fileUrl);
  } catch (err) {
    logger.warn("file probe failed", { documentId, kind, code: isAppError(err) ? err.code : undefined });
    return;
  }
  const verdict = isImage(head) ? "placeholder" : "ok";
  await redis.set(key, verdict, "EX", env.METADATA_TTL_HOURS * 3600).catch(() => undefined);
  if (verdict === "placeholder") throw placeholderError();
}

export async function getPage(id: string, pageNumber: number, requested?: ContentSource) {
  const outcome = await getContent(id, requested);
  if (outcome.kind === "queued") return outcome;
  const { content } = outcome;
  if (!content.pages) {
    throw new AppError("PAGES_NOT_SUPPORTED", `The '${content.source.kind}' version (${content.format}) has no pages; use the content endpoint.`);
  }
  const page = content.pages.find((p) => p.pageNumber === pageNumber);
  if (!page) throw new AppError("PAGE_NOT_FOUND", `Page ${pageNumber} does not exist (document has ${content.pageCount} pages).`);
  return {
    kind: "ready" as const,
    page: {
      documentId: content.documentId,
      title: content.title,
      source: content.source,
      pageNumber: page.pageNumber,
      pageCount: content.pageCount,
      text: page.text,
      method: content.method,
      ocr: content.ocr,
      warnings: content.warnings.filter((w) => !w.startsWith("Article boundaries")),
      cached: content.cached,
    },
  };
}

// ---------- jobs ----------

export async function getJobStatus(jobId: string) {
  const job = await getExtractionJob(jobId);
  if (!job) throw new AppError("JOB_NOT_FOUND", "Job not found or expired.");
  const state = await job.getState();
  const { documentId, source } = job.data;
  const error = state === "failed" ? failureToError(job.failedReason) : null;
  return {
    jobId,
    state,
    progress: typeof job.progress === "number" ? job.progress : 0,
    attemptsMade: job.attemptsMade,
    documentId,
    source: source.kind,
    createdAt: new Date(job.timestamp).toISOString(),
    finishedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
    error: error ? { code: error.code, message: error.message } : null,
    resultUrl: state === "completed" ? `/api/v1/legal/documents/${documentId}/content?source=${source.kind}` : null,
  };
}
