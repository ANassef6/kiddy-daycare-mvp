# KID-2569 — production cut attempt and blocker (2026-12-11)

The founder accepted the staging sign-off card (`30a84365-c27c-4825-a2fd-86fe03de85ef`,
resolved 2026-12-11T13:54:43Z). This document records the production cut attempt,
the database blocker that stopped it, and the recovery.

## Prepared cut

| Item | Value |
| --- | --- |
| Master base | `d5cd0a7` (KID-2568 production-cut evidence) |
| Staging head | `17f879b` (KID-2569 staging evidence) |
| Merge commit | `fe2afcea3d52a2a7b064502fbcd2d7082e2d8ac4` |
| App-code identity | `git diff fe2afce 17f879b -- . ':!docs'` is empty |
| Build | `opennextjs-cloudflare build` exit 0, Chatwoot pair exported |
| Deploy message | `KID-2569-production-cut-master-fe2afce` |
| Deployed version | `50094220-5463-46d0-9f6b-5a2b9dcb0935` |
| Chatwoot smoke | OK — base URL and token inlined in `layout-cc0c16de177f04ac.js` |
| Feature bundle | `/_next/static/chunks/9082-ac1e3a51bc913c1d.js` contains `Comments are turned off`, `messengerMonitoringViewOnly`, and `newsfeedCommentsEnabled` |

## Blocker

The production database is behind the code. `schema_migrations` ends at
`0064_kid2479_supply_child.sql`, so migrations `0065`–`0070` are unapplied.
Live checks against project `sfetmfmtoubtdyyeyudd` return `404 PGRST205` for
`role`, `closing_day`, and `message_thread_view_log`, and the new `institute`
columns do not exist.

The production Worker cannot apply them: its Hyperdrive origin user is
`kiddy_hyperdrive`, which has no DDL permission. Staging uses `postgres`, so
staging accepted the same migrations. This is the same failure that caused the
2026-12-11T08:24Z emergency rollback (KID-2568/KID-2571).

The Supabase access token in the secret `subapase-access-token` is rejected by
`https://api.supabase.com/v1/projects` with `401 Invalid access token`, so it
cannot be used to run the migrations.

## Recovery

Production was rolled back at 2026-12-11T14:09Z to version
`98ea6681-e0ac-431b-aa39-647f5bff8dc9` (KID-2565, master `97a6cc3`).
`https://kiddyapp.net/login` and `https://www.kiddyapp.net/login` return 200;
an unauthenticated `POST /api/attendance/sweep` returns `401 {"ok":false}`.
Production is on the last known-good version, not the blocked cut.

## What the cut needs

1. Apply the files below as the postgres/owner role, then insert one
   `schema_migrations` row per file (the generated combined script does both):
   - `0065_kid2552_demo_bus_gate.sql`
   - `0065_kid2566_merge_carer_into_staff.sql`
   - `0066_kid2554_demo_exempt.sql`
   - `0067_kid2571_dynamic_roles.sql`
   - `0068_kid2568_closing_days.sql`
   - `0069_kid2570_parent_settings.sql`
   - `0070_kid2569_communication_settings.sql`
2. Re-run the same build and deploy:

   ```
   npx wrangler deploy --env="" \
     --message KID-2569-production-cut-master-fe2afce
   ```

   Or grant DDL to `kiddy_hyperdrive` and let the Worker apply the embedded
   migrations on startup.

All seven migrations are idempotent (`IF NOT EXISTS` / re-runnable updates), so
a replay is safe.

## Successful cut (2026-12-11T23:33Z)

The founder confirmed on KID-215 at 14:52Z that migrations `0065`–`0070` were
applied through the Supabase SQL Editor. A read-only Hyperdrive probe against
the production database (temporary Worker `kid2569-db-probe`, deleted after
use) then verified before deploying:

| Check | Result |
| --- | --- |
| `schema_migrations` latest | `0070_kid2569_communication_settings.sql` (75 rows) |
| `0065`–`0070` ledger rows | all seven present (including both `0065` files) |
| `role`, `closing_day`, `message_thread_view_log` | all present in `public` |
| `institute` new columns | `demo_exempt`, `allow_parent_media_tagging`, `allow_parent_child_data`, `allow_parent_child_contacts`, `newsfeed_comments_enabled`, `messaging_staff_parent_enabled`, `messaging_staff_staff_enabled`, `messaging_monitoring_enabled` — all present with the migration defaults (monitoring `0`, the rest `1`) |
| `newsfeed_post.allow_comments` | present, `smallint`, default `1` |

Deploy: promoted the prepared artifact `50094220-5463-46d0-9f6b-5a2b9dcb0935`
to 100% of production traffic (deployment `006d9c11-e973-4e71-bc34-670dfc816e2d`,
message `KID-2569-production-cut-master-fe2afce; prod DB ledger now at 0070`).
The artifact was built from merge `fe2afce`; app code is identical to staging
`17f879b`. Cron `*/5 * * * *` remains armed.

Live verification after the cut:

| Check | Result |
| --- | --- |
| `https://kiddyapp.net/login` | 200 |
| `https://www.kiddyapp.net/login` | 200 |
| `POST /api/attendance/sweep` unauthenticated | `401 {"ok":false}` (fail-closed, DB reachable) |
| `/portal/settings/newsfeed`, `/portal/settings/messenger`, `/portal/settings/messenger/monitor`, `/portal/settings/closings`, `/portal/settings/parents`, `/portal/staff/roles`, `/portal/messages` | 307 → `/login` (routes exist; auth gate intact) |
| Served layout chunk | `/_next/static/chunks/app/layout-cc0c16de177f04ac.js` |
| Chatwoot smoke (`scripts/verify-chatwoot-bundle.mjs https://kiddyapp.net`) | OK — base URL inlined, token checked, exit 0 |
| Feature chunk `/_next/static/chunks/9082-ac1e3a51bc913c1d.js` | 200; contains `Comments are turned off`, `messengerMonitoringViewOnly`, `newsfeedCommentsEnabled` |

Production founder credentials are not available in this workspace, so no
signed-in production click was made. This follows the standard production-cut
method: the behaviour was verified with real sessions on staging, the founder
accepted the staging card, and production now serves the same artifact. The
safe default callout stands: owner/admin monitoring starts **OFF**.

## Superseded by the concurrent KID-2571 cut (2026-12-11T23:34Z)

One minute after this cut, the concurrently running KID-2571 production cut
deployed version `f1ade816-a1a9-4e09-8614-c2bb5481dec7`
(`production-cut-master-6f2812c-roles-communication`) from master `6f2812c`.
That build contains merge `fe2afce`, so it carries KID-2569 as well. Re-checked
against the current deployment: `/login` 200; the new settings routes, roles,
and messages still 307 → `/login`; the same layout chunk
`layout-cc0c16de177f04ac.js` is served; Chatwoot smoke still OK; the KID-2569
feature chunk still returns 200 with all three feature strings. KID-2569 remains
live; the Worker version now serving it is the newer KID-2571 master build.
