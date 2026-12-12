import { ConfigStatus, type PrismaClient } from "@prisma/client";

export async function ensureCoreModules(prisma: PrismaClient): Promise<void> {
  const coreModules = [
    { moduleKey: "document", label: "Document Vault", description: "Licenses, bills, contracts, and uploaded records" },
    { moduleKey: "fuel_delivery", label: "Fuel Deliveries", description: "Fuel BOLs, quotes, and invoice audits" },
    { moduleKey: "inventory_product", label: "Inventory Products", description: "Canonical product catalog and pack conversions" },
    { moduleKey: "location", label: "Store Locations", description: "Organization locations and POS mappings" },
    { moduleKey: "workforce_employee", label: "Workforce Profiles", description: "Employees, schedules, and attendance" },
  ];

  for (const mod of coreModules) {
    await prisma.moduleDefinition.upsert({
      where: { moduleKey: mod.moduleKey },
      update: { label: mod.label, description: mod.description },
      create: { ...mod, isCore: true, supportsCustomFields: true, status: ConfigStatus.published, version: 1 },
    });
  }

}
