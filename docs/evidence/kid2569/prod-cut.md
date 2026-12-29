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
