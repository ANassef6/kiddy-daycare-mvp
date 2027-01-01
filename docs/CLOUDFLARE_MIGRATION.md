# Cloudflare Workers migration (KID-2452)

Status: **production cutover complete, Vercel kept warm as rollback.**
`kiddyapp.net`, `www`, and both tenant hosts are served by the `kiddy-web`
Worker through Cloudflare zone routes; the Vercel DNS records and project are
untouched, so deleting the routes is an instant rollback. The 24-48 h rollback
window is open.

## Why Hyperdrive

The app talks to Supabase Postgres with `pg`. On Workers a direct connection to
the Supavisor pooler fails before the handshake completes:

- Workers always validates the server certificate; `pg`'s
  `ssl: { rejectUnauthorized: false }` cannot relax it, and Supabase's pooler
  chain is not trusted by the runtime.
- The transaction pooler also needs `prepare: false`, which the app's generic
  `pg.Pool` query path does not set.

Cloudflare's own guidance for Supabase is Hyperdrive. Hyperdrive terminates TLS
and pools connections in Cloudflare's network, and is included in all Workers
plans. `lib/db.ts` therefore prefers the `HYPERDRIVE` binding when the code is
running inside Workers, and falls back to `KIDDY_DATABASE_URL` on Node
(Vercel/local). Local `next dev` is unaffected and keeps SQLite.

## Deployed resources

| Resource | Name | Notes |
| --- | --- | --- |
| Worker | `kiddy-web-staging` | `https://kiddy-web-staging.trois4ever.workers.dev` |
| Worker (prod) | `kiddy-web` | Deployed from `master` + the Hyperdrive request-pool patch; `https://kiddy-web.trois4ever.workers.dev` |
| Hyperdrive | `kiddy-staging` (`ddcc107a8521433aa4373a67a31d9686`) | Origin: staging Supabase direct host `db.pjubkhhuccoqboypgpty.supabase.co:5432` |
| Hyperdrive | `kiddy-prod` (`731fb486136f4ef7ae512157ca20b766`) | Origin: production Supabase direct host `db.sfetmfmtoubtdyyeyudd.supabase.co:5432`, role `kiddy_hyperdrive` |
| Cron | `*/5 * * * *` | Calls `/api/attendance/sweep` through the self service binding with `CRON_SECRET` |
| Assets | `.open-next/assets` | `public/_headers` caches `/_next/static/*` immutably |

Adapter: `@opennextjs/cloudflare` 1.20.18 on the master toolchain (Next
15.5.29 / React 19). Bundle: ~2.5 MiB gzip, under the Workers Free 3 MiB limit.
Wrangler 4.166.0.

`worker.ts` is the custom entry: it re-exports the OpenNext fetch handler and
adds the `scheduled` handler. It fails closed unless both
`NEXT_PUBLIC_SITE_URL` and `CRON_SECRET` are present, so a misconfigured worker
cannot sweep another environment.

## Parity checklist (staging, 2026-11-20)

Verified live against `https://kiddy-web-staging.trois4ever.workers.dev`:

- [x] Marketing pages `/`, `/features`, `/for-parents`, `/contact` render (200).
- [x] `/login` renders; `/manifest.webmanifest` and `/sw.js` are served.
- [x] Arabic: `/?lang=ar` renders `<html lang="ar" dir="rtl">` (middleware
      language override works on Workers).
- [x] Security headers from `next.config.mjs`: CSP report-only, X-Frame-Options,
      Permissions-Policy, Referrer-Policy, nosniff. `/api/csp-report` accepts a
      report (204).
- [x] `/_next/static/*` returns `Cache-Control: public,max-age=31536000,immutable`.
- [x] Chatwoot widget loads and reaches `chatwoot.kiddyapp.net`; `/api/chatwoot/identity`
      returns 200.
- [x] Web-push public key is served (`/api/push/public-key`); VAPID keys are set
      as Worker secrets.
- [x] Server actions + Postgres writes: the public contact form POST returns 303
      to `?sent=1`, a `contact_request` row lands in the staging database
      (`Hyperdrive`), and `email_sent_at` is set by the mail path.
- [x] Attendance sweep endpoint with `Authorization: Bearer $CRON_SECRET`
      returns `{"ok":true}` and runs through Hyperdrive.
