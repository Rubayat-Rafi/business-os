import { shutdownPythonOcr } from "../../packages/integrations/src/document-reader/python-ocr.js";
import type { INestApplication } from "@nestjs/common";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConfiguredApp } from "../../apps/api/src/main.js";
import { startIsolatedPostgresHarness, type TestDbHarness } from "../helpers/pg-test-harness.js";

const requireFromIntegrations = createRequire(new URL("../../packages/integrations/package.json", import.meta.url));
const { createCanvas } = requireFromIntegrations("@napi-rs/canvas") as {
  createCanvas: (w: number, h: number) => {
    getContext: (kind: "2d") => {
      fillStyle: string;
      font: string;
      fillRect: (x: number, y: number, w: number, h: number) => void;
      fillText: (text: string, x: number, y: number) => void;
    };
    toBuffer: (mime: "image/png") => Buffer;
  };
};

const DEV_PASSWORD = "BusinessOS-Dev-2026!";

function renderSyntheticScanPng(lines: string[]): Buffer {
  const canvas = createCanvas(960, 460);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 960, 460);
  ctx.fillStyle = "#000000";
  ctx.font = "28px sans-serif";
  lines.forEach((line, idx) => {
    ctx.fillText(line, 40, 65 + idx * 55);
  });
  return canvas.toBuffer("image/png");
}

