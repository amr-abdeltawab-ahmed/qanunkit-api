import { z } from "zod";

/**
 * Shapes of NCAR's public JSON API, verified against archived responses (2025-09 … 2026-02).
 * Fields we do not use are left out; unknown fields pass through untouched.
 * NCAR is inconsistent with scalar types (e.g. is_latest is 1 in lists and "0" in details),
 * so numeric-ish fields accept both.
 */

const text = z.string().nullish();
const nameAr = z.string();

export const ncarApprove = z.object({
  id: z.coerce.number().int(),
  name_ar: nameAr,
  name_en: text,
  approve_date: text,
});

export const ncarMarker = z
  .object({ class: z.string(), title_ar: text, title_en: text })
  .nullish();

export const ncarCategory = z.object({ id: z.coerce.number().int(), name_ar: nameAr, name_en: text });

export const ncarListItem = z.object({
  id: z.string().min(16),
  title_ar: z.string().min(1),
  title_en: text,
  number: text,
  is_valid: text,
  approve_date: text,
  Approves: z.array(ncarApprove).nullish(),
  marker: ncarMarker,
  documentCategory: z.array(ncarCategory).nullish(),
});

export const ncarListResponse = z.object({
  status: z.number(),
  data: z.array(ncarListItem),
  dataLength: z.coerce.number().int().min(0),
});

const fileUrl = z.string().url().nullish();

export const ncarDetails = ncarListItem.extend({
  summery_ar: text,
  summery_en: text,
  tags: text,
  content_ar: text,
  originalAttachPath: fileUrl,
  printedAttachPath: fileUrl,
  translatedAttachPath: fileUrl,
  wordAttachPath: fileUrl,
  omAlQourah_version: z
    .object({
      version: z.coerce.string(),
      publish_date: text,
      date: text,
      file: fileUrl,
    })
    .nullish(),
  releaseOrgnization: z.object({ name_ar: nameAr, name_en: text }).nullish(),
  documentRelation: z
    .array(
      z.object({
        id: z.string().min(16),
        title_ar: z.string().min(1),
        number: text,
        marker: ncarMarker,
        Approves: z.array(ncarApprove).nullish(),
      }),
    )
    .nullish(),
});

export const ncarDetailsResponse = z.object({ status: z.number(), data: ncarDetails });

export const ncarOption = z.object({ id: z.coerce.number().int(), name_ar: nameAr, name_en: text });

export const ncarSearchListData = z.object({
  status: z.number(),
  data: z.object({
    approveTool: z.array(ncarOption),
    documentCategory: z.array(ncarOption),
    alphabetical_topic: z.array(ncarOption),
  }),
});

export const ncarPagedOptions = z.object({
  status: z.number(),
  data: z.array(ncarOption),
  dataLength: z.coerce.number().int().min(0),
});

export type NcarListItem = z.infer<typeof ncarListItem>;
export type NcarDetails = z.infer<typeof ncarDetails>;
export type NcarApprove = z.infer<typeof ncarApprove>;
export type NcarMarker = z.infer<typeof ncarMarker>;
export type NcarOption = z.infer<typeof ncarOption>;

/** NCAR's `status` field value for success (`vi.C.OK` in the site bundle). */
export const NCAR_OK = 1;
