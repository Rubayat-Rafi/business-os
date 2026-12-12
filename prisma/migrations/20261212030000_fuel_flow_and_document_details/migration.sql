-- One delivery ticket can carry several fuel grades, so the key is ticket plus grade.
DROP INDEX "FuelDelivery_organizationId_bolReference_key";
CREATE UNIQUE INDEX "FuelDelivery_organizationId_bolReference_fuelGrade_key" ON "FuelDelivery"("organizationId", "bolReference", "fuelGrade");

-- Day prices record where each price came from.
ALTER TABLE "PriceNotice" ADD COLUMN "sourceName" TEXT;
ALTER TABLE "PriceNotice" ADD COLUMN "sourceUrl" TEXT;
-- A price read from a public price site applies to every vendor, so the vendor is optional.
ALTER TABLE "PriceNotice" ALTER COLUMN "supplierId" DROP NOT NULL;

-- Every value read from a document is kept after review.
ALTER TABLE "Document" ADD COLUMN "details" JSONB NOT NULL DEFAULT '{}';
