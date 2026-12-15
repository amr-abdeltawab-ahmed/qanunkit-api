-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('valid', 'not_valid', 'unknown');

-- CreateTable
CREATE TABLE "legal_sources" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "base_url" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "legal_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_documents" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "external_ref" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "title_en" TEXT,
    "document_number" TEXT,
    "document_category" TEXT[],
    "approval_tools" JSONB NOT NULL,
    "issuing_authority" TEXT,
    "status" "DocumentStatus" NOT NULL DEFAULT 'unknown',
    "status_label" TEXT,
    "hijri_date" TEXT,
    "publication_date" DATE,
    "gazette_issue" TEXT,
    "document_url" TEXT NOT NULL,
    "file_type" TEXT,
    "files" JSONB,
    "last_verified_at" TIMESTAMP(3) NOT NULL,
    "details_fetched_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "legal_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "legal_sources_code_key" ON "legal_sources"("code");

-- CreateIndex
CREATE UNIQUE INDEX "legal_documents_fingerprint_key" ON "legal_documents"("fingerprint");

-- CreateIndex
CREATE INDEX "legal_documents_source_id_document_number_idx" ON "legal_documents"("source_id", "document_number");

-- CreateIndex
CREATE INDEX "legal_documents_publication_date_idx" ON "legal_documents"("publication_date");

-- AddForeignKey
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "legal_sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
