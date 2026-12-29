import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem, TextMarkedContent } from "pdfjs-dist/types/src/display/api.js";
import { AppError } from "../../../lib/errors.js";
import type { PageText } from "../extract.js";

const isTextItem = (i: TextItem | TextMarkedContent): i is TextItem => "str" in i;

/** Extracts the text layer of every page with pdf.js, keeping 1-based page numbers. */
export async function extractPdfText(data: Uint8Array): Promise<PageText[]> {
  // pdf.js 6 has no eval-based font code paths; fonts are not rendered (text only).
  const task = getDocument({ data, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  let doc;
  try {
    doc = await task.promise;
  } catch {
    await task.destroy();
    throw new AppError("DOCUMENT_EXTRACTION_FAILED", "The PDF file could not be opened.");
  }

  try {
    const pages: PageText[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      let lastY: number | undefined;
      for (const item of content.items) {
        if (!isTextItem(item)) continue;
        const y = item.transform[5];
        // New visual line when the baseline moves noticeably and pdf.js did not already mark EOL.
        if (lastY !== undefined && y !== undefined && Math.abs(y - lastY) > Math.max(2, (item.height || 0) * 0.5) && !text.endsWith("\n")) {
          text += "\n";
        }
        text += item.str;
        if (item.hasEOL) text += "\n";
        lastY = y;
      }
      pages.push({ pageNumber: n, text });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/**
 * A PDF is treated as scanned when its text layer is too thin to be the real content:
 * average characters per page below the threshold, or more than half the pages empty.
 */
// Latin-1 supplement, Latin extended, Greek, general punctuation, letterlike/math symbols — minus the
// punctuation real text uses (dashes, quotes, ellipsis, bullet, NBSP, guillemets).
const LEGACY_GLYPH = /[\u0080-\u024F\u0370-\u03FF\u2000-\u22FF]/u;
const COMMON_PUNCT = /[\u00A0\u00AB\u00BB\u2013\u2014\u2018\u2019\u201C\u201D\u2026\u2022]/u;

/**
 * True when a PDF's text layer is mojibake: old Arabic publishing fonts map Arabic glyphs to
 * Latin-1/symbol code points (e.g. "rKF« ÂUE1⁄2"), so the "text" is unreadable. Measured on a real
 * NCAR printed edition: 28% such characters and 0% Arabic, vs 0.0% in real Arabic or English text.
 */
export function looksGarbled(pages: PageText[], threshold = 0.08): boolean {
  const chars = [
    ...pages
      .map((p) => p.text)
      .join("")
      .replace(/\s+/g, ""),
  ];
  if (chars.length < 50) return false;
  const odd = chars.filter((c) => LEGACY_GLYPH.test(c) && !COMMON_PUNCT.test(c)).length;
  return odd / chars.length > threshold;
}

export function looksScanned(pages: PageText[], minCharsPerPage: number): boolean {
  if (pages.length === 0) return true;
  const counts = pages.map((p) => p.text.replace(/\s+/g, "").length);
  const avg = counts.reduce((a, b) => a + b, 0) / pages.length;
  const empty = counts.filter((c) => c < 5).length;
  return avg < minCharsPerPage || empty > pages.length / 2;
}
