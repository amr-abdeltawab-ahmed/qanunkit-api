import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeArabicText } from "../../src/lib/arabic.js";
import { detectFormat, detectFormatFromBuffer } from "../../src/modules/documents/detect.js";
import { extractFile, extractHtmlString } from "../../src/modules/documents/extract.js";
import { splitSidecar } from "../../src/modules/documents/extractors/ocr.js";
import { extractPdfText, looksGarbled, looksScanned } from "../../src/modules/documents/extractors/pdf.js";
import { buildContent } from "../../src/modules/documents/process.js";
import { fixturePath } from "../helpers/fixtures.js";

const doc = (name: string) => fixturePath(`docs/${name}`);

describe("format detection (magic bytes)", () => {
  it.each([
    ["text-ar.pdf", "pdf"],
    ["scanned-ar.pdf", "pdf"],
    ["law-ar.docx", "docx"],
    ["law-ar.html", "html"],
  ])("%s → %s", async (file, format) => {
    expect(await detectFormat(doc(file))).toBe(format);
  });

  it("rejects unknown binaries (e.g. an executable)", async () => {
    await expect(detectFormat(doc("not-a-document.bin"))).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });

  it("treats images as a missing version (NCAR serves its logo for files it does not have)", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
    for (const img of [png, jpeg]) {
      await expect(detectFormatFromBuffer(img, async () => img)).rejects.toMatchObject({ code: "NO_DOCUMENT_FILE" });
    }
  });

  it("rejects ZIP archives that are not DOCX", async () => {
    const zip = Buffer.from("PK\u0003\u0004 some other archive [Content_Types].xml");
    await expect(detectFormatFromBuffer(zip, async () => zip)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });

  it("ignores misleading extensions and content: plain text is not HTML", async () => {
    const txt = Buffer.from("just text with a <b> tag in the middle");
    await expect(detectFormatFromBuffer(txt, async () => txt)).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });
});

describe("PDF text extraction (pdf.js)", () => {
  it("restores logical Arabic from visual-order presentation forms and keeps page numbers", async () => {
    const pages = await extractPdfText(new Uint8Array(readFileSync(doc("text-ar.pdf"))));
    expect(pages.map((p) => p.pageNumber)).toEqual([1, 2]);
    const page1 = normalizeArabicText(pages[0]!.text);
    expect(page1.split("\n")[0]).toBe("نظام الاختبار التجريبي");
    expect(page1).toContain("المادة الأولى:");
    expect(normalizeArabicText(pages[1]!.text)).toContain("المادة (٣)");
    expect(looksScanned(pages, 40)).toBe(false);
  });

  it("detects an unreadable legacy-font text layer (real NCAR printed edition sample)", () => {
    // Verbatim text layer of NCAR's printed Flag Law (1393H): Arabic glyphs mapped to Latin-1/symbols.
    const garbled = "rKF« ÂUE1⁄2 W1œuF« WOÐdF« WJKLLK ‡1⁄4±≥π≥Ø≤Ø±∞ a?‡1—U‡ðË ©≥ØÂ® r?‡— wJ?K*« ÂuÝd*U?Ð ÂUEM« «c?1⁄4 —b";
    expect(looksGarbled([{ pageNumber: 1, text: garbled }])).toBe(true);
    const arabic = "المادة الأولى: يسمى هذا النظام «نظام العمل»، ويعمل به بعد (90) يوماً من تاريخ نشره — والله الموفق…";
    const english = "Article 1: This Law shall be called the “Labor Law” – it enters into force 90 days after publication…";
    expect(looksGarbled([{ pageNumber: 1, text: arabic.repeat(3) }])).toBe(false);
    expect(looksGarbled([{ pageNumber: 1, text: english.repeat(3) }])).toBe(false);
  });

  it("detects a scanned (image-only) PDF", async () => {
    const pages = await extractPdfText(new Uint8Array(readFileSync(doc("scanned-ar.pdf"))));
    expect(pages).toHaveLength(2);
    expect(looksScanned(pages, 40)).toBe(true);
  });

  it("fails cleanly on a corrupt PDF", async () => {
    await expect(extractPdfText(new TextEncoder().encode("%PDF-1.7 garbage"))).rejects.toMatchObject({ code: "DOCUMENT_EXTRACTION_FAILED" });
  });
});

describe("OCR sidecar parsing", () => {
  it("maps form-feed separated chunks to page numbers", () => {
    expect(splitSidecar("صفحة ١\fصفحة ٢\f")).toEqual([
      { pageNumber: 1, text: "صفحة ١" },
      { pageNumber: 2, text: "صفحة ٢" },
    ]);
    expect(splitSidecar("a\f\fc")).toEqual([
      { pageNumber: 1, text: "a" },
      { pageNumber: 2, text: "" },
      { pageNumber: 3, text: "c" },
    ]);
  });
});

describe("DOCX and HTML extraction", () => {
  it("extracts DOCX paragraphs (no pages)", async () => {
    const r = await extractFile(doc("law-ar.docx"));
    expect(r.method).toBe("docx");
    expect(r.pages).toBeUndefined();
    expect(normalizeArabicText(r.text)).toContain("المادة الأولى:\n\nيسمى هذا النظام نظام الاختبار التجريبي.");
  });

  it("extracts visible HTML text and drops scripts, styles and navigation", async () => {
    const r = await extractFile(doc("law-ar.html"));
    expect(r.method).toBe("html");
    const text = normalizeArabicText(r.text);
    expect(text).toContain("المادة الثانية:");
    expect(text).not.toContain("لا يظهر");
    expect(text).not.toContain("قائمة التنقل");
    expect(text).not.toContain("color");
  });

  it("separates block elements and table cells", () => {
    const text = normalizeArabicText(extractHtmlString("<div>أ</div><div>ب<br>ج</div><table><tr><td>د</td><td>هـ</td></tr></table>").text);
    expect(text).toBe("أ\nب\nج\nد هـ");
  });
});

describe("buildContent", () => {
  const target = {
    documentId: "00000000-0000-4000-8000-000000000000",
    title: "t",
    source: { code: "ncar", name: "n", documentUrl: "https://ncar.gov.sa/document-details/x", fileUrl: null, kind: "html" as const },
  };

  it("attaches attribution and structure, flags OCR output as unverified", () => {
    const c = buildContent(target, { format: "pdf", method: "ocr", pages: [{ pageNumber: 1, text: "المادة 1: أ\nالمادة 2: ب" }], text: "" });
    expect(c.ocr).toBe(true);
    expect(c.confidence).toBeNull();
    expect(c.warnings.join(" ")).toMatch(/not verified legal text/);
    expect(c.structure.detected).toBe(true);
    expect(c.pageCount).toBe(1);
  });

  it("treats empty extraction as a failure, never as success", () => {
    expect(() => buildContent(target, { format: "html", method: "html", text: " \n " })).toThrow(
      expect.objectContaining({ code: "DOCUMENT_EXTRACTION_FAILED" }),
    );
  });
});

it("reads deeply nested HTML without overflowing the call stack", () => {
  expect(extractHtmlString("<div>".repeat(50_000) + "نص").text.trim()).toBe("نص");
});
