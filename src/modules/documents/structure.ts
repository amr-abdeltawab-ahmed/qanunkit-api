import { matchKey } from "../../lib/arabic.js";
import type { PageText } from "./extract.js";

export interface Heading {
  type: "part" | "chapter" | "section";
  number: number | null;
  label: string;
  title: string | null;
  page: number | null;
}

export interface Article {
  number: number | null;
  label: string;
  part: string | null;
  chapter: string | null;
  text: string;
  page: number | null;
  endPage: number | null;
}

export interface LegalStructure {
  detected: boolean;
  headings: Heading[];
  articles: Article[];
}

const k = (words: string) => words.split(" ").map(matchKey);
const table = (pairs: [string, number][]) => new Map(pairs.flatMap(([w, n]) => k(w).map((x) => [x, n] as const)));

// Ordinals (feminine for المادة, masculine for الباب/الفصل), keyed by matchKey() form.
const UNITS = table([
  ["الأولى الأول الحادية الحادي", 1],
  ["الثانية الثاني", 2],
  ["الثالثة الثالث", 3],
  ["الرابعة الرابع", 4],
  ["الخامسة الخامس", 5],
  ["السادسة السادس", 6],
  ["السابعة السابع", 7],
  ["الثامنة الثامن", 8],
  ["التاسعة التاسع", 9],
  ["العاشرة العاشر", 10],
]);
const TEEN = new Set(k("عشرة عشر"));
const TENS = table([
  ["العشرون العشرين", 20],
  ["الثلاثون الثلاثين", 30],
  ["الأربعون الأربعين", 40],
  ["الخمسون الخمسين", 50],
  ["الستون الستين", 60],
  ["السبعون السبعين", 70],
  ["الثمانون الثمانين", 80],
  ["التسعون التسعين", 90],
]);
const HUNDREDS = table([
  ["المائة المئة", 100],
  ["المائتين المئتين المائتان المئتان", 200],
]);
const AFTER = matchKey("بعد");

/** Parses an Arabic ordinal ("الحادية والعشرون", "العاشرة بعد المائة") or digits. Null if unrecognized. */
export function parseOrdinal(raw: string): number | null {
  const s = matchKey(raw)
    .replace(/[()[\]]/g, "")
    .trim();
  if (/^\d{1,4}$/.test(s)) return Number(s);
  let units = 0,
    teen = 0,
    tens = 0,
    hundreds = 0;
  let afterSeen = false;
  for (let token of s.split(" ")) {
    if (token === AFTER) {
      afterSeen = true;
      continue;
    }
    if (token.startsWith("و") && token.length > 2 && (TENS.has(token.slice(1)) || HUNDREDS.has(token.slice(1)))) token = token.slice(1);
    if (!units && !teen && !tens && UNITS.has(token)) units = UNITS.get(token)!;
    else if (units && units < 10 && !teen && TEEN.has(token)) teen = 10;
    else if (!tens && TENS.has(token)) tens = TENS.get(token)!;
    else if (!hundreds && HUNDREDS.has(token)) hundreds = HUNDREDS.get(token)!;
    else return null;
  }
  if (afterSeen && !hundreds) return null;
  const value = units + teen + tens + hundreds;
  return value > 0 ? value : null;
}

const SEP = "[:：\\-–—]";
// Brackets are accepted in either orientation: OCR of RTL text often yields ")3(" for "(3)".
const ARTICLE_RE = new RegExp(`^[\\s()\\[\\]«"]*(?:ال)?ماده\\s*[()\\[\\]]?\\s*(.+?)\\s*[()\\[\\]]?\\s*(?:${SEP}\\s*(.*))?$`);
const HEADING_RE = new RegExp(`^[\\s(\\[«"]*(الباب|الفصل|القسم|الجزء)\\s+(.+?)\\s*[)\\]]?\\s*(?:${SEP}\\s*(.*))?$`);
const HEADING_TYPE: Record<string, Heading["type"]> = { الباب: "part", الفصل: "chapter", القسم: "section", الجزء: "section" };

interface Line {
  text: string;
  page: number | null;
}

