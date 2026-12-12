import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import { migrateEmbeddedDatabase } from "../../scripts/embedded-migrations.js";

describe("Embedded database upgrades", () => {
  it("upgrades an existing untracked database and preserves records through restart", async () => {
    const db = new PGlite();
    try {
      await db.exec(await fs.readFile("prisma/migrations/20261211000000_init/migration.sql", "utf8"));
      await db.exec(`INSERT INTO "Organization" (id,slug,name,"updatedAt") VALUES
        ('00000000-0000-4000-8000-000000000001','upgrade-test','Existing organization',now())`);
      await migrateEmbeddedDatabase(db);
      await migrateEmbeddedDatabase(db);
      const result = await db.query('SELECT name FROM "Organization" WHERE slug=$1', ["upgrade-test"]);
      expect(result.rows).toEqual([{ name: "Existing organization" }]);
      const history = await db.query('SELECT name FROM "_businessos_migrations"');
      // Every migration folder is applied exactly once.
      const folders = (await fs.readdir("prisma/migrations", { withFileTypes: true })).filter((e) => e.isDirectory());
      expect(history.rows).toHaveLength(folders.length);
      const tasks = await db.query('SELECT count(*)::int AS count FROM "ReviewTask"');
      expect(tasks.rows).toEqual([{ count: 0 }]);
    } finally {
      await db.close();
    }
  });

  it("creates a fresh database and rejects altered migration history", async () => {
    const db = new PGlite();
    try {
      await migrateEmbeddedDatabase(db);
      await db.exec(`UPDATE "_businessos_migrations" SET checksum='altered' WHERE name='20261211000000_init'`);
      await expect(migrateEmbeddedDatabase(db)).rejects.toThrow("Applied migration changed");
    } finally {
      await db.close();
    }
  });
});
