import { formatHijri, hijriToGregorian, isoDate, parseHijri } from "../../../lib/hijri.js";
import type {
  ApprovalTool,
  DocumentFiles,
  DocumentStatus,
  FilterOption,
  SearchFilters,
  SourceDocumentDetails,
  SourceDocumentSummary,
} from "../../legal/legal.types.js";
import type { NcarApprove, NcarDetails, NcarListItem, NcarMarker, NcarOption } from "./ncar.schemas.js";

const clean = (v: string | null | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

export function documentPageUrl(baseUrl: string, externalRef: string): string {
  return `${baseUrl}/document-details/${encodeURIComponent(externalRef)}`;
}

/** "سارية" / "غير سارية" are NCAR's validity labels; marker classes are valid | valid-modern | no-valid. */
export function mapStatus(isValid: string | null | undefined, marker: NcarMarker): DocumentStatus {
  const label = clean(isValid);
  if (label === "غير سارية" || marker?.class === "no-valid") return "not_valid";
  if (label === "سارية" || marker?.class?.startsWith("valid")) return "valid";
  return "unknown";
}

function mapHijri(raw: string | null | undefined): { hijriDate: string | null; publicationDate: string | null } {
  const h = parseHijri(raw);
  if (!h) return { hijriDate: null, publicationDate: null };
  const g = hijriToGregorian(h);
  return { hijriDate: formatHijri(h), publicationDate: g ? isoDate(g) : null };
}

export const mapApprovalTools = (approves: NcarApprove[] | null | undefined): ApprovalTool[] =>
  (approves ?? []).map((a) => ({
    id: a.id,
    nameAr: a.name_ar.trim(),
    nameEn: clean(a.name_en),
    hijriDate: mapHijri(a.approve_date).hijriDate,
  }));

export function mapSummary(item: NcarListItem, baseUrl: string): SourceDocumentSummary {
  const title = item.title_ar.trim();
  const titleEn = clean(item.title_en);
  return {
    externalRef: item.id,
    title,
    // NCAR copies the Arabic title into title_en when no translation exists.
    titleEn: titleEn && titleEn !== title ? titleEn : null,
    documentNumber: clean(item.number),
    approvalTools: mapApprovalTools(item.Approves),
    ...mapHijri(item.approve_date),
    status: mapStatus(item.is_valid, item.marker),
    statusLabel: clean(item.marker?.title_ar) ?? clean(item.is_valid),
    categories: (item.documentCategory ?? []).map((c) => c.name_ar.trim()),
    documentUrl: documentPageUrl(baseUrl, item.id),
  };
}

export function mapDetails(d: NcarDetails, baseUrl: string): SourceDocumentDetails {
  const files: DocumentFiles = {};
  if (d.originalAttachPath) files.original = d.originalAttachPath;
  if (d.printedAttachPath) files.printed = d.printedAttachPath;
  if (d.wordAttachPath) files.word = d.wordAttachPath;
  if (d.translatedAttachPath) files.translated = d.translatedAttachPath;

  const gazette = d.omAlQourah_version;
  return {
    ...mapSummary(d, baseUrl),
    summary: clean(d.summery_ar),
    tags: (d.tags ?? "")
      .split(/\r?\n|،|,/)
      .map((t) => t.trim())
      .filter(Boolean),
    issuingAuthority: d.releaseOrgnization ? { nameAr: d.releaseOrgnization.name_ar.trim(), nameEn: clean(d.releaseOrgnization.name_en) } : null,
    gazette: gazette
      ? {
          issue: gazette.version,
          hijriDate: mapHijri(gazette.date).hijriDate,
          publishDate: clean(gazette.publish_date),
          fileUrl: gazette.file ?? null,
        }
      : null,
    files,
    htmlContent: clean(d.content_ar),
    relations: (d.documentRelation ?? []).map((r) => ({
      title: r.title_ar.trim(),
      documentNumber: clean(r.number),
      status: mapStatus(null, r.marker),
      approvalTools: mapApprovalTools(r.Approves),
      documentUrl: documentPageUrl(baseUrl, r.id),
    })),
  };
}

export const mapOption = (o: NcarOption): FilterOption => ({
  id: o.id,
  nameAr: o.name_ar.trim(),
  nameEn: clean(o.name_en),
});

/** The body NCAR's rules-search form sends (all keys present, unset ones null). */
export interface NcarSearchBody {
  approveTool_id: number | null;
  documentCategory_id: number | null;
  name: string | null;
  ApproveDate: string | null;
  approveDate_from: string | null;
  approveDate_to: string | null;
  omAlQourah_version: string | null;
  omAlQourah_date: string | null;
  identical: 0 | 1;
  number: string | null;
  is_valid: 0 | 1 | null;
  is_printed: 1 | null;
  is_translated: 1 | null;
  generalCategory_id: number[] | null;
  particularCategory_id: number[] | null;
  governmentalAgency_id: null;
  governmentalAgency_childId: null;
  alphabeticalTopic_id: number | null;
  alphabeticalCategory_id: null;
  alphabeticalSubCategory_id: null;
  releaseOrgId: number | null;
}

export function toNcarSearchBody(f: SearchFilters): NcarSearchBody {
  return {
    approveTool_id: f.approvalToolId ?? null,
    documentCategory_id: f.categoryId ?? null,
    name: f.q ?? null,
    ApproveDate: f.approvedOn ?? null,
    approveDate_from: f.approvedFrom ?? null,
    approveDate_to: f.approvedTo ?? null,
    omAlQourah_version: f.gazetteIssue ?? null,
    omAlQourah_date: f.gazetteDate ?? null,
    identical: f.numberMatch === "partial" ? 0 : 1,
    number: f.number ?? null,
    is_valid: f.validity === undefined ? null : f.validity === "valid" ? 1 : 0,
    is_printed: f.printed ? 1 : null,
    is_translated: f.translated ? 1 : null,
    generalCategory_id: f.generalCategoryIds?.length ? f.generalCategoryIds : null,
    particularCategory_id: f.particularCategoryIds?.length ? f.particularCategoryIds : null,
    governmentalAgency_id: null,
    governmentalAgency_childId: null,
    alphabeticalTopic_id: f.alphabeticalTopicId ?? null,
    alphabeticalCategory_id: null,
    alphabeticalSubCategory_id: null,
    releaseOrgId: f.issuingOrgId ?? null,
  };
}

/** True when no filter is set: NCAR's search returns nothing for an all-null body, so browse instead. */
export function hasCriteria(body: NcarSearchBody): boolean {
  return Object.entries(body).some(([k, v]) => k !== "identical" && v !== null);
}

/** Path segments for sorting, using the keys the NCAR site itself sends. */
export const ncarSort = (f: SearchFilters): { orderKey: string; order: "ASC" | "DESC" } => ({
  orderKey: f.sort === "addedOn" ? "AddedOn" : "approveDate",
  order: f.order === "asc" ? "ASC" : "DESC",
});
