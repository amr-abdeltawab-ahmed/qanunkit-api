import { describe, expect, it } from "vitest";
import { searchQuerySchema } from "../../src/modules/legal/legal.schemas.js";
import { hasCriteria, ncarSort, toNcarSearchBody } from "../../src/modules/sources/ncar/ncar.mapper.js";

const parse = (q: Record<string, unknown>) => searchQuerySchema.safeParse(q);

describe("search query validation", () => {
  it("applies NCAR-like defaults", () => {
    const r = parse({});
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ page: 1, limit: 10, order: "desc", numberMatch: "exact" });
    expect(r.data?.sort).toBeUndefined(); // resolved per backend: relevance for q in the catalog
  });

  it("parses every supported filter", () => {
    const r = parse({
      q: " نظام العمل ",
      number: "م/51",
      numberMatch: "partial",
      approvalToolId: "2",
      categoryId: "1",
      issuingOrgId: "108",
      generalCategoryIds: "1,2",
      particularCategoryIds: ["3", "4"],
      alphabeticalTopicId: "5",
      approvedFrom: "2005-01-01",
      approvedTo: "2006-12-31",
      gazetteIssue: "4912",
      gazetteDate: "2021-12-10",
      validity: "valid",
      printed: "true",
      translated: "0",
      page: "2",
      limit: "25",
      sort: "addedOn",
      order: "asc",
    });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({
      q: "نظام العمل",
      generalCategoryIds: [1, 2],
      particularCategoryIds: [3, 4],
      approvalToolId: 2,
      printed: true,
      translated: false,
      page: 2,
      limit: 25,
    });
  });

  it.each([
    [{ bogus: "1" }, "bogus"],
    [{ q: "a" }, "q"],
    [{ limit: "51" }, "limit"],
    [{ page: "0" }, "page"],
    [{ approvalToolId: "abc" }, "approvalToolId"],
    [{ approvedOn: "1445-10-18" }, "approvedOn"],
    [{ approvedOn: "2024-02-30" }, "approvedOn"],
    [{ validity: "maybe" }, "validity"],
    [{ gazetteIssue: "12a" }, "gazetteIssue"],
    [{ generalCategoryIds: "1,x" }, "generalCategoryIds"],
    [{ sort: "title" }, "sort"],
  ])("rejects invalid input %j", (query, field) => {
    const r = parse(query);
    expect(r.success).toBe(false);
    const paths = r.error!.issues.flatMap((i) => [i.path.join("."), ...("keys" in i ? (i.keys as string[]) : [])]);
    expect(paths.some((p) => p === field || p.startsWith(`${field}.`))).toBe(true);
  });

  it("rejects an inverted date range", () => {
    expect(parse({ approvedFrom: "2020-01-02", approvedTo: "2020-01-01" }).success).toBe(false);
  });
});

describe("mapping filters to NCAR's search body", () => {
  const filters = (q: Record<string, unknown>) => searchQuerySchema.parse(q);

  it("sends every form key, unset ones as null (as the NCAR form does)", () => {
    const body = toNcarSearchBody(filters({}));
    expect(Object.keys(body).sort()).toEqual(
      [
        "ApproveDate",
        "alphabeticalCategory_id",
        "alphabeticalSubCategory_id",
        "alphabeticalTopic_id",
        "approveDate_from",
        "approveDate_to",
        "approveTool_id",
        "documentCategory_id",
        "generalCategory_id",
        "governmentalAgency_childId",
        "governmentalAgency_id",
        "identical",
        "is_printed",
        "is_translated",
        "is_valid",
        "name",
        "number",
        "omAlQourah_date",
        "omAlQourah_version",
        "particularCategory_id",
        "releaseOrgId",
      ].sort(),
    );
    expect(hasCriteria(body)).toBe(false);
  });

  it("maps values with NCAR's encodings", () => {
    const body = toNcarSearchBody(
      filters({
        q: "العمل",
        number: "51",
        numberMatch: "partial",
        validity: "not_valid",
        printed: "true",
        categoryId: "1",
        issuingOrgId: "7",
        generalCategoryIds: "1,2",
        approvedFrom: "2005-01-01",
      }),
    );
    expect(body).toMatchObject({
      name: "العمل",
      number: "51",
      identical: 0,
      is_valid: 0,
      is_printed: 1,
      is_translated: null,
      documentCategory_id: 1,
      releaseOrgId: 7,
      generalCategory_id: [1, 2],
      approveDate_from: "2005-01-01",
    });
    expect(hasCriteria(body)).toBe(true);
    expect(toNcarSearchBody(filters({ validity: "valid" })).is_valid).toBe(1);
  });

  it("uses the sort keys the NCAR site sends", () => {
    expect(ncarSort(filters({}))).toEqual({ orderKey: "approveDate", order: "DESC" });
    expect(ncarSort(filters({ sort: "addedOn", order: "asc" }))).toEqual({ orderKey: "AddedOn", order: "ASC" });
    expect(ncarSort(filters({ sort: "relevance" }))).toEqual({ orderKey: "approveDate", order: "DESC" });
  });
});
