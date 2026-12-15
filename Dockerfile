# syntax=docker/dockerfile:1

# ---------- base ----------
FROM node:24-bookworm-slim AS base
WORKDIR /app

# ---------- dependencies (incl. dev, for build/test/migrate) ----------
FROM base AS deps
# OpenSSL is needed by the Prisma schema engine (migrations); runtime uses the pg driver adapter.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund

# ---------- build ----------
FROM deps AS build
COPY tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npm run build

# ---------- production dependencies only ----------
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---------- OCR toolchain (worker + tests only; the API image stays small) ----------
FROM base AS ocr
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ocrmypdf tesseract-ocr tesseract-ocr-ara tesseract-ocr-eng tesseract-ocr-osd ghostscript \
 && rm -rf /var/lib/apt/lists/*

# ---------- API ----------
FROM base AS api
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]

# ---------- worker ----------
FROM ocr AS worker
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
CMD ["node", "dist/workers/document.worker.js"]

# ---------- tests (dev deps + OCR toolchain) ----------
FROM ocr AS test
ENV NODE_ENV=test
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
CMD ["npx", "vitest", "run"]
