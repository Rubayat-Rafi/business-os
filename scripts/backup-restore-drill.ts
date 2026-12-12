import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient, type Prisma } from "@prisma/client";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not allocate port")));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function startCleanTargetDb(): Promise<{ prisma: PrismaClient; cleanup: () => Promise<void> }> {
  const db = new PGlite();
  await db.waitReady;

  const migrationsRoot = path.resolve("prisma/migrations");
  const entries = await fs.readdir(migrationsRoot, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  for (const dir of dirs) {
    const sql = await fs.readFile(path.join(migrationsRoot, dir, "migration.sql"), "utf8");
    await db.exec(sql);
  }

  const port = await findFreePort();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 6 });
  await server.start();

  const prisma = new PrismaClient({
    datasources: {
      db: { url: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?schema=public&sslmode=disable&connection_limit=2` },
    },
  });
  await prisma.$connect();

  return {
    prisma,
    cleanup: async () => {
      await prisma.$disconnect();
      await server.stop();
      await db.close();
    },
  };
}

export interface BackupDrillResult {
  checksumSha256: string;
  sourceCounts: Record<string, number>;
  restoredCounts: Record<string, number>;
  integrityMatched: boolean;
  verifiedFileHashes: number;
  reconciledTotalsMatched: boolean;
  elapsedMs: number;
  restoredAtUtc: string;
}

export async function runBackupRestoreDrill(
  sourcePrisma: PrismaClient,
  sourceStorageRoot?: string,
): Promise<BackupDrillResult> {
  const startedAt = Date.now();
  const storageRoot = path.resolve(sourceStorageRoot ?? process.env.LOCAL_STORAGE_ROOT ?? ".data/private-storage");
  const restoreStorageDir = path.join(os.tmpdir(), `businessos-dr-storage-${Date.now()}`);

  const [
    organizations,
    locations,
    users,
    memberships,
    locationMemberships,
    moduleDefinitions,
    fieldDefinitions,
    configurationVersions,
    formLayouts,
    tableViews,
    dashboardLayouts,
    documents,
    documentVersions,
    obligations,
    reminders,
    suppliers,
    supplierContracts,
    fuelDeliveries,
    supplierInvoices,
    invoiceLines,
    fuelReconciliations,
    products,
    receipts,
    receiptLines,
    inventoryMovements,
    employees,
    employeeLocationAssignments,
    shifts,
    attendanceEvents,
    timesheets,
    auditEvents,
  ] = await Promise.all([
    sourcePrisma.organization.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.location.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.user.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.membership.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.locationMembership.findMany(),
    sourcePrisma.moduleDefinition.findMany(),
    sourcePrisma.fieldDefinition.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.configurationVersion.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.formLayout.findMany(),
    sourcePrisma.tableView.findMany(),
    sourcePrisma.dashboardLayout.findMany(),
    sourcePrisma.document.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.documentVersion.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.obligation.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.reminder.findMany(),
    sourcePrisma.supplier.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.supplierContract.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.fuelDelivery.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.supplierInvoice.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.invoiceLine.findMany(),
    sourcePrisma.fuelReconciliation.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.product.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.receipt.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.receiptLine.findMany(),
    sourcePrisma.inventoryMovement.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.employee.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.employeeLocationAssignment.findMany(),
    sourcePrisma.shift.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.attendanceEvent.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.timesheet.findMany({ orderBy: { createdAt: "asc" } }),
    sourcePrisma.auditEvent.findMany({ orderBy: { createdAt: "asc" } }),
  ]);

  // Capture corresponding document file bytes where present in private storage
  const fileBlobs: Record<string, string> = {};
  for (const ver of documentVersions) {
    const filePath = path.resolve(storageRoot, ver.storageKey);
    try {
      const bytes = await fs.readFile(filePath);
      fileBlobs[ver.storageKey] = bytes.toString("base64");
    } catch {
      // Seeded metadata fixtures without disk bytes stay documented cleanly
    }
  }

  const snapshot = {
    organizations,
    locations,
    users,
    memberships,
    locationMemberships,
    moduleDefinitions,
    fieldDefinitions,
    configurationVersions,
    formLayouts,
    tableViews,
    dashboardLayouts,
    documents,
    documentVersions,
    obligations,
    reminders,
    suppliers,
    supplierContracts,
    fuelDeliveries,
    supplierInvoices,
    invoiceLines,
    fuelReconciliations,
    products,
    receipts,
    receiptLines,
    inventoryMovements,
    employees,
    employeeLocationAssignments,
    shifts,
    attendanceEvents,
    timesheets,
    auditEvents,
    fileBlobs,
  };

  const payloadJson = JSON.stringify(snapshot);
  const checksumSha256 = crypto.createHash("sha256").update(payloadJson).digest("hex");

  const target = await startCleanTargetDb();
  try {
    await target.prisma.$transaction(async (tx) => {
      for (const row of snapshot.organizations) await tx.organization.create({ data: row as unknown as Prisma.OrganizationCreateInput });
      for (const row of snapshot.locations) await tx.location.create({ data: row as unknown as Prisma.LocationCreateInput });
      for (const row of snapshot.users) await tx.user.create({ data: row as unknown as Prisma.UserCreateInput });
      for (const row of snapshot.memberships) await tx.membership.create({ data: row as unknown as Prisma.MembershipCreateInput });
      for (const row of snapshot.locationMemberships) await tx.locationMembership.create({ data: row as unknown as Prisma.LocationMembershipCreateInput });
      for (const row of snapshot.moduleDefinitions) await tx.moduleDefinition.create({ data: row as unknown as Prisma.ModuleDefinitionCreateInput });
      for (const row of snapshot.fieldDefinitions) {
        await tx.fieldDefinition.create({
          data: {
            ...row,
            options: row.options as Prisma.InputJsonValue,
            validationRules: row.validationRules as Prisma.InputJsonValue,
            defaultValue: row.defaultValue as Prisma.InputJsonValue,
          } as unknown as Prisma.FieldDefinitionCreateInput,
        });
      }
      for (const row of snapshot.configurationVersions) await tx.configurationVersion.create({ data: row as unknown as Prisma.ConfigurationVersionCreateInput });
      for (const row of snapshot.formLayouts) await tx.formLayout.create({ data: row as unknown as Prisma.FormLayoutCreateInput });
      for (const row of snapshot.tableViews) await tx.tableView.create({ data: row as unknown as Prisma.TableViewCreateInput });
      for (const row of snapshot.dashboardLayouts) await tx.dashboardLayout.create({ data: row as unknown as Prisma.DashboardLayoutCreateInput });
      for (const row of snapshot.documents) await tx.document.create({ data: { ...row, customFields: row.customFields as Prisma.InputJsonValue } });
      for (const row of snapshot.documentVersions) await tx.documentVersion.create({ data: row as unknown as Prisma.DocumentVersionCreateInput });
      for (const row of snapshot.obligations) await tx.obligation.create({ data: row as unknown as Prisma.ObligationCreateInput });
      for (const row of snapshot.reminders) await tx.reminder.create({ data: row as unknown as Prisma.ReminderCreateInput });
      for (const row of snapshot.suppliers) await tx.supplier.create({ data: { ...row, customFields: row.customFields as Prisma.InputJsonValue } });
      for (const row of snapshot.supplierContracts) await tx.supplierContract.create({ data: row as unknown as Prisma.SupplierContractCreateInput });
      for (const row of snapshot.fuelDeliveries) await tx.fuelDelivery.create({ data: { ...row, customFields: row.customFields as Prisma.InputJsonValue } });
      for (const row of snapshot.supplierInvoices) await tx.supplierInvoice.create({ data: row as unknown as Prisma.SupplierInvoiceCreateInput });
      for (const row of snapshot.invoiceLines) await tx.invoiceLine.create({ data: row as unknown as Prisma.InvoiceLineCreateInput });
      for (const row of snapshot.fuelReconciliations) await tx.fuelReconciliation.create({ data: row as unknown as Prisma.FuelReconciliationCreateInput });
      for (const row of snapshot.products) await tx.product.create({ data: { ...row, customFields: row.customFields as Prisma.InputJsonValue } });
      for (const row of snapshot.receipts) await tx.receipt.create({ data: row as unknown as Prisma.ReceiptCreateInput });
      for (const row of snapshot.receiptLines) await tx.receiptLine.create({ data: row as unknown as Prisma.ReceiptLineCreateInput });
      for (const row of snapshot.inventoryMovements) await tx.inventoryMovement.create({ data: row as unknown as Prisma.InventoryMovementCreateInput });
      for (const row of snapshot.employees) await tx.employee.create({ data: { ...row, customFields: row.customFields as Prisma.InputJsonValue } });
      for (const row of snapshot.employeeLocationAssignments) await tx.employeeLocationAssignment.create({ data: row as unknown as Prisma.EmployeeLocationAssignmentCreateInput });
      for (const row of snapshot.shifts) await tx.shift.create({ data: row as unknown as Prisma.ShiftCreateInput });
      for (const row of snapshot.attendanceEvents) await tx.attendanceEvent.create({ data: row as unknown as Prisma.AttendanceEventCreateInput });
      for (const row of snapshot.timesheets) await tx.timesheet.create({ data: row as unknown as Prisma.TimesheetCreateInput });
      for (const row of snapshot.auditEvents) await tx.auditEvent.create({ data: { ...row, metadata: row.metadata as Prisma.InputJsonValue } });
    });

    // Restore blobs to isolated directory and verify SHA-256 digests match DocumentVersion
    let verifiedFileHashes = 0;
    for (const [storageKey, b64] of Object.entries(snapshot.fileBlobs)) {
      const targetPath = path.resolve(restoreStorageDir, storageKey);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const bytes = Buffer.from(b64, "base64");
      await fs.writeFile(targetPath, bytes);

      const diskBytes = await fs.readFile(targetPath);
      const diskHash = crypto.createHash("sha256").update(diskBytes).digest("hex");
      const matchingVer = snapshot.documentVersions.find((v) => v.storageKey === storageKey);
      if (matchingVer && matchingVer.sha256Hash !== diskHash) {
        throw new Error(`Restored file hash mismatch for ${storageKey}`);
      }
      verifiedFileHashes += 1;
    }

    const sourceCounts = {
      organizations: organizations.length,
      locations: locations.length,
      documents: documents.length,
      documentVersions: documentVersions.length,
      obligations: obligations.length,
      fuelDeliveries: fuelDeliveries.length,
      supplierInvoices: supplierInvoices.length,
      fuelReconciliations: fuelReconciliations.length,
      products: products.length,
      inventoryMovements: inventoryMovements.length,
      employees: employees.length,
      shifts: shifts.length,
      timesheets: timesheets.length,
      configurationVersions: configurationVersions.length,
    };

    const restoredCounts = {
      organizations: await target.prisma.organization.count(),
      locations: await target.prisma.location.count(),
      documents: await target.prisma.document.count(),
      documentVersions: await target.prisma.documentVersion.count(),
      obligations: await target.prisma.obligation.count(),
      fuelDeliveries: await target.prisma.fuelDelivery.count(),
      supplierInvoices: await target.prisma.supplierInvoice.count(),
      fuelReconciliations: await target.prisma.fuelReconciliation.count(),
      products: await target.prisma.product.count(),
      inventoryMovements: await target.prisma.inventoryMovement.count(),
      employees: await target.prisma.employee.count(),
      shifts: await target.prisma.shift.count(),
      timesheets: await target.prisma.timesheet.count(),
      configurationVersions: await target.prisma.configurationVersion.count(),
    };

    // Reconcile financial & stock totals across all four modules
    const sumNum = (vals: Array<{ toString: () => string }>) =>
      vals.reduce((acc, v) => acc + Number(v.toString()), 0).toFixed(4);

    const restoredObs = await target.prisma.obligation.findMany();
    const restoredInvs = await target.prisma.supplierInvoice.findMany();
    const restoredMoves = await target.prisma.inventoryMovement.findMany();
    const restoredTimesheets = await target.prisma.timesheet.findMany();

    const reconciledTotalsMatched =
      sumNum(obligations.map((o) => o.amount ?? "0")) === sumNum(restoredObs.map((o) => o.amount ?? "0")) &&
      sumNum(supplierInvoices.map((i) => i.invoiceTotal)) === sumNum(restoredInvs.map((i) => i.invoiceTotal)) &&
      sumNum(inventoryMovements.map((m) => m.quantityDeltaEaches)) ===
        sumNum(restoredMoves.map((m) => m.quantityDeltaEaches)) &&
      timesheets.reduce((a, t) => a + t.regularMinutes, 0) ===
        restoredTimesheets.reduce((a, t) => a + t.regularMinutes, 0);

    const integrityMatched = JSON.stringify(sourceCounts) === JSON.stringify(restoredCounts) && reconciledTotalsMatched;
    return {
      checksumSha256,
      sourceCounts,
      restoredCounts,
      integrityMatched,
      verifiedFileHashes,
      reconciledTotalsMatched,
      elapsedMs: Date.now() - startedAt,
      restoredAtUtc: new Date().toISOString(),
    };
  } finally {
    await target.cleanup();
    await fs.rm(restoreStorageDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
