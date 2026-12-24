// Kiddy data layer.
//
// Runs against real Postgres (Supabase) when KIDDY_DATABASE_URL is a Postgres
// URL (see supabase/migrations/0001_init.sql for the schema), and falls back to
// a local SQLite mirror for zero-infra development when the var is a `file:`
// path or unset. All query helpers are async so pages/actions don't care which
// engine is behind them.

import { acquireClientWithRetry, dbRequestStore } from "./db-request";
import { invalidateRequestMemo } from "./request-memo";
// KID-2571 follow-up: the Postgres migrations travel inside the bundle.
// The OpenNext/Wrangler Cloudflare bundle does not include the raw
// supabase/migrations files, so a runtime fs read there silently no-ops and
// new migrations never reach the staging/production databases (the 2026-12-10
// staging outage). The generated module is committed, and the unit test
// tests/unit/kid2571-pg-migrations-embedded.test.ts fails if it drifts from
// supabase/migrations/. Regenerate after adding a migration:
//   node scripts/generate-pg-migrations.mjs
import { pgMigrations } from "./pg-migrations.generated";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

const DATABASE_URL = process.env.KIDDY_DATABASE_URL;

// KID-2452: on Cloudflare Workers a raw `pg` connection to the Supabase
// Supavisor pooler fails its TLS handshake (the Workers runtime validates the
// pooler's private CA and cannot skip it). Hyperdrive terminates that TLS
// inside Cloudflare and hands the Worker a ready connection string, so prefer
// its binding whenever it exists. Node (Vercel/local) keeps using
// KIDDY_DATABASE_URL unchanged.
function isCloudflareWorkers(): boolean {
  // Same probe node-postgres uses: only true inside the Workers runtime. This
  // keeps `next dev` / Vercel on KIDDY_DATABASE_URL (SQLite or the pooler).
  return typeof navigator === "object" && navigator !== null && navigator.userAgent === "Cloudflare-Workers";
}

function hyperdriveUrl(): string | undefined {
  if (!isCloudflareWorkers()) return undefined;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getCloudflareContext } = require("@opennextjs/cloudflare") as typeof import("@opennextjs/cloudflare");
    const ctx = getCloudflareContext() as
      | { env?: { HYPERDRIVE?: { connectionString?: string } } }
      | undefined;
    return ctx?.env?.HYPERDRIVE?.connectionString;
  } catch {
    return undefined;
  }
}

function runtimeDatabase(): { url: string | undefined; hyperdrive: boolean } {
  const hyperdrive = hyperdriveUrl();
  if (hyperdrive) return { url: hyperdrive, hyperdrive: true };
  return { url: DATABASE_URL, hyperdrive: false };
}

export function isPostgresMode(): boolean {
  const { url } = runtimeDatabase();
  return !!url && !url.startsWith("file:");
}

// ---------------------------------------------------------------------------
// Postgres (Supabase)
// ---------------------------------------------------------------------------
let _pool: import("pg").Pool | null = null;

function getPool(): import("pg").Pool {
  // KID-2452: on Workers the entry point opens one pool per request and stores
  // it here; sockets cannot be shared across requests. Node keeps the shared
  // module-level pool below.
  const requestPool = dbRequestStore.getStore()?.pool;
  if (requestPool) return requestPool;
  // KID-2457: never fall back to a module-level pool on Workers. A pool reused
  // across requests fails intermittently (Workers I/O is request-scoped), so
  // fail fast and visibly instead of silently corrupting the request.
  if (isCloudflareWorkers()) {
    throw new Error(
      "KID-2457: no per-request database pool in the Workers request scope. " +
        "The Worker entry must wrap the request with withRequestPool()."
    );
  }
  if (_pool) return _pool;
  const { Pool } = require("pg") as typeof import("pg");
  const { url, hyperdrive } = runtimeDatabase();
  if (!url) throw new Error("No database URL configured (HYPERDRIVE binding or KIDDY_DATABASE_URL).");
  // Strip the query string (sslmode=require is treated as verify-full by newer
  // pg). Direct Supabase pooler connections set TLS explicitly; Hyperdrive
  // already terminates TLS, and adding `ssl` to its connection string breaks
  // the handshake. Do not infer this from the connection string: the runtime
  // Hyperdrive host is not guaranteed to contain "hyperdrive", so the binding
  // we actually resolved above is the only reliable signal.
  const base = url.split("?")[0];
  _pool = new Pool({
    connectionString: base,
    ...(hyperdrive ? {} : { ssl: { rejectUnauthorized: false } }),
    max: 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
  });
  return _pool;
}

