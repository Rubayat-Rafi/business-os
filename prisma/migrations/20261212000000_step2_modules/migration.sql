-- CreateEnum
CREATE TYPE "ObligationType" AS ENUM ('license_renewal', 'utility_bill', 'insurance', 'permit', 'lease', 'tax_filing', 'other');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('scheduled', 'sent', 'canceled', 'snoozed');

-- CreateEnum
CREATE TYPE "FuelPricingBasis" AS ENUM ('delivery_date', 'loading_date', 'rack_time', 'fixed_contract');

-- CreateEnum
CREATE TYPE "FuelAuditStatus" AS ENUM ('awaiting_delivery', 'awaiting_price', 'awaiting_invoice', 'needs_review', 'matched', 'flagged_unverified', 'discrepancy_verified', 'disputed', 'credit_requested', 'resolved', 'credit_received');

-- CreateEnum
CREATE TYPE "InventoryMovementType" AS ENUM ('opening_balance', 'confirmed_receipt', 'pos_sale', 'pos_return', 'transfer_in', 'transfer_out', 'physical_count_adjustment', 'shrinkage_damage', 'compensating_correction');

-- CreateEnum
CREATE TYPE "ImportBatchStatus" AS ENUM ('previewed', 'committed', 'failed');

-- CreateEnum
CREATE TYPE "AttendanceEventType" AS ENUM ('clock_in', 'clock_out', 'break_start', 'break_end');

-- CreateEnum
CREATE TYPE "TimesheetStatus" AS ENUM ('open', 'submitted', 'approved', 'exported');

-- CreateEnum
CREATE TYPE "TaskSeverity" AS ENUM ('high', 'medium', 'low');

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('open', 'in_progress', 'resolved', 'dismissed');

-- DropForeignKey
ALTER TABLE "IntegrationConnection" DROP CONSTRAINT "IntegrationConnection_locationId_organizationId_fkey";

