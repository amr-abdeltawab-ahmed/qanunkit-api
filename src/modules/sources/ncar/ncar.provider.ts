import axios, { type AxiosInstance, isAxiosError } from "axios";
import type { z } from "zod";
import { httpAgent, httpsAgent } from "../../../lib/http-agents.js";
import { env } from "../../../config/env.js";
import { AppError } from "../../../lib/errors.js";
import { logger } from "../../../lib/logger.js";
import type {
  FilterOption,
  FilterOptions,
  SearchFilters,
  SearchResult,
  SourceDocumentDetails,
} from "../../legal/legal.types.js";
import { hasCriteria, mapDetails, mapOption, mapSummary, ncarSort, toNcarSearchBody } from "./ncar.mapper.js";
import {
  NCAR_OK,
  ncarDetailsResponse,
  ncarListResponse,
  ncarPagedOptions,
  ncarSearchListData,
} from "./ncar.schemas.js";

/**
 * NCAR provider. Uses only the anonymous JSON endpoints that ncar.gov.sa's own public pages call
 * (see docs/PLAN.md §8). No authentication, CAPTCHA or admin routes are touched.
 */

export const NCAR_SOURCE = {
  code: "ncar",
  name: "المركز الوطني للوثائق والمحفوظات",
  nameEn: "National Center for Documents and Archives (NCAR)",
  sourceType: "government_archive",
} as const;

const baseUrl = () => env.NCAR_BASE_URL.replace(/\/+$/, "");

const http: AxiosInstance = axios.create({
  maxRedirects: 0,
  proxy: false,
  httpAgent,
  httpsAgent,
  headers: { Accept: "application/json", "Accept-Language": "ar" },
});

// Politeness: space out request starts to at most NCAR_MAX_RPS per process.
let nextSlot = 0;
async function throttle(): Promise<void> {
  const interval = 1000 / env.NCAR_MAX_RPS;
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + interval;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

async function call<T extends z.ZodType<{ status: number }>>(
  schema: T,
  method: "get" | "post",
  path: string,
  body?: unknown,
): Promise<z.infer<T>> {
  await throttle();
  let data: unknown;
  try {
    const res = await http.request({
      method,
      url: path,
      data: body,
      baseURL: `${baseUrl()}/api/index.php/api`,
      timeout: env.NCAR_TIMEOUT_MS, // socket inactivity
      signal: AbortSignal.timeout(env.NCAR_TIMEOUT_MS), // whole request, including a slowly trickled body
      headers: { "User-Agent": env.NCAR_USER_AGENT },
    });
    data = res.data;
  } catch (err) {
    if (isAxiosError(err) && err.response?.status === 404) {
      throw new AppError("DOCUMENT_NOT_FOUND", "The document was not found at the source.");
    }
    logger.warn("ncar request failed", { path, status: isAxiosError(err) ? err.response?.status : undefined, code: isAxiosError(err) ? err.code : undefined });
    throw new AppError("SOURCE_UNAVAILABLE", "The legal source (NCAR) is currently unavailable.");
  }

  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    logger.warn("ncar response did not match expected shape", {
      path,
      issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`),
    });
    throw new AppError("SOURCE_RESPONSE_INVALID", "The legal source returned an unexpected response.");
  }
  if (parsed.data.status !== NCAR_OK) {
    throw new AppError("SOURCE_RESPONSE_INVALID", "The legal source rejected the request.");
  }
  return parsed.data;
}

export async function searchDocuments(filters: SearchFilters): Promise<SearchResult> {
  const body = toNcarSearchBody(filters);
  const { orderKey, order } = ncarSort(filters);
  const paging = `${filters.page}/${filters.limit}/${orderKey}/${order}`;
  const res = hasCriteria(body)
    ? await call(ncarListResponse, "post", `documents/document-search/${paging}`, body)
    : await call(ncarListResponse, "get", `documents/list/${paging}`);
  return { items: res.data.map((i) => mapSummary(i, baseUrl())), total: res.dataLength };
}

/** One page of NCAR's public document list (all documents, newest approval first). */
export async function listDocuments(page: number, size: number): Promise<SearchResult> {
  const res = await call(ncarListResponse, "get", `documents/list/${page}/${size}/approveDate/DESC`);
  return { items: res.data.map((i) => mapSummary(i, baseUrl())), total: res.dataLength };
}

export async function getDocumentDetails(externalRef: string): Promise<SourceDocumentDetails> {
  const res = await call(ncarDetailsResponse, "get", `documents/document/${encodeURIComponent(externalRef)}`);
  return mapDetails(res.data, baseUrl());
}

async function getPagedOptions(path: string): Promise<FilterOption[]> {
  const pageSize = 100;
  const out: FilterOption[] = [];
  for (let page = 1; page <= 20; page++) {
    // POST with an empty filter body: GET was retired (405) after Feb 2026 (verified live 2026-12-15).
    const res = await call(ncarPagedOptions, "post", `${path}/${page}/${pageSize}`, {});
    out.push(...res.data.map(mapOption));
    if (res.data.length < pageSize || out.length >= res.dataLength) break;
  }
  return out;
}

export async function getFilterOptions(): Promise<FilterOptions> {
  const lists = await call(ncarSearchListData, "get", "documents/search-list-data");
  const issuingOrgs = await getPagedOptions("documents/all_release_orgnizations");
  const generalCategories = await getPagedOptions("documents/all_general_category");
  const particularCategories = await getPagedOptions("documents/all_particular_category");
  return {
    approvalTools: lists.data.approveTool.map(mapOption),
    categories: lists.data.documentCategory.map(mapOption),
    alphabeticalTopics: lists.data.alphabetical_topic.map(mapOption),
    issuingOrgs,
    generalCategories,
    particularCategories,
  };
}

