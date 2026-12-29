# KID-2574 — P0 hotfix: `/portal/staff/roles` error page on production

Date: 2026-12-12 (UTC)
Task: KID-2574 (founder report on KID-215 at 2026-12-12T11:48Z)
Owner: Cody

## Result

Production serves the fix. The roles page route is healthy again for the
signed-in render path; the root cause was `ensureSchema()` issuing DDL with the
production Hyperdrive role, which has no CREATE privilege. No database
migration was needed.

| Item | Value |
| --- | --- |
| Fix branch | `kid2574-ensure-schema-least-privilege` |
| Fix commit | `57a9871` |
| Fix PR (staging) | #223 — merged `1400bcd` |
| Production cut PR | #224 — merged `dc4d340` |
| Staging Worker version | `86f5d8de-5621-4d37-9360-a4fac3964da1` |
| Production Worker version | `fa4dbacc-4833-430f-9c0d-a8e5c91cf9bb` |
| Rollback target (prod) | `f1ade816-a1a9-4e09-8614-c2bb5481dec7` (master `6f2812c`) |

## Root cause

`/portal/staff/roles` is the only portal page that calls `ensureSchema()`
directly (`app/portal/staff/roles/page.tsx:47`). The old `ensurePgSchema()`
always ran this first, before reading the ledger:

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (...)
```

Postgres checks `CREATE` on the schema even when the table already exists.
Production reaches Postgres through Hyperdrive as `kiddy_hyperdrive`, which can
read/write the app tables but cannot create objects. Staging connects as the
DDL-capable `postgres` role, so staging never exercised the failure.

Read-only production probe (temporary Worker `kid2574-db-probe`, deleted after
use) through the production Hyperdrive binding:

| Probe | Result |
| --- | --- |
| `SELECT current_user` | `kiddy_hyperdrive` |
| `has_schema_privilege(current_user, 'public', 'CREATE')` | `false` |
| `has_schema_privilege(current_user, 'public', 'USAGE')` | `true` |
| `SELECT COUNT(*) FROM schema_migrations` | `75` (latest `0070_kid2569_communication_settings.sql`) |
| Every embedded migration filename present in the ledger | yes (70/70) |
| `BEGIN; CREATE TABLE IF NOT EXISTS schema_migrations (...); ROLLBACK;` | `42501 permission denied for schema public` |

Cloudflare Workers Logs for the failing request
(`/portal/staff/roles?_rsc=...` at 2026-12-12T11:44:30.493Z, Worker
`f1ade816`) recorded an error whose top frame maps to pg-pool's
`Error.captureStackTrace(err)` rethrow in `worker.js`. That is the `pg`
connection/query failure raised by `ensureSchema()`, surfaced by Next as the
app error page. The same root cause was visible in production logs as
`ensureSchema failed on the portal layout:` and
`KID-480 unread poll failed:` (the unread endpoint also calls
`ensureSchema()` directly). The portal layout wraps its own `ensureSchema()`
call in a try/catch, which is why most portal pages kept rendering while the
roles page did not.

## Fix

`ensurePgSchema()` now reads the migration ledger first. When every embedded
migration is already recorded, it returns without running any DDL, so the
request succeeds under the least-privilege runtime role. Only a genuinely
missing ledger or a pending migration takes the DDL path, where a permission
failure is real and must surface.

Commit: `57a9871` — `KID-2574: skip migration DDL when the production ledger is
complete`

Regression test: `tests/unit/kid2574-ensure-schema-least-privilege.test.ts`
(5 tests) pins:

- a complete ledger performs one `SELECT` and no `CREATE`;
- a pending migration still attempts DDL and surfaces the permission error;
- a missing ledger (`42P01`) is created and migrated;
- only the pending file is applied;
- an unexpected ledger read failure is not mistaken for a missing table.

## Local checks

| Check | Result |
| --- | --- |
| `npx vitest run tests/unit/kid2574-ensure-schema-least-privilege.test.ts` | 5/5 pass |
| targeted roles/migrations/settings suites (8 files) | 62/62 pass |
| `npx tsc --noEmit` | exit 0 |
| `npx next lint` | exit 0 (pre-existing `<img>` warnings only) |
| `tests/unit/kid2432-migration-versions.test.ts` | pre-existing failure on the base branch: duplicate `0065` prefixes (both `0065_kid2552...` and `0065_kid2566...`); unrelated to this change |

## Staging verification

Deployed from `1400bcd` as Worker version
`86f5d8de-5621-4d37-9360-a4fac3964da1`.

| Check | Observed |
| --- | --- |
| `GET https://staging.kiddyapp.net/login` | 200 |
| Owner sign-in (`founder.owner@staging.kiddy.test`) via `/api/mobile/login` | 200, role `owner` |
| `GET /portal/staff/roles` (owner session) | 200; `<h1>Roles</h1>`, built-in roles, `No custom roles yet` |
| `GET /portal/staff/roles?new=1` (owner session) | 200; builder renders `Pages this role can open` |
| Chatwoot bundle smoke | OK |

## Production cut and live verification

Deployed from `dc4d340` as Worker version
`fa4dbacc-4833-430f-9c0d-a8e5c91cf9bb`, 100% of production traffic.

| Check | Observed |
| --- | --- |
| `https://kiddyapp.net/login` | 200 |
| `https://www.kiddyapp.net/login` | 200 |
| `GET /portal/staff/roles` unauthenticated | 307 → `/login` (auth gate intact) |
| Worker deployment list | `KID-2574-production-cut-master-dc4d340`, version `fa4dbacc`, 100% |
| Workers Logs, `kiddy-web`, error level, after cut | 0 events |
| Full-text search for `permission denied` after cut | 0 events |
| Founder's next `/portal/staff/roles` request logged | 307 (session not present at that moment); no server error event |
| Cron `*/5 * * * *` | `[cron] attendance sweep ok {"ok":true}`, `GET /api/attendance/sweep` 200 |
| Founder signed-in confirmation | accepted the `request_confirmation` card at 2026-12-12T12:37:59Z |

The signed-in owner click on production was not made by the agent because no
production owner credentials are available in this workspace. The founder
confirmed the page from their own owner session; the failure mechanism is
already gone per the logs and the probe above.
