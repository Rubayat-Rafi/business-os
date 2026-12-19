import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createConfiguredApp } from "../../apps/api/src/main.js";
import { startIsolatedPostgresHarness, type TestDbHarness } from "../helpers/pg-test-harness.js";

const DEV_PASSWORD = "BusinessOS-Dev-2026!";

describe("Inventory barcode / UPC / SKU scan lookup", () => {
  let dbHarness: TestDbHarness;
  let app: INestApplication;
  let storageDir: string;
  let ownerToken = "";
  let managerToken = "";
  let store1 = "";
  let store3 = "";
  let createdProductId = "";
  const testUpc = "012000001536";
  const testSku = "SCAN-PEPSI-20OZ";

  const api = () => request(app.getHttpServer());
  const login = async (email: string) =>
    (await api().post("/api/v1/auth/login").send({ email, password: DEV_PASSWORD }).expect(201)).body.accessToken as string;

  beforeAll(async () => {
    storageDir = path.join(os.tmpdir(), `businessos-inv-scan-${Date.now()}`);
    process.env.LOCAL_STORAGE_ROOT = storageDir;
    process.env.AUTH_TOKEN_SECRET = "test-auth-secret-minimum-32-characters";
    process.env.STORAGE_SIGNING_SECRET = "test-storage-secret-minimum-32-chars";
    process.env.EMAIL_WEBHOOK_SECRET = "test-webhook-secret-minimum-32-chars";

    dbHarness = await startIsolatedPostgresHarness();
    app = await createConfiguredApp();
    await app.init();

    ownerToken = await login("owner@starmike-synth.local");
    managerToken = await login("manager@starmike-synth.local");

    const locsRes = await api().get("/api/v1/locations").set("Authorization", `Bearer ${ownerToken}`).expect(200);
    const locs = locsRes.body as Array<{ id: string; code: string }>;
    store1 = locs.find((l) => l.code === "SM-01")!.id;
    store3 = locs.find((l) => l.code === "SM-03")!.id;

    const prodRes = await api()
      .post("/api/v1/products")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ sku: testSku, upc: testUpc, name: "Pepsi 20oz Bottle", baseUnit: "each", casePackSize: 24 })
      .expect(201);
    createdProductId = prodRes.body.id as string;

    const recRes = await api()
      .post("/api/v1/inventory/receipts")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        locationId: store1,
        referenceNumber: `SCAN-RCV-${Date.now()}`,
        lines: [{ productId: createdProductId, receivedQuantity: "2", receivedUnit: "case", unitCost: "18.50" }],
      })
      .expect(201);

    await api()
      .post(`/api/v1/inventory/receipts/${recRes.body.id}/confirm`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(201);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await dbHarness.cleanup();
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("finds product by exact UPC, leading-zero EAN-13, and SKU with stock, movements, and receipts", async () => {
    for (const queryCode of [testUpc, `0${testUpc}`, testSku]) {
      const res = await api()
        .get(`/api/v1/inventory/scan/${encodeURIComponent(queryCode)}?lookupExternal=false`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .expect(200);

      expect(res.body.found).toBe(true);
      expect(res.body.product.id).toBe(createdProductId);
      expect(res.body.product.upc).toBe(testUpc);
      expect(res.body.product.sku).toBe(testSku);
      expect(res.body.product.casePackSize).toBe(24);
      expect(res.body.totalOnHandEaches).toBe("48.0000");

      const sm01 = (res.body.balances as Array<{ locationId: string; onHandEaches: string }>).find((b) => b.locationId === store1);
      expect(sm01?.onHandEaches).toBe("48.0000");
      expect(res.body.balances.length).toBeGreaterThanOrEqual(2);
      expect(res.body.recentMovements.length).toBeGreaterThanOrEqual(1);
      expect(res.body.recentReceipts.length).toBeGreaterThanOrEqual(1);
      expect(res.body.recentReceipts[0].unitCost).toBe("18.5");
    }
  });

  it("returns found=false and null externalSuggestion for unknown barcode when lookupExternal=false", async () => {
    const res = await api()
      .get("/api/v1/inventory/scan/999999999991?lookupExternal=false")
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(200);

    expect(res.body.found).toBe(false);
    expect(res.body.product).toBeNull();
    expect(res.body.normalizedDigits).toBe("999999999991");
    expect(res.body.balances).toEqual([]);
    expect(res.body.externalSuggestion).toBeNull();
  });

  it("enforces manager location scope on scan lookups", async () => {
    await api()
      .get(`/api/v1/inventory/scan/${testUpc}?locationId=${store3}&lookupExternal=false`)
      .set("Authorization", `Bearer ${managerToken}`)
      .expect(403);

    const scoped = await api()
      .get(`/api/v1/inventory/scan/${testUpc}?lookupExternal=false`)
      .set("Authorization", `Bearer ${managerToken}`)
      .expect(200);

    expect(scoped.body.found).toBe(true);
    const ids = (scoped.body.balances as Array<{ locationId: string }>).map((b) => b.locationId);
    expect(ids).toContain(store1);
    expect(ids).not.toContain(store3);
  });

  it("imports distributor invoice products with 11-digit UPC normalization, pack size, cost, and confirmed receipt", async () => {
    const importRes = await api()
      .post("/api/v1/inventory/import-products")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        locationId: store1,
        createReceipt: true,
        confirmReceipt: true,
        referenceNumber: `SG-IMP-${Date.now()}`,
        items: [
          {
            sku: "680861",
            upc: "88076186958",
            name: "ASTRAL TEQUILA BLANCO 80",
            baseUnit: "each",
            casePackSize: 6,
            size: "750ML",
            casePrice: "105.54",
            bottleCost: "15.99",
            vendor: "Southern Glazer's of LA",
            receiveCases: 2,
          },
        ],
      })
      .expect(201);

    expect(importRes.body.createdCount).toBe(1);
    expect(importRes.body.confirmed).toBe(true);
    expect(importRes.body.receiptId).toBeTruthy();

    // Scan by 11-digit, 12-digit UPC-A, and 13-digit EAN-13 all match the imported bottle
    for (const code of ["88076186958", "088076186958", "0088076186958"]) {
      const scanRes = await api()
        .get(`/api/v1/inventory/scan/${code}?lookupExternal=false`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .expect(200);

      expect(scanRes.body.found).toBe(true);
      expect(scanRes.body.product.upc).toBe("088076186958");
      expect(scanRes.body.product.casePackSize).toBe(6);
      expect(scanRes.body.product.customFields).toMatchObject({
        size: "750ML",
        netBottleCost: "15.99",
        casePrice: "105.54",
        vendor: "Southern Glazer's of LA",
      });
      expect(scanRes.body.totalOnHandEaches).toBe("12.0000");
      expect(scanRes.body.recentReceipts[0].unitCost).toBe("15.99");
    }
  });
});
