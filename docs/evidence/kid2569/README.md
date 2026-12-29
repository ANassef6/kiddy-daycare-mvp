# KID-2569 staging cut — Communication settings (P2)

Date: 2026-12-11 (UTC)
Task: KID-2569 — Settings revamp P2: Communication
Owner: Cody

## Result

The Communication settings ship to `staging`:

- **Newsfeed posts**: one center-wide comments switch (default ON) that is the
  default for NEW posts; the poster can override per post. A post with comments
  off hides its existing comments and refuses new comments server-side.
- **Messenger**: staff <-> parent and staff <-> staff switches (default ON,
  ON), and owner/admin monitoring of staff <-> parent threads (default OFF).
  The monitoring view is read-only; every opened thread is written to the
  monitoring log.
- Migration `0070` is embedded in the deployed Worker and applied on the
  staging database on first request.
- Production was not touched.

## 1. Code

| Item | Value |
| --- | --- |
| Feature branch | `kid2569-communication` |
| Commit | `289e618` (feature), `16c56dc` (merge of `origin/staging`) |
| Staging head deployed | `16c56dc` |
| Migration | `supabase/migrations/0070_kid2569_communication_settings.sql` |
| Staging Worker | `kiddy-web-staging` |
| Deployed version | `1a597c32-665e-4ce9-a84a-e08b0474690b` |
| Deploy message | `KID-2569-staging-16c56dc` |
| Rollback target | `7f00236b-2c6a-4aa9-826b-2676a82f256a` (KID-2568-parent-banner-abfc773) |
| Canonical URL | https://staging.kiddyapp.net |

`origin/staging` had advanced to KID-2570 (`d0b69b7`), which also took
migration number `0069`. This cut renumbered KID-2569's migration to `0070`
and merged staging with these conflicts resolved by hand:

- `components/PortalSidebar.tsx` — keep both the KID-2570 Parents item and the
  KID-2569 Communication section items.
- `lib/i18n.ts` — keep both `settingsParents` and the Communication keys (en +
  ar). No duplicate keys.
- `lib/pg-migrations.generated.ts` — taken from staging and regenerated so the
  mirror contains `0069_kid2570` and `0070_kid2569`.

## 2. Migration

`0070_kid2569_communication_settings.sql` adds:

- `institute.newsfeed_comments_enabled` (default 1)
- `institute.messaging_staff_parent_enabled` (default 1)
- `institute.messaging_staff_staff_enabled` (default 1)
- `institute.messaging_monitoring_enabled` (default 0)
- `newsfeed_post.allow_comments` (default 1, so existing posts keep comments)
- `message_thread_view_log` (monitoring audit log) + indexes + RLS deny-by-default

PGlite check (real Postgres engine): applying `0001_init` + `0012_kid55_messaging`
+ `0070` twice succeeded (idempotent) and produced the expected defaults
(`newsfeed_comments_enabled=1`, both messaging flags `1`, monitoring `0`,
`allow_comments=1`).

The deployed Worker applies `0070` via the embedded `pgMigrations` mirror on the
first request (`ensureSchema` → `ensurePgSchema`); the ledger row is written at
that point. The settings pages below load against the new columns, which is the
live proof the migration applied.

## 3. Local checks (merged tree `16c56dc`)

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `next lint` | exit 0 (only pre-existing `<img>` warnings) |
| `npx vitest run tests/unit/kid2569-communication-settings.test.ts` | 10/10 pass |
| targeted messaging/newsfeed/parent suites (kid1329, kid169, kid171, kid182, kid207, kid2449, kid2455, kid2487, kid2570, kid2571, kid472 batching/500, messaging) | all pass |
| `node scripts/generate-pg-migrations.mjs` | 70 migrations embedded |

Note: `node supabase/verify-migrations.mjs` in this container stops at
`0040_kid1177_rls_hardening.sql` with `deadlock detected` in PGlite — before
reaching `0070`. The failure is in the pre-existing 0040 harness run, not this
change; `0070` was validated directly against PGlite as described above.

## 4. Deploy

```
export NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net
export NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN=<staging token>
npx opennextjs-cloudflare build          # OpenNext build complete (exit 0)
npx wrangler deploy --env staging \
  --message KID-2569-staging-16c56dc     # exit 0
```

## 5. Live verification (staging.kiddyapp.net)

| Check | Observed |
| --- | --- |
| `GET /login` | 200 |
| Chatwoot bundle smoke (`verify-chatwoot-bundle.mjs`) | OK — base URL inlined, token checked |
| Deployed static chunk `/_next/static/chunks/9082-*.js` | 200; contains `Comments are turned off for this post` and `messengerMonitoringViewOnly` |
| Owner sign-in (`founder.owner@staging.kiddy.test`) via `/api/mobile/login` | role `owner` |
| `GET /portal/settings/newsfeed` (owner session) | 200; `name="newsfeedCommentsEnabled"` rendered |
| `GET /portal/settings/messenger` (owner session) | 200; all three toggle fields rendered |
| Sidebar links in that page | `/portal/settings/newsfeed`, `/portal/settings/messenger`, `/portal/settings/parents`, `/portal/settings/closings` all present |
| `GET /portal/settings/messenger/monitor` (monitoring default OFF) | 307 → `/portal/settings/messenger` (expected) |
| `GET /portal/newsfeed` (owner session) | 200; composer renders the per-post `allowComments` hidden+checkbox pair |

## 6. Behavior notes for the founder test

- **Monitoring starts OFF** (the plan's safe reading; the founder answered the
  behavior but not the initial state). Turn it on on
  `/portal/settings/messenger`, then open the monitoring view. Each thread you
  open is recorded in the monitoring log on the Messenger settings page.
- Comments: turn the center switch off on `/portal/settings/newsfeed`. New
  posts then start with comments off; a poster can tick “Allow comments” on a
  single post. A post with comments off hides its comments and refuses new ones.
- Messenger switches are enforced server-side on web send/reply paths and on
  the parent app (`parent-thread-policy` + the composer/actions).
