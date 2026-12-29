import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fixturePath, loadJson, type NcarEnvelope } from "./fixtures.js";

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

export interface FakeNcar {
  url: string;
  requests: RecordedRequest[];
  /** Overrides applied to the details response (e.g. which files exist, inline HTML). */
  details: Record<string, unknown>;
  /** Artificial latency before every non-trickle response. */
  setDelay(ms: number): void;
  /** Make document-search answer like live NCAR on 2026-12-15 (status 0, message 402). */
  setSearchBroken(broken: boolean): void;
  close(): Promise<void>;
}

const API = "/api/index.php/api/";

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

/**
 * Local stand-in for ncar.gov.sa serving archived real API responses and generated documents.
 * Automated tests never call the real NCAR.
 */
export async function startFakeNcar(): Promise<FakeNcar> {
  const requests: RecordedRequest[] = [];
  const details: Record<string, unknown> = {};
  let base = "";
  let delayMs = 0;
  let searchBroken = false;

  const server: Server = createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    const body = await readBody(req).catch(() => undefined);
    requests.push({ method: req.method ?? "GET", path, body });
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    };

    if (path === "/files/trickle") {
      // Valid start, then one byte every 200 ms: alive but never finishing in time.
      res.writeHead(200, { "content-type": "application/pdf" });
      res.write("%PDF-1.4\n");
      const timer = setInterval(() => res.write(" "), 200);
      res.on("close", () => clearInterval(timer));
      return;
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (path.startsWith(API)) {
      const route = path.slice(API.length);
      if (route.startsWith("documents/document-search/") && req.method === "POST") {
        if (searchBroken)
          return json({ data: [{}], status: 0, messages: [402, "An error occurred, try again.", "An error occurred, try again.", {}], dataLength: "" });
        return json(loadJson("ncar/list.json"));
      }
      if (route.startsWith("documents/list/")) return json(loadJson("ncar/list.json"));
      if (route === "documents/search-list-data") return json(loadJson("ncar/search-list-data.json"));
      // Like live NCAR since 2026: these lists answer POST only (GET → 405).
      const lists: Record<string, string> = {
        "documents/all_release_orgnizations/": "ncar/release-orgs.json",
        "documents/all_general_category/": "ncar/general-categories.json",
        "documents/all_particular_category/": "ncar/particular-categories.json",
      };
      const list = Object.entries(lists).find(([prefix]) => route.startsWith(prefix));
      if (list) return req.method === "POST" ? json(loadJson(list[1])) : json({ message: "The GET method is not supported for this route." }, 405);
      if (route.startsWith("documents/document/")) {
        const doc = loadJson<NcarEnvelope<Record<string, unknown>>>("ncar/details.json");
        const files = Object.fromEntries(Object.entries(details).map(([k, v]) => [k, typeof v === "string" && v.startsWith("/") ? `${base}${v}` : v]));
        return json({ ...doc, data: { ...doc.data, ...files } });
      }
      return json({ status: 0, messages: ["not found"] }, 404);
    }

    if (path === "/files/redirect-external") {
      res.writeHead(302, { location: "https://evil.example.com/x.pdf" }).end();
      return;
    }
    if (path === "/files/redirect-ok") {
      res.writeHead(302, { location: "/files/text-ar.pdf" }).end();
      return;
    }
    if (path === "/files/huge") {
      res.writeHead(200, { "content-type": "application/pdf" });
      const chunk = Buffer.alloc(64 * 1024, 0x20);
      for (let i = 0; i < 64; i++) res.write(chunk); // 4 MiB, no content-length
      res.end();
      return;
    }
    if (path === "/files/declared-huge") {
      res.writeHead(200, { "content-type": "application/pdf", "content-length": String(1024 * 1024 * 1024) }).end("%PDF-");
      return;
    }
    if (path === "/files/ncar-logo") {
      // What live NCAR returns for versions it does not have: its logo, as a PNG (200 OK).
      res
        .writeHead(200, { "content-type": "image/png" })
        .end(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2048)]));
      return;
    }
    const file = /^\/files\/([\w.-]+)$/.exec(path)?.[1];
    if (file) {
      try {
        const data = readFileSync(fixturePath(`docs/${file}`));
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": data.length }).end(data);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base,
    requests,
    details,
    setDelay: (ms) => {
      delayMs = ms;
    },
    setSearchBroken: (broken) => {
      searchBroken = broken;
    },
    close: () => {
      server.closeAllConnections(); // keep-alive sockets would otherwise hold close() open
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}
