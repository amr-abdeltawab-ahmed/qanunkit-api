import { describe, expect, it } from "vitest";
import { detectStructure, parseOrdinal } from "../../src/modules/documents/structure.js";

describe("parseOrdinal", () => {
  it.each([
    ["الأولى", 1],
    ["الاولى", 1],
    ["الأول", 1],
    ["الثانية", 2],
    ["العاشرة", 10],
    ["الحادية عشرة", 11],
    ["الثانية عشرة", 12],
    ["التاسع عشر", 19],
    ["العشرون", 20],
    ["الحادية والعشرون", 21],
    ["الخامسة والأربعون", 45],
    ["التسعون", 90],
    ["المائة", 100],
    ["العاشرة بعد المائة", 110],
    ["الخامسة والعشرون بعد المائة", 125],
    ["الثالثة بعد المائتين", 203],
    ["5", 5],
    ["٢٤٥", 245],
    ["(7)", 7],
  ])("%s → %i", (raw, n) => {
    expect(parseOrdinal(raw)).toBe(n);
  });

  it.each(["السابقة", "من هذا النظام", "بعد", "الأولى من هذا النظام", ""])("rejects %j", (raw) => {
    expect(parseOrdinal(raw)).toBeNull();
  });
});

const LAW = [
  { pageNumber: 1, text: "نظام تجريبي\nالباب الأول\nالأحكام العامة\nالمادة الأولى:\nيسمى هذا النظام.\nالمادة الثانية: يعمل به بعد نشره." },
  { pageNumber: 2, text: "تابع النص من الصفحة السابقة.\nالفصل الأول: التعريفات\nالمادة (٣)\nنص المادة الثالثة.\nالمادة 4 -\nنص المادة الرابعة." },
];

describe("detectStructure", () => {
  it("detects articles with ordinal words, Arabic-Indic and Western digits, and keeps page numbers", () => {
    const s = detectStructure(LAW);
    expect(s.detected).toBe(true);
    expect(s.articles.map((a) => [a.number, a.page, a.endPage])).toEqual([
      [1, 1, 1],
      [2, 1, 2], // continues onto page 2
      [3, 2, 2],
      [4, 2, 2],
    ]);
    expect(s.articles[1]!.text).toBe("يعمل به بعد نشره.\nتابع النص من الصفحة السابقة.");
    expect(s.articles[0]!.label).toBe("المادة الأولى");
    expect(s.articles[2]!.label).toBe("المادة (٣)");
  });

  it("detects parts and chapters and attaches them to articles", () => {
    const s = detectStructure(LAW);
    expect(s.headings).toEqual([
      { type: "part", number: 1, label: "الباب الأول", title: "الأحكام العامة", page: 1 },
      { type: "chapter", number: 1, label: "الفصل الأول: التعريفات", title: "التعريفات", page: 2 },
    ]);
    expect(s.articles[0]!.part).toBe("الباب الأول — الأحكام العامة");
    expect(s.articles[2]!.chapter).toBe("الفصل الأول: التعريفات — التعريفات");
  });

  it("works on unpaginated text (DOCX/HTML) with null page numbers", () => {
    const s = detectStructure("المادة 1: أ\nالمادة 2: ب");
    expect(s.detected).toBe(true);
    expect(s.articles.map((a) => [a.number, a.text, a.page])).toEqual([
      [1, "أ", null],
      [2, "ب", null],
    ]);
  });

  it("accepts OCR-mirrored brackets and does not trust a number that breaks the sequence", () => {
    // Real OCR output: "(٣)" read as ")1(" — boundaries are right, the number is not.
    const s = detectStructure("المادة الأولى:\nأ\nالمادة الثانية:\nب\nالمادة )1(\nج\nالمادة 4 -\nد");
    expect(s.detected).toBe(true);
    expect(s.articles.map((a) => [a.number, a.label, a.text])).toEqual([
      [1, "المادة الأولى", "أ"],
      [2, "المادة الثانية", "ب"],
      [null, "المادة )1(", "ج"],
      [4, "المادة 4", "د"],
    ]);
  });

  it("does not fabricate structure for text without reliable article boundaries", () => {
    expect(detectStructure("قرر مجلس الوزراء ما يلي:\nأولاً: الموافقة على الاتفاقية.\nثانياً: يبلغ هذا القرار.")).toEqual({
      detected: false,
      headings: [],
      articles: [],
    });
    // A single article or references inside sentences are not a structure.
    expect(detectStructure("المادة الأولى:\nنص").detected).toBe(false);
    expect(detectStructure("وفقاً للمادة الثانية من النظام\nوالمادة السابقة").detected).toBe(false);
    // Inconsistent numbering is not trusted.
    expect(detectStructure("المادة 9:\nأ\nالمادة 3:\nب\nالمادة 7:\nج").detected).toBe(false);
  });
});
