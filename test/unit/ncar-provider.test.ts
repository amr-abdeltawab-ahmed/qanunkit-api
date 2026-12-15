import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { searchQuerySchema } from "../../src/modules/legal/legal.schemas.js";
import { searchDocuments } from "../../src/modules/sources/ncar/ncar.provider.js";
import { startFakeNcar, type FakeNcar } from "../helpers/ncar-server.js";

describe("NCAR provider timeouts", () => {
  let ncar: FakeNcar;
  const saved = { NCAR_BASE_URL: env.NCAR_BASE_URL, NCAR_TIMEOUT_MS: env.NCAR_TIMEOUT_MS };
  const search = () => searchDocuments(searchQuerySchema.parse({ q: "نظام" }));

  beforeAll(async () => {
    ncar = await startFakeNcar();
    env.NCAR_BASE_URL = ncar.url;
  });
  afterEach(() => {
    ncar.setDelay(0);
    env.NCAR_TIMEOUT_MS = saved.NCAR_TIMEOUT_MS;
  });
  afterAll(async () => {
    Object.assign(env, saved);
    await ncar.close();
  });

  it("waits for a slow NCAR response up to NCAR_TIMEOUT_MS (regression: Node's agent cut it at 5 s)", async () => {
    ncar.setDelay(6_000);
    env.NCAR_TIMEOUT_MS = 15_000;
    await expect(search()).resolves.toMatchObject({ total: 6084 });
  }, 20_000);

  it("gives up after NCAR_TIMEOUT_MS with SOURCE_UNAVAILABLE", async () => {
    ncar.setDelay(5_000);
    env.NCAR_TIMEOUT_MS = 1_000;
    const started = Date.now();
    await expect(search()).rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
