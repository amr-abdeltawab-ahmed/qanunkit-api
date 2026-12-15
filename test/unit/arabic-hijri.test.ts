import { describe, expect, it } from "vitest";
import { matchKey, normalizeArabicText } from "../../src/lib/arabic.js";
import { formatHijri, hijriToGregorian, isoDate, parseHijri, toWesternDigits } from "../../src/lib/hijri.js";

describe("digits", () => {
  it("converts Arabic-Indic and extended Arabic-Indic digits", () => {
    expect(toWesternDigits("١٤٤٥/١٠/١٨")).toBe("1445/10/18");
    expect(toWesternDigits("۱۲۳ abc 45")).toBe("123 abc 45");
  });
});

describe("Hijri dates", () => {
  it("parses NCAR date formats", () => {
    expect(parseHijri("١٤٤٥/١٠/١٨")).toEqual({ year: 1445, month: 10, day: 18 });
    expect(parseHijri("1424-6-25")).toEqual({ year: 1424, month: 6, day: 25 });
    expect(parseHijri("18/10/1445")).toBeNull();
    expect(parseHijri("")).toBeNull();
    expect(parseHijri("1445/13/01")).toBeNull();
  });

  it.each([
    ["1445/10/18", "2024-04-27"],
    ["1443/04/25", "2021-11-30"],
    ["1424/06/25", "2003-08-23"], // Royal Decree M/36 (gas supplies law)
    ["1445/09/01", "2024-03-11"], // 1 Ramadan 1445
    ["1446/01/01", "2024-07-07"],
  ])("Umm al-Qura %s → %s", (h, g) => {
    expect(isoDate(hijriToGregorian(parseHijri(h)!)!)).toBe(g);
  });

  it("returns null for a day that does not exist in that month", () => {
    expect(hijriToGregorian({ year: 1445, month: 1, day: 30 })).toBeNull(); // Muharram 1445 had 29 days
  });

  it("formats with zero padding", () => {
    expect(formatHijri({ year: 1445, month: 1, day: 5 })).toBe("1445/01/05");
  });
});

describe("normalizeArabicText", () => {
  it("folds presentation forms (as found in PDFs) into base letters", () => {
    expect(normalizeArabicText("\uFEE3\uFEAE\uFE8E\uFEDF\uFE8D")).toBe("مرالا");
  });

  it("removes invisible controls, tatweel and NULs but keeps diacritics and digits", () => {
    expect(normalizeArabicText("\u200Fالمـــادة\u0000 (٣)\u202B")).toBe("المادة (٣)");
    expect(normalizeArabicText("نِظَام")).toBe("نِظَام");
  });

  it("collapses spaces and excess blank lines, keeping paragraphs", () => {
    expect(normalizeArabicText("  أ   ب \r\n\n\n\nج  ")).toBe("أ ب\n\nج");
  });
});

describe("matchKey", () => {
  it("unifies letter variants, digits and diacritics for matching only", () => {
    expect(matchKey("المادةُ الأولى ١")).toBe(matchKey("الماده الاولي 1"));
  });
});

describe("tatweel handling", () => {
  it("removes elongation between letters but keeps the Hijri abbreviation mark", () => {
    expect(normalizeArabicText("المـــادة الأولى لعام 1424هـ")).toBe("المادة الأولى لعام 1424هـ");
    expect(matchKey("1424هـ")).toBe(matchKey("1424ه"));
  });
});