- [x] Cron trigger fired against the deployed Worker at 19:30 UTC and logged
      `[cron] attendance sweep ok {"ok":true}`; the self service binding carried
      `Authorization: Bearer $CRON_SECRET` and the sweep ran for all four staging
      institutes over Hyperdrive.

Observed but not yet explained:

- One contact-form action POST returned 500 immediately after deploy, then the
  next identical submission succeeded (303). Likely a cold-start/schema-init
  edge; reproduce with `wrangler tail` if it recurs.
- Workers CPU time for a marketing page is ~46 ms in logs (Free plan nominally
  10 ms). The account served it without a 1102. Watch the Workers analytics;
  upgrade to Workers Paid ($5/mo) if free limits are hit, per the founder
  decision.

## Environment/secrets

Set as Worker secrets (staging), never in source:

```
NEXT_PUBLIC_SITE_URL=https://kiddy-web-staging.trois4ever.workers.dev
KIDDY_DATABASE_URL=<staging Supavisor URL>   # used by Node/local, Hyperdrive wins on Workers
NEXT_PUBLIC_SUPABASE_URL / _ANON_KEY / _PUBLISHABLE_KEY
SUPABASE_URL / _ANON_KEY / _PUBLISHABLE_KEY / _SECRET_KEY / _SERVICE_ROLE_KEY
SESSION_SECRET
CRON_SECRET
KIDDY_CSP_MODE=report-only
PLATFORM_ADMIN_EMAIL
PLATFORM_OPERATOR_PASSWORD
CHATWOOT_BASE_URL / CHATWOOT_ACCESS_TOKEN
NEXT_PUBLIC_CHATWOOT_BASE_URL / NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN
VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY
```

The staging Worker reuses the production Chatwoot instance and VAPID pair; the
rest of the values are the staging Supabase project.

### Deploying

```sh
# build once, then deploy the built output
npx opennextjs-cloudflare build
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=\
  postgres://user:password@localhost:5432/postgres \
  npx wrangler deploy --env staging
```

`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` is only needed for
Wrangler's local platform proxy during the CLI command; the remote Worker uses
the real binding.

Secrets are set out of band with `wrangler secret put <NAME> --env staging`.
The GitHub Actions workflow verifies on every PR/push and deploys staging only
when the `CF_DEPLOY_ENABLED` repository variable is `true`.

### Logs and cron

```sh
npx wrangler tail --env staging
```

The cron logs `[cron] attendance sweep ok` or a skipped/failed line. The sweep
endpoint requires `Authorization: Bearer $CRON_SECRET`; without it it returns a
uniform 401.

## KID-2457: pool lifecycle hotfix (staging verified)

After the first production cutover, authenticated RSC navigations on tenant
hosts intermittently returned the Next.js digest crash page. Workers Logs
showed one throw site — pg's `promisify` (pool connect) — with an empty
message; the same failure broke branding, billing/withdrawal sweeps and
operator bootstrap on that request. Production was rolled back to Vercel at
07:24Z.

Root cause: the Worker entry opened one `pg.Pool` per request and called
`pool.end()` as soon as `handler.fetch()` resolved. OpenNext returns a
streaming Response and keeps rendering — and querying — after that point, so
the remaining work hit an ended pool (`Cannot use a pool after calling end on
the pool`; on the edge runtime the same race surfaced as the empty-message
connect error). Staging reproduced 5 such failures in a 900-request tenant
soak on the pre-fix build.

Fix:

- `lib/db-request.ts`: the per-request pool is not ended when the fetch
  handler resolves. Workers/Hyperdrive clean up the invocation's connections
  when the invocation ends, which is the race-free lifecycle.
- `lib/db-request.ts`: a failed client *connection* is retried once with a
  short backoff. The statement itself runs exactly once, so a retry cannot
  duplicate a write.
- `lib/db.ts`: on Workers, a missing request scope now fails fast with a clear
  error instead of silently reusing a cross-request module pool.
- `app/error.tsx`: a failed render shows a recoverable "Try again" page
  instead of the opaque digest screen (hardening; the pool lifecycle is the
  primary fix).

