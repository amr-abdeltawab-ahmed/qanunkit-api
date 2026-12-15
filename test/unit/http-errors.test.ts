import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/lib/errors.js";

vi.mock("../../src/modules/legal/legal.service.js", () => ({
  search: vi.fn(),
  getFilters: vi.fn(),
  getDocument: vi.fn(),
  getContent: vi.fn(),
  getPage: vi.fn(),
  getJobStatus: vi.fn(),
}));

const service = await import("../../src/modules/legal/legal.service.js");
const { createApp } = await import("../../src/app.js");
const app = createApp();
const ID = "3f1c2b6e-0000-4000-8000-000000000001";

beforeEach(() => vi.resetAllMocks());

describe("centralized error handling", () => {
  it("returns the error envelope for unknown routes", async () => {
    const res = await request(app).get("/api/v1/legal/nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, error: { code: "ROUTE_NOT_FOUND", message: expect.any(String) } });
  });

  it("uses INVALID_SEARCH_FILTERS with field details for bad filters", async () => {
    const res = await request(app).get("/api/v1/legal/search").query({ limit: "500", colour: "red" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_SEARCH_FILTERS");
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["colour", "limit"]);
    expect(service.search).not.toHaveBeenCalled();
  });

  it("validates path parameters", async () => {
    expect((await request(app).get("/api/v1/legal/documents/123")).body.error.code).toBe("VALIDATION_ERROR");
    expect((await request(app).get(`/api/v1/legal/documents/${ID}/pages/0`)).status).toBe(400);
    expect((await request(app).get("/api/v1/legal/jobs/..%2F..%2Fetc")).status).toBe(400);
    expect((await request(app).get(`/api/v1/legal/documents/${ID}/content`).query({ source: "ftp" })).status).toBe(400);
  });

  it.each([
    [new AppError("DOCUMENT_NOT_FOUND", "Document not found."), 404],
    [new AppError("SOURCE_UNAVAILABLE", "down"), 503],
    [new AppError("UNSUPPORTED_FORMAT", "bad"), 415],
    [new AppError("PROCESSING_TIMEOUT", "slow"), 504],
  ])("maps %s to HTTP %i", async (err, status) => {
    vi.mocked(service.getDocument).mockRejectedValueOnce(err);
    const res = await request(app).get(`/api/v1/legal/documents/${ID}`);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ success: false, error: { code: err.code, message: err.message } });
  });

  it("never leaks internal error details", async () => {
    vi.mocked(service.getDocument).mockRejectedValueOnce(new Error("connect ECONNREFUSED postgres://admin:secret@db"));
    const res = await request(app).get(`/api/v1/legal/documents/${ID}`);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." } });
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });

  it("returns 202 with a job reference for queued processing", async () => {
    vi.mocked(service.getContent).mockResolvedValueOnce({ kind: "queued", jobId: `${ID}.original`, state: "waiting" });
    const res = await request(app).get(`/api/v1/legal/documents/${ID}/content`);
    expect(res.status).toBe(202);
    expect(res.headers.location).toBe(`/api/v1/legal/jobs/${ID}.original`);
    expect(res.body.data).toMatchObject({ status: "processing", jobId: `${ID}.original` });
  });
});

describe("HTTP hardening", () => {
  it("sets security headers and hides the framework", async () => {
    const res = await request(app).get("/api/v1/legal/nope");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("does not allow cross-origin reads unless configured", async () => {
    const res = await request(app).get("/api/v1/legal/nope").set("Origin", "https://evil.example");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("serves the OpenAPI document", async () => {
    const res = await request(app).get("/openapi.json");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.paths)).toContain("/api/v1/legal/search");
  });
});
