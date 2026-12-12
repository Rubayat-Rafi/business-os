import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "@prisma/client";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { migrateEmbeddedDatabase } from "./embedded-migrations.js";
import { runSeed } from "../prisma/seed.js";
import { createConfiguredApp } from "../apps/api/src/main.js";
import { WorkerEngine } from "../apps/worker/src/worker.engine.js";

async function main() {
  const dataDir = path.join(os.tmpdir(), "businessos-pglite-starmike-v2");
  const storageDir = path.join(os.tmpdir(), "businessos-preview-storage");
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(storageDir, { recursive: true });

  process.env.LOCAL_STORAGE_ROOT = storageDir;
  process.env.AUTH_TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET ?? "dev-auth-secret-minimum-32-characters";
  process.env.STORAGE_SIGNING_SECRET = process.env.STORAGE_SIGNING_SECRET ?? "dev-storage-signing-secret-minimum-32";
  process.env.EMAIL_WEBHOOK_SECRET = process.env.EMAIL_WEBHOOK_SECRET ?? "dev-email-webhook-secret-change-me";

  const db = new PGlite(dataDir);
  await db.waitReady;

  await migrateEmbeddedDatabase(db);

  const pgPort = Number(process.env.LOCAL_PG_PORT ?? "5433");
  const pgServer = new PGLiteSocketServer({ db, port: pgPort, host: "127.0.0.1", maxConnections: 12 });
  await pgServer.start();

  const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${pgPort}/postgres?schema=public&sslmode=disable&connection_limit=4`;
  process.env.DATABASE_URL = dbUrl;

  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  await prisma.$connect();

  const orgCount = await prisma.organization.count();
  if (orgCount === 0) {
    console.log("Seeding synthetic multi-tenant BusinessOS preview data...");
    await runSeed(prisma);
  }

  // Ensure a sample pending ReviewTask exists so Review Center showcases live extracted evidence
  const reviewCount = await prisma.reviewTask.count();
  if (reviewCount === 0) {
    const summitOrg = await prisma.organization.findFirst({ where: { slug: "star-mike-synth" } });
    const owner = await prisma.user.findFirst({ where: { email: "owner@starmike-synth.local" } });
    if (summitOrg && owner) {
      const doc = await prisma.document.create({
        data: {
          organizationId: summitOrg.id,
          uploadedByUserId: owner.id,
          documentType: "fuel_delivery",
          title: "Sample BOL-2048 Regular 87 Terminal Load",
          issuer: "Summit Petro Terminal",
          status: "draft",
          scopeType: "organization",
        },
      });
      const ver = await prisma.documentVersion.create({
        data: {
          organizationId: summitOrg.id,
          documentId: doc.id,
          versionNumber: 1,
          storageKey: `${summitOrg.id}/${doc.id}/v1-bol-2048.pdf`,
          fileName: "bol-2048.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1280,
          sha256Hash: "preview-sample-sha256-bol2048",
          sourceChannel: "email_forwarding",
          createdByUserId: owner.id,
        },
      });
      await prisma.processingJob.create({
        data: {
          organizationId: summitOrg.id,
          documentVersionId: ver.id,
          jobType: "document.extract",
          status: "queued",
          idempotencyKey: `preview-seed-${ver.id}`,
          payload: {
            documentId: doc.id,
            documentVersionId: ver.id,
            fileName: "bol-2048.pdf",
            mimeType: "application/pdf",
            textContent: "Supplier: Summit Petro Terminal\nBOL-2048\nDelivery Date: 2026-12-12\n4200 gal Regular 87 @ $2.48",
          },
        },
      });
    }
  }

  const worker = new WorkerEngine(prisma);
  await worker.processNextBatch(10);
  const workerTimer = setInterval(() => {
    void worker.processNextBatch(5).catch((err) => console.error("Worker tick error:", err));
  }, 2500);

  const apiPort = Number(process.env.PORT ?? "3001");
  const app = await createConfiguredApp();
  await app.listen(apiPort);
  console.log(`BusinessOS API live at http://localhost:${apiPort}/api/v1 (Swagger: /api/v1/docs)`);

  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const viteProc = spawn(pnpmCmd, ["--filter", "@businessos/web", "dev"], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: process.env,
  });

  const shutdown = async () => {
    clearInterval(workerTimer);
    viteProc.kill();
    await app.close();
    await prisma.$disconnect();
    await pgServer.stop();
    await db.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("dev-preview failed:", err);
  process.exit(1);
});