Verification: the same staging worker, after the fix, took an authenticated
browser soak of 240 soft navigations (owner and parent roles across
`/portal/*` and `/child/*`) with zero digest pages, zero 5xx and zero
error-level Worker logs; the one-minute cron logged
`[cron] attendance sweep ok`. Production routes/DNS stay on Vercel until the
founder signs off on staging.

## Known gaps / follow-ups

1. **New tenant routing:** Cloudflare Custom Domains cannot use wildcard DNS,
   and a `*.kiddyapp.net` Worker route would also capture
   `chatwoot.kiddyapp.net` (a Cloudflare Tunnel origin). New tenant subdomains
   therefore need an explicit zone route to `kiddy-web` when the tenant is
   created. Existing tenant routes (`sunshine`, `maple-grove`), apex and `www`
   are in place. Automate the route in the daycare-creation flow.
2. **Wildcard DNS stays on Vercel:** `*.kiddyapp.net` is still a DNS-only
   CNAME to Vercel. Hosts without an explicit route keep hitting Vercel, which
   is the rollback path, not a regression for the current tenants.
3. **Branch flow:** `wrangler.jsonc` deploys from `staging` in CI, but the local
   `staging` branch is far behind `master`. Rebase/cut a fresh staging branch
   before turning `CF_DEPLOY_ENABLED` on.
4. **Staging auth data:** the demo staff credential does not log in on either
   Vercel staging or Workers staging (same failure on both), so the staging
   Supabase Auth/seed data, not the adapter, is the cause. QA needs a valid
   staging account for the full signed-in checklist.
5. **Cache:** R2 is deferred; the read-only Workers static-asset cache is enough
   today because there is no user-facing ISR/route cache. Revisit when a
   cacheable route appears.
6. **Image optimization:** the app uses `<img>` today, so no `IMAGES` binding is
   configured. Add one if `next/image` is adopted.
7. **RLS policy for new tables (KID-2575):** production reaches Postgres as
   `kiddy_hyperdrive`, which is **not** the table owner, so RLS is *not*
   bypassed there (staging/local connect as the `postgres` owner and never see
   this). Every production app table needs the permissive
   `kiddy_app_rw` policy for `kiddy_hyperdrive`; tables added after the original
   provisioning missed it and silently read empty / rejected writes with
   `42501`. When a migration enables RLS on a new table, add the policy in the
   same production repair (see
   [`supabase/repairs/2026-12-12_kid2575_app_role_rls_policies.sql`](../supabase/repairs/2026-12-12_kid2575_app_role_rls_policies.sql)).
   That repair is idempotent and backfills every RLS-enabled table that lacks
   the policy.

## Production cutover (executed 2026-11-22)

1. Founder accepted the staging parity card (`794f2c43`) and the production
   cutover card (`d4ccad40`).
2. Created Hyperdrive `kiddy-prod` with a dedicated `kiddy_hyperdrive` role on
   the production Supabase project; bound it as `HYPERDRIVE` on `kiddy-web`.
3. Deployed `kiddy-web` with production secrets, then set `CRON_SECRET`; the
   worker opens one short-lived `pg` pool per request because Workers cannot
   reuse sockets across requests.
4. Added zone routes for `kiddyapp.net/*`, `www.kiddyapp.net/*`,
   `sunshine.kiddyapp.net/*` and `maple-grove.kiddyapp.net/*` to `kiddy-web`.
   DNS records were not changed, so deleting a route instantly restores the
   Vercel origin.
5. Live verification (2026-11-22T01:15Z): all four hosts return `x-opennext: 1`
   with correct tenant titles; `/?lang=ar` renders RTL; CSP/security headers and
   immutable `/_next/static/*` caching hold; `/platform`, `/portal/attendance`,
   `/child` redirect to `/login`; the sweep returns `{"ok":true}` with the
   secret and 401 without it; `/api/mobile/login` with a bad credential returns
   401 (proving the Postgres read path); the cron fired at 01:15Z and logged
   `[cron] attendance sweep ok`.
6. Vercel stays warm for 24-48 h. Delete the routes (not the Vercel project)
   if any check regresses. Decommission Vercel only after the window closes.

## Vercel rollback target, frozen 2026-11-25 (KID-2491)