describe("OCR Scanner & Records tab end-to-end persistence and destination routing", () => {
  let dbHarness: TestDbHarness;
  let app: INestApplication;
  let storageDir: string;
  let token = "";
  let storeA = "";

  const api = () => request(app.getHttpServer());
  const auth = (r: request.Test) => r.set("Authorization", `Bearer ${token}`);

  beforeAll(async () => {
    storageDir = path.join(os.tmpdir(), `businessos-ocr-records-${Date.now()}`);
    process.env.LOCAL_STORAGE_ROOT = storageDir;
    process.env.AUTH_TOKEN_SECRET = "test-auth-secret-minimum-32-characters";
    process.env.STORAGE_SIGNING_SECRET = "test-storage-secret-minimum-32-chars";
    process.env.EMAIL_WEBHOOK_SECRET = "test-webhook-secret-minimum-32-chars";

    dbHarness = await startIsolatedPostgresHarness();
    app = await createConfiguredApp();
    await app.init();

    const login = await api().post("/api/v1/auth/login").send({ email: "owner@starmike-synth.local", password: DEV_PASSWORD }).expect(201);
    token = login.body.accessToken as string;
    const locs = await auth(api().get("/api/v1/locations")).expect(200);
    storeA = (locs.body as Array<{ id: string; code: string }>).find((l) => l.code === "SM-01")!.id;
  }, 120_000);

  afterAll(async () => {
    shutdownPythonOcr();
    await app.close();
    await dbHarness.cleanup();
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  async function scanAndWait(fileName: string, pngBytes: Buffer, scanMode: "hybrid" | "rapidocr" | "openai" = "hybrid") {
    const queued = await auth(api().post("/api/v1/ocr-records/scan"))
      .send({
        fileName,
        mimeType: "image/png",
        contentBase64: pngBytes.toString("base64"),
        locationId: storeA,
        scanMode,
      })
      .expect(201);
    expect(queued.body.fileName).toBe(fileName);
    const jobId = queued.body.jobId as string;

    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((r) => setTimeout(r, 250));
      const res = await auth(api().get(`/api/v1/ocr-records/jobs/${jobId}`)).expect(200);
      if (res.body.status === "needs_review") {
        return res.body.result.recordId as string;
      }
      if (res.body.status === "failed") {
        throw new Error(`OCR scan failed: ${res.body.error}`);
      }
    }
    throw new Error("OCR scan job timed out");
  }

  it("scans an image copy into structured columns, allows editing, approves to Bills & Renewals, and exports CSV", async () => {
    const png = renderSyntheticScanPng([
      "DELTA POWER UTILITY",
      "Invoice No. DP-44021",
      "Invoice Date: 12/14/2026",
      "Due Date: 12/30/2026",
      "Total Due: $415.75",
    ]);

    const recordId = await scanAndWait("delta-power-scan.png", png);

    const fetched = await auth(api().get(`/api/v1/ocr-records/${recordId}`)).expect(200);
    expect(fetched.body.status).toBe("pending_review");
    expect(fetched.body.readMethod).toBe("image_ocr");
    expect(fetched.body.rawText).toContain("DP-44021");

    // Edit extracted columns before approving
    const edited = await auth(api().patch(`/api/v1/ocr-records/${recordId}`))
      .send({
        vendor: "Delta Power Utility LLC",
        referenceNumber: "DP-44021",
        documentDate: "2026-12-14",
        dueDate: "2026-12-30",
        total: "420.00",
        notes: "Corrected total from scan",
        lineItems: [
          {
            code: "ELEC-01",
            description: "Monthly electric service",
            quantity: "1",
            unit: "mo",
            size: "",
            unitPrice: "420.00",
            discount: "",
            amount: "420.00",
            fuelGrade: "",
            page: 1,
            evidence: "Edited row",
          },
        ],
      })
      .expect(200);
    expect(edited.body.wasEdited).toBe(true);
    expect(edited.body.vendor).toBe("Delta Power Utility LLC");

    // Approve and ask to save to Bills & Renewals (vault) with reminder
    const approved = await auth(api().post(`/api/v1/ocr-records/${recordId}/approve`))
      .send({
        destination: "vault",
        locationId: storeA,
        createObligation: true,
      })
      .expect(201);
    expect(approved.body.record.status).toBe("approved");
    expect(approved.body.record.saveDestination).toBe("vault");
    expect(approved.body.postedTargetType).toBe("obligation");

    // Verify record appears in OCR Records list and obligation appears in Bills & Renewals
    const list = await auth(api().get("/api/v1/ocr-records")).expect(200);
    expect((list.body as Array<{ id: string }>).some((r) => r.id === recordId)).toBe(true);

    const obligations = await auth(api().get("/api/v1/obligations")).expect(200);
    expect((obligations.body as Array<{ id: string }>).some((o) => o.id === approved.body.postedTargetId)).toBe(true);

    // Export CSV works cleanly
    const csv = await auth(api().get("/api/v1/ocr-records/export")).expect(200);
    expect(csv.text).toContain("Delta Power Utility LLC");
    expect(csv.text).toContain("DP-44021");
  }, 60_000);

  it("posts approved fuel delivery scan directly to the Fuel tab while keeping detailed OCR record", async () => {
    const png = renderSyntheticScanPng([
      "VALERO FUEL TERMINAL",
      "BOL-99021",
      "Delivery Date: 12/14/2026",
      "Diesel 3,200 gal @ $2.850",
    ]);

    const recordId = await scanAndWait("bol-99021.png", png);

    const approved = await auth(api().post(`/api/v1/ocr-records/${recordId}/approve`))
      .send({
        destination: "fuel_delivery",
        locationId: storeA,
        finalData: {
          vendor: "Valero Fuel Terminal",
          referenceNumber: "BOL-99021",
          documentDate: "2026-12-14",
          lineItems: [
            {
              code: "",
              description: "Diesel 3,200 gal",
              quantity: "3200",
              unit: "gal",
              size: "",
              unitPrice: "2.850",
              discount: "",
              amount: "9120.00",
              fuelGrade: "Diesel",
              page: 1,
              evidence: "Diesel 3,200 gal @ $2.850",
            },
          ],
        },
      })
      .expect(201);

    expect(approved.body.record.status).toBe("approved");
    expect(approved.body.record.saveDestination).toBe("fuel_delivery");
    expect(approved.body.postedTargetType).toBe("fuel_delivery");

    const deliveries = await auth(api().get("/api/v1/fuel/deliveries")).expect(200);
    expect((deliveries.body as Array<{ bolReference?: string }>).some((d) => d.bolReference === "BOL-99021")).toBe(true);
  }, 60_000);

  it("remembers vendor default destination in rapidocr mode and auto-creates products on inventory approval", async () => {
    const repeatPng = renderSyntheticScanPng([
      "DELTA POWER UTILITY LLC",
      "Invoice No. DP-44099",
      "Total Due: $195.00",
    ]);
    const repeatId = await scanAndWait("delta-power-feb.png", repeatPng, "rapidocr");
    await auth(api().patch(`/api/v1/ocr-records/${repeatId}`))
      .send({ vendor: "Delta Power Utility LLC" })
      .expect(200);
    const repeatDetail = await auth(api().get(`/api/v1/ocr-records/${repeatId}`)).expect(200);
    expect(repeatDetail.body.suggestedDestination).toBe("vault");
    expect(repeatDetail.body.suggestedLocationId).toBe(storeA);

    const invPng = renderSyntheticScanPng([
      "BAYOU WHOLESALE DISTRIBUTORS",
      "Invoice No. BW-8801",
      "Total: $144.00",
    ]);
    const invId = await scanAndWait("bayou-stock.png", invPng, "rapidocr");
    const approved = await auth(api().post(`/api/v1/ocr-records/${invId}/approve`))
      .send({
        destination: "inventory_receipt",
        locationId: storeA,
        autoCreateProducts: true,
        finalData: {
          vendor: "Bayou Wholesale",
          referenceNumber: "BW-8801",
          lineItems: [
            {
              code: "BW-CHIPS-24",
              description: "Kettle Potato Chips 24ct",
              quantity: "3",
              unit: "case",
              size: "",
              unitPrice: "48.00",
              discount: "",
              amount: "144.00",
              fuelGrade: "",
              page: 1,
              evidence: "BW-CHIPS-24 3 cs $144.00",
            },
          ],
        },
      })
      .expect(201);
    expect(approved.body.record.status).toBe("approved");
    expect(approved.body.record.saveDestination).toBe("inventory_receipt");
    expect(approved.body.postedTargetType).toBe("inventory_receipt");
    expect(approved.body.postedTargetId).toBeTruthy();
  }, 60_000);

  it("supports bulk approval and deleting unwanted OCR scans", async () => {
    const pngA = renderSyntheticScanPng(["ACME VENDOR A", "Invoice #A-100", "Total: $25.00"]);
    const pngB = renderSyntheticScanPng(["ACME VENDOR B", "Invoice #B-200", "Total: $50.00"]);
    const pngDelete = renderSyntheticScanPng(["MISTAKE SCAN", "Blank Page"]);

    const idA = await scanAndWait("bulk-a.png", pngA, "rapidocr");
    const idB = await scanAndWait("bulk-b.png", pngB, "rapidocr");
    const idDelete = await scanAndWait("unwanted.png", pngDelete, "rapidocr");

    const bulk = await auth(api().post("/api/v1/ocr-records/bulk-approve"))
      .send({ ids: [idA, idB], destination: "ocr_records" })
      .expect(201);
    expect(bulk.body.approvedCount).toBe(2);

    const recA = await auth(api().get(`/api/v1/ocr-records/${idA}`)).expect(200);
    expect(recA.body.status).toBe("approved");
    expect(recA.body.saveDestination).toBe("ocr_records");

    const deleted = await auth(api().delete(`/api/v1/ocr-records/${idDelete}`)).expect(200);
    expect(deleted.body).toEqual({ deleted: true, id: idDelete });
    await auth(api().get(`/api/v1/ocr-records/${idDelete}`)).expect(404);
  }, 60_000);

  it("reports OpenAI/ChatGPT & Python OCR status, falls back safely on openai scan without key, and surfaces OCR scans in Assistant", async () => {
    const readerCfg = await auth(api().get("/api/v1/ocr-records/reader")).expect(200);
    expect(typeof readerCfg.body.openAIConfigured).toBe("boolean");
    expect(readerCfg.body.model).toBeTruthy();

    const chatCfg = await auth(api().get("/api/v1/chatbot/status")).expect(200);
    expect(typeof chatCfg.body.openAIConfigured).toBe("boolean");
    expect(chatCfg.body.model).toBeTruthy();

    const origKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const png = renderSyntheticScanPng(["CHATGPT FALLBACK TEST", "Invoice #AI-707", "Total: $77.00"]);
      const recId = await scanAndWait("ai-fallback.png", png, "openai");
      const rec = await auth(api().get(`/api/v1/ocr-records/${recId}`)).expect(200);
      expect(rec.body.status).toBe("pending_review");
      expect(rec.body.warnings.join(" ")).toContain("OPENAI_API_KEY");

      const chatRes = await auth(api().post("/api/v1/chatbot/query"))
        .send({ question: "Any pending OCR receipts?" })
        .expect(201);
      expect(chatRes.body.answer).toContain("CHATGPT FALLBACK TEST");
      expect(chatRes.body.answer).toContain("77.00");
      expect((chatRes.body.items as Array<{ tab: string }>).some((i) => i.tab === "ocr")).toBe(true);
    } finally {
      if (origKey !== undefined) process.env.OPENAI_API_KEY = origKey;
    }
  }, 60_000);
});