-- CreateTable
CREATE TABLE "Obligation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "locationId" UUID,
    "obligationType" "ObligationType" NOT NULL DEFAULT 'other',
    "title" TEXT NOT NULL,
    "periodLabel" TEXT,
    "dueDate" TIMESTAMPTZ(6),
    "expiryDate" TIMESTAMPTZ(6),
    "amount" DECIMAL(18,4),
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "DocumentStatus" NOT NULL DEFAULT 'draft',
    "assignedUserId" UUID,
    "reminderOffsetsDays" JSONB NOT NULL DEFAULT '[90,60,30,15,7,1]',
    "snoozedUntil" TIMESTAMPTZ(6),
    "proofDocumentId" UUID,
    "notes" TEXT,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Obligation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ObligationEvent" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "obligationId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "note" TEXT,
    "proofDocumentId" UUID,
    "actorUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ObligationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "obligationId" UUID NOT NULL,
    "offsetDays" INTEGER NOT NULL,
    "scheduledForUtc" TIMESTAMPTZ(6) NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'in_app',
    "dedupeKey" TEXT NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'scheduled',
    "sentAt" TIMESTAMPTZ(6),
    "canceledReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierAccount" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "locationId" UUID,
    "accountNumber" TEXT NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "SupplierAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierContract" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "contractCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMPTZ(6) NOT NULL,
    "effectiveTo" TIMESTAMPTZ(6),
    "pricingBasis" "FuelPricingBasis" NOT NULL DEFAULT 'delivery_date',
    "basePricePerGallon" DECIMAL(18,4),
    "freightPerGallon" DECIMAL(18,4),
    "discountPerGallon" DECIMAL(18,4),
    "toleranceCentsPerGal" DECIMAL(18,4) NOT NULL DEFAULT 0.0050,
    "rules" JSONB NOT NULL DEFAULT '{}',
    "status" "RecordStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "SupplierContract_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceNotice" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "locationId" UUID,
    "effectiveDate" TIMESTAMPTZ(6) NOT NULL,
    "fuelGrade" TEXT NOT NULL,
    "quotedUnitPrice" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "sourceDocumentId" UUID,
    "notes" TEXT,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FuelDeliveryLine" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "fuelDeliveryId" UUID NOT NULL,
    "fuelGrade" TEXT NOT NULL,
    "grossGallons" DECIMAL(18,4) NOT NULL,
    "netGallons" DECIMAL(18,4) NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'gallon',
    "quotedUnitPrice" DECIMAL(18,4),
    "currency" TEXT NOT NULL DEFAULT 'USD',

    CONSTRAINT "FuelDeliveryLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierInvoice" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID,
    "supplierId" UUID,
    "invoiceNumber" TEXT NOT NULL,
    "invoiceDate" TIMESTAMPTZ(6) NOT NULL,
    "dueDate" TIMESTAMPTZ(6),
    "isCorrectionOfId" UUID,
    "isCreditNote" BOOLEAN NOT NULL DEFAULT false,
    "totalTaxes" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalFreight" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalFees" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalDiscounts" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "invoiceTotal" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "FuelAuditStatus" NOT NULL DEFAULT 'needs_review',
    "sourceDocumentId" UUID,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "SupplierInvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoiceLine" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "supplierInvoiceId" UUID NOT NULL,
    "fuelGrade" TEXT NOT NULL,
    "invoicedQuantity" DECIMAL(18,4) NOT NULL,
    "invoicedUnitPrice" DECIMAL(18,4) NOT NULL,
    "lineSubtotal" DECIMAL(18,4) NOT NULL,
    "taxes" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "freight" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "fees" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "discounts" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryInvoiceAllocation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "fuelDeliveryId" UUID NOT NULL,
    "invoiceLineId" UUID NOT NULL,
    "allocatedGallons" DECIMAL(18,4) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryInvoiceAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FuelReconciliation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "fuelDeliveryId" UUID,
    "supplierInvoiceId" UUID,
    "contractId" UUID,
    "priceNoticeId" UUID,
    "status" "FuelAuditStatus" NOT NULL DEFAULT 'needs_review',
    "expectedUnitPrice" DECIMAL(18,4),
    "quotedUnitPrice" DECIMAL(18,4),
    "invoicedUnitPrice" DECIMAL(18,4),
    "deliveredQuantity" DECIMAL(18,4),
    "invoicedQuantity" DECIMAL(18,4),
    "quoteVarianceAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "priceVarianceAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "quantityVarianceAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "feesVarianceAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "potentialExposureAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "verifiedDiscrepancyAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "disputedAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "recoveredCreditAmount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "reviewedByUserId" UUID,
    "reviewedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "FuelReconciliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DisputeEvent" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "reconciliationId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "amount" DECIMAL(18,4),
    "note" TEXT,
    "proofDocumentId" UUID,
    "actorUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DisputeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PackageConversion" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "fromUnit" TEXT NOT NULL,
    "toUnit" TEXT NOT NULL DEFAULT 'each',
    "multiplier" INTEGER NOT NULL,

    CONSTRAINT "PackageConversion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Receipt" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "supplierId" UUID,
    "referenceNumber" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "receivedAt" TIMESTAMPTZ(6),
    "confirmedByUserId" UUID,
    "confirmedAt" TIMESTAMPTZ(6),
    "notes" TEXT,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReceiptLine" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "receiptId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "receivedQuantity" DECIMAL(18,4) NOT NULL,
    "receivedUnit" TEXT NOT NULL DEFAULT 'case',
    "convertedEachQty" DECIMAL(18,4) NOT NULL,
    "unitCost" DECIMAL(18,4),

    CONSTRAINT "ReceiptLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "movementType" "InventoryMovementType" NOT NULL,
    "quantityDeltaEaches" DECIMAL(18,4) NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceIdempotencyKey" TEXT NOT NULL,
    "note" TEXT,
    "actorUserId" UUID NOT NULL,
    "occurredAtUtc" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhysicalCount" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "expectedEaches" DECIMAL(18,4) NOT NULL,
    "countedEaches" DECIMAL(18,4) NOT NULL,
    "varianceEaches" DECIMAL(18,4) NOT NULL,
    "reason" TEXT,
    "countedByUserId" UUID NOT NULL,
    "countedAtUtc" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhysicalCount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReorderRule" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "minThresholdEaches" DECIMAL(18,4) NOT NULL,
    "targetStockEaches" DECIMAL(18,4) NOT NULL,
    "leadTimeDays" INTEGER NOT NULL DEFAULT 3,

    CONSTRAINT "ReorderRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "sourceType" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "status" "ImportBatchStatus" NOT NULL DEFAULT 'previewed',
    "summary" JSONB NOT NULL DEFAULT '{}',
    "rawRows" JSONB NOT NULL DEFAULT '[]',
    "createdByUserId" UUID NOT NULL,
    "committedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalStockSnapshot" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "quantityEaches" DECIMAL(18,4) NOT NULL,
    "asOfUtc" TIMESTAMPTZ(6) NOT NULL,
    "sourceSystem" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalStockSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Employee" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID,
    "employeeCode" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "status" "RecordStatus" NOT NULL DEFAULT 'active',
    "hourlyRate" DECIMAL(18,4),
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeLocationAssignment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "EmployeeLocationAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shift" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "scheduledStartUtc" TIMESTAMPTZ(6) NOT NULL,
    "scheduledEndUtc" TIMESTAMPTZ(6) NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Shift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceEvent" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID NOT NULL,
    "employeeId" UUID NOT NULL,
    "eventType" "AttendanceEventType" NOT NULL,
    "eventTimeUtc" TIMESTAMPTZ(6) NOT NULL,
    "serverReceivedAtUtc" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deviceSource" TEXT NOT NULL DEFAULT 'web',
    "clientEventId" TEXT NOT NULL,
    "isManualCorrection" BOOLEAN NOT NULL DEFAULT false,
    "correctedEventId" UUID,
    "correctionReason" TEXT,
    "approvedByUserId" UUID,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttendanceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Timesheet" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID,
    "employeeId" UUID NOT NULL,
    "periodStartUtc" TIMESTAMPTZ(6) NOT NULL,
    "periodEndUtc" TIMESTAMPTZ(6) NOT NULL,
    "regularMinutes" INTEGER NOT NULL DEFAULT 0,
    "breakMinutes" INTEGER NOT NULL DEFAULT 0,
    "overtimeMinutes" INTEGER NOT NULL DEFAULT 0,
    "hasMissedCheckout" BOOLEAN NOT NULL DEFAULT false,
    "status" "TimesheetStatus" NOT NULL DEFAULT 'open',
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "Timesheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskItem" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "locationId" UUID,
    "moduleKey" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" "TaskSeverity" NOT NULL DEFAULT 'medium',
    "status" "TaskStatus" NOT NULL DEFAULT 'open',
    "assignedUserId" UUID,
    "dueAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "TaskItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Obligation_organizationId_status_dueDate_idx" ON "Obligation"("organizationId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "Obligation_organizationId_expiryDate_idx" ON "Obligation"("organizationId", "expiryDate");

