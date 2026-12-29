import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { env } from "../../../config/env.js";
import { AppError } from "../../../lib/errors.js";
import { errorFields, logger } from "../../../lib/logger.js";
import type { PageText } from "../extract.js";

const run = promisify(execFile);

/** OCRmyPDF's sidecar separates pages with form feeds; page N is the N-th chunk. */
export function splitSidecar(sidecar: string): PageText[] {
  const chunks = sidecar.split("\f");
  if (chunks.length > 1 && chunks.at(-1)?.trim() === "") chunks.pop();
  return chunks.map((text, i) => ({ pageNumber: i + 1, text: text.replace(/^\[OCR skipped on page\(s\) [\d-]+\]\s*$/m, "") }));
}

/**
 * OCRs a (scanned) PDF with OCRmyPDF + Tesseract. Runs via execFile with an argument list
 * (no shell). Only the sidecar text is produced; the downloaded file is never executed.
 */
export async function ocrPdf(pdfPath: string, signal?: AbortSignal): Promise<PageText[]> {
  const sidecar = join(dirname(pdfPath), "ocr-sidecar.txt");
  const args = [
    "--force-ocr",
    "-l",
    env.OCR_LANGUAGES,
    "--rotate-pages",
    "--deskew",
    "--jobs",
    "1",
    "--output-type",
    "none",
    "--sidecar",
    sidecar,
    "--quiet",
    pdfPath,
    "-",
  ];
  try {
    await run("ocrmypdf", args, {
      timeout: env.OCR_TIMEOUT_MS,
      signal,
      maxBuffer: 10 * 1024 * 1024,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", OMP_THREAD_LIMIT: "1", HOME: dirname(pdfPath) },
    });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stderr?: string };
    if (e.code === "ENOENT") throw new AppError("OCR_FAILED", "OCR engine is not installed on this worker.");
    if (e.killed || e.name === "AbortError" || e.signal === "SIGTERM") {
      throw new AppError("PROCESSING_TIMEOUT", "OCR exceeded the processing time limit.");
    }
    logger.warn("ocrmypdf failed", { ...errorFields(err), stderr: e.stderr?.slice(-2000) });
    throw new AppError("OCR_FAILED", "OCR could not process this document.");
  }
  return splitSidecar(await readFile(sidecar, "utf8"));
}
