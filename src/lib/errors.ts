export type ErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_SEARCH_FILTERS"
  | "ROUTE_NOT_FOUND"
  | "DOCUMENT_NOT_FOUND"
  | "NO_DOCUMENT_FILE"
  | "PAGE_NOT_FOUND"
  | "JOB_NOT_FOUND"
  | "CONTENT_DISABLED"
  | "UNSUPPORTED_FORMAT"
  | "PAGES_NOT_SUPPORTED"
  | "UNSUPPORTED_FILTER"
  | "SEARCH_UNAVAILABLE"
  | "RATE_LIMITED"
  | "DOWNLOAD_FAILED"
  | "DOWNLOAD_TOO_LARGE"
  | "DOWNLOAD_NOT_ALLOWED"
  | "SOURCE_RESPONSE_INVALID"
  | "SOURCE_UNAVAILABLE"
  | "QUEUE_UNAVAILABLE"
  | "QUEUE_BUSY"
  | "DOCUMENT_EXTRACTION_FAILED"
  | "OCR_FAILED"
  | "PROCESSING_TIMEOUT"
  | "INTERNAL_ERROR";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  INVALID_SEARCH_FILTERS: 400,
  ROUTE_NOT_FOUND: 404,
  DOCUMENT_NOT_FOUND: 404,
  NO_DOCUMENT_FILE: 404,
  PAGE_NOT_FOUND: 404,
  JOB_NOT_FOUND: 404,
  CONTENT_DISABLED: 403,
  UNSUPPORTED_FORMAT: 415,
  PAGES_NOT_SUPPORTED: 422,
  UNSUPPORTED_FILTER: 422,
  SEARCH_UNAVAILABLE: 503,
  RATE_LIMITED: 429,
  DOWNLOAD_FAILED: 502,
  DOWNLOAD_TOO_LARGE: 413,
  DOWNLOAD_NOT_ALLOWED: 502,
  SOURCE_RESPONSE_INVALID: 502,
  SOURCE_UNAVAILABLE: 503,
  QUEUE_UNAVAILABLE: 503,
  QUEUE_BUSY: 503,
  DOCUMENT_EXTRACTION_FAILED: 500,
  OCR_FAILED: 500,
  PROCESSING_TIMEOUT: 504,
  INTERNAL_ERROR: 500,
};

/** Every public error code (used by the OpenAPI document so it never drifts from the code). */
export const ERROR_CODES = Object.keys(STATUS) as ErrorCode[];

/** Errors that will fail again if retried (used to skip BullMQ retries). */
export const NON_RETRYABLE: ReadonlySet<ErrorCode> = new Set([
  "UNSUPPORTED_FORMAT",
  "DOWNLOAD_TOO_LARGE",
  "DOWNLOAD_NOT_ALLOWED",
  "PROCESSING_TIMEOUT",
  "DOCUMENT_EXTRACTION_FAILED",
  "NO_DOCUMENT_FILE",
]);

export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;
