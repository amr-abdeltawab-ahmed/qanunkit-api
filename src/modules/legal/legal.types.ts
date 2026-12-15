/** Source-agnostic domain types. Nothing here knows NCAR field names. */

export type DocumentStatus = "valid" | "not_valid" | "unknown";

export interface ApprovalTool {
  id: number;
  nameAr: string;
  nameEn: string | null;
  hijriDate: string | null;
}

export const FILE_KINDS = ["original", "printed", "word", "translated"] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export type DocumentFiles = Partial<Record<FileKind, string>>;

export interface SourceDocumentSummary {
  externalRef: string;
  title: string;
  titleEn: string | null;
  documentNumber: string | null;
  approvalTools: ApprovalTool[];
  hijriDate: string | null;
  /** Gregorian YYYY-MM-DD computed from hijriDate (Umm al-Qura). */
  publicationDate: string | null;
  status: DocumentStatus;
  statusLabel: string | null;
  categories: string[];
  documentUrl: string;
}

export interface RelatedDocument {
  title: string;
  documentNumber: string | null;
  status: DocumentStatus;
  approvalTools: ApprovalTool[];
  documentUrl: string;
}

export interface SourceDocumentDetails extends SourceDocumentSummary {
  summary: string | null;
  tags: string[];
  issuingAuthority: { nameAr: string; nameEn: string | null } | null;
  gazette: { issue: string; hijriDate: string | null; publishDate: string | null; fileUrl: string | null } | null;
  files: DocumentFiles;
  /** Inline HTML text of the document when the source provides it. Never persisted. */
  htmlContent: string | null;
  relations: RelatedDocument[];
}

export interface FilterOption {
  id: number;
  nameAr: string;
  nameEn: string | null;
}

export interface FilterOptions {
  approvalTools: FilterOption[];
  categories: FilterOption[];
  alphabeticalTopics: FilterOption[];
  issuingOrgs: FilterOption[];
  generalCategories: FilterOption[];
  particularCategories: FilterOption[];
}

export interface SearchFilters {
  q?: string;
  number?: string;
  numberMatch: "exact" | "partial";
  approvalToolId?: number;
  categoryId?: number;
  issuingOrgId?: number;
  generalCategoryIds?: number[];
  particularCategoryIds?: number[];
  alphabeticalTopicId?: number;
  approvedOn?: string;
  approvedFrom?: string;
  approvedTo?: string;
  gazetteIssue?: string;
  gazetteDate?: string;
  validity?: "valid" | "not_valid";
  printed?: boolean;
  translated?: boolean;
  page: number;
  limit: number;
  /** undefined = relevance when q is given, else approveDate. NCAR's own search has no relevance order. */
  sort?: "relevance" | "approveDate" | "addedOn";
  order: "asc" | "desc";
}

export interface SearchResult {
  items: SourceDocumentSummary[];
  total: number;
}