Vercel Git auto-deploys are disabled for `ANassef6/kiddy-daycare-mvp`.
`vercel.json` sets `git.deploymentEnabled: false`, so neither the `kiddy`
project (production branch `master`) nor the `kiddy-staging` project
(production branch `staging`) builds on a push. Manual CLI/API deploys and
Deploy Hooks still work. A manual production deploy is allowed only as the
scheduled monthly rollback refresh below, and only under its guardrails; never
deploy during an active production incident.

The Vercel projects, their environment variables, custom domains and the last
production deployments are intentionally kept. Deleting a Cloudflare Worker
route (below) sends that host back to Vercel without any DNS change.

### Frozen deployments

| Project | Deployment | Commit | Ready (UTC) | URL |
| --- | --- | --- | --- | --- |
| `kiddy` (production) | `dpl_D1ma1oJWQqPkoJ9thXkMrJkuxSaP` | `73829b064183e42082bdb9894b31c99c101f84fe` (KID-2649 master head after the KID-2599 production cut; includes the KID-2524..2599 cuts) | 2027-01-01T11:42:56Z | https://kiddy-jeckmvydr-kiddy2.vercel.app |
| `kiddy-staging` | `dpl_CEYK4w5TT9uPh4oPnQiwNeZFk1Q9` | `63c20abd5dc6c4b6e0cb29281bb9b14e08d2fc72` | 2026-11-25T18:22Z | https://kiddy-staging-orcin.vercel.app |

The `kiddy` deployment owns the Vercel aliases that the Cloudflare routes sit
in front of: `kiddyapp.net`, `*.kiddyapp.net` (covers `www` and tenant hosts),
`sunshine.kiddyapp.net`, `maple-grove.kiddyapp.net`,
`maple-grove-daycare.kiddyapp.net`, `maple-grove-daycare-2.kiddyapp.net`,
`kiddy-one.vercel.app` and `kiddy-git-master-kiddy2.vercel.app`.

The frozen production deployment is commit `73829b0` (2026-12-29T18:35Z),
deployed by the January 2027 monthly refresh. It contains every change merged
through the KID-2599 production cut and the KID-2649 cleanup, including the
KID-2519 November batch, the KID-2524..2599 production cuts, and the KID-2595
staging host change. A Vercel rollback therefore reverts all work merged after
`73829b0`; it does not revert the November batch, the KID-2524..2599 cuts, the
Cloudflare cutover, or production cuts on 2026-11-23..2026-12-23, because that
work is inside the frozen build. For a November-batch regression, roll the
Worker back to `b6edf96a` (KID-2511); the Vercel alias is not a previous-batch
target.

Caveats:

- The frozen build uses the live production Supabase database. Database
  migrations applied after `73829b0` are not reverted by a Vercel rollback.
  Migrations through `0073_kid2587_dedupe_form_responses.sql` landed before
  this build and are inside it. Check the migration ledger before relying on
  a long-lived build.
- Vercel Hobby keeps the currently aliased production deployment. It is
  protected only while it remains the production alias. The monthly refresh
  moves the alias on purpose; the previous build can then expire after 30
  days, which is fine because the fresh build becomes the rollback target.

### Monthly rollback refresh (KID-2493)

Auto-deploys stay off. Once a month (the 1st, 09:00 UTC) refresh the Vercel
production rollback target by deploying the current `master` to the `kiddy`
project. Vercel serves no traffic; Cloudflare serves every host. This
procedure is Vercel-side only and must never change Cloudflare DNS, zone
routes, or the Worker.

Before each refresh:

1. Confirm the production batch is cut to Cloudflare and the founder has
   confirmed it is stable. Do not deploy a backup while a known-untested
   batch sits on production.
2. Check production health. If there is an active production incident, skip
   the month and record the skip instead of deploying.
3. Deploy `master` for the `kiddy` project only (`vercel deploy --prod` or the
   Vercel REST API). Leave `kiddy-staging` frozen; rollback concerns
   production traffic only.
4. Confirm the new deployment is READY and owns the aliases listed above.
5. Update this section: the `kiddy` row in "Frozen deployments" gets the new
   deployment id, commit, ready time and URL, and the frozen-commit paragraph
   below the table gets the new commit. Keep the cadence note.

