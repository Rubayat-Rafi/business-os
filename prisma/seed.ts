import { ensureCoreModules } from "./core-modules.js";
import crypto from "node:crypto";
import { PrismaClient, OrgRole, InventoryAuthorityMode, ConfigStatus, ConfigScopeType } from "@prisma/client";

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export async function runSeed(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("Synthetic seed requires a development or test environment");
  const storeCountRaw = Number(process.env.SEED_SYNTHETIC_STORE_COUNT ?? "9");
  const summitStoreCount = Number.isFinite(storeCountRaw) && storeCountRaw >= 1 ? Math.floor(storeCountRaw) : 9;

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
    where: { email: "owner@starmike-synth.local" },
    update: { displayName: "Mike (Star Mike Owner)" },
    create: {
      email: "owner@starmike-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Mike (Star Mike Owner)",
      isPlatformAdmin: false,
    },
  });

  const summitManager = await prisma.user.upsert({
    where: { email: "manager@starmike-synth.local" },
    update: { displayName: "Star Mike Manager (Stores 1-2)" },
    create: {
      email: "manager@starmike-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Star Mike Manager (Stores 1-2)",
      isPlatformAdmin: false,
    },
  });

  const summitAccountant = await prisma.user.upsert({
    where: { email: "accountant@starmike-synth.local" },
    update: { displayName: "Star Mike Controller" },
    create: {
      email: "accountant@starmike-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Star Mike Controller",
      isPlatformAdmin: false,
    },
  });

  const summitEmployee = await prisma.user.upsert({
    where: { email: "employee@starmike-synth.local" },
    update: { displayName: "Alex Rivera (Store #1 Associate)" },
    create: {
      email: "employee@starmike-synth.local",
      passwordHash: defaultDevPasswordHash,
      displayName: "Alex Rivera (Store #1 Associate)",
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

  // 2. Two isolated organizations (Primary: Star Mike with 10 businesses + Secondary isolation tenant)
  const summitOrg = await prisma.organization.upsert({
    where: { slug: "star-mike-synth" },
    update: { name: "Star Mike Enterprises" },
    create: {
      slug: "star-mike-synth",
      name: "Star Mike Enterprises",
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

  // 3. Dynamic Locations (9 Star Mike Businesses)
  const starMikeStores: Array<{ name: string; address: string }> = [
    { name: "Greg’s Mart", address: "2551 Ames Blvd Marrero" },
    { name: "Star Convenience", address: "2950 Belle Chasse Hwy Gretna" },
    { name: "D’s Express", address: "701 Behrman Hwy Gretna" },
    { name: "Star wine and Liqour #5", address: "9850 Hwy 23 Belle Chasse" },
    { name: "Star wine and Liqour #6", address: "14715 Hwy 23 Belle Chasse" },
    { name: "Star", address: "2023 Williams Blvd Kenner" },
    { name: "Star Gas, Liqour and Groceries", address: "3915 Williams Blvd, Kenner" },
    { name: "Star gas and Liqour 12", address: "234 Duhon Rd, Lafayette" },
    { name: "More for less", address: "485 ridge Rd Lafayette" },
  ];
  const summitLocations = [];
  for (let i = 1; i <= summitStoreCount; i++) {
    const code = `SM-${String(i).padStart(2, "0")}`;
    const storeInfo = starMikeStores[i - 1] ?? {
      name: `Star Mike #${String(i).padStart(2, "0")} Fuel & Mart`,
      address: `${100 + i * 12} Corridor Pkwy, New Orleans, LA`,
    };
    const authorityMode =
      i % 2 === 0 ? InventoryAuthorityMode.external_authority : InventoryAuthorityMode.businessos_ledger;
    const loc = await prisma.location.upsert({
      where: { organizationId_code: { organizationId: summitOrg.id, code } },
      update: { name: storeInfo.name, address: storeInfo.address },
      create: {
        organizationId: summitOrg.id,
        code,
        name: storeInfo.name,
        address: storeInfo.address,
        timezone: "America/Chicago",
        locationType: i % 3 === 0 ? "convenience_liquor" : "gas_convenience",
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
  await ensureCoreModules(prisma);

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
      where: { organizationId_bolReference_fuelGrade: { organizationId: summitOrg.id, bolReference: "SYNTH-BOL-1001", fuelGrade: "regular" } },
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
      where: { organizationId_bolReference_fuelGrade: { organizationId: harborOrg.id, bolReference: "SYNTH-BOL-1001", fuelGrade: "diesel" } },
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
        displayName: "Gilbarco Passport register",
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

  // 8. Step 2 Synthetic Fixtures (Suppliers, Fuel Contract, Products, Employees)
  const summitSupplier = await prisma.supplier.upsert({
    where: { organizationId_supplierCode: { organizationId: summitOrg.id, supplierCode: "SYNTH-GULF-WHOLESALE" } },
    update: {},
    create: {
      organizationId: summitOrg.id,
      name: "Gulf Wholesale Fuel Distributors (Synthetic)",
      supplierCode: "SYNTH-GULF-WHOLESALE",
    },
  });

  await prisma.supplierContract.upsert({
    where: { organizationId_contractCode: { organizationId: summitOrg.id, contractCode: "SYNTH-CONTRACT-2026" } },
    update: {},
    create: {
      organizationId: summitOrg.id,
      supplierId: summitSupplier.id,
      contractCode: "SYNTH-CONTRACT-2026",
      name: "2026 Rack + Delivery Formula (Synthetic)",
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      pricingBasis: "delivery_date",
      basePricePerGallon: "2.5000",
      freightPerGallon: "0.0000",
      discountPerGallon: "0.0000",
      toleranceCentsPerGal: "0.0050",
    },
  });

  const colaProduct = await prisma.product.upsert({
    where: { organizationId_sku: { organizationId: summitOrg.id, sku: "SKU-COLA-20OZ" } },
    update: {},
    create: {
      organizationId: summitOrg.id,
      upc: "049000042566",
      sku: "SKU-COLA-20OZ",
      name: "Synthetic Cola 20oz",
      baseUnit: "each",
      casePackSize: 24,
    },
  });

  await prisma.packageConversion.upsert({
    where: { productId_fromUnit_toUnit: { productId: colaProduct.id, fromUnit: "case", toUnit: "each" } },
    update: { multiplier: 24 },
    create: {
      organizationId: summitOrg.id,
      productId: colaProduct.id,
      fromUnit: "case",
      toUnit: "each",
      multiplier: 24,
    },
  });

  if (summitLocations[0]) {
    await prisma.inventoryMovement.upsert({
      where: {
        organizationId_sourceIdempotencyKey: {
          organizationId: summitOrg.id,
          sourceIdempotencyKey: `seed-opening-${summitLocations[0].code}-${colaProduct.sku}`,
        },
      },
      update: {},
      create: {
        organizationId: summitOrg.id,
        locationId: summitLocations[0].id,
        productId: colaProduct.id,
        movementType: "opening_balance",
        quantityDeltaEaches: "18.0000",
        sourceType: "seed_opening",
        sourceId: "seed-v1",
        sourceIdempotencyKey: `seed-opening-${summitLocations[0].code}-${colaProduct.sku}`,
        note: "Synthetic opening count (below 24-each threshold to trigger reorder attention)",
        actorUserId: summitOwner.id,
      },
    });

    await prisma.reorderRule.upsert({
      where: { locationId_productId: { locationId: summitLocations[0].id, productId: colaProduct.id } },
      update: {},
      create: {
        organizationId: summitOrg.id,
        locationId: summitLocations[0].id,
        productId: colaProduct.id,
        minThresholdEaches: "24.0000",
        targetStockEaches: "96.0000",
        leadTimeDays: 3,
      },
    });
  }

  const emp1 = await prisma.employee.upsert({
    where: { organizationId_employeeCode: { organizationId: summitOrg.id, employeeCode: "EMP-101" } },
    update: {},
    create: {
      organizationId: summitOrg.id,
      userId: summitEmployee.id,
      employeeCode: "EMP-101",
      fullName: "Alex Rivera (Star Mike Store #01)",
      hourlyRate: "15.5000",
    },
  });

  if (summitLocations[0]) {
    await prisma.employeeLocationAssignment.upsert({
      where: { employeeId_locationId: { employeeId: emp1.id, locationId: summitLocations[0].id } },
      update: {},
      create: {
        organizationId: summitOrg.id,
        employeeId: emp1.id,
        locationId: summitLocations[0].id,
        isPrimary: true,
      },
    });
  }
  if (summitLocations[1]) {
    await prisma.employeeLocationAssignment.upsert({
      where: { employeeId_locationId: { employeeId: emp1.id, locationId: summitLocations[1].id } },
      update: {},
      create: {
        organizationId: summitOrg.id,
        employeeId: emp1.id,
        locationId: summitLocations[1].id,
        isPrimary: false,
      },
    });
  }

  // 9. Step 3 Seed Fixtures (Email Connection, Supplier Email Rule, Evaluation Sample)
  const existingEmailConn = await prisma.emailConnection.findFirst({
    where: { organizationId: summitOrg.id, accountEmail: "ap-intake@starmike-synth.local" },
  });
  if (!existingEmailConn) {
    await prisma.emailConnection.create({
      data: {
        organizationId: summitOrg.id,
        connectionType: "forwarding",
        accountEmail: "ap-intake@starmike-synth.local",
        forwardingAddress: "intake+star-mike-synth@inbound.businessos.local",
        status: "mock_ready",
        allowedSenders: ["billing@gulf-wholesale-synth.local"],
      },
    });
  }

  const existingEval = await prisma.evaluationSample.findFirst({
    where: { name: "Synthetic Fuel BOL $2.50 Extraction" },
  });
  if (!existingEval) {
    await prisma.evaluationSample.create({
      data: {
        organizationId: summitOrg.id,
        name: "Synthetic Fuel BOL $2.50 Extraction",
        documentType: "fuel_delivery",
        inputText: "BOL-SYNTH-9901 | 2000 GAL regular @ 2.50 USD | Supplier: SYNTH-GULF-WHOLESALE",
        expectedFields: {
          deliveryReference: "BOL-SYNTH-9901",
          quantityGallons: "2000",
          quotedUnitPrice: "2.50",
        },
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
