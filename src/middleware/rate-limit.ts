import type { RequestHandler } from "express";
import type { Redis } from "ioredis";
import { AppError } from "../lib/errors.js";
import { errorFields, logger } from "../lib/logger.js";

interface RateLimitOptions {
  redis: Redis;
  max: number;
  windowSeconds: number;
}

/**
 * Fixed-window per-IP limiter on Redis. Fails open when Redis is unavailable so a cache
 * outage does not take the whole API down (health reports the outage instead).
 */
export function rateLimit({ redis, max, windowSeconds }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    if (max === 0) return next();
    const window = Math.floor(Date.now() / 1000 / windowSeconds);
    const key = `ratelimit:${req.ip ?? "unknown"}:${window}`;
    try {
      const [[, count]] = (await redis.multi().incr(key).expire(key, windowSeconds).exec()) as [[unknown, number]];
      res.setHeader("RateLimit-Limit", max);
      res.setHeader("RateLimit-Remaining", Math.max(0, max - count));
      if (count > max) {
        res.setHeader("Retry-After", windowSeconds);
        return next(new AppError("RATE_LIMITED", "Too many requests. Please retry later."));
      }
    } catch (err) {
      logger.warn("rate limiter unavailable, allowing request", errorFields(err));
    }
    next();
  };
}
