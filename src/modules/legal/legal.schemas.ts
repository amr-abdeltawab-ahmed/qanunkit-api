import { z } from "zod";
import { FILE_KINDS, type SearchFilters } from "./legal.types.js";

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const one = <T extends z.ZodType>(schema: T) => z.preprocess(first, schema);

const id = one(z.coerce.number().int().positive().max(2_147_483_647));

const idList = z.preprocess(
  (v) =>
    (Array.isArray(v) ? v : [v])
      .flatMap((x) => String(x).split(","))
      .map((s) => s.trim())
      .filter(Boolean),
  z.array(z.coerce.number().int().positive().max(2_147_483_647)).min(1).max(50),
);

const isoDate = one(
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD (Gregorian)")
    .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "Invalid date")
    // Rejects Hijri dates sent by mistake (years 13xx–15xx are valid ISO syntax but wrong calendar).
    .refine((s) => Number(s.slice(0, 4)) >= 1900 && Number(s.slice(0, 4)) <= 2100, "Expected a Gregorian date (year 1900–2100); convert Hijri dates first"),
);

const bool = one(z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1"));
const trimmed = (min: number, max: number) => one(z.string().trim().min(min).max(max));

/** Query parameters of GET /search. Strict: an unknown or misspelled filter is an error, never ignored. */
export const searchQuerySchema = z
  .object({
    q: trimmed(2, 200).optional(),
    number: trimmed(1, 50).optional(),
    numberMatch: one(z.enum(["exact", "partial"])).default("exact"),
    approvalToolId: id.optional(),
    categoryId: id.optional(),
    issuingOrgId: id.optional(),
    generalCategoryIds: idList.optional(),
    particularCategoryIds: idList.optional(),
    alphabeticalTopicId: id.optional(),
    approvedOn: isoDate.optional(),
    approvedFrom: isoDate.optional(),
    approvedTo: isoDate.optional(),
    gazetteIssue: one(
      z
        .string()
        .trim()
        .regex(/^\d{1,6}$/, "Expected a gazette issue number"),
    ).optional(),
    gazetteDate: isoDate.optional(),
    validity: one(z.enum(["valid", "not_valid"])).optional(),
    printed: bool.optional(),
    translated: bool.optional(),
    page: one(z.coerce.number().int().min(1).max(10_000)).default(1),
    limit: one(z.coerce.number().int().min(1).max(50)).default(10),
    // Omitted: relevance when q is given (catalog search), otherwise newest approval first.
    sort: one(z.enum(["relevance", "approveDate", "addedOn"])).optional(),
    order: one(z.enum(["asc", "desc"])).default("desc"),
  })
  .strict()
  .refine((f) => !(f.approvedFrom && f.approvedTo) || f.approvedFrom <= f.approvedTo, {
    message: "approvedFrom must be on or before approvedTo",
    path: ["approvedFrom"],
  }) satisfies z.ZodType<SearchFilters, unknown>;

export const documentIdParams = z.object({ id: z.string().uuid() });

export const pageParams = z.object({
  id: z.string().uuid(),
  page: z.coerce.number().int().min(1).max(100_000),
});

export const contentQuerySchema = z
  .object({
    source: one(z.enum(["html", ...FILE_KINDS])).optional(),
    structure: bool.default(true),
  })
  .strict();

export const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(html|original|printed|word|translated)$/;
export const jobIdParams = z.object({ jobId: z.string().regex(JOB_ID_PATTERN, "Invalid job id") });

export type ContentSource = "html" | (typeof FILE_KINDS)[number];