/** Text after the first separator in the original (un-normalized) line. */
const restOf = (original: string) => {
  const i = original.search(new RegExp(SEP));
  return i >= 0 ? original.slice(i + 1).trim() : "";
};

function classify(
  line: string,
): { kind: "article"; number: number | null; rest: string } | { kind: "heading"; type: Heading["type"]; number: number | null; rest: string } | null {
  const key = matchKey(line);
  if (key.length > 160) return null;
  const a = ARTICLE_RE.exec(key);
  if (a?.[1]) {
    const number = parseOrdinal(a[1]);
    if (number !== null) return { kind: "article", number, rest: a[2] ? restOf(line) : "" };
  }
  const h = HEADING_RE.exec(key);
  if (h?.[1] && h[2]) {
    const number = parseOrdinal(h[2]);
    if (number !== null) return { kind: "heading", type: HEADING_TYPE[h[1]] ?? "section", number, rest: h[3] ? restOf(line) : "" };
  }
  return null;
}

/**
 * A number that breaks an otherwise consistent sequence (e.g. 2, 1, 4 — a typical OCR digit error)
 * is not trusted: it becomes null (the original label is kept) rather than being reported or "fixed".
 */
function dropOutlierNumbers(articles: Article[]): Article[] {
  return articles.map((a, i) => {
    const prev = articles[i - 1]?.number;
    const next = articles[i + 1]?.number;
    const fitsNeighbours = prev == null || next == null || (a.number !== null && a.number > prev && a.number < next);
    const neighboursConsistent = prev != null && next != null && next - prev === 2;
    return !fitsNeighbours && neighboursConsistent ? { ...a, number: null } : a;
  });
}

/** Articles are reported only when boundaries and numbering are consistent enough to trust. */
function isReliable(articles: Article[]): boolean {
  if (articles.length < 2) return false;
  const nums = articles.map((a) => a.number).filter((n): n is number => n !== null);
  if (nums.length < 2 || nums.length < articles.length * 0.75) return false;
  let increasing = 0;
  for (let i = 1; i < nums.length; i++) if (nums[i]! > nums[i - 1]!) increasing++;
  return increasing / (nums.length - 1) >= 0.8 && nums[0]! <= 3;
}

/**
 * Detects parts/chapters/sections and articles (المادة) in Arabic legal text.
 * If boundaries are not reliable, returns detected=false and no structure — never a guess.
 */
export function detectStructure(input: PageText[] | string): LegalStructure {
  const lines: Line[] = (typeof input === "string" ? [{ pageNumber: null, text: input }] : input).flatMap((p) =>
    p.text
      .split("\n")
      .map((text) => ({ text: text.trim(), page: p.pageNumber }))
      .filter((l) => l.text),
  );

  const headings: Heading[] = [];
  const articles: Article[] = [];
  let part: string | null = null;
  let chapter: string | null = null;
  let current: (Article & { lines: string[] }) | null = null;

  const close = () => {
    if (current) {
      const { lines: body, ...article } = current;
      articles.push({ ...article, text: body.join("\n").trim() });
      current = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const c = classify(line.text);
    if (c?.kind === "heading") {
      close();
      const next = lines[i + 1];
      const title = c.rest || (next && next.text.length <= 80 && !classify(next.text) ? next.text : null);
      if (!c.rest && title) i++;
      const label = line.text;
      headings.push({ type: c.type, number: c.number, label, title, page: line.page });
      const full = title ? `${label} — ${title}` : label;
      if (c.type === "part") {
        part = full;
        chapter = null;
      } else chapter = full;
      continue;
    }
    if (c?.kind === "article") {
      close();
      current = {
        number: c.number,
        label: line.text.replace(new RegExp(`${SEP}.*$`), "").trim(),
        part,
        chapter,
        text: "",
        page: line.page,
        endPage: line.page,
        lines: c.rest ? [c.rest] : [],
      };
      continue;
    }
    if (current) {
      current.lines.push(line.text);
      current.endPage = line.page;
    }
  }
  close();

  const checked = dropOutlierNumbers(articles);
  if (!isReliable(checked)) return { detected: false, headings: [], articles: [] };
  return { detected: true, headings, articles: checked };
}
