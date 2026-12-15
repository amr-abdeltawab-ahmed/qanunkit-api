import { readFile } from "node:fs/promises";
import { env } from "../../config/env.js";
import { detectFormat, type DocumentFormat } from "./detect.js";
import { extractDocxText } from "./extractors/docx.js";
import { extractHtmlText } from "./extractors/html.js";
import { ocrPdf } from "./extractors/ocr.js";
import { extractPdfText, looksGarbled, looksScanned } from "./extractors/pdf.js";

export interface PageText {
  pageNumber: number;
  text: string;
}

export type ExtractionMethod = "pdf_text" | "ocr" | "docx" | "html";

export interface ExtractionResult {
  format: DocumentFormat;
  method: ExtractionMethod;
  /** Present only for paginated formats (PDF). */
  pages?: PageText[];
  text: string;
  /** OCRmyPDF does not report confidence; left undefined rather than invented. */
  confidence?: number;
  /** Why OCR was used for a PDF. */
  ocrReason?: "scanned" | "unreadable_text_layer";
}

const joinPages = (pages: PageText[]) => pages.map((p) => p.text).join("\n\n");

/** Detects the format of a downloaded file and runs the matching extractor. */
export async function extractFile(path: string, signal?: AbortSignal): Promise<ExtractionResult> {
  const format = await detectFormat(path);
  switch (format) {
    case "pdf": {
      const pages = await extractPdfText(new Uint8Array(await readFile(path)));
      const ocrReason = looksScanned(pages, env.OCR_MIN_CHARS_PER_PAGE) ? "scanned" : looksGarbled(pages) ? "unreadable_text_layer" : null;
      if (!ocrReason) return { format, method: "pdf_text", pages, text: joinPages(pages) };
      const ocrPages = await ocrPdf(path, signal);
      return { format, method: "ocr", pages: ocrPages, text: joinPages(ocrPages), ocrReason };
    }
    case "docx":
      return { format, method: "docx", text: await extractDocxText(path) };
    case "html":
      return extractHtmlString(await readFile(path, "utf8"));
  }
}

export const extractHtmlString = (html: string): ExtractionResult => ({
  format: "html",
  method: "html",
  text: extractHtmlText(html),
});
