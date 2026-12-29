import { beforeAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { searchQuerySchema } from "../../src/modules/legal/legal.schemas.js";
import { processRemoteDocument } from "../../src/modules/documents/process.js";
import { getDocumentDetails, getFilterOptions, searchDocuments } from "../../src/modules/sources/ncar/ncar.provider.js";
import type { SourceDocumentDetails } from "../../src/modules/legal/legal.types.js";

/**
 * LIVE-SOURCE tests: call the real ncar.gov.sa. Never run by default.
 *   LIVE_NCAR=1          search, filters, details (metadata + links only)
 *   LIVE_NCAR_CONTENT=1  additionally download and extract one real document. This exercises the
 *                        content pipeline that is disabled by default pending NCAR authorization:
 *                        a pass proves the pipeline works, not that serving content is permitted.
 * Run: LIVE_NCAR=1 docker compose --profile test run --rm test npx vitest run test/live
 * Requests are throttled to 1/s and kept to a handful.
 */
const live = process.env.LIVE_NCAR === "1";
const liveContent = live && process.env.LIVE_NCAR_CONTENT === "1";

describe.skipIf(!live)("NCAR live (metadata)", () => {
  let first: Awaited<ReturnType<typeof searchDocuments>>["items"][number] | undefined;
  let details: SourceDocumentDetails | undefined;

  beforeAll(() => {
    Object.assign(env, { NCAR_BASE_URL: "https://ncar.gov.sa", NCAR_MAX_RPS: 1, ALLOW_INSECURE_SOURCES: false, ALLOWED_SOURCE_HOSTS: ["ncar.gov.sa"] });
  });

  it("searches with the public form body and maps real results", async () => {
    const res = await searchDocuments(searchQuerySchema.parse({ q: "نظام", limit: "5" }));
    expect(res.total).toBeGreaterThan(0);
    expect(res.items.length).toBeGreaterThan(0);
    first = res.items[0]!;
    expect(first.title).toMatch(/\p{Script=Arabic}/u);
    expect(first.documentUrl).toMatch(/^https:\/\/ncar\.gov\.sa\/document-details\//);
    // Hijri approval dates convert to Gregorian (null would mean an unparsed date format).
    expect(res.items.filter((i) => i.hijriDate).every((i) => i.publicationDate !== null)).toBe(true);
  });

  it("browses with the list endpoint", async () => {
    const res = await searchDocuments(searchQuerySchema.parse({ limit: "1" }));
    expect(res.items).toHaveLength(1);
    first ??= res.items[0]; // details below must not depend on the search endpoint
  });

  it("loads the filter lists", async () => {
    const f = await getFilterOptions();
    expect(f.approvalTools.length).toBeGreaterThan(0);
    expect(f.categories.length).toBeGreaterThan(0);
    expect(f.issuingOrgs.length).toBeGreaterThan(0);
  }, 120_000);

  it("loads document details with official file links", async () => {
    expect(first, "search or browse must pass first").toBeDefined();
    details = await getDocumentDetails(first!.externalRef);
    expect(details.title).toBe(first!.title);
    for (const url of Object.values(details.files)) if (url) expect(url).toMatch(/^https:\/\/ncar\.gov\.sa\//);
  });

  it.skipIf(!liveContent)(
    "[authorization-gated] downloads and extracts one real document",
    async () => {
      expect(details, "details test must pass first").toBeDefined();
      const kind = (["word", "printed", "original"] as const).find((k) => details!.files[k]);
      expect(kind, "document has no downloadable file").toBeDefined();
      const fileUrl = details!.files[kind!]!;
      const content = await processRemoteDocument(
        { documentId: "live", title: details!.title, source: { code: "ncar", name: "NCAR", documentUrl: details!.documentUrl, fileUrl, kind: kind! } },
        { timeoutMs: 120_000 },
      );
      expect(content.text.length).toBeGreaterThan(50);
      expect(content.text).toMatch(/\p{Script=Arabic}/u);
    },
    900_000,
  );
});
