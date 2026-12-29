import { normalizeArabicText } from "../../lib/arabic.js";
import { AppError } from "../../lib/errors.js";
import type { ContentSource } from "../legal/legal.schemas.js";
import { withDownload, type DownloadOptions } from "./download.js";
import { extractFile, extractHtmlString, type ExtractionMethod, type ExtractionResult, type PageText } from "./extract.js";
import type { DocumentFormat } from "./detect.js";
import { detectStructure, type LegalStructure } from "./structure.js";

export interface ContentSourceInfo {
  code: string;
  name: string;
  documentUrl: string;
  fileUrl: string | null;
  kind: ContentSource;
}

/** Everything returned (and temporarily cached) for one document + source. Never persisted in the DB. */
export interface DocumentContent {
  documentId: string;
  title: string;
  source: ContentSourceInfo;
  format: DocumentFormat;
  method: ExtractionMethod;
  ocr: boolean;
  confidence: number | null;
  warnings: string[];
  pageCount: number | null;
  pages: PageText[] | null;
  text: string;
  structure: LegalStructure;
  extractedAt: string;
}

export interface ContentTarget {
  documentId: string;
  title: string;
  source: ContentSourceInfo;
}

const ATTRIBUTION = "Machine-extracted text. The authoritative version is the source document at the linked URL.";
const OCR_WARNING = "OCR output from a scanned document: it may contain recognition errors and is not verified legal text.";

/** Normalizes extracted text, detects structure and attaches attribution. Empty output is a failure. */
export function buildContent(target: ContentTarget, result: ExtractionResult): DocumentContent {
  const pages = result.pages?.map((p) => ({ pageNumber: p.pageNumber, text: normalizeArabicText(p.text) })) ?? null;
  const text = pages
    ? pages
        .map((p) => p.text)
        .join("\n\n")
        .trim()
    : normalizeArabicText(result.text);
  if (text.replace(/\s/g, "").length === 0) {
    throw new AppError("DOCUMENT_EXTRACTION_FAILED", "No text could be extracted from the document.");
  }
  const ocr = result.method === "ocr";
  const structure = detectStructure(pages ?? text);
  const warnings = [ATTRIBUTION];
  if (ocr) warnings.push(OCR_WARNING);
  if (result.ocrReason === "unreadable_text_layer") {
    warnings.push("The PDF's embedded text uses a legacy font encoding and is unreadable, so the pages were OCRed instead.");
  }
  if (!structure.detected) warnings.push("Article boundaries could not be identified reliably; full text is returned without article structure.");
  return {
    ...target,
    format: result.format,
    method: result.method,
    ocr,
    confidence: result.confidence ?? null,
    warnings,
    pageCount: pages?.length ?? null,
    pages,
    text,
    structure,
    extractedAt: new Date().toISOString(),
  };
}

/** Download → detect → extract (text layer or OCR) → normalize → structure. */
export async function processRemoteDocument(
  target: ContentTarget & { source: ContentSourceInfo & { fileUrl: string } },
  opts: DownloadOptions = {},
): Promise<DocumentContent> {
  const result = await withDownload(target.source.fileUrl, (file) => extractFile(file.path, opts.signal), opts);
  return buildContent(target, result);
}

export const processInlineHtml = (target: ContentTarget, html: string): DocumentContent => buildContent(target, extractHtmlString(html));
