import mammoth from "mammoth";
import { AppError } from "../../../lib/errors.js";

/** Raw text of a DOCX (paragraphs separated by blank lines). DOCX has no fixed pages. */
export async function extractDocxText(path: string): Promise<string> {
  try {
    const { value } = await mammoth.extractRawText({ path });
    return value;
  } catch {
    throw new AppError("DOCUMENT_EXTRACTION_FAILED", "The Word document could not be read.");
  }
}
