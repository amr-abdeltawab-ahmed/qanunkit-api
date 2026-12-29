import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import { redis } from "../../src/lib/redis.js";
import { createApp } from "../../src/app.js";

/** The IP the rate limiter counts for a request that claims to come from 1.1.1.1 through 203.0.113.9. */
async function countedIp(hops: number): Promise<string | undefined> {
  const keys: string[] = [];
  const multi = { incr: (key: string) => (keys.push(key), multi), expire: () => multi, exec: async () => [[null, 1]] };
  vi.spyOn(redis, "multi").mockReturnValue(multi as never);
  Object.assign(env, { TRUST_PROXY: hops, RATE_LIMIT_MAX: 60 });
  await request(createApp()).get("/api/v1/legal/nope").set("X-Forwarded-For", "1.1.1.1, 203.0.113.9");
  return keys[0]?.replace(/^ratelimit:(.*):\d+$/, "$1");
}

describe("client IP behind proxies", () => {
  const before = { TRUST_PROXY: env.TRUST_PROXY, RATE_LIMIT_MAX: env.RATE_LIMIT_MAX };
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(env, before);
  });

  it("ignores X-Forwarded-For without a proxy", async () => {
    expect(await countedIp(0)).toMatch(/127\.0\.0\.1$/);
  });

  it("uses the address the proxy saw, not the one the client claims", async () => {
    expect(await countedIp(1)).toBe("203.0.113.9");
  });
});
