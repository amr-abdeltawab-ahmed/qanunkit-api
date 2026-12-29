import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractFile } from "../../src/modules/documents/extract.js";
import { buildContent } from "../../src/modules/documents/process.js";
import { fixturePath } from "../helpers/fixtures.js";

/**
 * ARCHIVED-SOURCE tests on real NCAR documents. Files are fetched by `node scripts/fetch-real-samples.mjs`
 * (not committed); each sample is skipped when its file is absent.
 */
interface Sample {
  file: string;
  description: string;
  expect: { format: string; method: string; pageCount: number; contains: string[]; structureDetected: boolean };
}
const { samples } = JSON.parse(readFileSync(fixturePath("real-samples.json"), "utf8")) as { samples: Sample[] };
const hasOcr = (() => {
  try {
    execFileSync("ocrmypdf", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("real NCAR documents (archived)", () => {
  for (const s of samples) {
    const path = fixturePath(`real/${s.file}`);
    const skip = !existsSync(path) || (s.expect.method === "ocr" && !hasOcr);
    it.skipIf(skip)(
      `${s.file}: ${s.description}`,
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "qanunkit-sample-"));
        try {
          copyFileSync(path, join(dir, "in"));
          const result = await extractFile(join(dir, "in"));
          const content = buildContent(
            { documentId: "sample", title: s.file, source: { code: "ncar", name: "NCAR", documentUrl: "", fileUrl: null, kind: "original" } },
            result,
          );
          expect(content.format).toBe(s.expect.format);
          expect(content.method).toBe(s.expect.method);
          expect(content.pageCount).toBe(s.expect.pageCount);
          for (const phrase of s.expect.contains) expect(content.text).toContain(phrase);
          // Never invent structure the document does not reliably show.
          expect(content.structure.detected).toBe(s.expect.structureDetected);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      300_000,
    );
  }
});
