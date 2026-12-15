import { logger } from "../../lib/logger.js";
import * as ncar from "../sources/ncar/ncar.provider.js";
import { markCatalogSynced, upsertSummaries } from "./document.repository.js";

const PAGE_SIZE = 100;

/**
 * Refreshes the local metadata catalog from NCAR's public document list (the endpoint the site's
 * "browse" page uses). Stores metadata only — titles, numbers, dates, approval tools, validity —
 * never document text. About total/100 requests, throttled by NCAR_MAX_RPS.
 */
export async function syncCatalog(onProgress?: (pct: number) => Promise<void> | void): Promise<{ total: number; seen: number }> {
  const started = Date.now();
  let page = 1;
  let seen = 0;
  let total = 0;
  for (;;) {
    const res = await ncar.listDocuments(page, PAGE_SIZE);
    total = res.total;
    await upsertSummaries(ncar.NCAR_SOURCE.code, res.items);
    seen += res.items.length;
    await onProgress?.(Math.min(99, Math.round((seen / Math.max(total, 1)) * 100)));
    // Stop on a short page; the page cap guards against a source that never returns one.
    if (res.items.length < PAGE_SIZE || page >= Math.ceil(total / PAGE_SIZE) + 1) break;
    page++;
  }
  await markCatalogSynced(ncar.NCAR_SOURCE.code, total);
  logger.info("catalog sync completed", { total, seen, pages: page, ms: Date.now() - started });
  return { total, seen };
}
