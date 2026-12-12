import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import fs from "node:fs/promises";
import path from "node:path";
import { execSync } from "node:child_process";

async function main() {
  const dataDir = path.resolve(".data/pglite-db");
  await fs.mkdir(dataDir, { recursive: true });

  const db = new PGlite(dataDir);
  await db.waitReady;

  const port = Number(process.env.LOCAL_PG_PORT ?? "5432");
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 10 });
  await server.start();

  const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?schema=public&sslmode=disable`;
  console.log(`Embedded PostgreSQL (PGlite) listening at ${dbUrl}`);

  const env = { ...process.env, DATABASE_URL: dbUrl };
  console.log("Applying Prisma migrations...");
  execSync("npx prisma migrate deploy --schema=prisma/schema.prisma", { stdio: "inherit", env });

  console.log("Seeding database...");
  execSync("npx tsx prisma/seed.ts", { stdio: "inherit", env });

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
