import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { assertAllowedUrl, isPrivateAddress, withDownload } from "../../src/modules/documents/download.js";
import { startFakeNcar, type FakeNcar } from "../helpers/ncar-server.js";

const original = { hosts: env.ALLOWED_SOURCE_HOSTS, insecure: env.ALLOW_INSECURE_SOURCES };
afterEach(() => {
  env.ALLOWED_SOURCE_HOSTS = original.hosts;
  env.ALLOW_INSECURE_SOURCES = original.insecure;
});

describe("URL allowlist (production settings)", () => {
  it("accepts https URLs on the approved source host and its subdomains", () => {
    expect(assertAllowedUrl("https://ncar.gov.sa/api/index.php/resource/x/Documents/OriginalAttachPath").hostname).toBe("ncar.gov.sa");
    expect(assertAllowedUrl("https://www.ncar.gov.sa/a.pdf").hostname).toBe("www.ncar.gov.sa");
  });

  it.each([
    ["http://ncar.gov.sa/a.pdf", "only https"],
    ["https://evil.example.com/a.pdf", "not an approved source"],
    ["https://ncar.gov.sa.evil.com/a.pdf", "not an approved source"],
    ["https://evilncar.gov.sa/a.pdf", "not an approved source"],
    ["https://user:pass@ncar.gov.sa/a.pdf", "credentials"],
    ["file:///etc/passwd", "only https"],
    ["https://127.0.0.1/a.pdf", "not an approved source"],
    ["https://169.254.169.254/latest/meta-data", "not an approved source"],
    ["not a url", "malformed"],
  ])("rejects %s", (url, reason) => {
    expect(() => assertAllowedUrl(url)).toThrow(expect.objectContaining({ code: "DOWNLOAD_NOT_ALLOWED", message: expect.stringContaining(reason) }));
  });

  it("rejects private IP literals even if allowlisted", () => {
    env.ALLOWED_SOURCE_HOSTS = ["10.0.0.5"];
    expect(() => assertAllowedUrl("https://10.0.0.5/a.pdf")).toThrow(expect.objectContaining({ message: expect.stringContaining("private address") }));
  });

  it.each([
    ["127.0.0.1", true],
    ["10.1.2.3", true],
    ["172.20.0.1", true],
    ["192.168.1.1", true],
    ["169.254.169.254", true],
    ["100.64.0.1", true],
    ["::1", true],
    ["fd00::1", true],
    ["fe80::1", true],
    ["::ffff:127.0.0.1", true],
    ["8.8.8.8", false],
    ["66.9.128.33", false],
    ["2001:4860:4860::8888", false],
  ])("isPrivateAddress(%s) = %s", (ip, expected) => {
    expect(isPrivateAddress(ip)).toBe(expected);
  });
});

describe("withDownload against a local source", () => {
  let ncar: FakeNcar;
  beforeAll(async () => {
    ncar = await startFakeNcar();
  });
  afterAll(() => ncar.close());

  const allowLocal = () => {
    env.ALLOWED_SOURCE_HOSTS = ["127.0.0.1"];
    env.ALLOW_INSECURE_SOURCES = true;
  };
  const tempDirs = () => readdirSync(tmpdir()).filter((d) => d.startsWith("qanunkit-")).length;

  it("downloads to a private temp file and always cleans it up", async () => {
    allowLocal();
    const before = tempDirs();
    const bytes = await withDownload(`${ncar.url}/files/text-ar.pdf`, async (f) => {
      expect(f.path.startsWith(tmpdir())).toBe(true);
      expect(f.path).not.toContain("text-ar");
      return f.bytes;
    });
    expect(bytes).toBeGreaterThan(1000);
    expect(tempDirs()).toBe(before);
  });

  it("cleans up even when processing throws", async () => {
    allowLocal();
    const before = tempDirs();
    await expect(
      withDownload(`${ncar.url}/files/text-ar.pdf`, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(tempDirs()).toBe(before);
  });

  it("follows same-host redirects but blocks redirects to other hosts", async () => {
    allowLocal();
    await expect(withDownload(`${ncar.url}/files/redirect-ok`, async (f) => f.bytes)).resolves.toBeGreaterThan(1000);
    await expect(withDownload(`${ncar.url}/files/redirect-external`, async (f) => f.bytes)).rejects.toMatchObject({ code: "DOWNLOAD_NOT_ALLOWED" });
  });

  it("enforces the size limit while streaming and from Content-Length", async () => {
    allowLocal();
    await expect(withDownload(`${ncar.url}/files/huge`, async () => 0, { maxBytes: 1024 * 1024 })).rejects.toMatchObject({ code: "DOWNLOAD_TOO_LARGE" });
    await expect(withDownload(`${ncar.url}/files/declared-huge`, async () => 0, { maxBytes: 1024 * 1024 })).rejects.toMatchObject({
      code: "DOWNLOAD_TOO_LARGE",
    });
  });

  it("bounds the total download time even when the source keeps trickling bytes", async () => {
    allowLocal();
    const started = Date.now();
    await expect(withDownload(`${ncar.url}/files/trickle`, async () => 0, { timeoutMs: 1_000 })).rejects.toMatchObject({ code: "PROCESSING_TIMEOUT" });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it("is not cut off by Node's 5 s default agent socket timeout", async () => {
    allowLocal();
    ncar.setDelay(6_000);
    try {
      await expect(withDownload(`${ncar.url}/files/text-ar.pdf`, async (f) => f.bytes, { timeoutMs: 15_000 })).resolves.toBeGreaterThan(1000);
    } finally {
      ncar.setDelay(0);
    }
  }, 20_000);

  it("reports missing files as download failures", async () => {
    allowLocal();
    await expect(withDownload(`${ncar.url}/files/missing.pdf`, async () => 0)).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  });

  it("refuses local/private hosts when insecure sources are not enabled (production)", async () => {
    env.ALLOWED_SOURCE_HOSTS = ["127.0.0.1"];
    await expect(withDownload(`${ncar.url}/files/text-ar.pdf`, async () => 0)).rejects.toMatchObject({ code: "DOWNLOAD_NOT_ALLOWED" });
  });
});
