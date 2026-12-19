import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ERROR_CODES } from "@businessos/shared";
import { createConfiguredApp } from "../../apps/api/src/main.js";
import { startIsolatedPostgresHarness, type TestDbHarness } from "../helpers/pg-test-harness.js";

const DEV_PASSWORD = "BusinessOS-Dev-2026!";

describe("BusinessOS Step 2 Modules Integration", () => {
  let dbHarness: TestDbHarness;
  let app: INestApplication;
  let storageDir: string;

  let founderToken = "";
  let summitOwnerToken = "";
  let summitManagerToken = "";
  let summitEmployeeToken = "";
  let harborOwnerToken = "";

  let summitOrgId = "";
  let summitLocations: Array<{ id: string; code: string; inventoryAuthorityMode: string }> = [];

  beforeAll(async () => {
    storageDir = path.join(os.tmpdir(), `businessos-step2-storage-${Date.now()}`);
    process.env.LOCAL_STORAGE_ROOT = storageDir;
    process.env.AUTH_TOKEN_SECRET = "test-auth-secret-minimum-32-characters";
    process.env.STORAGE_SIGNING_SECRET = "test-storage-secret-minimum-32-chars";

    dbHarness = await startIsolatedPostgresHarness();
    app = await createConfiguredApp();
    await app.init();

    const login = async (email: string) => {
      const res = await request(app.getHttpServer())
        .post("/api/v1/auth/login")
        .send({ email, password: DEV_PASSWORD })
        .expect(201);
      return res.body as { accessToken: string; activeOrganizationId: string | null };
    };

    founderToken = (await login("founder@businessos.local")).accessToken;
    const sOwner = await login("owner@starmike-synth.local");
    summitOwnerToken = sOwner.accessToken;
    summitOrgId = sOwner.activeOrganizationId!;
    summitManagerToken = (await login("manager@starmike-synth.local")).accessToken;
    summitEmployeeToken = (await login("employee@starmike-synth.local")).accessToken;
    harborOwnerToken = (await login("owner@harbor-synth.local")).accessToken;

    const locRes = await request(app.getHttpServer())
      .get("/api/v1/locations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    summitLocations = locRes.body;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (dbHarness) await dbHarness.cleanup();
    if (storageDir) await fs.rm(storageDir, { recursive: true, force: true });
  });

  it("enforces founder-only view/layout mutations and publishes table/form/dashboard views", async () => {
    await request(app.getHttpServer())
      .put("/api/v1/views/table")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        organizationId: summitOrgId,
        moduleKey: "fuel_delivery",
        name: "Default Fuel Table",
        columns: [{ key: "bolReference", label: "BOL", visible: true, order: 1 }],
      })
      .expect(403);

    await request(app.getHttpServer())
      .put("/api/v1/dashboard/layout")
      .set("Authorization", `Bearer ${founderToken}`)
      .send({
        organizationId: summitOrgId,
        name: "Owner Overview",
        widgets: [{ widgetKey: "fuel_flags", title: "Fuel Flags", visible: true, order: 1 }],
      })
      .expect(200);

    const views = await request(app.getHttpServer())
      .get("/api/v1/views")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(views.body.dashboardLayouts.length).toBeGreaterThanOrEqual(1);
  });

  it("handles Vault obligations, missing-date review, reminders, document versions, and paid resolution", async () => {
    const store1 = summitLocations.find((l) => l.code === "SM-01")!;
    const docUpload = await request(app.getHttpServer())
      .post("/api/v1/documents/upload")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .field("documentType", "license")
      .field("title", "UST Operating License 2027")
      .field("scopeType", "locations")
      .field("locationIds", JSON.stringify([store1.id]))
      .attach("file", Buffer.from("UST License PDF Bytes"), { filename: "ust.pdf", contentType: "application/pdf" })
      .expect(201);

    const docId = docUpload.body.document.id as string;

    // Missing date enters draft review rather than inventing deadline
    const noDateOb = await request(app.getHttpServer())
      .post("/api/v1/obligations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        documentId: docId,
        locationId: store1.id,
        obligationType: "license_renewal",
        title: "Missing Date License",
        verifyNow: true,
      })
      .expect(201);
    expect(noDateOb.body.status).toBe("draft");
    expect(noDateOb.body.reminders).toHaveLength(0);

    // Verified expiry creates scheduled reminders
    const withDateOb = await request(app.getHttpServer())
      .post("/api/v1/obligations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        documentId: docId,
        locationId: store1.id,
        obligationType: "license_renewal",
        title: "Verified UST License Renewal",
        expiryDate: "2027-06-01T00:00:00.000Z",
        verifyNow: true,
      })
      .expect(201);
    expect(withDateOb.body.status).toBe("upcoming");
    expect(withDateOb.body.reminders.length).toBe(6);

    // Renewed document version preserves original version
    const verRes = await request(app.getHttpServer())
      .post(`/api/v1/documents/${docId}/versions`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .attach("file", Buffer.from("UST License Renewal v2"), { filename: "ust_v2.pdf", contentType: "application/pdf" })
      .expect(201);
    expect(verRes.body.version.versionNumber).toBe(2);

    // Resolving as paid cancels scheduled reminders
    const paidRes = await request(app.getHttpServer())
      .post(`/api/v1/obligations/${withDateOb.body.id}/resolve`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({ resolutionStatus: "paid", note: "Paid check #402" })
      .expect(201);
    expect(paidRes.body.status).toBe("paid");
    expect(paidRes.body.reminders.every((r: { status: string }) => r.status === "canceled")).toBe(true);
  });

  it("runs two-stage fuel verification ($200 discrepancy), prevents double counting, and tracks dispute recovery", async () => {
    const store1 = summitLocations.find((l) => l.code === "SM-01")!;
    const suppliers = await request(app.getHttpServer())
      .get("/api/v1/fuel/suppliers")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    const supplierId = suppliers.body[0].id as string;

    const contracts = await request(app.getHttpServer())
      .get("/api/v1/fuel/contracts")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    const contractId = contracts.body[0].id as string;

    const deliveries = await request(app.getHttpServer())
      .get("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    const bol1001 = deliveries.body.find((d: { bolReference: string }) => d.bolReference === "SYNTH-BOL-1001");
    expect(bol1001).toBeDefined();

    const invoiceRes = await request(app.getHttpServer())
      .post("/api/v1/fuel/invoices")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store1.id,
        supplierId,
        invoiceNumber: "INV-FUEL-9001",
        invoiceDate: "2026-12-12T00:00:00.000Z",
        invoiceTotal: "5200.0000",
        lines: [
          {
            fuelGrade: "regular",
            invoicedQuantity: "2000.0000",
            invoicedUnitPrice: "2.6000",
            lineSubtotal: "5200.0000",
            fuelDeliveryId: bol1001.id,
          },
        ],
      })
      .expect(201);

    // Duplicate invoice number without correction/credit flag is rejected cleanly
    await request(app.getHttpServer())
      .post("/api/v1/fuel/invoices")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store1.id,
        supplierId,
        invoiceNumber: "INV-FUEL-9001",
        invoiceDate: "2026-12-12T00:00:00.000Z",
        invoiceTotal: "5200.0000",
        lines: [
          {
            fuelGrade: "regular",
            invoicedQuantity: "2000.0000",
            invoicedUnitPrice: "2.6000",
            lineSubtotal: "5200.0000",
          },
        ],
      })
      .expect(409);

    const reconRes = await request(app.getHttpServer())
      .post("/api/v1/fuel/reconciliations/run")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store1.id,
        fuelDeliveryId: bol1001.id,
        supplierInvoiceId: invoiceRes.body.id,
        contractId,
      })
      .expect(201);

    expect(reconRes.body.status).toBe("discrepancy_verified");
    expect(reconRes.body.priceVarianceAmount).toBe("200");
    expect(reconRes.body.verifiedDiscrepancyAmount).toBe("200");

    // Dispute -> Credit Received lifecycle
    await request(app.getHttpServer())
      .post(`/api/v1/fuel/reconciliations/${reconRes.body.id}/review`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({ action: "dispute", note: "Contract price was $2.50/gal" })
      .expect(201);

    const credited = await request(app.getHttpServer())
      .post(`/api/v1/fuel/reconciliations/${reconRes.body.id}/review`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({ action: "credit_received", recoveredCreditAmount: "200.0000", note: "Credit memo CM-12" })
      .expect(201);
    expect(credited.body.status).toBe("credit_received");
    expect(credited.body.recoveredCreditAmount).toBe("200");

    const packet = await request(app.getHttpServer())
      .get(`/api/v1/fuel/reconciliations/${reconRes.body.id}/dispute-packet`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(packet.body.summary.recoveredCreditAmount).toBe("200");
  });

  it("enforces case conversion, duplicate sales idempotency, and dual inventory authority modes", async () => {
    const store1 = summitLocations.find((l) => l.code === "SM-01")!; // businessos_ledger
    const store2 = summitLocations.find((l) => l.code === "SM-02")!; // external_authority
    expect(store1.inventoryAuthorityMode).toBe("businessos_ledger");
    expect(store2.inventoryAuthorityMode).toBe("external_authority");

    const prods = await request(app.getHttpServer())
      .get("/api/v1/products")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    const cola = prods.body.find((p: { sku: string }) => p.sku === "SKU-COLA-20OZ");
    expect(cola).toBeDefined();

    // Receive 10 cases * 24 = 240 eaches at SM-01 (initial seed was 18 -> 258)
    const draftRcv = await request(app.getHttpServer())
      .post("/api/v1/inventory/receipts")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store1.id,
        referenceNumber: "RCV-CASE-10",
        lines: [{ productId: cola.id, receivedQuantity: "10", receivedUnit: "case" }],
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/inventory/receipts/${draftRcv.body.id}/confirm`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(201);

    // Import 2 sales at SM-01 and attempt duplicate commit -> only subtracted once!
    const preview1 = await request(app.getHttpServer())
      .post("/api/v1/imports/preview")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store1.id,
        sourceType: "csv",
        fileName: "sales-day1.csv",
        rows: [
          {
            providerTransactionId: "TX-101",
            lineId: "1",
            skuOrUpc: "SKU-COLA-20OZ",
            quantity: "8",
            transactionType: "sale",
            eventTimeUtc: "2026-12-11T15:00:00.000Z",
          },
        ],
      })
      .expect(201);

    const commit1 = await request(app.getHttpServer())
      .post(`/api/v1/imports/${preview1.body.id}/commit`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(201);
    expect(commit1.body.postedMovements).toBe(1);

    // Re-importing same transaction ID skips duplicate
    const previewDup = await request(app.getHttpServer())
      .post("/api/v1/imports/preview")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store1.id,
        sourceType: "csv",
        fileName: "sales-day1-dup.csv",
        rows: [
          {
            providerTransactionId: "TX-101",
            lineId: "1",
            skuOrUpc: "SKU-COLA-20OZ",
            quantity: "8",
            transactionType: "sale",
            eventTimeUtc: "2026-12-11T15:00:00.000Z",
          },
        ],
      })
      .expect(201);
    const commitDup = await request(app.getHttpServer())
      .post(`/api/v1/imports/${previewDup.body.id}/commit`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(201);
    expect(commitDup.body.skippedDuplicates).toBe(1);

    // Balance at SM-01 = 18 + 240 - 8 = 250.0000
    const bal1 = await request(app.getHttpServer())
      .get(`/api/v1/inventory/balances?locationId=${store1.id}`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(bal1.body[0].onHandEaches).toBe("250.0000");

    // External authority SM-02: snapshot 120.0000 must NOT be subtracted by POS sales import
    await request(app.getHttpServer())
      .post("/api/v1/inventory/snapshots")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store2.id,
        productId: cola.id,
        quantityEaches: "120.0000",
        asOfUtc: "2026-12-11T18:00:00.000Z",
        sourceSystem: "mock-passport",
      })
      .expect(201);

    const extPreview = await request(app.getHttpServer())
      .post("/api/v1/imports/preview")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: store2.id,
        sourceType: "csv",
        fileName: "ext-sales.csv",
        rows: [
          {
            providerTransactionId: "EXT-TX-1",
            lineId: "1",
            skuOrUpc: "SKU-COLA-20OZ",
            quantity: "10",
            transactionType: "sale",
            eventTimeUtc: "2026-12-11T19:00:00.000Z",
          },
        ],
      })
      .expect(201);

    const extCommit = await request(app.getHttpServer())
      .post(`/api/v1/imports/${extPreview.body.id}/commit`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(201);
    expect(extCommit.body.postedMovements).toBe(0);

    const bal2 = await request(app.getHttpServer())
      .get(`/api/v1/inventory/balances?locationId=${store2.id}`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(bal2.body[0].onHandEaches).toBe("120.0000");
  });

  it("enforces workforce attendance idempotency, overnight shift math, manager audit, and employee privacy", async () => {
    const store1 = summitLocations.find((l) => l.code === "SM-01")!;

    // Employee sees only own record
    const empList = await request(app.getHttpServer())
      .get("/api/v1/workforce/employees")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .expect(200);
    expect(empList.body).toHaveLength(1);
    const empId = empList.body[0].id as string;

    // Anchor overnight shift timestamps relative to now so employee punches stay inside the 72-hour window.
    const anchorMs = Math.floor((Date.now() - 24 * 3_600_000) / 3_600_000) * 3_600_000;
    const atOffset = (minutes: number) => new Date(anchorMs + minutes * 60_000).toISOString();
    const shiftStart = atOffset(0);
    const shiftEnd = atOffset(8 * 60);
    const shiftBody = {
      employeeId: empId,
      locationId: store1.id,
      scheduledStartUtc: shiftStart,
      scheduledEndUtc: shiftEnd,
    };
    await request(app.getHttpServer()).post("/api/v1/workforce/shifts")
      .set("Authorization", `Bearer ${summitOwnerToken}`).send(shiftBody).expect(201);
    await request(app.getHttpServer()).post("/api/v1/workforce/shifts")
      .set("Authorization", `Bearer ${summitOwnerToken}`).send(shiftBody).expect(409);
    await request(app.getHttpServer()).post("/api/v1/workforce/shifts")
      .set("Authorization", `Bearer ${summitEmployeeToken}`).send(shiftBody).expect(403);
    const schedule = await request(app.getHttpServer()).get("/api/v1/workforce/shifts")
      .set("Authorization", `Bearer ${summitEmployeeToken}`).expect(200);
    expect(schedule.body).toHaveLength(1);
    expect(schedule.body[0].employeeId).toBe(empId);

    // Clock in overnight
    await request(app.getHttpServer())
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .send({
        locationId: store1.id,
        eventType: "clock_in",
        eventTimeUtc: shiftStart,
        clientEventId: "evt-clockin-1",
      })
      .expect(201);

    // Same clientEventId is idempotent replay
    const replay = await request(app.getHttpServer())
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .send({
        locationId: store1.id,
        eventType: "clock_in",
        eventTimeUtc: shiftStart,
        clientEventId: "evt-clockin-1",
      })
      .expect(201);
    expect(replay.body.idempotentReplay).toBe(true);

    // Different clientEventId duplicate clock_in is rejected
    await request(app.getHttpServer())
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .send({
        locationId: store1.id,
        eventType: "clock_in",
        eventTimeUtc: atOffset(5),
        clientEventId: "evt-clockin-dup",
      })
      .expect(409);

    // Break + overnight clock out
    await request(app.getHttpServer())
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .send({
        locationId: store1.id,
        eventType: "break_start",
        eventTimeUtc: atOffset(4 * 60),
        clientEventId: "evt-brk-1",
      })
      .expect(201);

    await request(app.getHttpServer())
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .send({
        locationId: store1.id,
        eventType: "break_end",
        eventTimeUtc: atOffset(4 * 60 + 30),
        clientEventId: "evt-brk-2",
      })
      .expect(201);

    await request(app.getHttpServer())
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${summitEmployeeToken}`)
      .send({
        locationId: store1.id,
        eventType: "clock_out",
        eventTimeUtc: shiftEnd,
        clientEventId: "evt-clockout-1",
      })
      .expect(201);

    // Manager generates & approves timesheet (450 worked mins, 30 break mins)
    const ts = await request(app.getHttpServer())
      .post("/api/v1/workforce/timesheets/generate")
      .set("Authorization", `Bearer ${summitManagerToken}`)
      .send({
        employeeId: empId,
        locationId: store1.id,
        periodStartUtc: atOffset(-2 * 60),
        periodEndUtc: atOffset(10 * 60),
      })
      .expect(201);
    expect(ts.body.regularMinutes).toBe(450);
    expect(ts.body.breakMinutes).toBe(30);

    const approved = await request(app.getHttpServer())
      .post(`/api/v1/workforce/timesheets/${ts.body.id}/approve`)
      .set("Authorization", `Bearer ${summitManagerToken}`)
      .expect(201);
    expect(approved.body.status).toBe("approved");

    // Cross-tenant Harbor owner cannot access Summit dashboard or workforce
    await request(app.getHttpServer())
      .get("/api/v1/dashboard/overview")
      .set("Authorization", `Bearer ${harborOwnerToken}`)
      .set("X-Organization-Id", summitOrgId)
      .expect(403)
      .then((res) => {
        expect(res.body.code).toBe(ERROR_CODES.FORBIDDEN_TENANT_SCOPE);
      });

    // Summit owner dashboard overview reflects actual stored records
    const dash = await request(app.getHttpServer())
      .get("/api/v1/dashboard/overview")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(dash.body.storeComparison).toHaveLength(summitLocations.length);
    expect(Number(dash.body.kpis.fuelRecoveredCredit)).toBe(200);
  });
});