-- CreateIndex
CREATE UNIQUE INDEX "Obligation_id_organizationId_key" ON "Obligation"("id", "organizationId");

-- CreateIndex
CREATE INDEX "ObligationEvent_organizationId_obligationId_createdAt_idx" ON "ObligationEvent"("organizationId", "obligationId", "createdAt");

-- CreateIndex
CREATE INDEX "Reminder_organizationId_status_scheduledForUtc_idx" ON "Reminder"("organizationId", "status", "scheduledForUtc");

-- CreateIndex
CREATE UNIQUE INDEX "Reminder_organizationId_dedupeKey_key" ON "Reminder"("organizationId", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierAccount_organizationId_supplierId_accountNumber_key" ON "SupplierAccount"("organizationId", "supplierId", "accountNumber");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierContract_id_organizationId_key" ON "SupplierContract"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierContract_organizationId_contractCode_key" ON "SupplierContract"("organizationId", "contractCode");

-- CreateIndex
CREATE INDEX "PriceNotice_organizationId_supplierId_fuelGrade_effectiveDa_idx" ON "PriceNotice"("organizationId", "supplierId", "fuelGrade", "effectiveDate");

-- CreateIndex
CREATE UNIQUE INDEX "PriceNotice_id_organizationId_key" ON "PriceNotice"("id", "organizationId");

-- CreateIndex
CREATE INDEX "FuelDeliveryLine_organizationId_fuelDeliveryId_idx" ON "FuelDeliveryLine"("organizationId", "fuelDeliveryId");

-- CreateIndex
CREATE INDEX "SupplierInvoice_organizationId_invoiceNumber_idx" ON "SupplierInvoice"("organizationId", "invoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierInvoice_id_organizationId_key" ON "SupplierInvoice"("id", "organizationId");

-- CreateIndex
CREATE INDEX "InvoiceLine_organizationId_supplierInvoiceId_idx" ON "InvoiceLine"("organizationId", "supplierInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoiceLine_id_organizationId_key" ON "InvoiceLine"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryInvoiceAllocation_fuelDeliveryId_invoiceLineId_key" ON "DeliveryInvoiceAllocation"("fuelDeliveryId", "invoiceLineId");

-- CreateIndex
CREATE INDEX "FuelReconciliation_organizationId_locationId_status_idx" ON "FuelReconciliation"("organizationId", "locationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "FuelReconciliation_id_organizationId_key" ON "FuelReconciliation"("id", "organizationId");

-- CreateIndex
CREATE INDEX "DisputeEvent_organizationId_reconciliationId_createdAt_idx" ON "DisputeEvent"("organizationId", "reconciliationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PackageConversion_productId_fromUnit_toUnit_key" ON "PackageConversion"("productId", "fromUnit", "toUnit");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_id_organizationId_key" ON "Receipt"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_organizationId_referenceNumber_key" ON "Receipt"("organizationId", "referenceNumber");

-- CreateIndex
CREATE INDEX "ReceiptLine_organizationId_receiptId_idx" ON "ReceiptLine"("organizationId", "receiptId");

-- CreateIndex
CREATE INDEX "InventoryMovement_organizationId_locationId_productId_occur_idx" ON "InventoryMovement"("organizationId", "locationId", "productId", "occurredAtUtc");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryMovement_organizationId_sourceIdempotencyKey_key" ON "InventoryMovement"("organizationId", "sourceIdempotencyKey");

-- CreateIndex
CREATE INDEX "PhysicalCount_organizationId_locationId_countedAtUtc_idx" ON "PhysicalCount"("organizationId", "locationId", "countedAtUtc");

-- CreateIndex
CREATE UNIQUE INDEX "ReorderRule_locationId_productId_key" ON "ReorderRule"("locationId", "productId");

-- CreateIndex
CREATE INDEX "ImportBatch_organizationId_locationId_createdAt_idx" ON "ImportBatch"("organizationId", "locationId", "createdAt");

-- CreateIndex
CREATE INDEX "ExternalStockSnapshot_organizationId_locationId_productId_a_idx" ON "ExternalStockSnapshot"("organizationId", "locationId", "productId", "asOfUtc");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_userId_key" ON "Employee"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_id_organizationId_key" ON "Employee"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_organizationId_employeeCode_key" ON "Employee"("organizationId", "employeeCode");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeLocationAssignment_employeeId_locationId_key" ON "EmployeeLocationAssignment"("employeeId", "locationId");

-- CreateIndex
CREATE INDEX "Shift_organizationId_locationId_scheduledStartUtc_idx" ON "Shift"("organizationId", "locationId", "scheduledStartUtc");

-- CreateIndex
CREATE INDEX "AttendanceEvent_organizationId_employeeId_eventTimeUtc_idx" ON "AttendanceEvent"("organizationId", "employeeId", "eventTimeUtc");

-- CreateIndex
CREATE UNIQUE INDEX "AttendanceEvent_organizationId_clientEventId_key" ON "AttendanceEvent"("organizationId", "clientEventId");

-- CreateIndex
CREATE INDEX "Timesheet_organizationId_employeeId_periodStartUtc_idx" ON "Timesheet"("organizationId", "employeeId", "periodStartUtc");

-- CreateIndex
CREATE INDEX "TaskItem_organizationId_status_severity_idx" ON "TaskItem"("organizationId", "status", "severity");

-- CreateIndex
CREATE UNIQUE INDEX "FuelDelivery_id_organizationId_key" ON "FuelDelivery"("id", "organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Product_id_organizationId_key" ON "Product"("id", "organizationId");

-- AddForeignKey
ALTER TABLE "IntegrationConnection" ADD CONSTRAINT "IntegrationConnection_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Obligation" ADD CONSTRAINT "Obligation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Obligation" ADD CONSTRAINT "Obligation_documentId_organizationId_fkey" FOREIGN KEY ("documentId", "organizationId") REFERENCES "Document"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Obligation" ADD CONSTRAINT "Obligation_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Obligation" ADD CONSTRAINT "Obligation_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ObligationEvent" ADD CONSTRAINT "ObligationEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ObligationEvent" ADD CONSTRAINT "ObligationEvent_obligationId_organizationId_fkey" FOREIGN KEY ("obligationId", "organizationId") REFERENCES "Obligation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_obligationId_organizationId_fkey" FOREIGN KEY ("obligationId", "organizationId") REFERENCES "Obligation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierAccount" ADD CONSTRAINT "SupplierAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierAccount" ADD CONSTRAINT "SupplierAccount_supplierId_organizationId_fkey" FOREIGN KEY ("supplierId", "organizationId") REFERENCES "Supplier"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierAccount" ADD CONSTRAINT "SupplierAccount_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierContract" ADD CONSTRAINT "SupplierContract_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierContract" ADD CONSTRAINT "SupplierContract_supplierId_organizationId_fkey" FOREIGN KEY ("supplierId", "organizationId") REFERENCES "Supplier"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceNotice" ADD CONSTRAINT "PriceNotice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceNotice" ADD CONSTRAINT "PriceNotice_supplierId_organizationId_fkey" FOREIGN KEY ("supplierId", "organizationId") REFERENCES "Supplier"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceNotice" ADD CONSTRAINT "PriceNotice_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelDeliveryLine" ADD CONSTRAINT "FuelDeliveryLine_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelDeliveryLine" ADD CONSTRAINT "FuelDeliveryLine_fuelDeliveryId_organizationId_fkey" FOREIGN KEY ("fuelDeliveryId", "organizationId") REFERENCES "FuelDelivery"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_supplierId_organizationId_fkey" FOREIGN KEY ("supplierId", "organizationId") REFERENCES "Supplier"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceLine" ADD CONSTRAINT "InvoiceLine_supplierInvoiceId_organizationId_fkey" FOREIGN KEY ("supplierInvoiceId", "organizationId") REFERENCES "SupplierInvoice"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryInvoiceAllocation" ADD CONSTRAINT "DeliveryInvoiceAllocation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryInvoiceAllocation" ADD CONSTRAINT "DeliveryInvoiceAllocation_fuelDeliveryId_organizationId_fkey" FOREIGN KEY ("fuelDeliveryId", "organizationId") REFERENCES "FuelDelivery"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryInvoiceAllocation" ADD CONSTRAINT "DeliveryInvoiceAllocation_invoiceLineId_organizationId_fkey" FOREIGN KEY ("invoiceLineId", "organizationId") REFERENCES "InvoiceLine"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelReconciliation" ADD CONSTRAINT "FuelReconciliation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelReconciliation" ADD CONSTRAINT "FuelReconciliation_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelReconciliation" ADD CONSTRAINT "FuelReconciliation_fuelDeliveryId_organizationId_fkey" FOREIGN KEY ("fuelDeliveryId", "organizationId") REFERENCES "FuelDelivery"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelReconciliation" ADD CONSTRAINT "FuelReconciliation_supplierInvoiceId_organizationId_fkey" FOREIGN KEY ("supplierInvoiceId", "organizationId") REFERENCES "SupplierInvoice"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelReconciliation" ADD CONSTRAINT "FuelReconciliation_contractId_organizationId_fkey" FOREIGN KEY ("contractId", "organizationId") REFERENCES "SupplierContract"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FuelReconciliation" ADD CONSTRAINT "FuelReconciliation_priceNoticeId_organizationId_fkey" FOREIGN KEY ("priceNoticeId", "organizationId") REFERENCES "PriceNotice"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeEvent" ADD CONSTRAINT "DisputeEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeEvent" ADD CONSTRAINT "DisputeEvent_reconciliationId_organizationId_fkey" FOREIGN KEY ("reconciliationId", "organizationId") REFERENCES "FuelReconciliation"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageConversion" ADD CONSTRAINT "PackageConversion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageConversion" ADD CONSTRAINT "PackageConversion_productId_organizationId_fkey" FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Receipt" ADD CONSTRAINT "Receipt_supplierId_organizationId_fkey" FOREIGN KEY ("supplierId", "organizationId") REFERENCES "Supplier"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceiptLine" ADD CONSTRAINT "ReceiptLine_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceiptLine" ADD CONSTRAINT "ReceiptLine_receiptId_organizationId_fkey" FOREIGN KEY ("receiptId", "organizationId") REFERENCES "Receipt"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReceiptLine" ADD CONSTRAINT "ReceiptLine_productId_organizationId_fkey" FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_productId_organizationId_fkey" FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhysicalCount" ADD CONSTRAINT "PhysicalCount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhysicalCount" ADD CONSTRAINT "PhysicalCount_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhysicalCount" ADD CONSTRAINT "PhysicalCount_productId_organizationId_fkey" FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReorderRule" ADD CONSTRAINT "ReorderRule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReorderRule" ADD CONSTRAINT "ReorderRule_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReorderRule" ADD CONSTRAINT "ReorderRule_productId_organizationId_fkey" FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalStockSnapshot" ADD CONSTRAINT "ExternalStockSnapshot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalStockSnapshot" ADD CONSTRAINT "ExternalStockSnapshot_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalStockSnapshot" ADD CONSTRAINT "ExternalStockSnapshot_productId_organizationId_fkey" FOREIGN KEY ("productId", "organizationId") REFERENCES "Product"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLocationAssignment" ADD CONSTRAINT "EmployeeLocationAssignment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLocationAssignment" ADD CONSTRAINT "EmployeeLocationAssignment_employeeId_organizationId_fkey" FOREIGN KEY ("employeeId", "organizationId") REFERENCES "Employee"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeLocationAssignment" ADD CONSTRAINT "EmployeeLocationAssignment_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_employeeId_organizationId_fkey" FOREIGN KEY ("employeeId", "organizationId") REFERENCES "Employee"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceEvent" ADD CONSTRAINT "AttendanceEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceEvent" ADD CONSTRAINT "AttendanceEvent_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceEvent" ADD CONSTRAINT "AttendanceEvent_employeeId_organizationId_fkey" FOREIGN KEY ("employeeId", "organizationId") REFERENCES "Employee"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Timesheet" ADD CONSTRAINT "Timesheet_employeeId_organizationId_fkey" FOREIGN KEY ("employeeId", "organizationId") REFERENCES "Employee"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskItem" ADD CONSTRAINT "TaskItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskItem" ADD CONSTRAINT "TaskItem_locationId_organizationId_fkey" FOREIGN KEY ("locationId", "organizationId") REFERENCES "Location"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskItem" ADD CONSTRAINT "TaskItem_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
