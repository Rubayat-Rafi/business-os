import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "@prisma/client";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { runSeed } from "../../prisma/seed.js";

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

export interface TestDbHarness {
  databaseUrl: string;
  prisma: PrismaClient;
  cleanup: () => Promise<void>;
}

export async function startIsolatedPostgresHarness(): Promise<TestDbHarness> {
  const db = new PGlite();
  await db.waitReady;

  // Execute the SQL migration(s) directly inside PGlite so tests run fast and deterministically
  const migrationsRoot = path.resolve("prisma/migrations");
  const entries = await fs.readdir(migrationsRoot, { withFileTypes: true });
  const migrationDirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  for (const dir of migrationDirs) {
    const sqlPath = path.join(migrationsRoot, dir, "migration.sql");
    const sql = await fs.readFile(sqlPath, "utf8");
    await db.exec(sql);
  }

  const port = await findFreePort();
  const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 10 });
  await server.start();

  const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?schema=public&sslmode=disable&connection_limit=2`;
  process.env.DATABASE_URL = databaseUrl;

  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  await prisma.$connect();
  await runSeed(prisma);

  return {
    databaseUrl,
    prisma,
    cleanup: async () => {
      await prisma.$disconnect();
      await server.stop();
      await db.close();
    },
  };
}
