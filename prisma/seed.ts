import crypto from "node:crypto";
import { PrismaClient, OrgRole, InventoryAuthorityMode, ConfigStatus, ConfigScopeType } from "@prisma/client";

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export async function runSeed(prisma: PrismaClient): Promise<void> {
  const storeCountRaw = Number(process.env.SEED_SYNTHETIC_STORE_COUNT ?? "4");
  const summitStoreCount = Number.isFinite(storeCountRaw) && storeCountRaw >= 1 ? Math.floor(storeCountRaw) : 4;

  const defaultDevPasswordHash = hashPassword("BusinessOS-Dev-2026!");

  // 1. Users (idempotent upsert by email)
  const founder = await prisma.user.upsert({
    where: { email: "founder@businessos.local" },
    update: { displayName: "Founder Platform Admin", isPlatformAdmin: true },
    create: {
      email: "founder@businessos.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Founder Platform Admin",
      isPlatformAdmin: true,
    },
  });

  const summitOwner = await prisma.user.upsert({
    where: { email: "owner@summit-synth.local" },
    update: { displayName: "Summit Synthetic Owner" },
    create: {
      email: "owner@summit-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Summit Synthetic Owner",
      isPlatformAdmin: false,
    },
  });

  const summitManager = await prisma.user.upsert({
    where: { email: "manager@summit-synth.local" },
    update: { displayName: "Summit Store Manager (Stores 1-2)" },
    create: {
      email: "manager@summit-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Summit Store Manager (Stores 1-2)",
      isPlatformAdmin: false,
    },
  });

  const summitAccountant = await prisma.user.upsert({
    where: { email: "accountant@summit-synth.local" },
    update: { displayName: "Summit Reviewer / Accountant" },
    create: {
      email: "accountant@summit-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Summit Reviewer / Accountant",
      isPlatformAdmin: false,
    },
  });

  const summitEmployee = await prisma.user.upsert({
    where: { email: "employee@summit-synth.local" },
    update: { displayName: "Summit Store 1 Employee" },
    create: {
      email: "employee@summit-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Summit Store 1 Employee",
      isPlatformAdmin: false,
    },
  });

  const harborOwner = await prisma.user.upsert({
    where: { email: "owner@harbor-synth.local" },
    update: { displayName: "Harbor Synthetic Owner" },
    create: {
      email: "owner@harbor-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Harbor Synthetic Owner",
      isPlatformAdmin: false,
    },
  });

  const harborManager = await prisma.user.upsert({
    where: { email: "manager@harbor-synth.local" },
    update: { displayName: "Harbor Store Manager" },
    create: {
      email: "manager@harbor-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Harbor Store Manager",
      isPlatformAdmin: false,
    },
  });

  // 2. Two isolated organizations
  const summitOrg = await prisma.organization.upsert({
    where: { slug: "summit-fuel-synth" },
    update: { name: "Summit Fuel & Retail Group (Synthetic)" },
    create: {
      slug: "summit-fuel-synth",
      name: "Summit Fuel & Retail Group (Synthetic)",
      industryVertical: "retail_fuel",
      settings: { defaultCurrency: "USD", isSyntheticFixture: true },
    },
  });

  const harborOrg = await prisma.organization.upsert({
    where: { slug: "harbor-convenience-synth" },
    update: { name: "Harbor Convenience Partners (Synthetic)" },
    create: {
      slug: "harbor-convenience-synth",
      name: "Harbor Convenience Partners (Synthetic)",
      industryVertical: "convenience_retail",
      settings: { defaultCurrency: "USD", isSyntheticFixture: true },
    },
  });

  // 3. Dynamic Locations
  const summitLocations = [];
  for (let i = 1; i <= summitStoreCount; i++) {
    const code = `SUM-${String(i).padStart(2, "0")}`;
    const authorityMode =
      i % 2 === 0 ? InventoryAuthorityMode.external_authority : InventoryAuthorityMode.businessos_ledger;
    const loc = await prisma.location.upsert({
      where: { organizationId_code: { organizationId: summitOrg.id, code } },
      update: { name: `Summit Station #${i} (Synthetic)` },
      create: {
        organizationId: summitOrg.id,
        code,
        name: `Summit Station #${i} (Synthetic)`,
        address: `${100 + i} Synthetic Hwy, Baton Rouge, LA`,
        timezone: "America/Chicago",
        locationType: "gas_convenience",
        inventoryAuthorityMode: authorityMode,
        externalMappings: { mockPosTerminalId: `PASSPORT-SYNTH-${code}` },
      },
    });
    summitLocations.push(loc);
  }

  const harborLocations = [];
  for (let i = 1; i <= 2; i++) {
    const code = `HRB-${String(i).padStart(2, "0")}`;
    const loc = await prisma.location.upsert({
      where: { organizationId_code: { organizationId: harborOrg.id, code } },
      update: { name: `Harbor Mart #${i} (Synthetic)` },
      create: {
        organizationId: harborOrg.id,
        code,
        name: `Harbor Mart #${i} (Synthetic)`,
        address: `${500 + i} Harbor Ave, Mobile, AL`,
        timezone: "America/Chicago",
        locationType: "convenience_liquor",
        inventoryAuthorityMode: InventoryAuthorityMode.businessos_ledger,
      },
    });
    harborLocations.push(loc);
  }

  // 4. Memberships & LocationMemberships
  // Note: founder has org_owner membership ONLY as a demonstration user if needed, OR kept strictly separate as platformAdmin.
  // Keeping founder strictly as platformAdmin (no tenant membership by default) proves founder has NO implicit tenant document access without SupportGrant!
  const summitOwnerM = await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: summitOrg.id, userId: summitOwner.id } },
    update: { role: OrgRole.org_owner },
    create: { organizationId: summitOrg.id, userId: summitOwner.id, role: OrgRole.org_owner },
  });

  const summitMgrM = await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: summitOrg.id, userId: summitManager.id } },
    update: { role: OrgRole.store_manager },
    create: { organizationId: summitOrg.id, userId: summitManager.id, role: OrgRole.store_manager },
  });

  const summitAcctM = await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: summitOrg.id, userId: summitAccountant.id } },
    update: { role: OrgRole.reviewer_accountant },
    create: { organizationId: summitOrg.id, userId: summitAccountant.id, role: OrgRole.reviewer_accountant },
  });

  const summitEmpM = await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: summitOrg.id, userId: summitEmployee.id } },
    update: { role: OrgRole.employee },
    create: { organizationId: summitOrg.id, userId: summitEmployee.id, role: OrgRole.employee },
  });

  // Scope summitManager to only first 2 stores (if available)
  for (const loc of summitLocations.slice(0, 2)) {
    await prisma.locationMembership.upsert({
      where: { membershipId_locationId: { membershipId: summitMgrM.id, locationId: loc.id } },
      update: {},
      create: { organizationId: summitOrg.id, membershipId: summitMgrM.id, locationId: loc.id },
    });
  }

  // Scope summitEmployee to only store 1
  if (summitLocations[0]) {
    await prisma.locationMembership.upsert({
      where: { membershipId_locationId: { membershipId: summitEmpM.id, locationId: summitLocations[0].id } },
      update: {},
      create: { organizationId: summitOrg.id, membershipId: summitEmpM.id, locationId: summitLocations[0].id },
    });
  }

  // Scope summitAccountant to all summit locations
  for (const loc of summitLocations) {
    await prisma.locationMembership.upsert({
      where: { membershipId_locationId: { membershipId: summitAcctM.id, locationId: loc.id } },
      update: {},
      create: { organizationId: summitOrg.id, membershipId: summitAcctM.id, locationId: loc.id },
    });
  }
  void summitOwnerM; // org_owner implicitly accesses all org locations

  await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: harborOrg.id, userId: harborOwner.id } },
    update: { role: OrgRole.org_owner },
    create: { organizationId: harborOrg.id, userId: harborOwner.id, role: OrgRole.org_owner },
  });

  const harborMgrM = await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: harborOrg.id, userId: harborManager.id } },
    update: { role: OrgRole.store_manager },
    create: { organizationId: harborOrg.id, userId: harborManager.id, role: OrgRole.store_manager },
  });
  if (harborLocations[0]) {
    await prisma.locationMembership.upsert({
      where: { membershipId_locationId: { membershipId: harborMgrM.id, locationId: harborLocations[0].id } },
      update: {},
      create: { organizationId: harborOrg.id, membershipId: harborMgrM.id, locationId: harborLocations[0].id },
    });
  }

  // 5. Core Module Definitions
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

  // 6. Seed initial Founder-Published Custom Fields
  const existingTruckField = await prisma.fieldDefinition.findFirst({
    where: { stableFieldKey: "fld_truck_number", moduleKey: "fuel_delivery", organizationId: summitOrg.id },
  });

  if (!existingTruckField) {
    await prisma.fieldDefinition.create({
      data: {
        stableFieldKey: "fld_truck_number",
        moduleKey: "fuel_delivery",
        scopeType: ConfigScopeType.organization,
        organizationId: summitOrg.id,
        label: "Truck number",
        fieldType: "text",
        required: false,
        validationRules: { maxLength: 40 },
        displayOrder: 1,
        status: ConfigStatus.published,
        version: 1,
        createdByUserId: founder.id,
        publishedAt: new Date(),
        fieldPermissions: {
          create: [
            { role: OrgRole.org_owner, canView: true, canEdit: true, canExport: true, canAiAccess: true },
            { role: OrgRole.store_manager, canView: true, canEdit: true, canExport: true, canAiAccess: true },
            { role: OrgRole.reviewer_accountant, canView: true, canEdit: false, canExport: true, canAiAccess: true },
            { role: OrgRole.employee, canView: false, canEdit: false, canExport: false, canAiAccess: false },
          ],
        },
      },
    });
  }

  const existingDocField = await prisma.fieldDefinition.findFirst({
    where: { stableFieldKey: "fld_license_jurisdiction", moduleKey: "document", organizationId: null },
  });

  if (!existingDocField) {
    await prisma.fieldDefinition.create({
      data: {
        stableFieldKey: "fld_license_jurisdiction",
        moduleKey: "document",
        scopeType: ConfigScopeType.platform,
        organizationId: null,
        label: "Issuing jurisdiction",
        fieldType: "text",
        required: false,
        validationRules: { maxLength: 80 },
        displayOrder: 1,
        status: ConfigStatus.published,
        version: 1,
        createdByUserId: founder.id,
        publishedAt: new Date(),
      },
    });
  }

  // 7. Synthetic Fuel Delivery + Integration Connections for Summit & Harbor
  if (summitLocations[0]) {
    await prisma.fuelDelivery.upsert({
      where: { organizationId_bolReference: { organizationId: summitOrg.id, bolReference: "SYNTH-BOL-1001" } },
      update: {},
      create: {
        organizationId: summitOrg.id,
        locationId: summitLocations[0].id,
        bolReference: "SYNTH-BOL-1001",
        deliveryTimestamp: new Date("2026-12-10T14:00:00.000Z"),
        fuelGrade: "regular",
        quantityGallons: "2000.0000",
        quotedUnitPrice: "2.5000",
        currency: "USD",
        status: "awaiting_invoice",
        customFields: { fld_truck_number: "TR-104" },
        configVersionUsed: 1,
        createdByUserId: summitOwner.id,
      },
    });
  }

  if (harborLocations[0]) {
    await prisma.fuelDelivery.upsert({
      where: { organizationId_bolReference: { organizationId: harborOrg.id, bolReference: "SYNTH-BOL-1001" } },
      update: {},
      create: {
        organizationId: harborOrg.id,
        locationId: harborLocations[0].id,
        bolReference: "SYNTH-BOL-1001", // Identical BOL/invoice number across two tenants!
        deliveryTimestamp: new Date("2026-12-10T16:00:00.000Z"),
        fuelGrade: "diesel",
        quantityGallons: "1500.0000",
        quotedUnitPrice: "2.8500",
        currency: "USD",
        status: "awaiting_invoice",
        customFields: {},
        configVersionUsed: 1,
        createdByUserId: harborOwner.id,
      },
    });
  }

  const existingSummitConn = await prisma.integrationConnection.findFirst({
    where: { organizationId: summitOrg.id, providerKey: "mock-pos-passport-fixture" },
  });
  if (!existingSummitConn && summitLocations[0]) {
    await prisma.integrationConnection.create({
      data: {
        organizationId: summitOrg.id,
        locationId: summitLocations[0].id,
        category: "pos",
        providerKey: "mock-pos-passport-fixture",
        displayName: "Gilbarco Passport (Synthetic Mock Fixture)",
        status: "mock_ready",
        capabilities: {
          supportsProducts: true,
          supportsItemizedSales: true,
          supportsStockSnapshots: true,
          isReadOnly: true,
        },
        config: { mode: "mock_fixture", note: "No live POS terminal connected" },
      },
    });
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await runSeed(prisma);
    console.log("Seed completed successfully.");
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectExecution = process.argv[1]?.endsWith("seed.ts") || process.argv[1]?.endsWith("seed.js");
if (isDirectExecution) {
  main().catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  });
}