The refresh is automated as the Paperclip routine "Monthly Vercel backup
refresh (KID-2493)", assigned to the engineering agent. Each run opens its own
execution issue, follows the same guardrails, and skips a month with a note
when production is unstable rather than deploying a backup during an incident.

#### Refresh log

| Started (UTC) | Deployment | Commit | Note |
| --- | --- | --- | --- |
| 2026-11-27T05:43Z | `dpl_CMHX4TB7bGKPRfwdi6ojbJ4DwXVR` | `531d99e` | First refresh, after the KID-2477..2487 cut. Founder confirmed production stable at 2026-11-27T05:43Z. `kiddy-staging` untouched. |
| 2026-11-27T13:00Z | `dpl_5ghgShPMxcXwCFiQvN4Z2cnQbuNa` | `0967ab7` | Cut-time refresh with the founder-approved KID-2519 November batch. Superseded 13:20Z by the geolocation-policy hotfix. |
| 2026-11-27T13:20Z | `dpl_13q1rr33nWShxim61xcBbpXW4E3B` | `ba32208` | Hotfix refresh: `Permissions-Policy` now allows `geolocation=(self)` so the approved geofenced check-in/out can read the device position. Cloudflare `kiddy-web` cut first (`a305add2`); `kiddy-staging` untouched. |
| 2026-12-01T09:19Z | `dpl_9KUJmibjdweAAEviHRt6SE9rb5PV` | `39286d3` | December refresh after the KID-2540 Chatwoot cut. Founder confirmed production stable at 2026-12-01T09:18Z (confirmation `81879a8b`). `kiddyapp.net` and every listed alias moved to the new deployment; `kiddy-staging` untouched. |
| 2027-01-01T11:41Z | `dpl_D1ma1oJWQqPkoJ9thXkMrJkuxSaP` | `73829b0` | January refresh from `master` at the KID-2599 production cut. Founder confirmed production stable at 2027-01-01T11:39Z (confirmation `a851b859`). `kiddyapp.net` and every listed alias moved to the new deployment, including the branch alias `kiddy-git-master-kiddy2.vercel.app`; `kiddy-staging` untouched. |

### Rollback procedure (Cloudflare to Vercel)

Zone: `kiddyapp.net` (`7f383436baf0d1b2be82c96c1ec01c7a`). Worker: `kiddy-web`.
DNS records are not changed and the Worker is not deleted.

1. Choose the blast radius. For a canary, delete one host first (for example
   `www.kiddyapp.net/*`). For a full rollback, delete all four routes.
2. Delete the route(s) in Cloudflare Dashboard > Workers & Pages > `kiddy-web`
   > Settings > Routes, or with the API:

   ```
   DELETE /client/v4/zones/7f383436baf0d1b2be82c96c1ec01c7a/workers/routes/<route-id>
   ```

   Route IDs as of 2026-11-26:

   | Pattern | Route ID |
   | --- | --- |
   | `kiddyapp.net/*` | `e6b6484dbe9643558ef0f0798c7ac796` |
   | `www.kiddyapp.net/*` | `e2719e1ad5e847c1b9622417b7102a31` |
   | `sunshine.kiddyapp.net/*` | `290823ce0c5d45b1b9b8b8e8370fb1a6` |
   | `maple-grove.kiddyapp.net/*` | `9ab917b720c5425a8cc2f551c9063f66` |

3. Verify the host is back on Vercel: the response has `x-vercel-id` and no
   `x-opennext: 1`; `/` and `/login` return 200.
4. To return to Cloudflare later, re-create the same route pattern with
   `script: kiddy-web` in the dashboard or the Workers routes API. No DNS or
   Vercel change is needed.

### Freeze verification (2026-11-26)

- `https://kiddy-3ysssiwoe-kiddy2.vercel.app/` returns 200 on the frozen build.
- `https://kiddyapp.net/`, `https://www.kiddyapp.net/`,
  `https://sunshine.kiddyapp.net/` and `https://maple-grove.kiddyapp.net/`
  still return `x-opennext: 1` from Cloudflare.
- Pushes to `master`/`staging` that contain the `vercel.json` change create no
  Vercel deployment (checked in the Vercel deployment list and GitHub commit
  statuses).
