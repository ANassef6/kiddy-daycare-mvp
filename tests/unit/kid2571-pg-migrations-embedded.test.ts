// KID-2571 follow-up: the embedded Postgres migration list must mirror the
// real supabase/migrations directory exactly.
//
// Why this test exists: on 2026-12-10 staging went down after two cuts because
// the OpenNext/Wrangler Cloudflare bundle never contained the raw migration
// files — the runtime fs read in ensurePgSchema() silently no-oped and pending
// migrations never reached the staging database. Postgres mode now applies the
// embedded list from lib/pg-migrations.generated.ts; this test fails if someone
// adds a migration and forgets to regenerate it:
//
//   node scripts/generate-pg-migrations.mjs

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pgMigrations } from "@/lib/pg-migrations.generated";

const migrationsDir = join(process.cwd(), "supabase", "migrations");

function diskMigrations(): { file: string; sql: string }[] {
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(migrationsDir, file), "utf8") }));
}

describe("embedded pg migrations (lib/pg-migrations.generated.ts)", () => {
  it("contains exactly the supabase/migrations/*.sql files, in filename order", () => {
    const disk = diskMigrations();
    expect(pgMigrations.map((m) => m.file)).toEqual(disk.map((m) => m.file));
    expect(pgMigrations.length).toBeGreaterThan(0);
  });

  it("embeds the current content of every migration file", () => {
    for (const disk of diskMigrations()) {
      const embedded = pgMigrations.find((m) => m.file === disk.file);
      expect(embedded, `${disk.file} missing from the embedded list`).toBeDefined();
      expect(embedded?.sql).toBe(disk.sql);
    }
  });

  it("never contains duplicate filenames", () => {
    const files = pgMigrations.map((m) => m.file);
    expect(new Set(files).size).toBe(files.length);
  });
});
