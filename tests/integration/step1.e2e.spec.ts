import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ERROR_CODES } from "@businessos/shared";
import { createConfiguredApp } from "../../apps/api/src/main.js";
import { WorkerEngine } from "../../apps/worker/src/worker.engine.js";
import { startIsolatedPostgresHarness, type TestDbHarness } from "../helpers/pg-test-harness.js";

const DEV_PASSWORD = "BusinessOS-Dev-2026!";

describe("BusinessOS Step 1 End-to-End Integration", () => {
  let dbHarness: TestDbHarness;
  let app: INestApplication;
  let storageDir: string;

  let founderToken = "";
  let summitOwnerToken = "";
  let summitManagerToken = "";
  let summitAccountantToken = "";
  let harborOwnerToken = "";

  let summitOrgId = "";
  let harborOrgId = "";
  let summitLocations: Array<{ id: string; code: string }> = [];
  let harborLocations: Array<{ id: string; code: string }> = [];

  beforeAll(async () => {
    storageDir = path.join(os.tmpdir(), `businessos-test-storage-${Date.now()}`);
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
      return res.body as {
        accessToken: string;
        activeOrganizationId: string | null;
      };
    };

    founderToken = (await login("founder@businessos.local")).accessToken;
    const sOwner = await login("owner@starmike-synth.local");
    summitOwnerToken = sOwner.accessToken;
    summitOrgId = sOwner.activeOrganizationId!;

    summitManagerToken = (await login("manager@starmike-synth.local")).accessToken;
    summitAccountantToken = (await login("accountant@starmike-synth.local")).accessToken;

    const hOwner = await login("owner@harbor-synth.local");
    harborOwnerToken = hOwner.accessToken;
    harborOrgId = hOwner.activeOrganizationId!;

    const sLocRes = await request(app.getHttpServer())
      .get("/api/v1/locations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    summitLocations = sLocRes.body;

    const hLocRes = await request(app.getHttpServer())
      .get("/api/v1/locations")
      .set("Authorization", `Bearer ${harborOwnerToken}`)
      .expect(200);
    harborLocations = hLocRes.body;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (dbHarness) await dbHarness.cleanup();
    if (storageDir) await fs.rm(storageDir, { recursive: true, force: true });
  });

  it("exposes health and OpenAPI specification", async () => {
    const health = await request(app.getHttpServer()).get("/api/v1/health").expect(200);
    expect(health.body.status).toBe("ok");

    const openApi = await request(app.getHttpServer()).get("/api/v1/docs-json").expect(200);
    expect(openApi.body.openapi).toBeDefined();
    expect(openApi.body.paths["/api/v1/health"]).toBeDefined();
  });

  it("enforces strict tenant isolation and allows identical BOL numbers across tenants", async () => {
    // Summit cannot spoof X-Organization-Id to read Harbor
    const crossTenant = await request(app.getHttpServer())
      .get("/api/v1/locations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .set("X-Organization-Id", harborOrgId)
      .expect(403);
    expect(crossTenant.body.code).toBe(ERROR_CODES.FORBIDDEN_TENANT_SCOPE);

    // Both tenants have SYNTH-BOL-1001 independently without leak
    const summitDeliveries = await request(app.getHttpServer())
      .get("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(summitDeliveries.body.some((d: { bolReference: string }) => d.bolReference === "SYNTH-BOL-1001")).toBe(true);
    expect(summitDeliveries.body.every((d: { organizationId: string }) => d.organizationId === summitOrgId)).toBe(true);

    const harborDeliveries = await request(app.getHttpServer())
      .get("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${harborOwnerToken}`)
      .expect(200);
    expect(harborDeliveries.body.some((d: { bolReference: string }) => d.bolReference === "SYNTH-BOL-1001")).toBe(true);
    expect(harborDeliveries.body.every((d: { organizationId: string }) => d.organizationId === harborOrgId)).toBe(true);
  });

  it("enforces location-level isolation for store managers", async () => {
    const managerLocs = await request(app.getHttpServer())
      .get("/api/v1/locations")
      .set("Authorization", `Bearer ${summitManagerToken}`)
      .expect(200);
    expect(managerLocs.body).toHaveLength(2);

    const store3 = summitLocations.find((l) => l.code === "SM-03");
    expect(store3).toBeDefined();

    // Manager assigned to SUM-01 & SUM-02 is denied creating a delivery at SM-03
    const denied = await request(app.getHttpServer())
      .post("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${summitManagerToken}`)
      .send({
        locationId: store3!.id,
        bolReference: "SYNTH-BOL-DENIED-03",
        deliveryTimestamp: "2026-12-11T10:00:00.000Z",
        fuelGrade: "regular",
        quantityGallons: "1000.0000",
      })
      .expect(403);
    expect(denied.body.code).toBe(ERROR_CODES.FORBIDDEN_LOCATION_SCOPE);
  });

  it("enforces binding v1.1 founder-only configuration authority", async () => {
    // Organization owner cannot create fields, publish configs, or roll back
    const ownerCreateField = await request(app.getHttpServer())
      .post("/api/v1/fields")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        stableFieldKey: "fld_owner_attempt",
        moduleKey: "fuel_delivery",
        scopeType: "organization",
        organizationId: summitOrgId,
        label: "Owner Attempt",
        fieldType: "text",
      })
      .expect(403);
    expect(ownerCreateField.body.code).toBe(ERROR_CODES.FORBIDDEN_FOUNDER_ONLY);

    const ownerPublish = await request(app.getHttpServer())
      .post("/api/v1/config/fuel_delivery/publish")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({ organizationId: summitOrgId })
      .expect(403);
    expect(ownerPublish.body.code).toBe(ERROR_CODES.FORBIDDEN_FOUNDER_ONLY);

    // Owner CAN submit a configuration request for founder review
    const reqRes = await request(app.getHttpServer())
      .post("/api/v1/config-requests")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        moduleKey: "fuel_delivery",
        requestType: "new_field",
        title: "Add carrier seal number to fuel deliveries",
        details: { desiredType: "text" },
      })
      .expect(201);
    expect(reqRes.body.status).toBe("submitted");
  });

  it("handles full custom field lifecycle (create -> publish -> persist -> rename -> archive -> rollback) without SQL migration", async () => {
    // 1. Founder publishes baseline v1
    const v1 = await request(app.getHttpServer())
      .post("/api/v1/config/fuel_delivery/publish")
      .set("Authorization", `Bearer ${founderToken}`)
      .send({ organizationId: summitOrgId })
      .expect(201);

    // 2. Founder creates new custom field fld_carrier_seal for Summit only
    const fieldRes = await request(app.getHttpServer())
      .post("/api/v1/fields")
      .set("Authorization", `Bearer ${founderToken}`)
      .send({
        stableFieldKey: "fld_carrier_seal",
        moduleKey: "fuel_delivery",
        scopeType: "organization",
        organizationId: summitOrgId,
        label: "Carrier seal",
        fieldType: "text",
        required: false,
        validationRules: { maxLength: 32 },
        displayOrder: 2,
      })
      .expect(201);
    const sealFieldId = fieldRes.body.id as string;

    // 3. Founder publishes v2
    await request(app.getHttpServer())
      .post("/api/v1/config/fuel_delivery/publish")
      .set("Authorization", `Bearer ${founderToken}`)
      .send({ organizationId: summitOrgId })
      .expect(201);

    // Harbor does NOT see Summit's tenant-specific field
    const harborSchema = await request(app.getHttpServer())
      .get("/api/v1/modules/fuel_delivery/schema")
      .set("Authorization", `Bearer ${harborOwnerToken}`)
      .expect(200);
    expect(harborSchema.body.fields.some((f: { stableFieldKey: string }) => f.stableFieldKey === "fld_carrier_seal")).toBe(false);

    // 4. Summit owner persists custom field value without SQL migration
    const deliveryRes = await request(app.getHttpServer())
      .post("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        locationId: summitLocations[0]!.id,
        bolReference: "SYNTH-BOL-2002",
        deliveryTimestamp: "2026-12-11T12:00:00.000Z",
        fuelGrade: "premium",
        quantityGallons: "1200.0000",
        quotedUnitPrice: "2.9500",
        customFields: {
          fld_truck_number: "TR-208",
          fld_carrier_seal: "SEAL-991",
        },
      })
      .expect(201);
    expect(deliveryRes.body.customFields).toEqual({
      fld_truck_number: "TR-208",
      fld_carrier_seal: "SEAL-991",
    });

    // 5. Founder renames label; stableFieldKey & stored values survive
    await request(app.getHttpServer())
      .patch(`/api/v1/fields/${sealFieldId}`)
      .set("Authorization", `Bearer ${founderToken}`)
      .send({ label: "Tanker security seal" })
      .expect(200);

    const schemaAfterRename = await request(app.getHttpServer())
      .get("/api/v1/modules/fuel_delivery/schema")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    const renamed = schemaAfterRename.body.fields.find(
      (f: { stableFieldKey: string }) => f.stableFieldKey === "fld_carrier_seal",
    );
    expect(renamed.label).toBe("Tanker security seal");

    // 6. Founder archives field -> hidden from active schema, historical value preserved on list
    await request(app.getHttpServer())
      .patch(`/api/v1/fields/${sealFieldId}`)
      .set("Authorization", `Bearer ${founderToken}`)
      .send({ isArchived: true })
      .expect(200);

    const activeSchema = await request(app.getHttpServer())
      .get("/api/v1/modules/fuel_delivery/schema")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(activeSchema.body.fields.some((f: { stableFieldKey: string }) => f.stableFieldKey === "fld_carrier_seal")).toBe(false);

    const listAfterArchive = await request(app.getHttpServer())
      .get("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    const bol2002 = listAfterArchive.body.find((d: { bolReference: string }) => d.bolReference === "SYNTH-BOL-2002");
    expect(bol2002.customFields.fld_carrier_seal).toBe("SEAL-991");

    // 7. Founder rolls back to v1 -> existing transactions remain untouched
    await request(app.getHttpServer())
      .post(`/api/v1/config/${v1.body.id}/rollback`)
      .set("Authorization", `Bearer ${founderToken}`)
      .expect(201);

    const listAfterRollback = await request(app.getHttpServer())
      .get("/api/v1/fuel/deliveries")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(listAfterRollback.body.some((d: { bolReference: string }) => d.bolReference === "SYNTH-BOL-2002")).toBe(true);
  });

  it("enforces private document storage, support grants, CSV export safety, and worker processing", async () => {
    const sampleContent = Buffer.from("SYNTHETIC INVOICE =1+1 Test Document", "utf8");

    const uploadRes = await request(app.getHttpServer())
      .post("/api/v1/documents/upload")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .field("documentType", "license")
      .field("title", "=SUM(A1:A2) State Fuel Permit")
      .field("scopeType", "locations")
      .field("locationIds", JSON.stringify([summitLocations[0]!.id]))
      .field("customFields", JSON.stringify({ fld_license_jurisdiction: "Louisiana" }))
      .attach("file", sampleContent, { filename: "permit.pdf", contentType: "application/pdf" })
      .expect(201);

    expect(uploadRes.body.deduplicated).toBe(false);
    const docId = uploadRes.body.document.id as string;

    // Duplicate upload within same org deduplicates
    const dupRes = await request(app.getHttpServer())
      .post("/api/v1/documents/upload")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .field("documentType", "license")
      .field("title", "Duplicate Permit")
      .field("scopeType", "locations")
      .field("locationIds", JSON.stringify([summitLocations[0]!.id]))
      .attach("file", sampleContent, { filename: "permit.pdf", contentType: "application/pdf" })
      .expect(201);
    expect(dupRes.body.deduplicated).toBe(true);

    // Unauthenticated download is blocked
    await request(app.getHttpServer()).get(`/api/v1/documents/${docId}/download`).expect(403);

    // Harbor user cannot obtain signed URL for Summit document
    await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}/download-url`)
      .set("Authorization", `Bearer ${harborOwnerToken}`)
      .expect(404);

    // Platform admin CANNOT read Summit documents without an active SupportGrant
    const adminNoGrant = await request(app.getHttpServer())
      .get("/api/v1/documents")
      .set("Authorization", `Bearer ${founderToken}`)
      .set("X-Organization-Id", summitOrgId)
      .expect(403);
    expect(adminNoGrant.body.code).toBe(ERROR_CODES.FORBIDDEN_SUPPORT_GRANT_REQUIRED);

    // Summit owner issues SupportGrant -> Founder can now read, then revokes -> denied again
    const grantRes = await request(app.getHttpServer())
      .post("/api/v1/support-grants")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({ reason: "Verify license upload formatting", scope: "read_documents", durationMinutes: 30 })
      .expect(201);

    const adminWithGrant = await request(app.getHttpServer())
      .get("/api/v1/documents")
      .set("Authorization", `Bearer ${founderToken}`)
      .set("X-Organization-Id", summitOrgId)
      .expect(200);
    expect(adminWithGrant.body.length).toBeGreaterThanOrEqual(1);

    await request(app.getHttpServer())
      .post(`/api/v1/support-grants/${grantRes.body.id}/revoke`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(201);

    await request(app.getHttpServer())
      .get("/api/v1/documents")
      .set("Authorization", `Bearer ${founderToken}`)
      .set("X-Organization-Id", summitOrgId)
      .expect(403);

    // Authorized signed URL download returns exact file bytes
    const urlRes = await request(app.getHttpServer())
      .get(`/api/v1/documents/${docId}/download-url`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);

    const dlRes = await request(app.getHttpServer()).get(urlRes.body.downloadUrl).expect(200);
    expect(Buffer.compare(dlRes.body, sampleContent)).toBe(0);

    // CSV export neutralizes leading '=' formula injection
    const csvRes = await request(app.getHttpServer())
      .get("/api/v1/documents/export")
      .set("Authorization", `Bearer ${summitAccountantToken}`)
      .expect(200);
    expect(csvRes.text).toContain("'=SUM(A1:A2) State Fuel Permit");

    // Background worker processes queued job to needs_review using mock AI adapter
    const worker = new WorkerEngine(dbHarness.prisma);
    const workerResult = await worker.processNextBatch(10);
    expect(workerResult.processed).toBeGreaterThanOrEqual(1);
    expect(workerResult.failed).toBe(0);
  });

  it("supports dynamic store creation without hardcoded store count and restricts inventory mode changes", async () => {
    const createLoc = await request(app.getHttpServer())
      .post("/api/v1/locations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({
        code: "SM-11",
        name: "Summit Station #5 (Dynamic)",
        timezone: "America/Chicago",
        inventoryAuthorityMode: "businessos_ledger",
      })
      .expect(201);
    expect(createLoc.body.code).toBe("SM-11");

    // Non-founder owner cannot change authoritative inventory mode directly
    const nonFounderModeChange = await request(app.getHttpServer())
      .patch(`/api/v1/locations/${createLoc.body.id}`)
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .send({ inventoryAuthorityMode: "external_authority" })
      .expect(403);
    expect(nonFounderModeChange.body.code).toBe(ERROR_CODES.FORBIDDEN_FOUNDER_ONLY);

    // Mock integrations list works truthfully
    const intRes = await request(app.getHttpServer())
      .get("/api/v1/integrations")
      .set("Authorization", `Bearer ${summitOwnerToken}`)
      .expect(200);
    expect(intRes.body.connections.length).toBeGreaterThanOrEqual(1);
    expect(harborLocations.length).toBe(2);
  });
});
