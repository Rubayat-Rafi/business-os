import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createConfiguredApp } from "../../apps/api/src/main.js";
import { startIsolatedPostgresHarness, type TestDbHarness } from "../helpers/pg-test-harness.js";

// Every person and store below is synthetic.
const DEV_PASSWORD = "BusinessOS-Dev-2026!";

describe("Workforce: punches saved without signal, and timesheets limited to the manager's stores", () => {
  let dbHarness: TestDbHarness;
  let app: INestApplication;
  let storageDir: string;
  let ownerToken = "";
  let employeeToken = "";
  let managerToken = "";
  let storeA = "";
  let storeC = "";

  const api = () => request(app.getHttpServer());
  const login = async (email: string) =>
    (await api().post("/api/v1/auth/login").send({ email, password: DEV_PASSWORD }).expect(201)).body.accessToken as string;

  beforeAll(async () => {
    storageDir = path.join(os.tmpdir(), `businessos-workforce-${Date.now()}`);
    process.env.LOCAL_STORAGE_ROOT = storageDir;
    process.env.AUTH_TOKEN_SECRET = "test-auth-secret-minimum-32-characters";
    process.env.STORAGE_SIGNING_SECRET = "test-storage-secret-minimum-32-chars";
    process.env.EMAIL_WEBHOOK_SECRET = "test-webhook-secret-minimum-32-chars";

    dbHarness = await startIsolatedPostgresHarness();
    app = await createConfiguredApp();
    await app.init();

    ownerToken = await login("owner@starmike-synth.local");
    employeeToken = await login("employee@starmike-synth.local");
    managerToken = await login("manager@starmike-synth.local");
    const locs = await api().get("/api/v1/locations").set("Authorization", `Bearer ${ownerToken}`).expect(200);
    const list = locs.body as Array<{ id: string; code: string }>;
    storeA = list.find((l) => l.code === "SM-01")!.id;
    storeC = list.find((l) => l.code === "SM-03")!.id;
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await dbHarness.cleanup();
    await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("keeps the time a punch was made when the phone sends it later, within 72 hours", async () => {
    const madeAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const res = await api()
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${employeeToken}`)
      .send({ locationId: storeA, eventType: "clock_out", eventTimeUtc: madeAt, deviceSource: "web_offline", clientEventId: `offline-${Date.now()}` })
      .expect(201);
    expect(new Date(res.body.event.eventTimeUtc as string).toISOString()).toBe(madeAt);
  });

  it("refuses an employee punch older than 72 hours or in the future", async () => {
    const old = await api()
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${employeeToken}`)
      .send({
        locationId: storeA,
        eventType: "clock_out",
        eventTimeUtc: new Date(Date.now() - 100 * 3_600_000).toISOString(),
        clientEventId: `old-${Date.now()}`,
      })
      .expect(400);
    expect(String(old.body.message)).toContain("too old");

    await api()
      .post("/api/v1/workforce/attendance/events")
      .set("Authorization", `Bearer ${employeeToken}`)
      .send({
        locationId: storeA,
        eventType: "clock_out",
        eventTimeUtc: new Date(Date.now() + 3_600_000).toISOString(),
        clientEventId: `future-${Date.now()}`,
      })
      .expect(400);
  });

  it("shows a store manager only the timesheets of staff at their stores", async () => {
    const created = await api()
      .post("/api/v1/workforce/employees")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ employeeCode: "EMP-T-301", fullName: "Test Person Store Three", hourlyRate: "14.0000", locationIds: [storeC] })
      .expect(201);
    const sheet = await api()
      .post("/api/v1/workforce/timesheets/generate")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        employeeId: created.body.id,
        periodStartUtc: new Date(Date.now() - 7 * 86_400_000).toISOString(),
        periodEndUtc: new Date().toISOString(),
      })
      .expect(201);

    const ownerList = await api().get("/api/v1/workforce/timesheets").set("Authorization", `Bearer ${ownerToken}`).expect(200);
    expect((ownerList.body as Array<{ id: string }>).some((t) => t.id === sheet.body.id)).toBe(true);

    const managerList = await api().get("/api/v1/workforce/timesheets").set("Authorization", `Bearer ${managerToken}`).expect(200);
    expect((managerList.body as Array<{ id: string }>).some((t) => t.id === sheet.body.id)).toBe(false);
  });
});
