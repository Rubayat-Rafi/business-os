import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import fs from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { runSeed } from "../prisma/seed.js";
import { migrateEmbeddedDatabase } from "./embedded-migrations.js";

async function main() {
  const dataDir = path.resolve(process.env.LOCAL_PG_DATA_DIR ?? ".data/pglite-db");
  await fs.mkdir(dataDir, { recursive: true });

  const db = new PGlite(dataDir);
  await db.waitReady;

  await migrateEmbeddedDatabase(db);

  const port = Number(process.env.LOCAL_PG_PORT ?? "5432");
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 10 });
  await server.start();

  const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?schema=public&sslmode=disable`;
  console.log(`Embedded PostgreSQL (PGlite) listening at ${dbUrl}`);

  process.env.DATABASE_URL = dbUrl;
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    await runSeed(prisma);
  } finally {
    await prisma.$disconnect();
  }
  console.log("Set DATABASE_URL in the API and worker terminals to the local URL above.");

  if (process.argv.includes("--once")) {
    await server.stop();
    await db.close();
    console.log("Database setup verified.");
    return;
  }
  console.log("Local PostgreSQL is ready. Press Ctrl+C to stop.");

  const shutdown = async () => {
    await server.stop();
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("local-db-setup failed:", err);
  process.exit(1);
});
