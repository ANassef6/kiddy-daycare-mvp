#!/usr/bin/env node
// KID-2571 follow-up: embed the Postgres migrations into the bundle.
//
// Why this exists: the staging outage on 2026-12-10 (staging 500s after the
// KID-2571/KID-2568 cuts) happened because ensurePgSchema() reads
// supabase/migrations from disk at runtime, and the OpenNext/Wrangler Cloudflare
// bundle did not include those files (Next's output-file tracing put them in
// .next/standalone, but they never reached the deployed Worker bundle). The fs
// check then failed silently (`if (!fs.existsSync(migrationDir)) return;`), so
// new migrations never reached the staging database and every page that touched
// the new tables hit the error boundary.
//
// This script turns supabase/migrations/*.sql into lib/pg-migrations.generated.ts,
// which lib/db.ts imports at runtime. The file is committed, so the bundle always
// contains the SQL. tests/unit/kid2571-pg-migrations-embedded.test.ts fails when
// the generated file drifts from the real migrations directory — run this script
// after adding a migration:
//
//   node scripts/generate-pg-migrations.mjs

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "supabase", "migrations");
const outFile = join(here, "..", "lib", "pg-migrations.generated.ts");

const files = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const entries = files.map((file) => ({
  file,
  sql: readFileSync(join(migrationsDir, file), "utf8"),
}));

const header = `// GENERATED FILE — do not edit by hand.
// Regenerate after adding a migration: node scripts/generate-pg-migrations.mjs
// See the header of that script for why this file exists (KID-2571 staging outage).
// The unit test tests/unit/kid2571-pg-migrations-embedded.test.ts fails if this
// file drifts from supabase/migrations/.

export type PgMigration = { file: string; sql: string };

export const pgMigrations: PgMigration[] = ${JSON.stringify(entries, null, 2)};
`;

writeFileSync(outFile, header);
console.log(`wrote ${outFile} (${files.length} migrations)`);
