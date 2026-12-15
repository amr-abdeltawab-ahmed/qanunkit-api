import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { AppError, isAppError } from "../lib/errors.js";
import { errorFields, logger } from "../lib/logger.js";

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError("ROUTE_NOT_FOUND", `Route ${req.method} ${req.path} not found.`));
};

/** Single place that turns any error into the public error envelope. Internals never leak. */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid request parameters.",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    });
    return;
  }

  if (isAppError(err)) {
    if (err.status >= 500) logger.warn("request failed", { path: req.path, code: err.code, ...errorFields(err) });
    res.status(err.status).json({
      success: false,
      error: { code: err.code, message: err.message, ...(err.details !== undefined && { details: err.details }) },
    });
    return;
  }

  // Body parser errors (malformed JSON, payload too large) carry a status and are client errors.
  const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) logger.error("unhandled error", { path: req.path, ...errorFields(err) });
  res.status(status).json({
    success: false,
    error: status === 500
      ? { code: "INTERNAL_ERROR", message: "An unexpected error occurred." }
      : { code: "VALIDATION_ERROR", message: "Malformed request." },
  });
};
