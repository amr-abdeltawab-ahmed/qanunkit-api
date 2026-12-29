# syntax=docker/dockerfile:1

# ---------- base ----------
# Alpine ships fixed Pillow and libxml2 packages for the OCR tools; Debian 13 does not yet.
FROM node:24-alpine3.25 AS base
# Security fixes published after the base image was built.
RUN apk upgrade --no-cache
WORKDIR /app

# ---------- dependencies (incl. dev, for build/test/migrate) ----------
FROM base AS deps
# OpenSSL is needed by the Prisma schema engine (migrations); runtime uses the pg driver adapter.
RUN apk add --no-cache openssl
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
# @prisma/client pulls in the Prisma CLI and TypeScript as optional peers. The running services never use them.
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && cd node_modules \
 && rm -rf prisma typescript @typescript @electric-sql effect elkjs \
      @prisma/config @prisma/dev @prisma/engines @prisma/engines-version @prisma/fetch-engine \
      @prisma/get-platform @prisma/query-plan-executor @prisma/streams-local @prisma/studio-core

# ---------- OCR toolchain (worker + tests only; the API image stays small) ----------
FROM base AS ocr
RUN apk add --no-cache \
      ocrmypdf ghostscript tesseract-ocr \
      tesseract-ocr-data-eng tesseract-ocr-data-osd
# Tesseract's most accurate Arabic model; Alpine packages a smaller one that misses more words.
ADD --chmod=644 --checksum=sha256:ab9d157d8e38ca00e7e39c7d5363a5239e053f5b0dbdb3167dde9d8124335896 \
  https://github.com/tesseract-ocr/tessdata_best/raw/4.1.0/ara.traineddata /usr/share/tessdata/

# ---------- API ----------
FROM base AS api
ENV NODE_ENV=production
# npm and yarn are not needed at run time and carry their own vulnerable dependencies.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn*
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
# npm and yarn are not needed at run time and carry their own vulnerable dependencies.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn*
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
