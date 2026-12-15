const ARABIC_INDIC = /[\u0660-\u0669]/g; // ٠-٩
const EXTENDED_ARABIC_INDIC = /[\u06F0-\u06F9]/g; // ۰-۹ (Persian/Urdu forms)

/** Converts Arabic-Indic and extended Arabic-Indic digits to Western digits. */
export function toWesternDigits(input: string): string {
  return input
    .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export interface HijriDate {
  year: number;
  month: number;
  day: number;
}

/** Parses "١٤٤٥/١٠/١٨", "1445/10/18" or "1445-10-18" (year first). */
export function parseHijri(input: string | null | undefined): HijriDate | null {
  if (!input) return null;
  const m = /^\s*(\d{3,4})[/-](\d{1,2})[/-](\d{1,2})\s*$/.exec(toWesternDigits(input));
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1 || day > 30) return null;
  return { year, month, day };
}

export const formatHijri = (h: HijriDate): string =>
  `${h.year}/${String(h.month).padStart(2, "0")}/${String(h.day).padStart(2, "0")}`;

const umalqura = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", {
  timeZone: "UTC",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

function toHijri(date: Date): HijriDate {
  const parts = umalqura.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

const DAY_MS = 86_400_000;
const HIJRI_EPOCH_MS = Date.UTC(622, 6, 19);
const serial = (h: HijriDate) => h.year * 354.367 + (h.month - 1) * 29.5306 + h.day;

/**
 * Umm al-Qura Hijri → Gregorian using the runtime's ICU calendar (no lookup tables).
 * Returns null for invalid dates (e.g. day 30 of a 29-day month).
 */
export function hijriToGregorian(h: HijriDate): Date | null {
  let guess = new Date(HIJRI_EPOCH_MS + Math.round(serial(h) - serial({ year: 1, month: 1, day: 1 })) * DAY_MS);
  for (let i = 0; i < 8; i++) {
    const diff = Math.round(serial(toHijri(guess)) - serial(h));
    if (diff === 0) break;
    guess = new Date(guess.getTime() - diff * DAY_MS);
  }
  const got = toHijri(guess);
  return got.year === h.year && got.month === h.month && got.day === h.day ? guess : null;
}

/** "YYYY-MM-DD" of a Date in UTC. */
export const isoDate = (d: Date): string => d.toISOString().slice(0, 10);
