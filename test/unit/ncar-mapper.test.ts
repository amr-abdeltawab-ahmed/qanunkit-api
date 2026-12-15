import { describe, expect, it } from "vitest";
import { mapDetails, mapStatus, mapSummary } from "../../src/modules/sources/ncar/ncar.mapper.js";
import { ncarDetailsResponse, ncarListResponse, ncarPagedOptions, ncarSearchListData } from "../../src/modules/sources/ncar/ncar.schemas.js";
import { loadJson } from "../helpers/fixtures.js";

const BASE = "https://ncar.gov.sa";

// Fixtures are archived real NCAR API responses (Wayback Machine, 2024-05 … 2025-09).
describe("NCAR response schemas accept real archived responses", () => {
  it.each([
    ["ncar/list.json", ncarListResponse],
    ["ncar/details.json", ncarDetailsResponse],
    ["ncar/search-list-data.json", ncarSearchListData],
    ["ncar/release-orgs.json", ncarPagedOptions],
    ["ncar/general-categories.json", ncarPagedOptions],
    ["ncar/particular-categories.json", ncarPagedOptions],
  ] as const)("%s", (file, schema) => {
    const r = schema.safeParse(loadJson(file));
    expect(r.error?.issues).toBeUndefined();
  });

  it("rejects a response missing required fields", () => {
    expect(ncarListResponse.safeParse({ status: 1, data: [{ id: "x" }], dataLength: 1 }).success).toBe(false);
  });
});

describe("mapSummary", () => {
  const list = ncarListResponse.parse(loadJson("ncar/list.json"));

  it("maps a list item to the internal summary", () => {
    const s = mapSummary(list.data[0]!, BASE);
    expect(s).toMatchObject({
      title: expect.stringContaining("اعتماد عدم إطلاق لقب"),
      titleEn: null, // NCAR repeats the Arabic title when there is no translation
      documentNumber: "75288",
      hijriDate: "1445/10/18", // from "١٤٤٥/١٠/١٨"
      publicationDate: "2024-04-27",
      status: "valid",
      statusLabel: "الوثيقة سارية وحديثة",
      approvalTools: [{ id: 1, nameAr: "أمر ملكي", nameEn: "Royal Order", hijriDate: "1445/10/18" }],
      categories: [],
    });
    expect(s.documentUrl).toBe(`${BASE}/document-details/${encodeURIComponent(list.data[0]!.id)}`);
    expect(s.externalRef).toBe(list.data[0]!.id);
  });

  it("maps not-valid documents", () => {
    const notValid = list.data.find((d) => d.is_valid === "غير سارية")!;
    expect(mapSummary(notValid, BASE).status).toBe("not_valid");
  });
});

describe("mapStatus", () => {
  it.each([
    ["سارية", null, "valid"],
    ["غير سارية", null, "not_valid"],
    [null, { class: "no-valid" }, "not_valid"],
    [null, { class: "valid-modern" }, "valid"],
    [null, null, "unknown"],
  ] as const)("%s / %j → %s", (label, marker, expected) => {
    expect(mapStatus(label, marker)).toBe(expected);
  });
});

describe("mapDetails", () => {
  const d = mapDetails(ncarDetailsResponse.parse(loadJson("ncar/details.json")).data, BASE);

  it("maps metadata, attribution and file URLs", () => {
    expect(d).toMatchObject({
      documentNumber: "246",
      hijriDate: "1443/04/25",
      publicationDate: "2021-11-30",
      status: "valid",
      categories: ["التنظيمات الإدارية", "الأوامر والتعليمات", "البرامج والمبادرات"],
      issuingAuthority: { nameAr: "مجلس الوزراء", nameEn: "Cabinet of Ministers" },
      gazette: { issue: "4912", hijriDate: "1443/05/06", publishDate: "2021-12-10" },
      tags: ["طاقة", "ميثان"],
      htmlContent: null,
    });
    expect(d.summary).toContain("مبادرة التعهد العالمي");
    expect(Object.keys(d.files).sort()).toEqual(["original", "printed", "translated", "word"]);
    for (const url of Object.values(d.files)) expect(url).toMatch(/^https:\/\/ncar\.gov\.sa\/api\/index\.php\/resource\//);
  });

  it("maps related documents with their own attribution URLs", () => {
    expect(d.relations.length).toBeGreaterThan(0);
    expect(d.relations[0]).toMatchObject({ title: "نظام إمدادات الغاز وتسعيره لعام 1424هـ", documentNumber: "م/36", status: "not_valid" });
    expect(d.relations[0]!.documentUrl).toMatch(/^https:\/\/ncar\.gov\.sa\/document-details\//);
  });
});
