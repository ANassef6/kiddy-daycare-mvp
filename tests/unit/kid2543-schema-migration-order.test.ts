// KID-2543: ensureSchema() must survive a pre-existing SQLite database.
//
// The schema pass runs one large `db.exec` of CREATE TABLE IF NOT EXISTS
// statements followed by a migration section of ALTER TABLE ... ADD COLUMN
// statements. On a database created before a column existed, CREATE TABLE IF
// NOT EXISTS is a no-op, so any CREATE INDEX in the first block that names the
// not-yet-added column throws "no such column" and aborts the whole pass — the
// ALTERs and every later migration never run.
//
// This suite builds a real current schema, downgrades it to the historical
// shape (drop the dependent index, then the column), and re-runs sqliteSchema()
// to pin that the pass is idempotent and self-healing.

import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { sqliteSchema } from "@/lib/sqlite-schema";

const LATER_COLUMNS: Array<[table: string, column: string, indexes: string[]]> = [
  ["message", "thread_id", ["idx_message_thread"]],
  ["media", "post_id", ["idx_media_post"]],
  ["consent_request", "batch_id", ["idx_consent_request_batch"]],
  ["event", "classroom_id", ["idx_event_classroom"]],
  ["staff_schedule", "schedule_date", ["idx_schedule_date"]],
  ["staff", "last_date", ["idx_staff_last_date"]],
  ["form_response", "status", ["idx_form_resp_status"]],
  ["branch_billing", "band_key", ["idx_branch_billing_band"]],
  [
    "daycare_invoice",
    "branch_id",
    ["uq_daycare_invoice_branch_cycle", "idx_daycare_invoice_branch"],
  ],
];

function columnNames(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (c) => c.name
  );
}

function indexNames(db: Database.Database): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

describe("KID-2543 schema pass over a pre-existing database", () => {
  it("adds every later column and index without throwing", () => {
    const db = new Database(":memory:");
    try {
      sqliteSchema(db);

      // Downgrade to the historical shape: an index on a column that predates
      // its existence cannot be left behind, and the column itself must go.
      for (const [, , indexes] of LATER_COLUMNS) {
        for (const index of indexes) db.exec(`DROP INDEX IF EXISTS ${index}`);
      }
      for (const [table, column] of LATER_COLUMNS) {
        db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
        expect(columnNames(db, table)).not.toContain(column);
      }

      // Re-running the schema pass must repair the database, not abort on the
      // first missing column.
      expect(() => sqliteSchema(db)).not.toThrow();

      for (const [table, column] of LATER_COLUMNS) {
        expect(columnNames(db, table)).toContain(column);
      }

      const indexes = indexNames(db);
      for (const [, , expected] of LATER_COLUMNS) {
        for (const index of expected) expect(indexes.has(index)).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("does not touch a database that is already current", () => {
    const db = new Database(":memory:");
    try {
      sqliteSchema(db);
      const before = new Set(
        (db.prepare("PRAGMA table_info(staff)").all() as { name: string }[]).map(
          (c) => c.name
        )
      );
      expect(() => sqliteSchema(db)).not.toThrow();
      const after = new Set(
        (db.prepare("PRAGMA table_info(staff)").all() as { name: string }[]).map(
          (c) => c.name
        )
      );
      expect(after).toEqual(before);
    } finally {
      db.close();
    }
  });
});
