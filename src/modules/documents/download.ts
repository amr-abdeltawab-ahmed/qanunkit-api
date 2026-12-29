import { randomUUID } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import axios, { isAxiosError, type AxiosResponse } from "axios";
import type { Readable } from "node:stream";
import { env } from "../../config/env.js";
import { AppError, isAppError } from "../../lib/errors.js";
import { httpAgent, httpsAgent } from "../../lib/http-agents.js";

export interface DownloadedFile {
  path: string;
  bytes: number;
  contentType: string | null;
  finalUrl: string;
}

export interface DownloadOptions {
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const MAX_REDIRECTS = 3;

const privateRanges = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  privateRanges.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  privateRanges.addSubnet(net, prefix, "ipv6");
}

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return privateRanges.check(mapped, "ipv4");
  const family = isIP(ip);
  if (family === 0) return true; // not an IP: treat as unsafe
  return privateRanges.check(ip, family === 4 ? "ipv4" : "ipv6");
}

const notAllowed = (why: string) => new AppError("DOWNLOAD_NOT_ALLOWED", `Document URL is not allowed: ${why}.`);

/** Only https URLs on an allowlisted source host (or its subdomains) may be downloaded. */
export function assertAllowedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw notAllowed("malformed URL");
  }
  const insecureOk = env.ALLOW_INSECURE_SOURCES;
  if (url.protocol !== "https:" && !(insecureOk && url.protocol === "http:")) throw notAllowed("only https is permitted");
  if (url.username || url.password) throw notAllowed("credentials in URL");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const allowed = env.ALLOWED_SOURCE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) throw notAllowed(`host ${host} is not an approved source`);
  if (isIP(host) && isPrivateAddress(host) && !insecureOk) throw notAllowed("private address");
  return url;
}

/** DNS lookup used for every connection: rejects private addresses at connect time (DNS-rebinding safe). */
async function safeLookup(hostname: string): Promise<{ address: string; family: 4 | 6 }> {
  const { address, family } = await dnsLookup(hostname);
  if (isPrivateAddress(address) && !env.ALLOW_INSECURE_SOURCES) throw notAllowed("host resolves to a private address");
  return { address, family: family === 6 ? 6 : 4 };
}

function byteLimit(max: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      if (total > max) cb(new AppError("DOWNLOAD_TOO_LARGE", `Document exceeds the ${max} byte limit.`));
      else cb(null, chunk);
    },
  });
}

async function fetchStream(url: URL, timeoutMs: number, signal?: AbortSignal): Promise<AxiosResponse<Readable>> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await axios.get<Readable>(current.toString(), {
      responseType: "stream",
      maxRedirects: 0,
      timeout: timeoutMs,
      signal,
      proxy: false,
      httpAgent,
      httpsAgent,
      lookup: async (hostname: string) => {
        const r = await safeLookup(hostname);
        return [{ address: r.address, family: r.family }];
      },
      validateStatus: (s) => s >= 200 && s < 400,
      headers: { "User-Agent": env.NCAR_USER_AGENT, Accept: "*/*" },
    });
    if (res.status < 300) return res;
    res.data.destroy();
    const location = res.headers.location;
    if (typeof location !== "string") throw new AppError("DOWNLOAD_FAILED", "Source redirect without a location.");
    current = assertAllowedUrl(new URL(location, current).toString());
  }
  throw new AppError("DOWNLOAD_FAILED", "Too many redirects from the source.");
}

/**
 * Downloads an approved source file into a fresh private temp directory, runs `fn` on it, and
 * always removes the directory afterwards. The URL never influences the local file name.
 */
export async function withDownload<T>(rawUrl: string, fn: (file: DownloadedFile) => Promise<T>, opts: DownloadOptions = {}): Promise<T> {
  const url = assertAllowedUrl(rawUrl);
  const maxBytes = opts.maxBytes ?? env.MAX_DOWNLOAD_BYTES;
  const timeoutMs = opts.timeoutMs ?? env.DOWNLOAD_TIMEOUT_MS;
  // Overall deadline for connect + body: axios' timeout only measures socket inactivity, so a
  // source trickling bytes slowly would otherwise never time out.
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  const timedOut = () => new AppError("PROCESSING_TIMEOUT", "Timed out downloading the document from the source.");
  const dir = await mkdtemp(join(tmpdir(), "qanunkit-"));
  try {
    const path = join(dir, randomUUID());
    let res: AxiosResponse<Readable>;
    try {
      res = await fetchStream(url, timeoutMs, signal);
    } catch (err) {
      if (isAppError(err)) throw err;
      if (deadline.aborted || (isAxiosError(err) && (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT"))) throw timedOut();
      if (isAxiosError(err) && err.cause && isAppError(err.cause)) throw err.cause;
      throw new AppError("DOWNLOAD_FAILED", "Unable to download the document from the source.");
    }

    const declared = Number(res.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      res.data.destroy();
      throw new AppError("DOWNLOAD_TOO_LARGE", `Document exceeds the ${maxBytes} byte limit.`);
    }

    const counter = byteLimit(maxBytes);
    try {
      await pipeline(res.data, counter, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
    } catch (err) {
      if (isAppError(err)) throw err;
      if (deadline.aborted) throw timedOut();
      throw new AppError("DOWNLOAD_FAILED", "Download from the source was interrupted.");
    }

    const contentType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : null;
    const { size } = await stat(path);
    if (size === 0) throw new AppError("DOWNLOAD_FAILED", "The source returned an empty file.");
    return await fn({ path, bytes: size, contentType, finalUrl: res.config.url ?? url.toString() });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Reads only the first bytes of an approved source file (same allowlist, redirect and private-address
 * checks as a download), then closes the connection. Used to tell real files from placeholders
 * before queueing work.
 */
export async function probeFile(rawUrl: string, bytes = 16, timeoutMs = 15_000): Promise<Buffer> {
  const url = assertAllowedUrl(rawUrl);
  const signal = AbortSignal.timeout(timeoutMs);
  let res: AxiosResponse<Readable>;
  try {
    res = await fetchStream(url, timeoutMs, signal);
  } catch (err) {
    if (isAppError(err)) throw err;
    throw new AppError("DOWNLOAD_FAILED", "Unable to reach the document at the source.");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of res.data) {
      chunks.push(chunk as Buffer);
      total += (chunk as Buffer).length;
      if (total >= bytes) break;
    }
  } catch {
    throw new AppError("DOWNLOAD_FAILED", "Unable to read the document from the source.");
  } finally {
    res.data.destroy();
  }
  return Buffer.concat(chunks).subarray(0, bytes);
}
