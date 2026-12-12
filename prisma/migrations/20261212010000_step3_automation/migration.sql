-- CreateEnum
CREATE TYPE "ReviewTaskStatus" AS ENUM ('pending_review', 'approved', 'rejected');

-- CreateTable
CREATE TABLE "EmailConnection" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "connectionType" TEXT NOT NULL DEFAULT 'gmail_oauth',
    "accountEmail" TEXT NOT NULL,
    "forwardingAddress" TEXT,
    "status" "IntegrationStatus" NOT NULL DEFAULT 'mock_ready',
    "historyCursor" TEXT,
    "watchExpiresAt" TIMESTAMPTZ(6),
    "lastSyncAt" TIMESTAMPTZ(6),
    "lastError" TEXT,
    "allowedSenders" JSONB NOT NULL DEFAULT '[]',
    "encryptedTokens" JSONB,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "EmailConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailMessage" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "emailConnectionId" UUID NOT NULL,
    "externalMessageId" TEXT NOT NULL,
    "channel" "IngestionSourceChannel" NOT NULL DEFAULT 'email_forwarding',
    "fromAddress" TEXT NOT NULL,
    "toAddress" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "sanitizedBodyText" TEXT NOT NULL,
    "receivedAtUtc" TIMESTAMPTZ(6) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailAttachment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "emailMessageId" UUID NOT NULL,
    "documentVersionId" UUID,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256Hash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierEmailRule" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "senderPattern" TEXT NOT NULL,
    "supplierId" UUID,
    "locationId" UUID,
    "documentType" TEXT NOT NULL DEFAULT 'general_document',
    "status" "RecordStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierEmailRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtractionRun" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "documentVersionId" UUID NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "providerName" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "isMock" BOOLEAN NOT NULL DEFAULT true,
    "documentType" TEXT NOT NULL,
    "extractedPayload" JSONB NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "validationErrors" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExtractionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewTask" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "documentVersionId" UUID NOT NULL,
    "extractionRunId" UUID NOT NULL,
    "targetModuleKey" TEXT NOT NULL DEFAULT 'document',
    "status" "ReviewTaskStatus" NOT NULL DEFAULT 'pending_review',
    "proposedData" JSONB NOT NULL,
    "approvedData" JSONB,
    "postedTargetType" TEXT,
    "postedTargetId" TEXT,
    "reviewedByUserId" UUID,
    "reviewNotes" TEXT,
    "reviewedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ReviewTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReviewCorrection" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "reviewTaskId" UUID NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "originalValue" JSONB,
    "correctedValue" JSONB,
    "correctedByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewCorrection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelUsage" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "providerName" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "isMock" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleExecutionLog" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "workflowId" UUID NOT NULL,
    "triggerEvent" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "actionResult" JSONB NOT NULL DEFAULT '{}',
    "executedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuleExecutionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvaluationSample" (
    "id" UUID NOT NULL,
    "organizationId" UUID,
    "name" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "inputText" TEXT NOT NULL,
    "expectedFields" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailConnection_organizationId_status_idx" ON "EmailConnection"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "EmailConnection_id_organizationId_key" ON "EmailConnection"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailMessage_organizationId_externalMessageId_key" ON "EmailMessage"("organizationId", "externalMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailMessage_id_organizationId_key" ON "EmailMessage"("id", "organizationId");

-- CreateIndex
CREATE INDEX "EmailAttachment_organizationId_sha256Hash_idx" ON "EmailAttachment"("organizationId", "sha256Hash");

-- CreateIndex
CREATE INDEX "SupplierEmailRule_organizationId_status_idx" ON "SupplierEmailRule"("organizationId", "status");

-- CreateIndex
CREATE INDEX "ExtractionRun_organizationId_documentVersionId_createdAt_idx" ON "ExtractionRun"("organizationId", "documentVersionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExtractionRun_id_organizationId_key" ON "ExtractionRun"("id", "organizationId");

-- CreateIndex
CREATE INDEX "ReviewTask_organizationId_status_createdAt_idx" ON "ReviewTask"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReviewTask_id_organizationId_key" ON "ReviewTask"("id", "organizationId");

-- CreateIndex
CREATE INDEX "ReviewCorrection_organizationId_reviewTaskId_idx" ON "ReviewCorrection"("organizationId", "reviewTaskId");

-- CreateIndex
CREATE INDEX "ModelUsage_organizationId_createdAt_idx" ON "ModelUsage"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "RuleExecutionLog_organizationId_workflowId_executedAt_idx" ON "RuleExecutionLog"("organizationId", "workflowId", "executedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RuleExecutionLog_organizationId_idempotencyKey_key" ON "RuleExecutionLog"("organizationId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "EmailConnection" ADD CONSTRAINT "EmailConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_emailConnectionId_organizationId_fkey" FOREIGN KEY ("emailConnectionId", "organizationId") REFERENCES "EmailConnection"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailAttachment" ADD CONSTRAINT "EmailAttachment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailAttachment" ADD CONSTRAINT "EmailAttachment_emailMessageId_organizationId_fkey" FOREIGN KEY ("emailMessageId", "organizationId") REFERENCES "EmailMessage"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierEmailRule" ADD CONSTRAINT "SupplierEmailRule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractionRun" ADD CONSTRAINT "ExtractionRun_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractionRun" ADD CONSTRAINT "ExtractionRun_documentVersionId_organizationId_fkey" FOREIGN KEY ("documentVersionId", "organizationId") REFERENCES "DocumentVersion"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_documentVersionId_organizationId_fkey" FOREIGN KEY ("documentVersionId", "organizationId") REFERENCES "DocumentVersion"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewTask" ADD CONSTRAINT "ReviewTask_extractionRunId_organizationId_fkey" FOREIGN KEY ("extractionRunId", "organizationId") REFERENCES "ExtractionRun"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewCorrection" ADD CONSTRAINT "ReviewCorrection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewCorrection" ADD CONSTRAINT "ReviewCorrection_reviewTaskId_organizationId_fkey" FOREIGN KEY ("reviewTaskId", "organizationId") REFERENCES "ReviewTask"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelUsage" ADD CONSTRAINT "ModelUsage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleExecutionLog" ADD CONSTRAINT "RuleExecutionLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationSample" ADD CONSTRAINT "EvaluationSample_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
