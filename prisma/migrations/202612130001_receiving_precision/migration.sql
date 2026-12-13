-- Preserve six decimal places in fuel rates without changing historical monetary totals.
ALTER TABLE "FuelDelivery" ALTER COLUMN "quotedUnitPrice" TYPE DECIMAL(18,6);
ALTER TABLE "PriceNotice" ALTER COLUMN "quotedUnitPrice" TYPE DECIMAL(18,6);
ALTER TABLE "FuelDeliveryLine" ALTER COLUMN "quotedUnitPrice" TYPE DECIMAL(18,6);
ALTER TABLE "InvoiceLine" ALTER COLUMN "invoicedUnitPrice" TYPE DECIMAL(18,6);
ALTER TABLE "FuelReconciliation" ALTER COLUMN "expectedUnitPrice" TYPE DECIMAL(18,6);
ALTER TABLE "FuelReconciliation" ALTER COLUMN "quotedUnitPrice" TYPE DECIMAL(18,6);
ALTER TABLE "FuelReconciliation" ALTER COLUMN "invoicedUnitPrice" TYPE DECIMAL(18,6);
