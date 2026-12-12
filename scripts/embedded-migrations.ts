import type { PGlite } from "@electric-sql/pglite";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export async function migrateEmbeddedDatabase(db: PGlite): Promise<void> {
  await db.exec(`CREATE TABLE IF NOT EXISTS "_businessos_migrations" (
    name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const root = path.resolve("prisma/migrations");
  const entries = await fs.readdir(root, { withFileTypes: true });
  const legacyNames = new Set([
    "20261211000000_init", "20261212000000_step2_modules", "20261212010000_step3_automation",
  ]);
  for (const name of entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()) {
    const sql = await fs.readFile(path.join(root, name, "migration.sql"), "utf8");
    const checksum = crypto.createHash("sha256").update(sql).digest("hex");
    const applied = await db.query<{ checksum: string }>('SELECT checksum FROM "_businessos_migrations" WHERE name=$1', [name]);
    if (applied.rows[0]) {
      if (applied.rows[0].checksum !== checksum) throw new Error(`Applied migration changed: ${name}`);
      continue;
    }
    // Earlier preview versions applied these three migrations without recording history.
    let legacyApplied = false;
    if (legacyNames.has(name)) {
      const tables = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((match) => match[1]);
      const existing = await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public'");
      const names = new Set(existing.rows.map((row) => row.table_name));
      const count = tables.filter((table) => names.has(table)).length;
      if (count > 0 && count !== tables.length) throw new Error(`Partially applied legacy migration requires recovery: ${name}`);
      legacyApplied = tables.length > 0 && count === tables.length;
    }
    await db.transaction(async (tx) => {
      if (!legacyApplied) await tx.exec(sql);
      await tx.query('INSERT INTO "_businessos_migrations" (name, checksum) VALUES ($1,$2)', [name, checksum]);
    });
  }
}
