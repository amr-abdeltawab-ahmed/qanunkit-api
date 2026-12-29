import type { Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../../lib/errors.js";
import { contentQuerySchema, documentIdParams, jobIdParams, pageParams, searchQuerySchema } from "./legal.schemas.js";
import * as service from "./legal.service.js";

/** Search errors use a dedicated code so clients can tell bad filters from other validation errors. */
function parseSearch(query: unknown) {
  try {
    return searchQuerySchema.parse(query);
  } catch (err) {
    if (err instanceof ZodError) {
      throw new AppError(
        "INVALID_SEARCH_FILTERS",
        "Invalid search filters.",
        err.issues.map((i) => ({ path: i.path.join(".") || (i.code === "unrecognized_keys" ? i.keys.join(",") : ""), message: i.message })),
      );
    }
    throw err;
  }
}

function sendQueued(res: Response, jobId: string, state: string): void {
  const statusUrl = `/api/v1/legal/jobs/${encodeURIComponent(jobId)}`;
  res
    .status(202)
    .setHeader("Location", statusUrl)
    .setHeader("Retry-After", "5")
    .json({
      success: true,
      data: { status: "processing", jobId, state, statusUrl },
    });
}

export async function search(req: Request, res: Response): Promise<void> {
  const result = await service.search(parseSearch(req.query));
  res.json({ success: true, data: result.items, pagination: result.pagination, source: result.source, backend: result.backend });
}

export async function filters(_req: Request, res: Response): Promise<void> {
  res.json({ success: true, data: await service.getFilters() });
}

export async function getDocument(req: Request, res: Response): Promise<void> {
  const { id } = documentIdParams.parse(req.params);
  res.json({ success: true, data: await service.getDocument(id) });
}

export async function getContent(req: Request, res: Response): Promise<void> {
  const { id } = documentIdParams.parse(req.params);
  const { source, structure } = contentQuerySchema.parse(req.query);
  const outcome = await service.getContent(id, source);
  if (outcome.kind === "queued") return sendQueued(res, outcome.jobId, outcome.state);
  const { structure: legalStructure, ...content } = outcome.content;
  res.json({ success: true, data: structure ? { ...content, structure: legalStructure } : content });
}

export async function getPage(req: Request, res: Response): Promise<void> {
  const { id, page } = pageParams.parse(req.params);
  const { source } = contentQuerySchema.parse(req.query);
  const outcome = await service.getPage(id, page, source);
  if (outcome.kind === "queued") return sendQueued(res, outcome.jobId, outcome.state);
  res.json({ success: true, data: outcome.page });
}

export async function getJob(req: Request, res: Response): Promise<void> {
  const { jobId } = jobIdParams.parse(req.params);
  res.json({ success: true, data: await service.getJobStatus(jobId) });
}
