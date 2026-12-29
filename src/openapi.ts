/** Hand-written OpenAPI 3.1 description of the public API (kept next to the code it documents). */
import { ERROR_CODES } from "./lib/errors.js";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ "application/json": { schema } });
const ok = (data: object, extra: Record<string, object> = {}) =>
  json({ type: "object", properties: { success: { const: true }, data, ...extra }, required: ["success", "data"] });
const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/Error${c}` }]));

const q = (name: string, schema: object, description: string) => ({ name, in: "query", required: false, schema, description });
const id = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const sourceParam = q(
  "source",
  { enum: ["html", "word", "printed", "original", "translated"] },
  "Which source file to read. Default: html > word > printed > original (first available).",
);

const errorResponse = (description: string) => ({ description, content: json(ref("Error")) });

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "QanunKit — Saudi Legal Search API",
    version: "0.1.0",
    description:
      "Search Saudi laws and regulations published by the National Center for Documents and Archives (NCAR, ncar.gov.sa) " +
      "and read document content on demand. NCAR is the authoritative source: every response links to it. " +
      "Extracted text is machine-generated (OCR for scanned files) and not verified legal text.",
  },
  servers: [{ url: "/" }],
  tags: [{ name: "Legal" }, { name: "System" }],
  paths: {
    "/health": {
      get: {
        tags: ["System"],
        summary: "Health of API, PostgreSQL and Redis",
        responses: {
          "200": { description: "Healthy", content: json(ref("Health")) },
          "503": { description: "Degraded", content: json(ref("Health")) },
        },
      },
    },
    "/api/v1/legal/search": {
      get: {
        tags: ["Legal"],
        summary: "Search legal documents (NCAR filters)",
        description: "Filters mirror NCAR's public rules-search form. Unknown parameters are rejected. Ids come from /filters.",
        parameters: [
          q("q", { type: "string", minLength: 2, maxLength: 200 }, "Document name or subject"),
          q("number", { type: "string", maxLength: 50 }, "Document number, e.g. م/36"),
          q("numberMatch", { enum: ["exact", "partial"], default: "exact" }, "Number matching (NCAR 'identical')"),
          q("approvalToolId", { type: "integer" }, "Approval instrument (أداة الإصدار), from filters.approvalTools"),
          q("categoryId", { type: "integer" }, "Document category, from filters.categories"),
          q("issuingOrgId", { type: "integer" }, "Issuing organization, from filters.issuingOrgs"),
          q("generalCategoryIds", { type: "string", example: "1,2" }, "Comma-separated, from filters.generalCategories"),
          q("particularCategoryIds", { type: "string", example: "1" }, "Comma-separated, from filters.particularCategories"),
          q("alphabeticalTopicId", { type: "integer" }, "Alphabetical topic, from filters.alphabeticalTopics"),
          q("approvedOn", { type: "string", format: "date" }, "Approval date (Gregorian YYYY-MM-DD)"),
          q("approvedFrom", { type: "string", format: "date" }, "Approval date range start"),
          q("approvedTo", { type: "string", format: "date" }, "Approval date range end"),
          q("gazetteIssue", { type: "string", pattern: "^\\d{1,6}$" }, "Umm al-Qura gazette issue number"),
          q("gazetteDate", { type: "string", format: "date" }, "Umm al-Qura gazette date"),
          q("validity", { enum: ["valid", "not_valid"] }, "Validity (سارية / غير سارية); omit for all"),
          q("printed", { type: "boolean" }, "Only documents with a printed version"),
          q("translated", { type: "boolean" }, "Only documents with a translation"),
          q("page", { type: "integer", minimum: 1, default: 1 }, ""),
          q("limit", { type: "integer", minimum: 1, maximum: 50, default: 10 }, ""),
          q(
            "sort",
            { enum: ["relevance", "approveDate", "addedOn"] },
            "Default: relevance when q is given (catalog search; NCAR's own search orders by approveDate), otherwise approveDate.",
          ),
          q("order", { enum: ["asc", "desc"], default: "desc" }, ""),
        ],
        responses: {
          "200": {
            description: "Results",
            content: ok(
              { type: "array", items: ref("DocumentSummary") },
              { pagination: ref("Pagination"), source: { type: "object" }, backend: ref("SearchBackend") },
            ),
          },
          ...errors(400, 422, 429, 502, 503),
        },
      },
    },
    "/api/v1/legal/filters": {
      get: {
        tags: ["Legal"],
        summary: "Valid filter values as published by NCAR",
        responses: { "200": { description: "Filter options", content: ok(ref("FilterOptions")) }, ...errors(502, 503) },
      },
    },
    "/api/v1/legal/documents/{id}": {
      get: {
        tags: ["Legal"],
        summary: "Document metadata with source attribution",
        parameters: [id],
        responses: { "200": { description: "Metadata", content: ok(ref("DocumentDetails")) }, ...errors(400, 404, 502) },
      },
    },
    "/api/v1/legal/documents/{id}/content": {
      get: {
        tags: ["Legal"],
        summary: "Extract document content on demand",
        description:
          "Disabled by default (403 CONTENT_DISABLED) until NCAR authorizes content reuse; see CONTENT_EXTRACTION_ENABLED. HTML and small Word files are extracted inline (200). PDFs are processed by a background worker: the first call returns 202 with a job id; poll /jobs/{jobId}, then call again.",
        parameters: [id, sourceParam, q("structure", { type: "boolean", default: true }, "Include detected chapters/articles")],
        responses: {
          "200": { description: "Extracted content", content: ok(ref("DocumentContent")) },
          "202": { description: "Queued for background processing", content: ok(ref("Queued")) },
          ...errors(400, 403, 404, 415, 502, 503),
        },
      },
    },
    "/api/v1/legal/documents/{id}/pages/{page}": {
      get: {
        tags: ["Legal"],
        summary: "One page of a paginated (PDF) document",
        parameters: [id, { name: "page", in: "path", required: true, schema: { type: "integer", minimum: 1 } }, sourceParam],
        responses: {
          "200": { description: "Page text", content: ok({ type: "object" }) },
          "202": { description: "Queued", content: ok(ref("Queued")) },
          ...errors(400, 404, 422, 502, 503),
        },
      },
    },
    "/api/v1/legal/jobs/{jobId}": {
      get: {
        tags: ["Legal"],
        summary: "Status of a background extraction job",
        parameters: [{ name: "jobId", in: "path", required: true, schema: { type: "string", example: "3f1c…-uuid.original" } }],
        responses: { "200": { description: "Job status", content: ok(ref("JobStatus")) }, ...errors(400, 404, 503) },
      },
    },
  },
  components: {
    responses: Object.fromEntries(
      [
        [400, "Invalid request"],
        [403, "Content extraction disabled"],
        [404, "Not found"],
        [415, "Unsupported format"],
        [422, "Not paginated, or filter unavailable in catalog search"],
        [429, "Rate limited"],
        [502, "Source error"],
        [503, "Source or queue unavailable, or queue busy"],
      ].map(([code, d]) => [`Error${code}`, errorResponse(String(d))]),
    ),
    schemas: {
      Error: {
        type: "object",
        properties: {
          success: { const: false },
          error: { type: "object", properties: { code: { enum: ERROR_CODES }, message: { type: "string" }, details: {} }, required: ["code", "message"] },
        },
      },
      SearchBackend: {
        description:
          "Which backend answered. source = NCAR's own search (all filters). catalog = local metadata catalog synced from NCAR's public list " +
          "(used when NCAR's search fails; supports q, number, approvalToolId, approval dates, validity; other filters → 422 UNSUPPORTED_FILTER).",
        oneOf: [
          { type: "object", properties: { type: { const: "source" } }, required: ["type"] },
          {
            type: "object",
            properties: {
              type: { const: "catalog" },
              syncedAt: { type: "string", format: "date-time", description: "Last complete catalog sync" },
              documents: { type: "integer", description: "Documents in NCAR's list at that sync" },
            },
            required: ["type", "syncedAt"],
          },
        ],
      },
      Health: { type: "object", properties: { status: { enum: ["ok", "degraded"] }, db: { enum: ["up", "down"] }, redis: { enum: ["up", "down"] } } },
      Pagination: {
        type: "object",
        properties: { page: { type: "integer" }, limit: { type: "integer" }, total: { type: "integer" }, totalPages: { type: "integer" } },
      },
      ApprovalTool: {
        type: "object",
        properties: {
          id: { type: "integer" },
          nameAr: { type: "string" },
          nameEn: { type: ["string", "null"] },
          hijriDate: { type: ["string", "null"], example: "1445/10/18" },
        },
      },
      DocumentSummary: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          title: { type: "string" },
          titleEn: { type: ["string", "null"] },
          documentNumber: { type: ["string", "null"] },
          approvalTools: { type: "array", items: ref("ApprovalTool") },
          hijriDate: { type: ["string", "null"], example: "1445/10/18" },
          publicationDate: { type: ["string", "null"], format: "date", description: "Gregorian equivalent (Umm al-Qura)" },
          status: { enum: ["valid", "not_valid", "unknown"] },
          statusLabel: { type: ["string", "null"] },
          categories: { type: "array", items: { type: "string" } },
          documentUrl: { type: "string", format: "uri", description: "Official NCAR page" },
          source: { const: "ncar" },
        },
      },
      DocumentDetails: {
        allOf: [
          ref("DocumentSummary"),
          {
            type: "object",
            properties: {
              issuingAuthority: { type: ["object", "null"] },
              gazette: { type: ["object", "null"] },
              summary: { type: ["string", "null"] },
              tags: { type: "array", items: { type: "string" } },
              files: { type: "object", description: "Official file URLs by kind (original, printed, word, translated)" },
              availableContent: { type: "array", items: { enum: ["html", "word", "printed", "original"] } },
              relations: { type: "array", items: { type: "object" } },
              detailsAvailable: { type: "boolean" },
            },
          },
        ],
      },
      DocumentContent: {
        type: "object",
        properties: {
          documentId: { type: "string", format: "uuid" },
          title: { type: "string" },
          source: {
            type: "object",
            properties: {
              code: { type: "string" },
              name: { type: "string" },
              documentUrl: { type: "string" },
              fileUrl: { type: ["string", "null"] },
              kind: { type: "string" },
            },
          },
          format: { enum: ["pdf", "docx", "html"] },
          method: { enum: ["pdf_text", "ocr", "docx", "html"] },
          ocr: { type: "boolean" },
          confidence: { type: ["number", "null"] },
          warnings: { type: "array", items: { type: "string" } },
          pageCount: { type: ["integer", "null"] },
          pages: { type: ["array", "null"], items: { type: "object", properties: { pageNumber: { type: "integer" }, text: { type: "string" } } } },
          text: { type: "string" },
          structure: {
            type: "object",
            properties: {
              detected: { type: "boolean" },
              headings: { type: "array", items: { type: "object" } },
              articles: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    number: { type: ["integer", "null"] },
                    label: { type: "string" },
                    part: { type: ["string", "null"] },
                    chapter: { type: ["string", "null"] },
                    text: { type: "string" },
                    page: { type: ["integer", "null"] },
                    endPage: { type: ["integer", "null"] },
                  },
                },
              },
            },
          },
          extractedAt: { type: "string", format: "date-time" },
          cached: { type: "boolean" },
        },
      },
      Queued: {
        type: "object",
        properties: { status: { const: "processing" }, jobId: { type: "string" }, state: { type: "string" }, statusUrl: { type: "string" } },
      },
      JobStatus: {
        type: "object",
        properties: {
          jobId: { type: "string" },
          state: { enum: ["waiting", "active", "completed", "failed", "delayed", "prioritized", "waiting-children", "unknown"] },
          progress: { type: "number" },
          attemptsMade: { type: "integer" },
          documentId: { type: "string" },
          source: { type: "string" },
          error: { type: ["object", "null"] },
          resultUrl: { type: ["string", "null"] },
        },
      },
      FilterOptions: {
        type: "object",
        properties: Object.fromEntries(
          ["approvalTools", "categories", "alphabeticalTopics", "issuingOrgs", "generalCategories", "particularCategories"].map((k) => [
            k,
            {
              type: "array",
              items: { type: "object", properties: { id: { type: "integer" }, nameAr: { type: "string" }, nameEn: { type: ["string", "null"] } } },
            },
          ]),
        ),
      },
    },
  },
} as const;
