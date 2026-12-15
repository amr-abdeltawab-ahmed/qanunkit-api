-- Metadata catalog used as the search fallback (titles, numbers, dates only; no document text).
ALTER TABLE "legal_sources" ADD COLUMN "catalog_synced_at" TIMESTAMP(3),
ADD COLUMN "catalog_total" INTEGER;

ALTER TABLE "legal_documents" ADD COLUMN "number_key" TEXT,
ADD COLUMN "search_key" TEXT;

CREATE INDEX "legal_documents_number_key_idx" ON "legal_documents"("number_key");
