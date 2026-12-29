import { open, readFile } from "node:fs/promises";
import { AppError } from "../../lib/errors.js";

export type DocumentFormat = "pdf" | "docx" | "html";

const HEAD_BYTES = 4096;

/** Detects the real format from file signatures; extensions and Content-Type are not trusted. */
export async function detectFormat(path: string): Promise<DocumentFormat> {
  const handle = await open(path, "r");
  let head: Buffer;
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0);
    head = buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  return detectFormatFromBuffer(head, () => readFile(path));
}

/**
 * NCAR answers file links for versions it does not have with its logo (a PNG, verified live
 * 2026-12-15), so an image where a document is expected means "this version does not exist".
 */
export function isImage(head: Buffer): boolean {
  return (
    head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || // PNG
    (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) || // JPEG
    head.subarray(0, 4).toString("latin1") === "GIF8" ||
    (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP")
  );
}

export const placeholderError = () =>
  new AppError("NO_DOCUMENT_FILE", "The source has no file for this version of the document (it returned a placeholder image).");

export async function detectFormatFromBuffer(head: Buffer, readAll: () => Promise<Buffer>): Promise<DocumentFormat> {
  if (isImage(head)) throw placeholderError();

  // PDF header may appear anywhere in the first 1024 bytes (PDF 32000-1 §7.5.2 tolerance).
  if (head.subarray(0, 1024).includes("%PDF-")) return "pdf";

  // ZIP local file header. A DOCX must contain word/document.xml (names are stored uncompressed).
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    const all = await readAll();
    if (all.includes("word/document.xml") && all.includes("[Content_Types].xml")) return "docx";
    throw new AppError("UNSUPPORTED_FORMAT", "The archive is not a Word (DOCX) document.");
  }

  const text = head
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart()
    .slice(0, 2048)
    .toLowerCase();
  if (/^<(!doctype html|html|head|body|div|p|section|article|table|span|h[1-6])\b/.test(text) || text.includes("<html")) {
    return "html";
  }
  throw new AppError("UNSUPPORTED_FORMAT", "Unsupported document format (expected PDF, DOCX or HTML).");
}
