# KID-2575 — custom role save crashes on production (after KID-2574)

Date: 2026-12-12 (UTC)
Task: KID-2575 (founder report on KID-215 at 2026-12-12T12:39:51Z)
Owner: Cody

## Result

The save path fails **in the production database**, not in the app code. The
`role` table has Row-Level Security enabled with no policy for the app's
Hyperdrive role, so `kiddy_hyperdrive` can read zero rows and every write is
rejected. Reads do not error (they return an empty set), which is why the page
renders but saving throws the app error page.

The fix is a production database policy repair (no application code change):
[`supabase/repairs/2026-12-12_kid2575_app_role_rls_policies.sql`](../../../supabase/repairs/2026-12-12_kid2575_app_role_rls_policies.sql).

## Evidence

### 1. Workers Logs — the failing request is the role INSERT

Production Workers Logs (`kiddy-web`, version `fa4dbacc-4833-430f-9c0d-a8e5c91cf9bb`)
record `POST /portal/staff/roles?new=1` → **500** at `2026-12-12T12:39:23.817Z`,
and again at `12:52:41.945Z` (the founder's retry). See
[`workers-logs.json`](./workers-logs.json) and
[`workers-logs-after-2574-fix.json`](./workers-logs-after-2574-fix.json) — after
the KID-2574 fix window, these are the **only** error events.

The stack has no message, so I downloaded the deployed `worker.js` for that
version and mapped the minified frames:

| Frame | Source |
| --- | --- |
| `worker.js:84319` | `INSERT INTO role (id, institute_id, name, is_system, permissions) VALUES (?, ?, ?, 0, ?)` — `createRole()` in `lib/roles-store.ts` |
| `worker.js:59094` | `client.query(...)` in `pgQuery()` (`lib/db.ts`) |
| `worker.js:173975` | pg-pool's `Error.captureStackTrace(err)` (where the query error is rethrown) |

So the request reached the database and the `INSERT` itself threw. This rules
out a stale client bundle (the action id resolved and ran) and rules out the
KID-2574 `ensureSchema()` DDL path (the stack maps to the INSERT, not to
migration DDL).

### 2. Production DB probe (read-only Worker on the production Hyperdrive)

A temporary Worker bound to production Hyperdrive `731fb486136f4ef7ae512157ca20b766`
(reused the KID-2574 probe technique; deleted after use) returned
([`db-probe.json`](./db-probe.json)):

| Check | Result |
| --- | --- |
| `current_user` | `kiddy_hyperdrive` |
| `kiddy_hyperdrive` `rolbypassrls` / `rolsuper` | `false` / `false` |
| `has_table_privilege(kiddy_hyperdrive, role, SELECT/INSERT/UPDATE/DELETE)` | `true` for all four |
| `role.relrowsecurity` | `true` |
| policies on `role` | **0** |
| `SELECT count(*) FROM role` | `0` (RLS hides rows; no error) |
| `schema_migrations` | `75` rows, latest `0070_kid2569_communication_settings.sql` (nothing pending) |
| Live `INSERT INTO role ... ; ROLLBACK` as the app role | **FAILED** `42501` — `new row violates row-level security policy for table "role"` |

Five RLS-enabled public tables have **zero** policies (the rest have the
production `kiddy_app_rw` permissive policy for `kiddy_hyperdrive`):

`bulk_upload` (0055), `closing_day` (0068), `message_thread_view_log` (0070),
`role` (0067), `staff_schedule_room` (0062).

`role` is the table the founder reported. The other four are latent versions of
the same defect (their writes would fail on production too).

### 3. Why staging works

Staging connects to Postgres as the DDL-capable **owner** `postgres`, which is
exempt from RLS. Production connects through Hyperdrive as the least-privilege
`kiddy_hyperdrive`, which is not the owner and is therefore subject to RLS.
Production compensates with a per-table `kiddy_app_rw` policy (created out of
band when the Hyperdrive role was introduced). Tables added after that
provisioning never got the policy, so RLS denies the app role.

## Root cause

`role` (added in migration 0067) enables/ inherits RLS on production while the
`kiddy_app_rw` policy for `kiddy_hyperdrive` was never created for it. RLS with
no matching policy silently returns zero rows on read and rejects writes with
`42501`, so the role list renders empty and `createRole()` throws — surfaced by
Next.js as the app error page.

## Fix

[`supabase/repairs/2026-12-12_kid2575_app_role_rls_policies.sql`](../../../supabase/repairs/2026-12-12_kid2575_app_role_rls_policies.sql)
idempotently creates the same `kiddy_app_rw` policy
(`FOR ALL TO kiddy_hyperdrive USING (true) WITH CHECK (true)`) on every
RLS-enabled `public` table that lacks it. It is guarded by the presence of the
`kiddy_hyperdrive` role, so it is a no-op on staging/local. It is deliberately a
**repair script, not a numbered migration**: it does not write a
`schema_migrations` row and cannot make the worker take the DDL path that broke
production in KID-2574.

## Verification

| Check | Status |
| --- | --- |
| Workers Logs pinpoint the INSERT (frames mapped above) | done |
| Production DB probe reproduces `42501` on `INSERT` as the app role | done |
| Staging full role-builder flow (owner): create, save, edit, assign, staff access | done |
| After repair: live `INSERT ... ROLLBACK` as `kiddy_hyperdrive` succeeds | done (see below) |
| Founder confirms save works on kiddyapp.net | **done** — card accepted 2026-12-13T13:42:46Z |

### Staging verification (owner `founder.owner@staging.kiddy.test`, 2026-12-12)

Staging connects as the table owner, so it does not have the production RLS
condition. It confirms the role-builder code path is otherwise correct.

| Step | Observed |
| --- | --- |
| `GET /portal/staff/roles?new=1` | 200, role builder renders |
| Create "QA Assign 2575" with only the Children checkbox | 303 → list shows the role, **2 pages** (Dashboard auto + Children) |
| Edit page `?edit=<id>` | 200, name prefilled + Children selected |
| Assign the role to staff "Nour Teacher" | 303, picker shows the role selected |
| Staff sign-in (`founder.teacher@staging.kiddy.test`) and direct URLs | `/portal/children` 200; `/portal/finance`, `/portal/staff`, `/portal/settings`, `/portal/rooms`, `/portal/attendance` all **307 → `/portal/dashboard`** (Messages is a documented always-open utility page) |
| Cleanup | role unassigned, role deleted, list back to "No custom roles yet" |

Store-layer regression: `npx vitest run tests/unit/kid2571-dynamic-roles.test.ts`
→ **9/9 pass**.

## Post-repair verification (production, 2026-12-12T23:24Z)

The founder ran the repair block on the production project `sfetmfmtoubtdyyeyudd`
and accepted the confirmation card. A fresh read-only probe Worker (same
production Hyperdrive `731fb486136f4ef7ae512157ca20b766`, temporary, deleted
after use) then returned
[`db-probe-after-repair.json`](./db-probe-after-repair.json):

| Check | Result |
| --- | --- |
| `current_user` | `kiddy_hyperdrive` (still `rolbypassrls=false`, `rolsuper=false`) |
| `kiddy_app_rw` policy on `bulk_upload` | 1 |
| `kiddy_app_rw` policy on `closing_day` | 1 |
| `kiddy_app_rw` policy on `message_thread_view_log` | 1 |
| `kiddy_app_rw` policy on `role` | 1 |
| `kiddy_app_rw` policy on `staff_schedule_room` | 1 |
| RLS-enabled tables still missing the policy | **0** |
| `SELECT count(*) FROM role` | 1 (was 0 — RLS now exposes rows) |
| Live `INSERT INTO role ... ; ROLLBACK` as the app role | **OK** (was `42501`) |

The production database now permits the `createRole()` insert. The founder then
saved a custom role in the UI on kiddyapp.net and accepted the confirmation card
(`5b7edd33-4fc6-4b01-81b0-7e214381e953`, 2026-12-13T13:42:46Z) — the reported
save-path crash no longer occurs.
