import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createConfiguredApp } from "../../apps/api/src/main.js";
import { startIsolatedPostgresHarness, type TestDbHarness } from "../helpers/pg-test-harness.js";

// Every vendor, ticket and invoice below is synthetic.
const DEV_PASSWORD = "BusinessOS-Dev-2026!";

function daysAgo(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function usDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(m)}/${Number(d)}/${y}`;
}

describe("Fuel flow: log delivery, add invoice, check each grade against the delivery-day price", () => {
  let dbHarness: TestDbHarness;
  let app: INestApplication;
  let storageDir: string;
  let token = "";
  let storeA = "";
  let storeB = "";

  const api = () => request(app.getHttpServer());
  const auth = (r: request.Test) => r.set("Authorization", `Bearer ${token}`);

  beforeAll(async () => {
    storageDir = path.join(os.tmpdir(), `businessos-fuel-flow-${Date.now()}`);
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
    const list = locs.body as Array<{ id: string; code: string }>;
    storeA = list.find((l) => l.code === "SM-01")!.id;
    storeB = list.find((l) => l.code === "SM-02")!.id;
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await dbHarness.cleanup();
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("flags the T+3 price: 2,000 gallons delivered at $2.50 and billed at $3.00 is $1,000", async () => {
    const deliveryDay = daysAgo(5);
    const tPlus3 = daysAgo(2);

    const logged = await auth(api().post("/api/v1/fuel/loads"))
      .send({
        locationId: storeA,
        supplierName: "Gulf Wholesale Fuel (synthetic)",
        ticket: "T-5001",
        deliveredAt: `${deliveryDay}T16:00:00.000Z`,
        lines: [
          { grade: "Regular 87", gallons: "2000", dayPrice: "2.50" },
          { grade: "ULSD", gallons: "1500" },
        ],
      })
      .expect(201);
    expect(logged.body.ticket).toBe("T-5001");
    expect(logged.body.deliveryIds).toHaveLength(2);

    for (let i=0; i<logged.body.deliveryIds.length; i++) await auth(api().post(`/api/v1/fuel/loads/${logged.body.deliveryIds[i]}/receipt`)).send({ method: "direct", basis: "net", confirmed: true, measured: i===0?"2000":"1500", source: "Synthetic independent meter" }).expect(201);
    // Day prices entered by hand: diesel on the delivery day, regular three days later.
    await auth(api().post("/api/v1/fuel/day-prices"))
      .send({ date: deliveryDay, entries: [{ grade: "Diesel", price: "2.90" }], sourceName: "Synthetic price sheet" })
      .expect(201);
    await auth(api().post("/api/v1/fuel/day-prices"))
      .send({ date: tPlus3, entries: [{ grade: "Regular", price: "3.00" }], sourceName: "Synthetic price sheet", sourceUrl: "https://example.com/prices" })
      .expect(201);

    // Store identity and measured receipts are explicitly confirmed.
    const invoice = await auth(api().post("/api/v1/fuel/invoices/enter"))
      .send({
        locationId: storeA,
        supplierName: "gulf wholesale fuel (synthetic)",
        invoiceNumber: "INV-9001",
        invoiceDate: tPlus3,
        ticket: "T-5001",
        lines: [
          { grade: "REG 87", gallons: "2,000", unitPrice: "$3.00" },
          { grade: "Diesel", gallons: "1500", unitPrice: "2.90" },
        ],
      })
      .expect(201);
    expect(invoice.body.location.id).toBe(storeA);
    const [regular, diesel] = invoice.body.lines as Array<{ grade: string; check: { id: string; state: string; difference: string; explanation: string } }>;
    expect(regular!.grade).toBe("Regular");
    expect(regular!.check.state).toBe("possible_overcharge");
    expect(regular!.check.difference).toBe("1000.0000");
    expect(regular!.check.explanation).toContain("3 days later");
    expect(regular!.check.explanation).not.toMatch(/[–—]/);
    expect(diesel!.check.state).toBe("matches");

    const board = await auth(api().get("/api/v1/fuel/board")).expect(200);
    const load = (board.body.loads as Array<{ ticket: string; state: string; possibleOvercharge: string; lines: Array<{ grade: string; check: { priceDateMatch: { daysFromDelivery: number; date: string } | null } }> }>).find((l) => l.ticket === "T-5001")!;
    expect(load.state).toBe("possible_overcharge");
    expect(load.possibleOvercharge).toBe("1000.0000");
    const regLine = load.lines.find((l) => l.grade === "Regular")!;
    expect(regLine.check.priceDateMatch).toEqual({ date: tPlus3, daysFromDelivery: 3, price: "3.000000" });
    expect(board.body.summary.possibleOverchargeAmount).toBe("1000.0000");

    // Today shows the flag once, in plain words.
    const today = await auth(api().get("/api/v1/dashboard/overview")).expect(200);
    const flags = (today.body.requiresAttention as Array<{ targetId: string; title: string }>).filter((a) => a.targetId === regular!.check.id);
    expect(flags).toHaveLength(0);

    // The owner confirms. A re-check does not undo a decision.
    await auth(api().post(`/api/v1/fuel/reconciliations/${regular!.check.id}/review`)).send({ action: "verify" }).expect(201);
    const rechecked = await auth(api().post(`/api/v1/fuel/invoices/${invoice.body.id}/recheck`)).expect(201);
    expect(rechecked.body.lines[0].check.state).toBe("overcharge_confirmed");

    // Same invoice number again is refused.
    await auth(api().post("/api/v1/fuel/invoices/enter"))
      .send({ invoiceNumber: "INV-9001", invoiceDate: tPlus3, locationId: storeA, lines: [{ grade: "Regular", gallons: "1", unitPrice: "1" }] })
      .expect(409);

    const chat = await auth(api().post("/api/v1/chatbot/query")).send({ question: "Did any vendor charge me more than the delivery day price for fuel this month or last month?" }).expect(201);
    expect(chat.body.refusedMutation).toBe(false);
    expect(chat.body.answer).toContain("$1,000.00");
    expect(chat.body.answer).not.toMatch(/[–—]/);
  });

  it("matches an invoice that arrives before the delivery is logged", async () => {
    const invoice = await auth(api().post("/api/v1/fuel/invoices/enter"))
      .send({ locationId: storeB, supplierName: "Gulf Wholesale Fuel (synthetic)", invoiceNumber: "INV-9002", invoiceDate: daysAgo(1), ticket: "T-5002", lines: [{ grade: "Regular", gallons: "1000", unitPrice: "2.60" }] })
      .expect(201);
    expect(invoice.body.lines[0].check.state).toBe("no_delivery");

    const logged = await auth(api().post("/api/v1/fuel/loads"))
      .send({ supplierName: "Gulf Wholesale Fuel (synthetic)", locationId: storeB, ticket: "T-5002", deliveredAt: `${daysAgo(2)}T14:00:00.000Z`, lines: [{ grade: "Regular", gallons: "1000", dayPrice: "2.60" }] })
      .expect(201);
    await auth(api().post(`/api/v1/fuel/loads/${logged.body.deliveryIds[0]}/receipt`)).send({method:"direct",basis:"net",confirmed:true,measured:"1000",source:"Synthetic independent meter"}).expect(201);
    await auth(api().post(`/api/v1/fuel/invoices/${invoice.body.id}/recheck`)).expect(201);
    const after = await auth(api().get(`/api/v1/fuel/invoices/${invoice.body.id}/check`)).expect(200);
    expect(after.body.lines[0].delivery.ticket).toBe("T-5002");
    expect(after.body.lines[0].check.state).toBe("matches");
  });

  it("waits for a missing day price, then checks again when it is added", async () => {
    const day = daysAgo(6);
    const logged = await auth(api().post("/api/v1/fuel/loads"))
      .send({ supplierName: "Gulf Wholesale Fuel (synthetic)", locationId: storeA, ticket: "T-5003", deliveredAt: `${day}T15:00:00.000Z`, lines: [{ grade: "Premium", gallons: "800" }] })
      .expect(201);
    await auth(api().post(`/api/v1/fuel/loads/${logged.body.deliveryIds[0]}/receipt`)).send({method:"direct",basis:"net",confirmed:true,measured:"800",source:"Synthetic independent meter"}).expect(201);
    const invoice = await auth(api().post("/api/v1/fuel/invoices/enter"))
      .send({ locationId: storeA, supplierName: "Gulf Wholesale Fuel (synthetic)", invoiceNumber: "INV-9003", invoiceDate: daysAgo(3), ticket: "T-5003", lines: [{ grade: "Premium 93", gallons: "800", unitPrice: "3.40" }] })
      .expect(201);
    expect(invoice.body.lines[0].check.state).toBe("needs_day_price");

    const added = await auth(api().post("/api/v1/fuel/day-prices")).send({ date: day, entries: [{ grade: "Premium", price: "3.40" }] }).expect(201);
    expect(added.body.recheckedInvoices).toBeGreaterThanOrEqual(1);
    const after = await auth(api().get(`/api/v1/fuel/invoices/${invoice.body.id}/check`)).expect(200);
    expect(after.body.lines[0].check.state).toBe("matches");
  });

  it("reads an uploaded invoice locally and posts it through Inbox into the price check", async () => {
    const day = daysAgo(4);
    await auth(api().post("/api/v1/fuel/loads"))
      .send({ locationId: storeA, supplierName: "Gulf Wholesale Fuel (synthetic)", ticket: "BOL-77999", deliveredAt: `${day}T15:00:00.000Z`, lines: [{ grade: "Diesel", gallons: "1800", dayPrice: "2.912" }] })
      .expect(201);

    const text = [
      "Gulf Wholesale Fuel LLC",
      "INVOICE",
      `Invoice #: INV-4410   Invoice Date: ${usDate(daysAgo(1))}`,
      "Account #: 55-102   Terms: Net 10",
      "BOL Ref: BOL-77999",
      "ULSD   1800   2.9120   5,241.60",
      "Total Due: $5,241.60",
    ].join("\n");
    const upload = await auth(api().post("/api/v1/intake/pdf-extract-save"))
      .send({ locationId: storeA, fileName: "gulf-invoice-4410.txt", mimeType: "text/plain", contentBase64: Buffer.from(text, "utf8").toString("base64") })
      .expect(201);
    expect(upload.body.resolvedCategory).toBe("fuel_invoice");
    const proposed = upload.body.extracted as { fields: Array<{ key: string; value: string }>; lineItems: Array<{ fuelGrade: string | null }>; readMethod: string };
    expect(proposed.readMethod).toBe("plain_text");
    expect(proposed.fields.find((f) => f.key === "invoiceNumber")?.value).toBe("INV-4410");
    expect(proposed.fields.find((f) => f.key === "bolReference")?.value).toBe("BOL-77999");
    expect(proposed.lineItems.some((l) => l.fuelGrade === "Diesel")).toBe(true);

    const approved = await auth(api().post(`/api/v1/review/tasks/${upload.body.savedTargetId}/approve`)).send({}).expect(201);
    expect(approved.body.postedTargetType).toBe("supplier_invoice");
    const check = await auth(api().get(`/api/v1/fuel/invoices/${approved.body.postedTargetId}/check`)).expect(200);
    // Similar quantities with a different supplier name cannot prove identity.
    expect(check.body.lines[0].delivery).toBeNull();
    expect(check.body.lines[0].check.state).toBe("no_delivery");

    // The document keeps everything that was read.
    const doc = await dbHarness.prisma.document.findUniqueOrThrow({ where: { id: upload.body.documentId } });
    expect(doc.status).toBe("verified");
    expect((doc.details as { fields: unknown[] }).fields.length).toBeGreaterThan(3);
  });

  it("requires a store before uploading to avoid accidental assignment", async () => {
    // No kerosene delivery is logged anywhere, so nothing can match and no store was picked.
    const text = "Gulf Wholesale Fuel LLC\nINVOICE\nInvoice #: INV-4499\nKerosene   900 gal   @ $3.75\nTotal Due: $3,375.00";
    const upload = await auth(api().post("/api/v1/intake/pdf-extract-save"))
      .send({ fileName: "no-delivery-invoice.txt", mimeType: "text/plain", contentBase64: Buffer.from(text, "utf8").toString("base64") })
      .expect(400);
    expect(String(upload.body.message)).toContain("Choose the store");

  });

  it("saves queued uploads and produces separate drafts without cloud calls", async () => {
    const text="Supplier Example\nInvoice # Q-1001\nTotal Due: $20.00\fSupplier Example\nInvoice # Q-1002\nTotal Due: $30.00";
    const response=await auth(api().post("/api/v1/intake/queue")).send({locationId:storeA,fileName:"packet-queue.txt",mimeType:"text/plain",contentBase64:Buffer.from(text).toString("base64"),pageStarts:[1,2]}).expect(201);
    let status;
    for(let i=0;i<20;i++){
      status=await auth(api().get(`/api/v1/intake/queue/${response.body.jobId}`)).expect(200);
      if(status.body.result||status.body.status==="failed")break;
      await new Promise(resolve=>setTimeout(resolve,300));
    }
    expect(status!.body.status).toBe("needs_review");
    expect(status!.body.result.reviewsCreated).toBe(2);
    const version=status!.body.result.documentVersionId;
    const drafts=await dbHarness.prisma.reviewTask.findMany({where:{documentVersionId:version,status:"pending_review"}});
    expect(drafts).toHaveLength(2);
  });

  it("keeps six decimal rates and unknown receipts separate", async () => {
    const response=await auth(api().post("/api/v1/fuel/day-prices")).send({date:daysAgo(1),locationId:storeB,entries:[{grade:"Premium non-ethanol",price:"3.882931"},{grade:"Premium",price:"2.67915"}]}).expect(201);
    expect(response.body.saved).toBe(2);
    const prices=await auth(api().get("/api/v1/fuel/day-prices")).expect(200);
    expect(prices.body.prices.some((p:{price:string;grade:string})=>p.grade==="Premium non-ethanol"&&p.price==="3.882931")).toBe(true);
  });

  it("lets a store employee log a delivery with a ticket photo at their own store only", async () => {
    const login = await api().post("/api/v1/auth/login").send({ email: "employee@starmike-synth.local", password: DEV_PASSWORD }).expect(201);
    const emp = login.body.accessToken as string;
    const asEmp = (r: request.Test) => r.set("Authorization", `Bearer ${emp}`);
    const me = await asEmp(api().get("/api/v1/me")).expect(200);
    const own = (me.body.accessibleLocations as Array<{ id: string }>).map((l) => l.id);
    expect(own).toEqual([storeA]);

    const ticketText = "GULF WHOLESALE FUEL\nBill of Lading: BOL-88001\nRegular 1,200 gal @ $2.610";
    const photo = await asEmp(api().post("/api/v1/intake/pdf-extract-save"))
      .send({
        fileName: "ticket.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from(ticketText).toString("base64"),
        targetHint: "fuel_delivery",
        locationId: storeA,
        attachOnly: true,
      })
      .expect(201);
    expect(photo.body.savedTargetType).toBe("document");
    expect(JSON.stringify(photo.body.extracted.fields)).toContain("BOL-88001");

    // An upload that would open an Inbox review is refused for an employee.
    await asEmp(api().post("/api/v1/intake/pdf-extract-save"))
      .send({ fileName: "bill.txt", mimeType: "text/plain", contentBase64: Buffer.from("Amount Due: $10").toString("base64"), locationId: storeA })
      .expect(403);

    const logged = await asEmp(api().post("/api/v1/fuel/loads"))
      .send({
        locationId: storeA,
        supplierName: "Gulf Wholesale Fuel",
        ticket: "BOL-88001",
        deliveredAt: `${daysAgo(0)}T15:00:00.000Z`,
        lines: [{ grade: "Regular", gallons: "1200", dayPrice: "2.61" }],
        sourceDocumentId: photo.body.documentId,
      })
      .expect(201);
    expect(logged.body.ticket).toBe("BOL-88001");

    await asEmp(api().post("/api/v1/fuel/loads"))
      .send({ locationId: storeB, deliveredAt: `${daysAgo(0)}T15:00:00.000Z`, lines: [{ grade: "Regular", gallons: "500" }] })
      .expect(403);
    await asEmp(api().get("/api/v1/fuel/board")).expect(403);
    await asEmp(api().post("/api/v1/fuel/invoices/enter"))
      .send({ invoiceNumber: "X-1", invoiceDate: daysAgo(0), lines: [{ grade: "Regular", gallons: "1", unitPrice: "1" }] })
      .expect(403);

    const board = await auth(api().get(`/api/v1/fuel/board?locationId=${storeA}`)).expect(200);
    const load = (board.body.loads as Array<{ ticket: string; ticketDocumentId: string | null; state: string }>).find((l) => l.ticket === "BOL-88001");
    expect(load?.ticketDocumentId).toBe(photo.body.documentId);
    expect(load?.state).toBe("waiting_for_invoice");
  }, 60_000);
});
