import { execFileSync } from "node:child_process";
import { UnrecoverableError, Worker } from "bullmq";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { env } from "../../src/config/env.js";
import { prisma } from "../../src/lib/prisma.js";
import { bullConnection, redis } from "../../src/lib/redis.js";
import { ensureSources } from "../../src/modules/legal/document.repository.js";
import { closeDocumentQueue, DOCUMENT_QUEUE } from "../../src/queues/document.queue.js";
import { CATALOG_QUEUE, scheduleCatalogSync } from "../../src/queues/catalog.queue.js";
import { syncCatalog } from "../../src/modules/legal/catalog.js";
import { Queue } from "bullmq";
import { handleExtractionJob } from "../../src/workers/document.worker.js";
import { startFakeNcar, type FakeNcar } from "../helpers/ncar-server.js";

/**
 * End-to-end: HTTP API + BullMQ worker + PostgreSQL + Redis, against a local fake NCAR that serves
 * archived real NCAR responses. Runs inside `docker compose --profile test run --rm test`.
 */
const infraUp = await Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping()]).then(
  () => true,
  () => false,
);
const hasOcr = (() => {
  try {
    execFileSync("ocrmypdf", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!infraUp)("API integration", () => {
  const app = createApp();
  let ncar: FakeNcar;
  let worker: Worker;
  let ids: string[] = [];

  /** Points the next details fetch of a document at the given files (each document is used once). */
  const setFiles = (
    files: Partial<Record<"content_ar" | "wordAttachPath" | "printedAttachPath" | "originalAttachPath" | "translatedAttachPath", string | null>>,
  ) => {
    for (const k of Object.keys(ncar.details)) delete ncar.details[k];
    Object.assign(ncar.details, {
      content_ar: null,
      wordAttachPath: null,
      printedAttachPath: null,
      originalAttachPath: null,
      translatedAttachPath: null,
      ...files,
    });
  };

  async function waitForJob(jobId: string, timeoutMs = 120_000): Promise<Record<string, unknown>> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const res = await request(app).get(`/api/v1/legal/jobs/${jobId}`);
      expect(res.status).toBe(200);
      if (["completed", "failed"].includes(res.body.data.state)) return res.body.data;
      if (Date.now() > end) throw new Error(`job ${jobId} did not finish`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  beforeAll(async () => {
    ncar = await startFakeNcar();
    Object.assign(env, { NCAR_BASE_URL: ncar.url, ALLOWED_SOURCE_HOSTS: ["127.0.0.1"], ALLOW_INSECURE_SOURCES: true });
    await redis.flushdb(); // test Redis DB only (REDIS_URL …/1)
    await prisma.legalDocument.deleteMany();
    await prisma.legalSource.updateMany({ data: { catalogSyncedAt: null, catalogTotal: null } });
    await ensureSources();
    worker = new Worker(DOCUMENT_QUEUE, handleExtractionJob, { connection: bullConnection, concurrency: 1 });
  });

  afterAll(async () => {
    await worker?.close();
    await closeDocumentQueue();
    await ncar?.close();
    await prisma.$disconnect();
    await redis.quit();
  });

  it("reports healthy infrastructure", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", db: "up", redis: "up" });
  });

  it("searches NCAR with the exact form body and returns stable internal ids", async () => {
    const res = await request(app).get("/api/v1/legal/search").query({ q: "نظام", validity: "valid", limit: 10 });
    expect(res.status).toBe(200);
    expect(res.body.pagination).toEqual({ page: 1, limit: 10, total: 6084, totalPages: 609 });
    expect(res.body.data).toHaveLength(10);
    expect(res.body.data[0]).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      source: "ncar",
      hijriDate: "1445/10/18",
      publicationDate: "2024-04-27",
    });
    expect(res.body.data[0].documentUrl).toMatch(new RegExp(`^${ncar.url}/document-details/`));

    const call = ncar.requests.find((r) => r.path.includes("document-search"))!;
    expect(call.path).toBe("/api/index.php/api/documents/document-search/1/10/approveDate/DESC");
    expect(call.body).toMatchObject({ name: "نظام", is_valid: 1, identical: 1, approveTool_id: null });

    ids = res.body.data.map((d: { id: string }) => d.id);
    const again = await request(app).get("/api/v1/legal/search").query({ q: "نظام", validity: "valid" });
    expect(again.body.data.map((d: { id: string }) => d.id)).toEqual(ids); // fingerprint identity, no duplicates
    expect(await prisma.legalDocument.count()).toBe(10);
  });

  it("browses with NCAR's list endpoint when no criteria are given", async () => {
    const res = await request(app).get("/api/v1/legal/search").query({ sort: "addedOn", order: "asc" });
    expect(res.status).toBe(200);
    expect(ncar.requests.at(-1)).toMatchObject({ method: "GET", path: "/api/index.php/api/documents/list/1/10/AddedOn/ASC" });
  });

  it("returns NCAR filter values and caches them", async () => {
    const res = await request(app).get("/api/v1/legal/filters");
    expect(res.status).toBe(200);
    expect(res.body.data.approvalTools).toContainEqual({ id: 2, nameAr: "مرسوم ملكي", nameEn: "Royal Decree" });
    expect(res.body.data.categories).toContainEqual({ id: 1, nameAr: "الأنظمة", nameEn: "Laws" });
    expect(res.body.data.issuingOrgs.length).toBeGreaterThan(0);
    const before = ncar.requests.length;
    await request(app).get("/api/v1/legal/filters");
    expect(ncar.requests.length).toBe(before);
  });

  it("returns document metadata with attribution and available content", async () => {
    setFiles({ printedAttachPath: "/files/text-ar.pdf", wordAttachPath: "/files/law-ar.docx" });
    const res = await request(app).get(`/api/v1/legal/documents/${ids[0]}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: ids[0],
      issuingAuthority: { nameAr: "مجلس الوزراء" },
      gazette: { issue: "4912" },
      availableContent: ["word", "printed"],
      detailsAvailable: true,
      sourceInfo: { code: "ncar" },
    });
    const row = await prisma.legalDocument.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(row.issuingAuthority).toBe("مجلس الوزراء");
    expect(row.detailsFetchedAt).not.toBeNull();
  });

  it("extracts inline HTML content with structure, then serves it from the temporary cache", async () => {
    setFiles({ content_ar: "<p>المادة الأولى: يسمى هذا النظام.</p><p>المادة الثانية: يعمل به.</p>" });
    const first = await request(app).get(`/api/v1/legal/documents/${ids[1]}/content`);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ method: "html", format: "html", ocr: false, cached: false, pages: null, source: { kind: "html", code: "ncar" } });
    expect(first.body.data.structure.articles.map((a: { number: number }) => a.number)).toEqual([1, 2]);
    const second = await request(app).get(`/api/v1/legal/documents/${ids[1]}/content`).query({ structure: "false" });
    expect(second.body.data.cached).toBe(true);
    expect(second.body.data.structure).toBeUndefined();
    // Pages are not fabricated for unpaginated sources.
    expect((await request(app).get(`/api/v1/legal/documents/${ids[1]}/pages/1`)).body.error.code).toBe("PAGES_NOT_SUPPORTED");
  });

  it("extracts a small Word file inline", async () => {
    setFiles({ wordAttachPath: "/files/law-ar.docx", printedAttachPath: "/files/text-ar.pdf" });
    const res = await request(app).get(`/api/v1/legal/documents/${ids[2]}/content`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ method: "docx", source: { kind: "word", fileUrl: `${ncar.url}/files/law-ar.docx` } });
    expect(res.body.data.structure.detected).toBe(true);
  });

  it("processes PDFs in the background worker and keeps page references", async () => {
    setFiles({ printedAttachPath: "/files/text-ar.pdf" });
    const queued = await request(app).get(`/api/v1/legal/documents/${ids[3]}/content`);
    expect(queued.status).toBe(202);
    const { jobId } = queued.body.data;
    expect(jobId).toBe(`${ids[3]}.printed`);
    // A concurrent request joins the same job instead of starting another.
    const dup = await request(app).get(`/api/v1/legal/documents/${ids[3]}/pages/1`);
    expect([200, 202]).toContain(dup.status);
    if (dup.status === 202) expect(dup.body.data.jobId).toBe(jobId);

    const job = await waitForJob(jobId);
    expect(job).toMatchObject({ state: "completed", error: null, resultUrl: `/api/v1/legal/documents/${ids[3]}/content?source=printed` });

    const content = await request(app).get(`/api/v1/legal/documents/${ids[3]}/content`);
    expect(content.status).toBe(200);
    expect(content.body.data).toMatchObject({ method: "pdf_text", pageCount: 2, cached: true });
    expect(content.body.data.structure.articles.map((a: { number: number; page: number }) => [a.number, a.page])).toEqual([
      [1, 1],
      [2, 1],
      [3, 2],
      [4, 2],
    ]);

    const page = await request(app).get(`/api/v1/legal/documents/${ids[3]}/pages/2`);
    expect(page.status).toBe(200);
    expect(page.body.data).toMatchObject({ pageNumber: 2, pageCount: 2, method: "pdf_text" });
    expect(page.body.data.text).toContain("المادة (٣)");
    expect((await request(app).get(`/api/v1/legal/documents/${ids[3]}/pages/3`)).body.error.code).toBe("PAGE_NOT_FOUND");
  });

  it.skipIf(!hasOcr)("OCRs a scanned Arabic PDF in the worker and flags it as unverified", async () => {
    setFiles({ originalAttachPath: "/files/scanned-ar.pdf" });
    const queued = await request(app).get(`/api/v1/legal/documents/${ids[4]}/content`);
    expect(queued.status).toBe(202);
    expect(await waitForJob(queued.body.data.jobId)).toMatchObject({ state: "completed" });

    const res = await request(app).get(`/api/v1/legal/documents/${ids[4]}/content`).query({ source: "original" });
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({ method: "ocr", ocr: true, pageCount: 2, confidence: null });
    expect(data.warnings.join(" ")).toMatch(/not verified legal text/);
    expect(data.pages[0].text).toContain("نظام الاختبار التجريبي");
    expect(data.pages[0].text).toContain("المادة الأولى");
    expect(data.pages[1].text).toContain("أحكام ختامية");
    expect(data.structure.detected).toBe(true);
  });

  it("deduplicates concurrent requests for the same document into one job", async () => {
    setFiles({ printedAttachPath: "/files/text-ar.pdf" });
    await request(app).get(`/api/v1/legal/documents/${ids[9]}`); // load details once
    const responses = await Promise.all(Array.from({ length: 10 }, () => request(app).get(`/api/v1/legal/documents/${ids[9]}/content`)));
    const jobIds = new Set(responses.filter((r) => r.status === 202).map((r) => r.body.data.jobId));
    expect(responses.every((r) => r.status === 202 || r.status === 200)).toBe(true);
    expect(jobIds.size).toBe(1);
    await waitForJob([...jobIds][0]!);
    const downloads = ncar.requests.filter((r) => r.path === "/files/text-ar.pdf").length;
    expect((await request(app).get(`/api/v1/legal/documents/${ids[9]}/content`)).body.data.cached).toBe(true);
    expect(ncar.requests.filter((r) => r.path === "/files/text-ar.pdf").length).toBe(downloads); // served from cache
  });

  it("reports unsupported files through the job and then directly", async () => {
    setFiles({ originalAttachPath: "/files/not-a-document.bin" });
    const queued = await request(app).get(`/api/v1/legal/documents/${ids[5]}/content`);
    expect(queued.status).toBe(202);
    const job = await waitForJob(queued.body.data.jobId);
    expect(job).toMatchObject({ state: "failed", error: { code: "UNSUPPORTED_FORMAT" } });
    expect(job.attemptsMade).toBe(1); // non-retryable
    const again = await request(app).get(`/api/v1/legal/documents/${ids[5]}/content`);
    expect(again.status).toBe(415);
  });

  it("skips versions NCAR lists but only serves its logo for, and says so when asked for one", async () => {
    // Fresh details for this document (the earlier test cached a version without files).
    await redis.del(`details:v1:${ids[6]}`);
    setFiles({ wordAttachPath: "/files/ncar-logo", printedAttachPath: "/files/ncar-logo", originalAttachPath: "/files/text-ar.pdf" });
    const auto = await request(app).get(`/api/v1/legal/documents/${ids[6]}/content`);
    expect(auto.status).toBe(202);
    expect(auto.body.data.jobId).toBe(`${ids[6]}.original`); // word and printed skipped, no job wasted on them
    expect(await waitForJob(auto.body.data.jobId)).toMatchObject({ state: "completed" });

    const word = await request(app).get(`/api/v1/legal/documents/${ids[6]}/content`).query({ source: "word" });
    expect(word.status).toBe(404);
    expect(word.body.error.code).toBe("NO_DOCUMENT_FILE");
    // The probe verdict is remembered: no second request to the logo URL.
    const probes = ncar.requests.filter((r) => r.path === "/files/ncar-logo").length;
    await request(app).get(`/api/v1/legal/documents/${ids[6]}/content`).query({ source: "printed" });
    expect(ncar.requests.filter((r) => r.path === "/files/ncar-logo").length).toBe(probes);
    await redis.del(`details:v1:${ids[6]}`, `content:v2:${ids[6]}:original`);
  });

  it("returns 404 when the source has no readable file", async () => {
    setFiles({});
    const res = await request(app).get(`/api/v1/legal/documents/${ids[6]}/content`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NO_DOCUMENT_FILE");
  });

  it("keeps the result in the job when the content cache is off, without re-processing", async () => {
    setFiles({ printedAttachPath: "/files/text-ar.pdf" });
    const ttl = env.CONTENT_CACHE_TTL_SECONDS;
    env.CONTENT_CACHE_TTL_SECONDS = 0;
    try {
      const queued = await request(app).get(`/api/v1/legal/documents/${ids[7]}/content`);
      expect(queued.status).toBe(202);
      expect(await waitForJob(queued.body.data.jobId)).toMatchObject({ state: "completed" });
      const downloads = ncar.requests.filter((r) => r.path === "/files/text-ar.pdf").length;
      const res = await request(app).get(`/api/v1/legal/documents/${ids[7]}/content`);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ method: "pdf_text", pageCount: 2 });
      expect(ncar.requests.filter((r) => r.path === "/files/text-ar.pdf").length).toBe(downloads);
    } finally {
      env.CONTENT_CACHE_TTL_SECONDS = ttl;
    }
  });

  it("refuses new jobs while the backlog is full (backpressure)", async () => {
    await worker.pause(); // nothing is consumed: the backlog stays
    const max = env.MAX_QUEUED_JOBS;
    env.MAX_QUEUED_JOBS = 1;
    try {
      const first = await request(app).get(`/api/v1/legal/documents/${ids[0]}/content`).query({ source: "printed" });
      expect(first.status).toBe(202);
      const second = await request(app).get(`/api/v1/legal/documents/${ids[2]}/content`).query({ source: "printed" });
      expect(second.status).toBe(503);
      expect(second.body.error.code).toBe("QUEUE_BUSY");
      // Joining the already-queued job is still allowed.
      expect((await request(app).get(`/api/v1/legal/documents/${ids[0]}/content`).query({ source: "printed" })).status).toBe(202);
      env.MAX_QUEUED_JOBS = max;
      worker.resume();
      expect(await waitForJob(first.body.data.jobId)).toMatchObject({ state: "completed" });
    } finally {
      env.MAX_QUEUED_JOBS = max;
      worker.resume();
    }
  });

  it("link-out mode: content disabled, metadata and official links still served", async () => {
    env.CONTENT_EXTRACTION_ENABLED = false;
    try {
      const res = await request(app).get(`/api/v1/legal/documents/${ids[0]}/content`);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("CONTENT_DISABLED");
      expect((await request(app).get(`/api/v1/legal/documents/${ids[0]}/pages/1`)).status).toBe(403);
      const search = await request(app).get("/api/v1/legal/search").query({ q: "نظام" });
      expect(search.status).toBe(200);
      expect(search.body.data[0].documentUrl).toMatch(/\/document-details\//);
      const meta = await request(app).get(`/api/v1/legal/documents/${ids[0]}`);
      expect(meta.status).toBe(200);
      expect(meta.body.data.sourceInfo.documentUrl).toMatch(/\/document-details\//);
      expect(meta.body.data.files.printed).toBe(`${ncar.url}/files/text-ar.pdf`); // official file link, not content
    } finally {
      env.CONTENT_EXTRACTION_ENABLED = true;
    }
  });

  it("degrades gracefully when NCAR is unreachable", async () => {
    const base = env.NCAR_BASE_URL;
    env.NCAR_BASE_URL = "http://127.0.0.1:9"; // discard port: connection refused
    try {
      // NCAR down and no catalog built yet: nothing to answer from.
      const search = await request(app).get("/api/v1/legal/search").query({ q: "نظام" });
      expect(search.status).toBe(503);
      expect(search.body.error.code).toBe("SEARCH_UNAVAILABLE");
      const meta = await request(app).get(`/api/v1/legal/documents/${ids[8]}`);
      expect(meta.status).toBe(200);
      expect(meta.body.data.detailsAvailable).toBe(false);
    } finally {
      env.NCAR_BASE_URL = base;
      await redis.del("ncar:search-down:v1");
    }
  });

  describe("metadata catalog search fallback", () => {
    const docs = () => request(app).get("/api/v1/legal/search");
    const searchCalls = () => ncar.requests.filter((r) => r.path.includes("document-search")).length;

    beforeAll(async () => {
      await redis.del("ncar:search-down:v1");
      ncar.setSearchBroken(true);
      expect(await syncCatalog()).toEqual({ total: 6084, seen: 10 });
    });
    afterAll(async () => {
      ncar.setSearchBroken(false);
      env.SEARCH_BACKEND = "auto";
      await redis.del("ncar:search-down:v1");
    });

    it("answers from the catalog when NCAR's search fails, with the same document ids", async () => {
      const res = await docs().query({ q: "نظام المعاملات" });
      expect(res.status).toBe(200);
      expect(res.body.backend).toMatchObject({ type: "catalog", documents: 6084, syncedAt: expect.any(String) });
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].title).toContain("نظام المعاملات المدنية");
      expect(res.body.data[0].id).toBe(ids[5]); // same fingerprint identity as NCAR search results
    });

    it("stops calling the failing search for a while (no double latency)", async () => {
      const before = searchCalls();
      expect((await docs().query({ q: "اللائحة" })).body.backend.type).toBe("catalog");
      expect(searchCalls()).toBe(before);
    });

    it("matches Arabic regardless of hamza, word order and digit script", async () => {
      const a = await docs().query({ q: "اكساب الشركات" }); // إكساب written without hamza
      expect(a.body.data.map((d: { id: string }) => d.id)).toEqual([ids[5]]);
      const b = await docs().query({ q: "المعاملات الشركات" });
      expect(b.body.data).toHaveLength(1);
      expect((await docs().query({ number: "٨٦٠" })).body.data.map((d: { documentNumber: string }) => d.documentNumber)).toEqual(["860"]);
      expect((await docs().query({ number: "م/207" })).body.data).toHaveLength(1);
      expect((await docs().query({ number: "20", numberMatch: "partial" })).body.data.map((d: { documentNumber: string }) => d.documentNumber)).toEqual([
        "م/207",
      ]);
    });

    it("supports approval tool, validity and date filters with paging and sorting", async () => {
      const tool = await docs().query({ approvalToolId: 13 });
      expect(tool.body.pagination.total).toBe(2);
      const invalid = await docs().query({ validity: "not_valid" });
      expect(invalid.body.data.map((d: { documentNumber: string }) => d.documentNumber)).toEqual(["1090"]);
      const day = await docs().query({ approvedOn: "2024-04-27" });
      expect(day.body.pagination.total).toBe(2);
      const range = await docs().query({ approvedFrom: "2024-03-01", approvedTo: "2024-04-01", sort: "approveDate", order: "asc", limit: 2, page: 1 });
      expect(range.body.pagination).toMatchObject({ page: 1, limit: 2 });
      const dates = range.body.data.map((d: { publicationDate: string }) => d.publicationDate);
      expect([...dates].sort()).toEqual(dates);
    });

    it("ranks title matches by relevance when q is given", async () => {
      // Fixture titles: one starts with "تعديل المادتين", others merely contain "تعديل".
      const res = await docs().query({ q: "تعديل المادتين" });
      expect(res.body.data[0].title.startsWith("تعديل المادتين")).toBe(true);
      const byDate = await docs().query({ q: "المادة", sort: "approveDate" });
      const dates = byDate.body.data.map((d: { publicationDate: string }) => d.publicationDate);
      expect([...dates].sort().reverse()).toEqual(dates);
    });

    it("refuses filters the catalog cannot answer instead of ignoring them", async () => {
      const res = await docs().query({ q: "نظام", categoryId: 1, printed: "true" });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("UNSUPPORTED_FILTER");
      expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["categoryId", "printed"]);
    });

    it("SEARCH_BACKEND=source surfaces NCAR's failure instead of falling back", async () => {
      await redis.del("ncar:search-down:v1");
      env.SEARCH_BACKEND = "source";
      const res = await docs().query({ q: "نظام" });
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe("SOURCE_RESPONSE_INVALID");
    });

    it("schedules the periodic sync and an immediate first run", async () => {
      await scheduleCatalogSync(null);
      const queue = new Queue(CATALOG_QUEUE, { connection: bullConnection });
      try {
        expect((await queue.getJobSchedulers()).map((s) => s.key)).toContain("ncar-catalog");
        expect(await queue.getJob("catalog-sync-startup")).toBeDefined();

        // A first sync that failed must not block the next start.
        const failing = new Worker(CATALOG_QUEUE, null, { connection: bullConnection });
        for (let job = await failing.getNextJob("t"); job; job = await failing.getNextJob("t")) {
          await job.moveToFailed(new UnrecoverableError("source down"), "t", false);
        }
        await failing.close();
        expect(await queue.getJob("catalog-sync-startup")).toBeUndefined();
        await scheduleCatalogSync(null);
        expect(await queue.getJob("catalog-sync-startup")).toBeDefined();
      } finally {
        await queue.obliterate({ force: true });
        await queue.close();
      }
    });
  });

  it("never stores extracted text in PostgreSQL", async () => {
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'legal_documents'`;
    const names = columns.map((c) => c.column_name);
    expect(names).not.toEqual(expect.arrayContaining(["content", "text", "content_ar", "pages"]));
    const rows = await prisma.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*) AS n FROM legal_documents WHERE row_to_json(legal_documents)::text LIKE '%يسمى هذا النظام%'`;
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it("validates job ids and reports unknown jobs", async () => {
    expect((await request(app).get("/api/v1/legal/jobs/not-a-job")).status).toBe(400);
    const res = await request(app).get(`/api/v1/legal/jobs/${ids[9]}.original`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("JOB_NOT_FOUND");
  });
});
