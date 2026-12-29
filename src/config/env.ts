import { existsSync } from "node:fs";
import { z } from "zod";

// Load a local .env in development without adding a dotenv dependency.
if (process.env.NODE_ENV !== "production" && existsSync(".env")) {
  process.loadEnvFile(".env");
}

const bool = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

/** Number of reverse proxies in front of the API. "true" and "false" are accepted as 1 and 0. */
const proxyHops = z.preprocess((v) => (v === "true" ? 1 : v === "false" ? 0 : v), z.coerce.number().int().min(0).max(10));

const csv = z.string().transform((v) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

const int = (def: number, min = 0) => z.coerce.number().int().min(min).default(def);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: int(3000, 1),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default("redis://localhost:6379"),
  CORS_ORIGINS: csv.default([]),
  TRUST_PROXY: proxyHops.default(0),
  RATE_LIMIT_MAX: int(60),
  RATE_LIMIT_WINDOW_SECONDS: int(60, 1),

  NCAR_BASE_URL: z.string().url().default("https://ncar.gov.sa"),
  NCAR_TIMEOUT_MS: int(15_000, 1000),
  NCAR_MAX_RPS: int(2, 1),
  NCAR_USER_AGENT: z.string().min(1).default("QanunKitAPI/1.0"),
  ALLOWED_SOURCE_HOSTS: csv.default(["ncar.gov.sa"]),
  /** Test-only escape hatch so the fixture server on 127.0.0.1 can be used. Never enable in production. */
  ALLOW_INSECURE_SOURCES: bool.default(false),

  /** Off by default: serving extracted NCAR text to third parties needs NCAR's written authorization. */
  CONTENT_EXTRACTION_ENABLED: bool.default(false),
  /**
   * Where /search runs. auto: NCAR's search, falling back to the local metadata catalog when NCAR's
   * search fails; source: NCAR only; catalog: local catalog only.
   */
  SEARCH_BACKEND: z.enum(["auto", "source", "catalog"]).default("auto"),
  /** Metadata catalog refresh from NCAR's public list (worker). 0 disables the sync. */
  CATALOG_SYNC_INTERVAL_HOURS: int(12),
  METADATA_TTL_HOURS: int(24),
  MAX_DOWNLOAD_BYTES: int(50 * 1024 * 1024, 1024),
  DOWNLOAD_TIMEOUT_MS: int(60_000, 1000),
  INLINE_MAX_BYTES: int(5 * 1024 * 1024, 1024),
  CONTENT_CACHE_TTL_SECONDS: int(86_400),
  JOB_RESULT_TTL_SECONDS: int(3_600, 60),

  OCR_CONCURRENCY: int(1, 1),
  /** New extraction jobs are refused (503 QUEUE_BUSY) while this many are already waiting. */
  MAX_QUEUED_JOBS: int(100, 1),
  OCR_LANGUAGES: z
    .string()
    .regex(/^[a-z_]+(\+[a-z_]+)*$/)
    .default("ara+eng"),
  OCR_TIMEOUT_MS: int(600_000, 1000),
  JOB_TIMEOUT_MS: int(900_000, 1000),
  OCR_MIN_CHARS_PER_PAGE: int(40),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  if (parsed.data.NODE_ENV === "production" && parsed.data.ALLOW_INSECURE_SOURCES) {
    throw new Error("ALLOW_INSECURE_SOURCES must not be enabled in production");
  }
  return parsed.data;
}

export const env = loadEnv();
