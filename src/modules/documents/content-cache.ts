import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { env } from "../../config/env.js";
import { errorFields, logger } from "../../lib/logger.js";
import { redis } from "../../lib/redis.js";
import type { ContentSource } from "../legal/legal.schemas.js";
import type { DocumentContent } from "./process.js";

/**
 * Temporary cache of extraction results (Redis, TTL). It exists only to avoid re-downloading and
 * re-OCRing recently requested documents; it is not an index and entries expire on their own.
 */

const key = (documentId: string, source: ContentSource) => `content:v2:${documentId}:${source}`;

// A large window lets brotli deduplicate the full text against the per-page and per-article copies.
const BROTLI = { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 24 } };

export const contentCacheEnabled = () => env.CONTENT_CACHE_TTL_SECONDS > 0;

export async function getCachedContent(documentId: string, source: ContentSource): Promise<DocumentContent | null> {
  if (!contentCacheEnabled()) return null;
  try {
    const raw = await redis.getBuffer(key(documentId, source));
    return raw ? (JSON.parse(brotliDecompressSync(raw).toString("utf8")) as DocumentContent) : null;
  } catch (err) {
    logger.warn("content cache read failed", errorFields(err));
    return null;
  }
}

/** Returns false when the content is not cached (disabled or Redis write failed). */
export async function cacheContent(content: DocumentContent): Promise<boolean> {
  if (!contentCacheEnabled()) return false;
  try {
    const value = brotliCompressSync(JSON.stringify(content), BROTLI);
    await redis.set(key(content.documentId, content.source.kind), value, "EX", env.CONTENT_CACHE_TTL_SECONDS);
    return true;
  } catch (err) {
    logger.warn("content cache write failed", errorFields(err));
    return false;
  }
}
