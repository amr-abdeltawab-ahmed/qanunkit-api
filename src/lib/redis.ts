import { Redis } from "ioredis";
import { env } from "../config/env.js";

/**
 * Shared connection for cache and rate limiting (BullMQ opens its own connections).
 * Lazy: nothing connects until the first command. Commands fail fast (commandTimeout) when Redis
 * is down so callers can degrade gracefully instead of hanging the request.
 */
export const redis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  commandTimeout: 2_000,
  connectTimeout: 5_000,
});

/** BullMQ requires maxRetriesPerRequest: null on its blocking connections. */
export const bullConnection = { url: env.REDIS_URL, maxRetriesPerRequest: null };
