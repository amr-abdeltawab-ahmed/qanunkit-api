import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { matchKey } from "../../lib/arabic.js";
import { prisma } from "../../lib/prisma.js";
import type { LegalDocument, Prisma } from "../../generated/prisma/client.js";
import { NCAR_SOURCE } from "../sources/ncar/ncar.provider.js";
import type { SearchFilters, SourceDocumentDetails, SourceDocumentSummary } from "./legal.types.js";

export type DocumentRow = LegalDocument;

/** Registers the known sources (idempotent; safe on every start). */
export async function ensureSources(): Promise<void> {
  await prisma.legalSource.upsert({
    where: { code: NCAR_SOURCE.code },
    create: { code: NCAR_SOURCE.code, name: NCAR_SOURCE.name, baseUrl: env.NCAR_BASE_URL, sourceType: NCAR_SOURCE.sourceType },
    update: { name: NCAR_SOURCE.name, baseUrl: env.NCAR_BASE_URL },
  });
}

const sourceIds = new Map<string, string>();
async function sourceId(code: string): Promise<string> {
  const cached = sourceIds.get(code);
  if (cached) return cached;
  const row = await prisma.legalSource.findUniqueOrThrow({ where: { code }, select: { id: true } });
  sourceIds.set(code, row.id);
  return row.id;
}

/**
 * Stable identity for a source document. NCAR ids are randomized encryptions (a new value per
 * response), so identity is derived from the legal instrument itself.
 */
