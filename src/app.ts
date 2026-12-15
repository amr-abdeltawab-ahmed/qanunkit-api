import cors from "cors";
import express from "express";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { redis } from "./lib/redis.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { rateLimit } from "./middleware/rate-limit.js";
import { legalRouter } from "./modules/legal/legal.routes.js";
import { openApiDocument } from "./openapi.js";

export function createApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGINS.includes("*") ? "*" : env.CORS_ORIGINS,
      methods: ["GET", "HEAD", "OPTIONS"],
    }),
  );
  app.use(express.json({ limit: "10kb" }));

  app.get("/health", async (_req, res) => {
    const [db, cache] = await Promise.all([
      prisma.$queryRaw`SELECT 1`.then(() => "up" as const, () => "down" as const),
      redis.ping().then(() => "up" as const, () => "down" as const),
    ]);
    const ok = db === "up" && cache === "up";
    res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "degraded", db, redis: cache });
  });

  app.get("/openapi.json", (_req, res) => {
    res.json(openApiDocument);
  });
  // Swagger UI needs inline scripts/styles, so relax CSP for /docs only.
  app.use("/docs", helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openApiDocument));

  app.use(
    "/api/v1/legal",
    rateLimit({ redis, max: env.RATE_LIMIT_MAX, windowSeconds: env.RATE_LIMIT_WINDOW_SECONDS }),
    legalRouter,
  );

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
