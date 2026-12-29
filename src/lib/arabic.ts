import { toWesternDigits } from "./hijri.js";

// Invisible characters that break matching: C0/C1 controls except tab/newline (e.g. NULs emitted for
// glyphs missing from a PDF font), bidi marks/embeddings/isolates, zero-width chars, BOM, soft hyphen.
// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const INVISIBLE_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00AD]/g;
// Tatweel used as elongation between letters (المـــادة). A trailing one marks an abbreviation (هـ) and is kept.
const KASHIDA = /(?<=\p{L})\u0640+(?=\p{L})/gu;
const TATWEEL = /\u0640/g;
const DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g; // harakat, superscript alef, Quranic marks

/**
 * Conservative normalization for returned legal text:
 * - NFKC folds Arabic presentation forms (U+FB50–U+FEFF), common in PDFs, into base letters;
 * - removes invisible controls and kashida elongation (keeps the abbreviation mark in "هـ");
 * - collapses horizontal whitespace, keeps line breaks (max one blank line).
 * Diacritics, letter variants and digits are preserved.
 */
export function normalizeArabicText(input: string): string {
  return input
    .normalize("NFKC")
    .replace(INVISIBLE_CONTROLS, "")
    .replace(KASHIDA, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Aggressive normalization for matching only (never returned to clients). */
export function matchKey(input: string): string {
  return toWesternDigits(normalizeArabicText(input))
    .replace(DIACRITICS, "")
    .replace(TATWEEL, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