// Converts `?` positional placeholders (SQLite style) to `$1..$n` for pg.
function render(sql: string, args: unknown[]): { text: string; values: unknown[] } {
  let out = "";
  let n = 0;
  for (const ch of sql) {
    if (ch === "?") {
      n += 1;
      out += `$${n}`;
    } else {
      out += ch;
    }
  }
  return { text: out, values: args };
}

/**
 * Runs one statement on a checked-out client. KID-2457: only the client
 * *connection* is retried (once) inside acquireClientWithRetry; the statement
 * itself is executed exactly once, so a retry can never duplicate a write.
 */
async function pgQuery<T>(
  sql: string,
  args: unknown[],
  map: (result: import("pg").QueryResult) => T
): Promise<T> {
  const client = await acquireClientWithRetry(getPool());
  let queryError: unknown;
  try {
    return map(await client.query(render(sql, args)));
  } catch (error) {
    queryError = error;
    throw error;
  } finally {
    client.release(queryError instanceof Error ? queryError : undefined);
  }
}

async function pgAll(sql: string, args: unknown[]): Promise<Row[]> {
  return pgQuery(sql, args, (r) => r.rows as Row[]);
}

async function pgRun(sql: string, args: unknown[]): Promise<{ rowCount: number }> {
  return pgQuery(sql, args, (r) => ({ rowCount: r.rowCount ?? 0 }));
}

