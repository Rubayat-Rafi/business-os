ALTER TABLE "ProcessingJob" DROP CONSTRAINT "ProcessingJob_documentVersionId_organizationId_fkey";
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_documentVersionId_organizationId_fkey"
FOREIGN KEY ("documentVersionId", "organizationId") REFERENCES "DocumentVersion"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "FuelDelivery" DROP CONSTRAINT "FuelDelivery_supplierId_organizationId_fkey";
ALTER TABLE "FuelDelivery" ADD CONSTRAINT "FuelDelivery_supplierId_organizationId_fkey"
FOREIGN KEY ("supplierId", "organizationId") REFERENCES "Supplier"("id", "organizationId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- NULLS NOT DISTINCT also enforces uniqueness for platform-wide definitions.
-- Existing duplicates intentionally stop this migration for explicit reconciliation.
CREATE UNIQUE INDEX "FieldDefinition_scope_key" ON "FieldDefinition"
("moduleKey", "stableFieldKey", "organizationId", "locationId", "targetRole") NULLS NOT DISTINCT;
CREATE UNIQUE INDEX "ConfigurationVersion_scope_version_key" ON "ConfigurationVersion"
("moduleKey", "organizationId", "version") NULLS NOT DISTINCT;
