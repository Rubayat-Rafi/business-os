-- CreateTable: dedicated detailed OCR scanner & extracted records store
CREATE TABLE "OcrRecord" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID,
    "documentId" UUID,
    "documentVersionId" UUID,
    "createdByUserId" UUID NOT NULL,
    "reviewedByUserId" UUID,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_review',
    "documentKind" TEXT NOT NULL DEFAULT 'general_document',
    "saveDestination" TEXT,
    "postedTargetType" TEXT,
    "postedTargetId" TEXT,
    "readMethod" TEXT NOT NULL DEFAULT 'pdf_ocr',
    "ocrConfidence" INTEGER,
    "pageCount" INTEGER NOT NULL DEFAULT 1,
    "vendor" TEXT,
    "referenceNumber" TEXT,
    "documentDate" TEXT,
    "dueDate" TEXT,
    "subtotal" DECIMAL(18,4),
    "tax" DECIMAL(18,4),
    "total" DECIMAL(18,4),
    "extractedFields" JSONB NOT NULL DEFAULT '[]',
    "lineItems" JSONB NOT NULL DEFAULT '[]',
    "detectedTables" JSONB NOT NULL DEFAULT '[]',
    "pageReadings" JSONB NOT NULL DEFAULT '[]',
    "rawText" TEXT NOT NULL DEFAULT '',
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "notes" TEXT,
    "wasEdited" BOOLEAN NOT NULL DEFAULT false,
    "approvedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OcrRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OcrRecord_organizationId_status_createdAt_idx" ON "OcrRecord"("organizationId", "status", "createdAt");
CREATE INDEX "OcrRecord_organizationId_locationId_createdAt_idx" ON "OcrRecord"("organizationId", "locationId", "createdAt");
CREATE UNIQUE INDEX "OcrRecord_id_organizationId_key" ON "OcrRecord"("id", "organizationId");

ALTER TABLE "OcrRecord" ADD CONSTRAINT "OcrRecord_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OcrRecord" ADD CONSTRAINT "OcrRecord_locationId_organizationId_fkey"
    FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "OcrRecord" ADD CONSTRAINT "OcrRecord_documentId_organizationId_fkey"
    FOREIGN KEY ("documentId", "organizationId") REFERENCES "Document"("id", "organizationId") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OcrRecord" ADD CONSTRAINT "OcrRecord_documentVersionId_organizationId_fkey"
    FOREIGN KEY ("documentVersionId", "organizationId") REFERENCES "DocumentVersion"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "OcrRecord" ADD CONSTRAINT "OcrRecord_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OcrRecord" ADD CONSTRAINT "OcrRecord_reviewedByUserId_fkey"
    FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