// Applies a multi-statement SQL script (used for the migration file).
//
// Splits on `;` only outside string literals, quoted identifiers, line/block
// comments, and dollar-quoted bodies (DO $$ ... $$). A naive split shreds
// both `;` inside `--` comments (KID-115: migration 0016's header produced a
// fragment starting with "this" -> 42601 on every ensureSchema call) and the
// semicolons inside DO blocks (orphaned `END IF` fragments).
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = "";
  let i = 0;
  let lineComment = false;
  let blockComment = false;
  let singleQuote = false;
  let doubleQuote = false;
  let dollarTag: string | null = null;

  const startsDollarTag = (): string | null => {
    const m = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i));
    return m ? m[0] : null;
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1] ?? "";

    if (lineComment) {
      current += ch;
      if (ch === "\n") lineComment = false;
      i++;
      continue;
    }
    if (blockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        i += 2;
        blockComment = false;
      } else {
        i++;
      }
      continue;
    }
    if (singleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i += 2;
        } else {
          singleQuote = false;
          i++;
        }
      } else {
        i++;
      }
      continue;
    }
    if (doubleQuote) {
      current += ch;
      if (ch === '"') doubleQuote = false;
      i++;
      continue;
    }
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
      } else {
        current += ch;
        i++;
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      lineComment = true;
      current += ch + next;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      current += ch + next;
      i += 2;
      continue;
    }
    if (ch === "'") {
      singleQuote = true;
      current += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      doubleQuote = true;
      current += ch;
      i++;
      continue;
    }
    const tag = ch === "$" ? startsDollarTag() : null;
    if (tag) {
      dollarTag = tag;
      current += tag;
      i += tag.length;
      continue;
    }
    if (ch === ";") {
      const trimmed = current.trim();
      if (trimmed.length > 0) out.push(trimmed);
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  const tail = current.trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

type MigrationPool = Pick<import("pg").Pool, "query">;

async function pgExec(sql: string, pool: MigrationPool = getPool()): Promise<void> {
  for (const statement of splitStatements(sql)) {
    await pool.query(statement);
  }
}

// ---------------------------------------------------------------------------
// SQLite (local fallback)
// ---------------------------------------------------------------------------
let _sqlite: import("better-sqlite3").Database | null = null;

function getSqlite(): import("better-sqlite3").Database {
  if (_sqlite) return _sqlite;
  const path = require("path") as typeof import("path");
  const fs = require("fs") as typeof import("fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Database = require("better-sqlite3") as typeof import("better-sqlite3");

  const DATA_DIR = path.join(process.cwd(), "data");
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const dbPath = DATABASE_URL?.replace("file:", "") ?? path.join(DATA_DIR, "kiddy.db");

  _sqlite = new Database(dbPath);
  _sqlite.pragma("journal_mode = DELETE");
  _sqlite.pragma("synchronous = NORMAL");
  _sqlite.pragma("foreign_keys = ON");
  return _sqlite;
}

async function sqliteAll(sql: string, args: unknown[]): Promise<Row[]> {
  return getSqlite().prepare(sql).all(...args) as Row[];
}

async function sqliteRun(sql: string, args: unknown[]): Promise<{ rowCount: number }> {
  const info = getSqlite().prepare(sql).run(...args);
  return { rowCount: info.changes };
}

// ---------------------------------------------------------------------------
// Shared async query API
// ---------------------------------------------------------------------------
export async function queryAll(sql: string, ...args: unknown[]): Promise<Row[]> {
  // KID-472: timing logs are opt-in (KIDDY_PERF_LOG=1); with the flag unset
  // this is a straight passthrough with no extra work.
  if (process.env.KIDDY_PERF_LOG !== "1") {
    return isPostgresMode() ? pgAll(sql, args) : sqliteAll(sql, args);
  }
  const started = Date.now();
  try {
    return await (isPostgresMode() ? pgAll(sql, args) : sqliteAll(sql, args));
  } finally {
    console.log(`[sql] ${Math.trunc(sql.length)}b sql="${sql.slice(0, 90).replace(/\n/g, " ")}" ms=${Date.now() - started}`);
  }
}

export async function queryGet(sql: string, ...args: unknown[]): Promise<Row | undefined> {
  const rows = await queryAll(sql, ...args);
  return rows[0];
}

export async function queryRun(sql: string, ...args: unknown[]): Promise<{ rowCount: number }> {
  const result = isPostgresMode() ? await pgRun(sql, args) : await sqliteRun(sql, args);
  // KID-2617: a write may change a row an earlier read in this request already
  // memoized. Only a real change (rowCount > 0) evicts the request memo.
  if (result.rowCount > 0) invalidateRequestMemo();
  return result;
}

/** A query surface bound to one open transaction. Only the bulk-upload writer
 *  needs this today: a spreadsheet row creates a child/staff row, its contact
 *  rows and one or two account rows, and a failure halfway must roll all of
 *  them back. */
export type DbTransaction = {
  queryAll: typeof queryAll;
  queryGet: typeof queryGet;
  queryRun: typeof queryRun;
};

/**
 * KID-2478: run a unit of work atomically, per row. The callback receives
 * transaction-bound helpers so every write lands on the same connection.
 *
 * SQLite has one in-process connection, so BEGIN/COMMIT is safe under the
 * single-threaded better-sqlite3 driver (local dev only). Postgres borrows a
 * client from its pool for the whole callback. A thrown error always rolls the
 * row back; nothing is left half-created.
 */
export async function withTransaction<T>(
  run: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  if (isPostgresMode()) {
    // KID-2457/KID-2477: borrow one pooled client for the whole row so every
    // statement runs inside the same transaction. acquireClientWithRetry only
    // retries the connection, never the statements, so a retry cannot duplicate
    // a write.
    const client = await acquireClientWithRetry(getPool());
    let failure: unknown;
    try {
      const txAll = async (sql: string, args: unknown[]): Promise<Row[]> => {
        const r = await client.query(render(sql, args));
        return r.rows as Row[];
      };
      const txRun = async (sql: string, args: unknown[]): Promise<{ rowCount: number }> => {
        const r = await client.query(render(sql, args));
        return { rowCount: r.rowCount ?? 0 };
      };
      const tx: DbTransaction = {
        queryAll: (sql: string, ...args: unknown[]) => txAll(sql, args),
        queryGet: async (sql: string, ...args: unknown[]) => (await txAll(sql, args))[0],
        queryRun: (sql: string, ...args: unknown[]) => txRun(sql, args),
      };
      await client.query("BEGIN");
      try {
        const result = await run(tx);
        await client.query("COMMIT");
        invalidateRequestMemo();
        return result;
      } catch (error) {
        failure = error;
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("[KID-2478] Postgres transaction rollback failed", rollbackError);
        }
        throw error;
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      client.release(failure instanceof Error ? failure : undefined);
    }
  }

  const db = getSqlite();
  const tx: DbTransaction = {
    queryAll: (sql: string, ...args: unknown[]) => sqliteAll(sql, args),
    queryGet: async (sql: string, ...args: unknown[]) => (await sqliteAll(sql, args))[0],
    queryRun: (sql: string, ...args: unknown[]) => sqliteRun(sql, args),
  };
  db.exec("BEGIN");
  try {
    const result = await run(tx);
    db.exec("COMMIT");
    invalidateRequestMemo();
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch (rollbackError) {
      console.error("[KID-2478] SQLite transaction rollback failed", rollbackError);
    }
    throw error;
  }
}

// Applies the Kiddy schema. Postgres mode applies the embedded migration list
// (lib/pg-migrations.generated.ts — a mirror of supabase/migrations); SQLite
// mode keeps its inline migration so local dev stays self-contained.
//
// Postgres mode keeps a schema_migrations ledger so migrations run exactly once
// per file and warm requests skip the full pass (one cheap ledger read), which
// keeps the public marketing pages fast under the serverless free tier.
export async function ensureSchema(): Promise<void> {
  if (isPostgresMode()) {
    await ensurePgSchema();
    return;
  }
  // SQLite fallback: identical table definitions, SQLite dialect.
  const { sqliteSchema } = await import("./sqlite-schema");
  sqliteSchema(getSqlite());
}

let _pgMigrated: Set<string> | null = null;

// KID-2574: a missing ledger (undefined_table, 42P01) is the only read failure
// that the DDL path can repair. Any other error — a connection failure, a
// privilege problem, anything unexpected — is real and must not be silently
// converted into a CREATE attempt.
function isMissingLedgerError(error: unknown): boolean {
  const rec = (error ?? {}) as { code?: unknown; message?: unknown };
  if (String(rec.code ?? "") === "42P01") return true;
  return /relation .*schema_migrations.* does not exist/i.test(String(rec.message ?? ""));
}

// KID-2574: read the migration ledger without trying to create it. Production
// serves requests through Hyperdrive as `kiddy_hyperdrive`, a least-privilege
// role that can read/write the app tables but has no CREATE on `public`.
// Returns null only when the ledger does not exist yet, which is the case the
// DDL path below exists to repair.
async function readAppliedMigrations(pool: MigrationPool): Promise<Set<string> | null> {
  try {
    const res = await pool.query("SELECT file FROM schema_migrations");
    return new Set(res.rows.map((r) => String(r.file)));
  } catch (error) {
    if (isMissingLedgerError(error)) return null;
    throw error;
  }
}

/**
 * KID-2574: apply the embedded migration list through the runtime DB role.
 *
 * The previous implementation ran `CREATE TABLE IF NOT EXISTS schema_migrations`
 * on every call before looking at the ledger. Postgres requires CREATE on the
 * schema even when the table already exists, so on production (Hyperdrive role
 * `kiddy_hyperdrive`, which has no DDL) every ensureSchema() call threw
 * `permission denied for schema public` — and the /portal/staff/roles page,
 * which calls ensureSchema() directly, rendered the app error page. Staging
 * hid the bug because it connects as the DDL-capable `postgres` role.
 *
 * Read the ledger first: when every embedded migration is already recorded,
 * there is nothing to create or alter, so the request succeeds with the
 * least-privilege role. Only a genuinely pending migration takes the DDL path,
 * where a permission failure is real and must surface.
 *
 * Exported for the regression test; callers use ensureSchema().
 */
export async function ensurePgSchemaWith(
  pool: MigrationPool,
  migrations: { file: string; sql: string }[] = pgMigrations
): Promise<void> {
  const files = migrations.map((m) => m.file);
  const appliedSet = await readAppliedMigrations(pool);
  if (appliedSet && files.every((file) => appliedSet.has(file))) {
    return;
  }

  // The ledger is missing or at least one migration is pending: this path
  // needs DDL. A permission error here is a real, actionable failure.
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      file TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`
  );
  const res = await pool.query("SELECT file FROM schema_migrations");
  const applied = new Set(res.rows.map((r) => String(r.file)));

  for (const migration of migrations) {
    if (applied.has(migration.file)) continue;
    await pgExec(migration.sql, pool);
    await pool.query("INSERT INTO schema_migrations (file) VALUES ($1)", [migration.file]);
  }
}

async function ensurePgSchema(): Promise<void> {
  if (_pgMigrated) return; // already applied in this process — warm fast-path
  await ensurePgSchemaWith(getPool());
  _pgMigrated = new Set(pgMigrations.map((m) => m.file));
}

export function uid(): string {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

// KID-125: the app-DB `account.auth_user_id` references `auth.users(id)`. On
// the live project the adopted GoTrue id can be missing/unreadable there
// (auth admin reads 500 with "Database error finding users"), so the account
// INSERT throws a foreign-key violation even though sign-in succeeded.
// Pure helper so registerAction (and unit tests) can match it on both
// engines: pg reports code 23503, better-sqlite3 reports
// "FOREIGN KEY constraint failed".
export function isForeignKeyViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<string, unknown>;
  if (String(rec.code ?? "") === "23503") return true;
  const message = String(rec.message ?? "");
  return /foreign key constraint failed|violates foreign key constraint/i.test(message);
}

// KID-236: unique-constraint matcher for the single-use grant consumption in
// platform_access_log (uq_platform_access_nonce). pg reports code 23505,
// better-sqlite3 reports "UNIQUE constraint failed". Used to tell a replayed
// grant apart from any other insert failure — a replay is refused quietly,
// anything else is rethrown (never a silent failure).
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<string, unknown>;
  if (String(rec.code ?? "") === "23505") return true;
  return /unique constraint failed|duplicate key value|unique violation/i.test(String(rec.message ?? ""));
}
