# QanunKit API

[![CI](https://github.com/amr-abdeltawab-ahmed/qanunkit-api/actions/workflows/ci.yml/badge.svg)](https://github.com/amr-abdeltawab-ahmed/qanunkit-api/actions/workflows/ci.yml)
[![License: proprietary](https://img.shields.io/badge/license-proprietary-lightgrey)](LICENSE)

**An unofficial API for searching Saudi laws and regulations published by the National Center for Documents and Archives (NCAR), [ncar.gov.sa](https://ncar.gov.sa).** It returns metadata with links to the official source and, where the operator has permission, reads documents on demand: HTML, Word, PDF, and scanned PDF through Arabic OCR.

> [!IMPORTANT]
> This is an independent project, not affiliated with or endorsed by NCAR or any other government entity. **NCAR is the authoritative source**, and every document links to it. Extracted text is machine-generated and is not verified legal text.
>
> Version 0.1.0 is a **pre-release**. The live NCAR integration has not been independently verified, and automated tests use a local stand-in for NCAR.
>
> **Content extraction is off by default.** NCAR's terms, as last read (2023 text), allow downloading and linking but not reproducing documents on another site. Turn it on only with NCAR's authorization ([details](#ncar-integration-and-limitations)).

[Features](#features) · [Architecture](#architecture) · [Quick start](#quick-start) · [Configuration](#configuration) · [API](#api) · [Testing](#testing) · [Operations](#operations) · [Security](#security) · [Limitations](#ncar-integration-and-limitations) · [Development](#development) · [License](#license)

## Features

- **Search** with the filters of NCAR's public "Laws and Regulations" form (approval instrument, category, issuing body, number, dates, gazette issue, validity…).
- **Built-in fallback for NCAR's search.** When NCAR's search endpoint fails, as it did when last checked (2026-12-15), a metadata catalog synced from NCAR's public list (about 6,900 documents) takes over. It matches Arabic text regardless of hamza, alef, yaa and taa-marbuta forms, and ranks by relevance.
- **Document metadata:** Hijri dates with Gregorian equivalents (Umm al-Qura), validity, issuing authority, Umm al-Qura gazette issue, related documents, and links to the official files.
- **On-demand content:** small files (HTML, Word) are extracted in the request. PDFs are processed by a background worker: the request returns `202` with a job id, which you poll.
- **Arabic OCR** (OCRmyPDF + Tesseract `ara+eng`) for scanned PDFs, and for PDFs whose embedded text is unreadable legacy-font mojibake.
- **Legal structure:** articles (ordinal words, Arabic-Indic or Western digits), parts, chapters and sections, with page ranges. Nothing is invented when the structure isn't reliable.
- **No permanent text storage:** PostgreSQL holds metadata only. Extracted text lives in Redis with a TTL (brotli-compressed).
- **Defensive by default:** strict input validation, downloads from allowed hosts only, file-type checks, size and time limits, and rate limiting.

## Architecture

```
               ┌───────────── docker compose ──────────────────────────────┐
  client ──▶ api (Express) ──▶ PostgreSQL (metadata + search catalog)        │
               │      │                                                     │
               │      └──────▶ Redis ◀── worker (BullMQ)                    │
               │               queue, content cache,   ├─ PDF text (pdf.js) │
               │               rate limit, filters     ├─ OCR (OCRmyPDF)    │
               │                                       └─ catalog sync      │
               └──────────────────────────────┬─────────────────┬───────────┘
                                              ▼                 ▼
                                    ncar.gov.sa public JSON API + document files
```

| Service | Role |
|---|---|
| `api` | HTTP API: search, metadata, content, jobs. Extracts inline HTML and small Word files; never runs OCR. |
| `worker` | Background jobs: download and extract PDFs (pdf.js, or OCR), and the periodic catalog sync. Image includes the OCR toolchain. |
| `postgres` | Document metadata and the search catalog. Never document text. |
| `redis` | Job queue, temporary content cache, rate-limit counters, filter and details cache. No persistence. |
| `migrate` | One-shot `prisma migrate deploy` before api and worker start. |

**Content flow:**
1. `GET /documents/{id}/content` picks the best real version (HTML > Word > printed PDF > original scan).
2. HTML and Word are extracted in the request and return `200`.
3. A PDF is queued and returns `202` with `jobId`.
4. Poll `GET /jobs/{jobId}` until the state is `completed`.
5. Call the content URL again; it returns `200` from the cache.

## Requirements

| For | Needs |
|---|---|
| Running (Docker) | Docker Engine 24+ and Docker Compose v2.20+. About 3.5 GB RAM free for the default limits, about 4 GB disk for images. |
| Live NCAR access | **Outbound HTTPS to `ncar.gov.sa` from the host.** NCAR does not answer every network; check with `scripts/check-ncar.sh` (below). |
| Local development | Node.js 24, npm 11. For scanned PDFs: `ocrmypdf`, `tesseract-ocr`, `tesseract-ocr-ara`, `ghostscript`. |

## Quick start

### 1. Configure

```bash
git clone https://github.com/amr-abdeltawab-ahmed/qanunkit-api.git
cd qanunkit-api
cp .env.example .env
echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)" >> .env
```

The password is fixed at the first start; see [Changing the database password](#changing-the-database-password). The other settings have working defaults, listed under [Configuration](#configuration).

### 2. Check that this host can reach NCAR

```bash
sh scripts/check-ncar.sh
```

It needs only `sh` and `curl`, makes at most 5 small requests, and exits `0` when NCAR is usable. Each check is labelled `OK`, `TIMEOUT` (filtered network), `TCP-REFUSED`, `TLS-FAILURE` or `HTTP-ERROR`. The `search` line may report an error from NCAR's side (status 402); the API covers it with the catalog. If everything times out, NCAR does not serve your network, and the API cannot work there.

### 3. Start

```bash
docker compose up -d --build
docker compose ps            # migrate: Exited (0); api: healthy; worker, postgres, redis: Up
curl localhost:3000/health   # {"status":"ok","db":"up","redis":"up"}
```

### 4. Wait for the first catalog sync (3 to 4 minutes)

On first start the worker builds the search catalog from NCAR's public list (about 69 requests, rate-limited):

```bash
docker compose logs -f worker | grep catalog
# {"msg":"catalog sync completed","total":6875,"seen":6875,"pages":69,...}
```

Until it finishes, searches that need the catalog return `503 SEARCH_UNAVAILABLE`. Browsing and document details work right away.

### 5. Try it

```bash
curl -G localhost:3000/api/v1/legal/search --data-urlencode 'q=نظام العمل' -d limit=3
```

Or open **http://localhost:3000/docs** (Swagger UI), or import the [Postman collection](#swagger-and-postman).

### Everyday commands

```bash
docker compose logs -f api worker          # follow logs (JSON lines)
docker compose restart worker              # restart one service
docker compose up -d --build               # rebuild after code changes
docker compose down                        # stop (data kept in the pgdata volume)
docker compose down -v                     # stop and DELETE the database volume
```

### Development without Docker

```bash
npm ci
docker compose up -d postgres redis   # infrastructure only; add a local compose override to publish ports 5432/6379
```

Create `.env` with host-reachable URLs (with `NODE_ENV=development`, the app loads `.env` itself):

```
NODE_ENV=development
DATABASE_URL=postgresql://qanunkit:<password>@localhost:5432/qanunkit?schema=public
REDIS_URL=redis://localhost:6379
```

```bash
npx prisma migrate deploy
npm run dev            # API with reload, http://localhost:3000
npm run dev:worker     # worker with reload (OCR needs ocrmypdf + tesseract-ocr-ara on the host)
npm run typecheck
```

| npm script | Does |
|---|---|
| `dev` / `dev:worker` | run the API or worker with auto-reload (tsx) |
| `build` | `prisma generate` + compile to `dist/` |
| `start` / `start:worker` | run the compiled API or worker |
| `typecheck` | TypeScript strict check |
| `test` / `test:watch` | Vitest |
| `lint` / `format` / `format:check` | Oxlint / Prettier |
| `prisma:generate` / `prisma:migrate` | Prisma client / apply migrations |
| `fixtures` | regenerate the synthetic test documents (in a container) |

## Configuration

All settings are environment variables, validated at startup; the app refuses to start on invalid values. In Docker they come from `.env`. `DATABASE_URL` and `REDIS_URL` are set by `docker-compose.yml` from the `POSTGRES_*` values.

| Variable | Default | Description |
|---|---|---|
| **App** | | |
| `NODE_ENV` | `development` | `production` in deployments |
| `API_PORT` | `3000` | port on this machine; the API listens on `127.0.0.1` only |
| `PORT` | `3000` | port of the process when run without Docker |
| **Database** | | |
| `POSTGRES_PASSWORD` | required | password of the bundled database, applied only when the volume is first created |
| `POSTGRES_USER` / `POSTGRES_DB` | `qanunkit` / `qanunkit` | user and database name, applied at the same time |
| **HTTP** | | |
| `CORS_ORIGINS` | *(empty)* | comma-separated allowed origins, or `*` |
| `TRUST_PROXY` | `0` | number of reverse proxies in front of the API. With too few, all visitors share one rate limit; with too many, they can fake their address and escape it |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_SECONDS` | `60` / `60` | requests per client IP per window; `0` disables |
| **NCAR source** | | |
| `NCAR_BASE_URL` | `https://ncar.gov.sa` | |
| `NCAR_TIMEOUT_MS` | `15000` | per NCAR request (inactivity and total) |
| `NCAR_MAX_RPS` | `2` | politeness limit for outbound NCAR calls, per process |
| `NCAR_USER_AGENT` | `QanunKitAPI/1.0` | |
| `ALLOWED_SOURCE_HOSTS` | `ncar.gov.sa` | the only hosts files may be downloaded from (https; subdomains allowed) |
| **Search** | | |
| `SEARCH_BACKEND` | `auto` | `auto` = NCAR search with catalog fallback · `source` = NCAR only · `catalog` = catalog only |
| `CATALOG_SYNC_INTERVAL_HOURS` | `12` | catalog refresh interval in the worker; `0` disables |
| **Content** | | |
| `CONTENT_EXTRACTION_ENABLED` | `false` | enables `/content` and `/pages` |
| `METADATA_TTL_HOURS` | `24` | cache lifetime of live document details and file checks |
| `MAX_DOWNLOAD_BYTES` | `52428800` (50 MB) | largest file accepted |
| `DOWNLOAD_TIMEOUT_MS` | `60000` | total time per download |
| `INLINE_MAX_BYTES` | `5242880` (5 MB) | Word files up to this size are extracted in the request |
| `CONTENT_CACHE_TTL_SECONDS` | `86400` | lifetime of cached extraction results; `0` disables the cache |
| `JOB_RESULT_TTL_SECONDS` | `3600` | how long finished jobs stay queryable |
| **Worker / OCR** | | |
| `OCR_CONCURRENCY` | `1` | parallel extraction jobs per worker (about 300 MB RAM each for OCR) |
| `MAX_QUEUED_JOBS` | `100` | backlog cap; beyond it new extractions get `503 QUEUE_BUSY` |
| `OCR_LANGUAGES` | `ara+eng` | Tesseract languages |
| `OCR_TIMEOUT_MS` / `JOB_TIMEOUT_MS` | `600000` / `900000` | OCR and whole-job time limits |
| `OCR_MIN_CHARS_PER_PAGE` | `40` | below this, a PDF counts as scanned |

Resource limits are set directly in `docker-compose.yml`: api 512 MB / 1 CPU, worker 2 GB / 2 CPUs, postgres 512 MB, redis 768 MB (Redis `maxmemory 512mb`).

## API

Base path: `/api/v1/legal`. Responses:

```json
{ "success": true, "data": … }
{ "success": false, "error": { "code": "DOCUMENT_NOT_FOUND", "message": "…", "details": [] } }
```

| Method | Path | Description |
|---|---|---|
| GET | `/health` | API, database and Redis status (`503` when degraded) |
| GET | `/api/v1/legal/search` | search or browse; results get stable internal UUIDs |
| GET | `/api/v1/legal/filters` | valid ids and labels for the filters (from NCAR, cached 24 h) |
| GET | `/api/v1/legal/documents/{id}` | document metadata and official links |
| GET | `/api/v1/legal/documents/{id}/content` | extracted text, pages and structure (`200`, or `202` + job) |
| GET | `/api/v1/legal/documents/{id}/pages/{page}` | one page of a PDF |
| GET | `/api/v1/legal/jobs/{jobId}` | background job status |

### Search

```bash
# text (all words, any order, Arabic-normalized, ranked by relevance)
curl -G localhost:3000/api/v1/legal/search --data-urlencode 'q=نظام الشركات'
# number, exact or partial; Arabic-Indic digits work too
curl -G localhost:3000/api/v1/legal/search --data-urlencode 'number=م/51'
# Royal Decrees (approvalToolId=2), in force, approved in 2022, newest first
curl -G localhost:3000/api/v1/legal/search -d approvalToolId=2 -d validity=valid \
     -d approvedFrom=2022-01-01 -d approvedTo=2022-12-31 -d sort=approveDate
# browse everything, newest first
curl -G localhost:3000/api/v1/legal/search -d page=1 -d limit=20
```

| Param | Meaning | Catalog fallback |
|---|---|---|
| `q` | words in the title or subject | ✅ |
| `number`, `numberMatch=exact\|partial` | document number, e.g. `م/51`, `75288` | ✅ |
| `approvalToolId` | approval instrument (Royal Order, Royal Decree, Council of Ministers decision…; ids from `/filters`) | ✅ |
| `approvedOn`, `approvedFrom`, `approvedTo` | **Gregorian** `YYYY-MM-DD`; Hijri dates are rejected | ✅ |
| `validity=valid\|not_valid` | سارية / غير سارية | ✅ |
| `categoryId`, `issuingOrgId`, `generalCategoryIds`, `particularCategoryIds`, `alphabeticalTopicId`, `gazetteIssue`, `gazetteDate`, `printed`, `translated` | NCAR classification filters | ❌ `422 UNSUPPORTED_FILTER` while NCAR's search is down |
| `page`, `limit` (1–50, default 10) | paging | ✅ |
| `sort=relevance\|approveDate\|addedOn`, `order=asc\|desc` | default: relevance when `q` is given, otherwise newest approval first | ✅ |

Unknown parameters are rejected (`400 INVALID_SEARCH_FILTERS`), never silently ignored. Each response states who answered:

```json
"backend": { "type": "catalog", "syncedAt": "2026-12-15T16:52:51.507Z", "documents": 6875 }
```

### Document and content

```bash
ID=<id from a search result>
curl localhost:3000/api/v1/legal/documents/$ID               # metadata + availableContent + files
curl localhost:3000/api/v1/legal/documents/$ID/content       # 200 (html/word) or 202 (pdf)
curl localhost:3000/api/v1/legal/jobs/$ID.original           # poll until "completed"
curl localhost:3000/api/v1/legal/documents/$ID/content       # now 200
curl localhost:3000/api/v1/legal/documents/$ID/pages/2       # one page (PDF only)
```

`?source=html|word|printed|original|translated` picks a version; by default the first **real** one is used. NCAR sometimes lists versions it doesn't have and serves its logo for them; these are detected and skipped, or reported as `404 NO_DOCUMENT_FILE` when requested explicitly. `?structure=false` omits the article structure.

Content response (abridged):

```json
{
  "documentId": "…", "title": "نظام العمل لعام 1426هـ",
  "source": { "code": "ncar", "documentUrl": "https://ncar.gov.sa/document-details/…", "fileUrl": null, "kind": "html" },
  "format": "html", "method": "html", "ocr": false, "confidence": null,
  "warnings": ["Machine-extracted text. The authoritative version is the source document at the linked URL."],
  "pageCount": null, "pages": null,
  "structure": { "detected": true, "headings": [ { "type": "chapter", "number": 1, "label": "الفصل الأول: التعريفات" } ],
                 "articles": [ { "number": 1, "label": "المادة الأولى", "chapter": "الفصل الأول: التعريفات — التعريفات", "text": "يسمى هذا النظام نظام العمل.", "page": null } ] },
  "text": "…", "extractedAt": "…", "cached": false
}
```

`method` is `html`, `docx`, `pdf_text` or `ocr`. For OCR, `warnings` says the text is unverified and why OCR was used (scanned, or an unreadable legacy-font text layer).

### Errors

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_SEARCH_FILTERS` |
| 403 | `CONTENT_DISABLED` |
| 404 | `ROUTE_NOT_FOUND`, `DOCUMENT_NOT_FOUND`, `NO_DOCUMENT_FILE`, `PAGE_NOT_FOUND`, `JOB_NOT_FOUND` |
| 413 / 415 | `DOWNLOAD_TOO_LARGE` / `UNSUPPORTED_FORMAT` |
| 422 | `PAGES_NOT_SUPPORTED`, `UNSUPPORTED_FILTER` |
| 429 | `RATE_LIMITED` |
| 500 | `INTERNAL_ERROR`, `DOCUMENT_EXTRACTION_FAILED`, `OCR_FAILED` |
| 502 | `SOURCE_RESPONSE_INVALID`, `DOWNLOAD_FAILED`, `DOWNLOAD_NOT_ALLOWED` |
| 503 | `SOURCE_UNAVAILABLE`, `SEARCH_UNAVAILABLE`, `QUEUE_UNAVAILABLE`, `QUEUE_BUSY` |
| 504 | `PROCESSING_TIMEOUT` |

### Swagger and Postman

- **Swagger UI:** http://localhost:3000/docs. **OpenAPI 3.1:** http://localhost:3000/openapi.json, which you can import into any client or code generator.
- **Postman:** import `postman/QanunKit.postman_collection.json` and `postman/QanunKit.local.postman_environment.json` (sets `baseUrl`).
  - Run **Search → Search by text** first: it saves `documentId` for the Documents requests.
  - A `202` content response saves `jobId` for **Jobs → Get job status**.
  - Every request has a description and built-in tests.

Run the collection headless (for example in CI):

```bash
docker run --rm --network host -v "$PWD/postman:/etc/newman:ro" postman/newman:6-alpine \
  run QanunKit.postman_collection.json -e QanunKit.local.postman_environment.json
```

## Testing

```bash
docker compose --profile test run --rm test      # full suite in Docker (unit + integration + OCR)
npm ci && npx vitest run test/unit               # unit tests on the host, no infrastructure needed
```

The Docker test run uses its own database (`qanunkit_test`) and Redis DB 1, so it never touches your data. Automated tests never call NCAR: a local fake NCAR replays archived real responses, including NCAR's real failure modes (the 402 search error, logo placeholders, slow responses).

| Category | What it proves | How to run |
|---|---|---|
| **Verified (local)** | the code, against synthetic Arabic PDF, scan, DOCX and HTML documents and a fake NCAR | default run |
| **Archived-source** | behaviour on NCAR responses and real NCAR files from the Internet Archive | default run; real files after `node scripts/fetch-real-samples.mjs` |
| **Live-source** | today's ncar.gov.sa still matches | `LIVE_NCAR=1 docker compose --profile test run --rm test npx vitest run test/live` |
| **Requires authorization** | the content pipeline on a live document | add `LIVE_NCAR_CONTENT=1`. A pass doesn't mean serving content is permitted. |

Test documents are synthetic and regenerated with `npm run fixtures`. Real NCAR files are never committed: `test/fixtures/real-samples.json` lists URL + SHA-256, and the fetch script downloads them locally.

## Operations

- **Logs:** JSON lines on stdout, rotated by Docker (5 × 10 MB per container). Watch for `ncar response did not match expected shape` (NCAR changed its API) and `catalog sync failed`.
- **Scaling OCR:** raise `OCR_CONCURRENCY` and the worker's `mem_limit` in `docker-compose.yml` together (about 300 MB per concurrent OCR job), or run more workers: `docker compose up -d --scale worker=2`.
- **Measured costs** (live NCAR documents): HTML law with 245 articles in 0.65 s; scanned 2-page decision OCRed in 20 s; 25-page printed law (legacy-font text layer) OCRed in 201 s; worker peak about 300 MB.
- **Catalog:** refreshed every `CATALOG_SYNC_INTERVAL_HOURS` and at worker start when stale. To force a refresh, run `docker compose restart worker` after the interval has passed, or temporarily set `CATALOG_SYNC_INTERVAL_HOURS=1`.
- **Redis** holds only cache and transient jobs (no persistence, no backup needed). **PostgreSQL** holds metadata and the catalog; back up the `pgdata` volume, e.g. `docker compose exec postgres pg_dump -U qanunkit qanunkit > backup.sql`.
- **Upgrading:** `docker compose up -d --build`. The `migrate` service applies new database migrations before api and worker start.

### Changing the database password

`POSTGRES_PASSWORD` is applied **only when the `pgdata` volume is first created**. If you change it later, `migrate` fails with `P1000: Authentication failed`. Either update the password inside the database to match `.env`:

```bash
docker compose exec -T postgres sh -c 'echo "ALTER USER \"$POSTGRES_USER\" PASSWORD :'"'"'pw'"'"';" | psql -v pw="$POSTGRES_PASSWORD" -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
docker compose up -d
```

or, on a disposable dev setup, recreate the volume: `docker compose down -v && docker compose up -d` (deletes all metadata; the catalog re-syncs).

### Deployment checklist

- [ ] `sh scripts/check-ncar.sh` passes from the server (except the known `search` 402)
- [ ] `.env`: strong `POSTGRES_PASSWORD`, `NODE_ENV=production`, real `CORS_ORIGINS`
- [ ] reverse proxy with HTTPS in front of `API_PORT`; `TRUST_PROXY=1`
- [ ] `CONTENT_EXTRACTION_ENABLED` decided (keep `false` without NCAR authorization)
- [ ] `/health` is ok; `catalog sync completed` appears in the worker log
- [ ] database backups scheduled; log collection set up

## Security

To report a vulnerability, follow the [security policy](SECURITY.md).

- All inputs are validated with zod (strict). No endpoint accepts a URL.
- Downloads: https only, from `ALLOWED_SOURCE_HOSTS`, with the host re-checked on every redirect. Private and loopback addresses are rejected at DNS-lookup time, which also blocks DNS rebinding. Size is capped while streaming; there's a total time limit and an idle limit.
- Files are identified by magic bytes, not names or headers. They go into random-named private temp directories that are always deleted. Nothing downloaded is executed; OCR runs via `execFile` without a shell.
- helmet headers, explicit CORS, per-IP rate limiting, a 10 KB body limit, and generic 500 messages (internals are logged, never returned).
- Containers run as a non-root user, with an init process (no zombie OCR processes) and memory and CPU limits. PostgreSQL and Redis are not published to the host, and the API listens on `127.0.0.1` only.
- No personal data is stored. Secrets live only in `.env`, which is git- and docker-ignored.

## NCAR integration and limitations

1. **No official API.** The provider uses only the anonymous JSON endpoints that ncar.gov.sa's own public pages call. It never uses logins, tokens, CAPTCHA bypasses or admin routes. Responses are schema-validated, so a change fails loudly (`502 SOURCE_RESPONSE_INVALID`) instead of producing wrong data.
2. **NCAR's search endpoint returned an error for every anonymous search** when last checked (2026-12-15). The catalog fallback covers text, number, approval instrument, dates and validity. Classification filters need NCAR's search and return `422 UNSUPPORTED_FILTER` until it works again; `SEARCH_BACKEND=auto` switches back to it automatically.
3. **Network access.** NCAR does not answer connections from every network. Run `scripts/check-ncar.sh` on your server first.
4. **Terms of use.** The last text available to this project (2023) allows copying, downloading and linking, but forbids reproducing documents "on another site". **Serving extracted content to third parties needs NCAR's written authorization**, which is why extraction is off by default. Read the current terms before you run the API.
5. **OCR quality.** On real scans, Arabic words are mostly right, but **numbers and dates are unreliable**. Document numbers and dates in the API always come from NCAR metadata, never from OCR. Article detection on OCR text can miss some articles; `confidence` is `null` because OCRmyPDF doesn't report one.
6. **NCAR data quirks:**
   - Ids are randomized per response, so documents are identified by a fingerprint of number, Hijri date and title.
   - Listed file versions may be logo placeholders; they're detected and skipped.
   - Older "printed" PDFs can have unreadable legacy-font text layers (seen on the Flag Law); they're detected and OCRed.
7. **Not exposed:** government-only filters and `alphabeticalCategoryId`. Searching inside document text isn't offered, because it would require permanently indexing NCAR's content.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `migrate` exits with `P1000: Authentication failed` | `POSTGRES_PASSWORD` changed after the volume was created; see [Changing the database password](#changing-the-database-password) |
| Search returns `503 SEARCH_UNAVAILABLE` | NCAR's search failed and the catalog isn't built yet; wait for `catalog sync completed` in the worker log, and check NCAR access |
| Everything NCAR-related returns `503 SOURCE_UNAVAILABLE` after about 15 s | this host can't reach NCAR; run `sh scripts/check-ncar.sh` |
| `422 UNSUPPORTED_FILTER` | that filter needs NCAR's search, which is down; use the catalog-supported filters |
| `/content` returns `403 CONTENT_DISABLED` | set `CONTENT_EXTRACTION_ENABLED=true` (only if authorized), then `docker compose up -d` |
| `/content` returns `404 NO_DOCUMENT_FILE` | NCAR has no real file for that version (it serves its logo); try without `?source=` |
| Content stays `202` / job `waiting` | is the worker running? `docker compose logs worker` |
| `503 QUEUE_BUSY` | more than `MAX_QUEUED_JOBS` extractions waiting; retry later or add workers |
| OCR text has wrong numbers | known Tesseract weakness with Arabic digits; rely on the metadata fields and the NCAR original |

## Development

```
src/
  app.ts, server.ts, openapi.ts      Express app, entry point, OpenAPI document
  config/env.ts                      validated configuration
  lib/                               errors, logger, prisma, redis, http agents, Arabic & Hijri helpers
  middleware/                        error handler, rate limiter
  modules/legal/                     routes, controller, service, schemas, repository, catalog sync
  modules/sources/ncar/              NCAR provider, response schemas, mapper
  modules/documents/                 download (SSRF-safe), detection, extractors (pdf, ocr, docx, html),
                                     structure detection, content cache
  queues/, workers/                  BullMQ queues and the worker process
prisma/                              schema and migrations
test/                                unit, integration, samples, live tests, fixtures, fake NCAR server
postman/                             Postman collection and environment
scripts/                             check-ncar.sh, fetch-real-samples.mjs, fixture generator
```

GitHub Actions runs the linter, format check, type check, the full test suite in Docker, a start of the whole stack, a dependency audit and a secret scan on every pull request, and weekly. CI never calls NCAR.

## License

Copyright © 2026 Amr Abdeltawab. All rights reserved. The code is public for viewing and evaluation; this is not open-source software. Any other use, including building on it or running it as a service, needs written permission. See [LICENSE](LICENSE). Documents and metadata from NCAR are not covered and remain subject to NCAR's terms.

## Author

[Amr Abdeltawab](https://github.com/amr-abdeltawab-ahmed) · [amrabdeltawab.com](https://www.amrabdeltawab.com)