export function fingerprint(sourceCode: string, d: Pick<SourceDocumentSummary, "documentNumber" | "hijriDate" | "title">): string {
  const parts = [sourceCode, matchKey(d.documentNumber ?? ""), d.hijriDate ?? "", matchKey(d.title)];
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

const asDate = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`) : null);

function summaryFields(d: SourceDocumentSummary) {
  return {
    externalRef: d.externalRef,
    title: d.title,
    titleEn: d.titleEn,
    documentNumber: d.documentNumber,
    searchKey: matchKey([d.title, d.titleEn ?? "", d.documentNumber ?? ""].join(" ")),
    numberKey: d.documentNumber ? matchKey(d.documentNumber) : null,
    approvalTools: d.approvalTools as unknown as object,
    status: d.status,
    statusLabel: d.statusLabel,
    hijriDate: d.hijriDate,
    publicationDate: asDate(d.publicationDate),
    documentUrl: d.documentUrl,
    lastVerifiedAt: new Date(),
  };
}

/** Upserts search results (metadata only) and returns rows in the same order. */
export async function upsertSummaries(sourceCode: string, docs: SourceDocumentSummary[]): Promise<DocumentRow[]> {
  if (docs.length === 0) return [];
  const sid = await sourceId(sourceCode);
  return prisma.$transaction(
    docs.map((d) =>
      prisma.legalDocument.upsert({
        where: { fingerprint: fingerprint(sourceCode, d) },
        create: { ...summaryFields(d), sourceId: sid, fingerprint: fingerprint(sourceCode, d), documentCategory: d.categories },
        // Search results lack categories; never overwrite ones learned from details with [].
        update: { ...summaryFields(d), ...(d.categories.length > 0 && { documentCategory: d.categories }) },
      }),
    ),
  );
}

export function findDocumentById(id: string): Promise<DocumentRow | null> {
  return prisma.legalDocument.findUnique({ where: { id } });
}

function primaryFileType(d: SourceDocumentDetails): string | null {
  if (d.htmlContent) return "html";
  if (d.files.word) return "docx";
  if (d.files.printed || d.files.original) return "pdf";
  return null;
}

/** Stores refreshed metadata from a details call. The inline HTML content is deliberately not stored. */
export function updateFromDetails(id: string, d: SourceDocumentDetails): Promise<DocumentRow> {
  return prisma.legalDocument.update({
    where: { id },
    data: {
      ...summaryFields(d),
      documentCategory: d.categories,
      issuingAuthority: d.issuingAuthority?.nameAr ?? null,
      gazetteIssue: d.gazette?.issue ?? null,
      fileType: primaryFileType(d),
      files: d.files,
      detailsFetchedAt: new Date(),
    },
  });
}

// ---------- metadata catalog (search fallback) ----------

/** Filters the catalog can answer: the public list carries no category, issuer, gazette or file flags. */
export const CATALOG_FILTERS = ["q", "number", "approvalToolId", "approvedOn", "approvedFrom", "approvedTo", "validity"] as const;
const PAGING_KEYS = new Set(["page", "limit", "sort", "order", "numberMatch"]);

export function unsupportedCatalogFilters(f: SearchFilters): string[] {
  return Object.entries(f)
    .filter(([k, v]) => v !== undefined && !PAGING_KEYS.has(k) && !(CATALOG_FILTERS as readonly string[]).includes(k))
    .map(([k]) => k);
}

export async function searchCatalog(sourceCode: string, f: SearchFilters): Promise<{ rows: DocumentRow[]; total: number }> {
  const and: Prisma.LegalDocumentWhereInput[] = [{ sourceId: await sourceId(sourceCode) }];
  // Every word must appear (any order), compared on normalized Arabic (hamza/yaa/taa/diacritics/digits).
  for (const word of (f.q ?? "").split(/\s+/).map(matchKey).filter(Boolean)) and.push({ searchKey: { contains: word } });
  if (f.number) {
    const key = matchKey(f.number);
    and.push(f.numberMatch === "exact" ? { numberKey: key } : { numberKey: { contains: key } });
  }
  if (f.approvalToolId !== undefined) and.push({ approvalTools: { array_contains: [{ id: f.approvalToolId }] } });
  if (f.approvedOn) and.push({ publicationDate: asDate(f.approvedOn) });
  if (f.approvedFrom) and.push({ publicationDate: { gte: asDate(f.approvedFrom)! } });
  if (f.approvedTo) and.push({ publicationDate: { lte: asDate(f.approvedTo)! } });
  if (f.validity) and.push({ status: f.validity });

  const where = { AND: and };
  const dir = f.order === "asc" ? "asc" : "desc";
  const sort = f.sort ?? (f.q ? "relevance" : "approveDate");
  if (sort === "relevance" && f.q) return rankedCatalogPage(where, f);
  // "addedOn" is approximated by when the catalog first saw the document.
  const orderBy: Prisma.LegalDocumentOrderByWithRelationInput[] =
    f.sort === "addedOn" ? [{ createdAt: dir }, { id: "asc" }] : [{ publicationDate: { sort: dir, nulls: "last" } }, { id: "asc" }];
  const [rows, total] = await prisma.$transaction([
    prisma.legalDocument.findMany({ where, orderBy, skip: (f.page - 1) * f.limit, take: f.limit }),
    prisma.legalDocument.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Relevance for title queries: the instrument itself ("نظام العمل لعام 1426هـ" for "نظام العمل") >
 * title starts with the query > contains the exact phrase > contains every word; ties newest first. Ranks the (small) matching id set in memory, then loads one page.
 */
async function rankedCatalogPage(where: Prisma.LegalDocumentWhereInput, f: SearchFilters): Promise<{ rows: DocumentRow[]; total: number }> {
  const phrase = matchKey(f.q ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const candidates = await prisma.legalDocument.findMany({ where, select: { id: true, title: true, publicationDate: true } });
  const score = (title: string) => {
    const key = matchKey(title);
    if (!key.startsWith(phrase)) return key.includes(phrase) ? 2 : 1;
    const rest = key.slice(phrase.length).trim();
    return rest === "" || rest.startsWith("لعام") ? 4 : 3;
  };
  const time = (d: Date | null) => d?.getTime() ?? 0;
  const ranked = candidates
    .map((c) => ({ id: c.id, s: score(c.title), t: time(c.publicationDate) }))
    .sort((a, b) => b.s - a.s || b.t - a.t || a.id.localeCompare(b.id));
  const pageIds = ranked.slice((f.page - 1) * f.limit, f.page * f.limit).map((r) => r.id);
  const rows = await prisma.legalDocument.findMany({ where: { id: { in: pageIds } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { rows: pageIds.map((id) => byId.get(id)!).filter(Boolean), total: candidates.length };
}

export async function getCatalogState(sourceCode: string): Promise<{ syncedAt: Date | null; total: number | null }> {
  const row = await prisma.legalSource.findUnique({ where: { code: sourceCode }, select: { catalogSyncedAt: true, catalogTotal: true } });
  return { syncedAt: row?.catalogSyncedAt ?? null, total: row?.catalogTotal ?? null };
}

export async function markCatalogSynced(sourceCode: string, total: number): Promise<void> {
  await prisma.legalSource.update({ where: { code: sourceCode }, data: { catalogSyncedAt: new Date(), catalogTotal: total } });
}
