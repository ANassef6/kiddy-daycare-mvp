// KID-2574: ensureSchema() must work through the least-privilege production
// role. Production reaches Postgres through Hyperdrive as `kiddy_hyperdrive`,
// which can read/write the app tables but has no CREATE on `public`. The old
// implementation ran `CREATE TABLE IF NOT EXISTS schema_migrations` before
// reading the ledger, so every call threw `permission denied for schema public`
// even when all migrations were applied. /portal/staff/roles calls
// ensureSchema() directly, so that page rendered the app error page while
// staging (which connects as `postgres`) stayed green.
//
// These tests pin the fixed order: when the ledger is complete, no DDL runs.

import { describe, expect, it } from "vitest";
import { ensurePgSchemaWith } from "@/lib/db";

type Call = { text: string; values?: unknown[] };

function fakePool(handler: (text: string, values?: unknown[]) => unknown) {
  const calls: Call[] = [];
  const pool = {
    calls,
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text: String(text), values });
      return handler(String(text), values);
    },
  };
  return pool;
}

const permissionDenied = () => {
  const err = new Error("permission denied for schema public") as Error & { code: string };
  err.code = "42501";
  return err;
};

const migrations = [
  { file: "0001_one.sql", sql: "SELECT 1;" },
  { file: "0002_two.sql", sql: "SELECT 2;" },
];

describe("ensurePgSchemaWith (KID-2574 production least-privilege path)", () => {
  it("does not run DDL when the ledger already has every migration", async () => {
    const pool = fakePool((text) => {
      if (/SELECT file FROM schema_migrations/i.test(text)) {
        return { rows: migrations.map((m) => ({ file: m.file })) };
      }
      // Any DDL here is exactly the production failure: the runtime role has
      // no CREATE on public.
      throw permissionDenied();
    });

    await expect(ensurePgSchemaWith(pool as never, migrations)).resolves.toBeUndefined();

    expect(pool.calls).toHaveLength(1);
    expect(pool.calls[0].text).toMatch(/SELECT file FROM schema_migrations/i);
    expect(pool.calls.some((c) => /CREATE TABLE/i.test(c.text))).toBe(false);
  });

  it("still raises a permission error when a migration is genuinely pending", async () => {
    const pool = fakePool((text) => {
      if (/SELECT file FROM schema_migrations/i.test(text)) {
        return { rows: [{ file: migrations[0].file }] };
      }
      throw permissionDenied();
    });

    await expect(ensurePgSchemaWith(pool as never, migrations)).rejects.toMatchObject({
      code: "42501",
    });
    expect(pool.calls.some((c) => /CREATE TABLE/i.test(c.text))).toBe(true);
  });

  it("does not swallow an unexpected ledger read failure as a missing table", async () => {
    const pool = fakePool((text) => {
      if (/SELECT file FROM schema_migrations/i.test(text)) {
        const err = new Error("connection terminated unexpectedly") as Error & { code: string };
        err.code = "08006";
        throw err;
      }
      throw permissionDenied();
    });

    await expect(ensurePgSchemaWith(pool as never, migrations)).rejects.toMatchObject({
      code: "08006",
    });
    expect(pool.calls.some((c) => /CREATE TABLE/i.test(c.text))).toBe(false);
  });

  it("creates the ledger and applies every migration when it is missing", async () => {
    let created = false;
    const pool = fakePool((text) => {
      if (/SELECT file FROM schema_migrations/i.test(text)) {
        if (!created) {
          const err = new Error('relation "schema_migrations" does not exist') as Error & { code: string };
          err.code = "42P01";
          throw err;
        }
        return { rows: [] };
      }
      if (/CREATE TABLE/i.test(text)) {
        created = true;
        return { rows: [] };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(ensurePgSchemaWith(pool as never, migrations)).resolves.toBeUndefined();

    expect(pool.calls.some((c) => /CREATE TABLE/i.test(c.text))).toBe(true);
    const inserts = pool.calls.filter((c) => /INSERT INTO schema_migrations/i.test(c.text));
    expect(inserts.map((c) => c.values?.[0])).toEqual(["0001_one.sql", "0002_two.sql"]);
  });

  it("applies only the pending migration and does not re-run applied files", async () => {
    const applied: string[] = [migrations[0].file];
    const pool = fakePool((text, values) => {
      if (/SELECT file FROM schema_migrations/i.test(text)) {
        return { rows: applied.map((file) => ({ file })) };
      }
      if (/INSERT INTO schema_migrations/i.test(text)) {
        applied.push(String(values?.[0]));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    await expect(ensurePgSchemaWith(pool as never, migrations)).resolves.toBeUndefined();

    const inserts = pool.calls.filter((c) => /INSERT INTO schema_migrations/i.test(c.text));
    expect(inserts.map((c) => c.values?.[0])).toEqual(["0002_two.sql"]);
    const ddl = pool.calls.filter((c) => /SELECT 2/i.test(c.text));
    expect(ddl).toHaveLength(1);
  });
});
