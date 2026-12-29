# Staging environment (KID-2440)

Persistent pre-production environment for founder testing. Production cuts only
happen after the founder signs off on staging.

## Where things live

| Item | Value |
| --- | --- |
| **Canonical URL** | **https://staging.kiddyapp.net** |
| Login | https://staging.kiddyapp.net/login |
| Hosting | Cloudflare Worker `kiddy-web-staging` (Workers + Static Assets) |
| Worker fallback URL | https://kiddy-web-staging.trois4ever.workers.dev |
| Branch | `staging` (integration branch, cut from `master`) |
| Custom domain | `staging.kiddyapp.net`, attached to `kiddy-web-staging` (Workers custom domain on the `kiddyapp.net` zone; configured in `wrangler.jsonc`) |
| Staging database | Supabase project `pjubkhhuccoqboypgpty` (eu-central-1) |
| Production database | Supabase project `sfetmfmtoubtdyyeyudd` — **never used by staging** |

> **Use https://staging.kiddyapp.net for every test.** The old Vercel staging
> URL below is frozen and must not be used.

## Sunshine on staging (KID-2595)

`sunshine.kiddyapp.net` is served by the staging Worker `kiddy-web-staging`
through the zone route id `290823ce0c5d45b1b9b8b8e8370fb1a6`. The domain is
bound to the Play closed-track TWA and must not change; only the Worker behind
it changes. Staging sets `PUBLIC_APEX_DOMAIN=kiddyapp.net` (with `staging`
reserved in `lib/subdomain.ts`) so the Sunshine tenant host resolves for
tenancy, manifest and `/.well-known/assetlinks.json`. The staging database has
a test clone of the Sunshine centre (same test accounts/passwords). During a
Google production-access review window, flip the route back to `kiddy-web` and
afterwards back to `kiddy-web-staging`; see the flip-back runbook in
`docs/evidence/kid2595/README.md`.

## Media uploads on staging (KID-2607)

Staging serves media from the private R2 bucket `kiddy-media-staging` via
presigned uploads (`R2_*` Worker secrets). Direct uploads are a browser `PUT`
to the bucket origin, so the bucket's CORS policy is part of the staging
configuration even though it is not stored in `wrangler.jsonc`.

The bucket CORS policy must allow every host the staging Worker serves:
`https://staging.kiddyapp.net` and `https://sunshine.kiddyapp.net` (the
policy uses `https://*.kiddyapp.net`, plus the frozen legacy origin and
localhost). If a new hostname is routed to `kiddy-web-staging`, add its origin
to `kiddy-media-staging` CORS before asking testers to upload. Otherwise the
presigned `PUT` fails preflight, the client falls back to a multipart form,
and videos over the 6 MB server-action body limit fail to upload. See
`docs/evidence/kid2607/README.md`.

## Frozen legacy staging (do not test here)

`https://kiddy-staging-orcin.vercel.app` (Vercel project `kiddy-staging`,
`prj_y7RmNSA2392TBFb4pDmhP6swmZdF`) is **FROZEN / legacy**.

- Vercel Git auto-deploys were disabled on 2026-11-26 (KID-2491). The project
  still holds the last Vercel build for rollback, and that build **predates**
  the KID-2477..2487 batch.
- It does not receive any new code. Testing there shows stale behaviour and is
  not evidence that a change is missing from staging.
- Never use this URL for founder testing, QA or evidence.
- It is not the rollback path for the Cloudflare staging worker; staging
  rollback is a Workers version rollback or a redeploy of the `staging` branch.

The staging database (Supabase `pjubkhhuccoqboypgpty`) is unchanged, so the same
fixture accounts work on both hosts.

## Flow

1. Commit and push to `staging`.
   - KID-2571 follow-up: if the change adds a Postgres migration, first run
     `node scripts/generate-pg-migrations.mjs` so the committed embedded mirror
     (`lib/pg-migrations.generated.ts`) includes it — the deployed Worker cannot
     read `supabase/migrations` from disk, and the drift-guard unit test fails
     without the regenerated mirror.
   - KID-2630: pushing to `staging` now deploys the Worker through the
     `Deploy staging Worker` workflow job (secrets were configured on
     2026-12-24; see [Deploy automation](#deploy-automation-kid-2630)). Step 2
     is the fallback and rollback path, not the standard.
2. Fallback only: deploy the staging Worker from the `staging` head by hand:
   ```sh
   # KID-2538: the Chatwoot widget is baked in at build time. Export both
   # NEXT_PUBLIC_* values before the build (token from the Paperclip binding),
   # or set KIDDY_CHATWOOT_OFF=1 for a deliberately widget-off build.
   export NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net
   export NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN="$NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN"
   npx opennextjs-cloudflare build
   CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=\
     postgres://user:password@localhost:5432/postgres \
     npx wrangler deploy --env staging
   ```
   `staging.kiddyapp.net` is declared in `wrangler.jsonc` as a Workers custom
   domain, so a normal `--env staging` deploy keeps the host attached. The
   `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` value is only a
   CLI placeholder for Wrangler's local platform proxy; the deployed Worker
   uses the real `HYPERDRIVE` binding.
3. Verify `https://staging.kiddyapp.net/login` returns 200, then prove the
   Chatwoot values reached the bundle before asking anyone to test:
   ```sh
   node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net
   ```
   See `docs/CHATWOOT_WIDGET.md` for the build guard, opt-out, and smoke-check
   details.
4. The founder tests the change on `https://staging.kiddyapp.net`.
5. Only after the founder's sign-off, merge `staging` into `master`. That push
   is the production cut.

`master` is reserved for verified production cuts. Do not commit directly to
`master`.

## Deploy automation (KID-2630)

The `Deploy staging Worker` job in `.github/workflows/cloudflare-verify.yml`
runs on every `staging` push when the repository variable `CF_DEPLOY_ENABLED`
is `true` (it currently is). It needs these GitHub Actions repository secrets:

| GitHub Actions secret | Used for | Current state |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | `wrangler deploy --env staging` authentication | set (2026-12-24) |
| `CLOUDFLARE_ACCOUNT_ID` | Wrangler target account for `kiddy-web-staging` | set (2026-12-24) |
| `STAGING_NEXT_PUBLIC_SITE_URL` | build-time canonical URL (`https://staging.kiddyapp.net`) | set (2026-12-24) |
| `STAGING_NEXT_PUBLIC_CHATWOOT_BASE_URL` | build-time Chatwoot widget origin | set |
| `STAGING_NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` | build-time Chatwoot widget token | set |
| `STAGING_SESSION_SECRET` | optional build-time `SESSION_SECRET`; falls back to a build-only placeholder | optional |

Do not add `STAGING_NEXT_PUBLIC_SUPABASE_*` secrets: the verified staging build
runs with those unset, and inlining them changes the browser auth flow.

The three required secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
`STAGING_NEXT_PUBLIC_SITE_URL`) were configured on 2026-12-24, so automated
staging deploys are now the standard: a push to `staging` deploys
`kiddy-web-staging` and runs the Chatwoot bundle check. The job still has a
preflight that fails in seconds and names every missing secret before any build.
The manual deploy path in [Flow](#flow) step 2 remains the fallback and rollback
path.

### If a deploy secret is missing or rotated

1. **Create a Cloudflare API token.** Open the Cloudflare dashboard → My
   Profile → API Tokens → Create Token → use the **Edit Cloudflare Workers**
   template. Keep these permissions: Account → Workers Scripts → Edit, and Zone
   → Workers Routes → Edit for `kiddyapp.net`. *Why:* GitHub Actions needs a
   token that can upload Worker code and keep the `staging.kiddyapp.net` custom
   domain attached. Copy the token once; Cloudflare never shows it again.
2. **Find the Cloudflare account ID.** Open Cloudflare dashboard → Workers &
   Pages; the account ID is shown on the right (or in the dashboard URL after
   `/accounts/`). *Why:* Wrangler must know which account owns
   `kiddy-web-staging`.
3. **Save the three values as GitHub Actions repository secrets** with the
   copy-paste block below (requires the `gh` CLI logged in as a repo admin), or
   add them in GitHub → repository → Settings → Secrets and variables → Actions
   → New repository secret. *Why:* the workflow reads repository secrets, not
   local shell values or Worker secrets.
4. **Verify a workflow-triggered deploy end to end.** The last line of the
   copy-paste block starts a run on `staging` (or push a commit), then confirm
   the `Deploy staging Worker` job is green, `https://staging.kiddyapp.net/login`
   returns 200, and `node scripts/verify-chatwoot-bundle.mjs
   https://staging.kiddyapp.net` exits 0.

Single copy-paste block for steps 3–4 (run it on your computer; the token is
not echoed or written to shell history):

```sh
read -rsp 'Cloudflare API token: ' CLOUDFLARE_API_TOKEN; echo
read -rp 'Cloudflare account ID: ' CLOUDFLARE_ACCOUNT_ID
gh secret set CLOUDFLARE_API_TOKEN --repo ANassef6/kiddy-daycare-mvp --body "$CLOUDFLARE_API_TOKEN"
gh secret set CLOUDFLARE_ACCOUNT_ID --repo ANassef6/kiddy-daycare-mvp --body "$CLOUDFLARE_ACCOUNT_ID"
gh secret set STAGING_NEXT_PUBLIC_SITE_URL --repo ANassef6/kiddy-daycare-mvp --body 'https://staging.kiddyapp.net'
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
gh workflow run "Cloudflare Workers verify" --repo ANassef6/kiddy-daycare-mvp --ref staging
```

### Alternative: keep manual deploys only

If automated deploys must be turned off, set the repository variable
`CF_DEPLOY_ENABLED` to `false` (GitHub → repository → Settings → Secrets and
variables → Actions → Variables → `CF_DEPLOY_ENABLED` → Edit → `false`). *Why:*
the `Deploy staging Worker` job is skipped, so `staging` pushes keep a green
workflow while [Flow](#flow) step 2 stays the deployment standard. Tell the
team when the variable changes; a skipped deploy job does **not** deploy
anything.

## Fixtures and test credentials

`scripts/seed-staging-founder.ts` seeds one centre, **Founder Test Daycare**,
with two rooms, two children, two guardians, a teacher, working hours
(Sun–Thu 07:00–18:00, Africa/Cairo), a daily report and a pending invoice.

`scripts/seed-staging-billing-fixture.ts` seeds **Billing Test Daycare**
(subdomain `billingtest`) for the pricing-v2 billing module: 22 active
children (Core band), founding client, pilot ended 25 Sep 2026, first cycle
Oct 2026. It issues one paid invoice with the frozen v2 snapshot — band
`core`, standard 950 EGP, founding rate 810 EGP, pilot credit 350 EGP, total
460 EGP — so the operator invoice list is never empty during a review.

| Role | Email | Password |
| --- | --- | --- |
| Owner | `founder.owner@staging.kiddy.test` | `12345678` |
| Teacher | `founder.teacher@staging.kiddy.test` | `12345678` |
| Parent | `founder.parent@staging.kiddy.test` | `12345678` |
| Billing fixture owner | `founder.billing@staging.kiddy.test` | `12345678` |

These credentials exist **only** in the staging database. Never reuse this
password for a production account.

## Superadmin (platform operator) portal

The platform operator is a separate identity, not a daycare role. On staging it
is bootstrapped from two Worker secrets on `kiddy-web-staging`:

| Secret | Value |
| --- | --- |
| `PLATFORM_ADMIN_EMAIL` | `trois4ever+stagingsuperadmin@gmail.com` |
| `PLATFORM_OPERATOR_PASSWORD` | `200390` |

These platform-operator credentials exist **only** in the staging Worker
secrets (`kiddy-web-staging`), the staging operator account, and this staging
runbook. They are staging-only: never reuse them on production.

On the first request after a deploy, `ensurePlatformOperator()` creates the
account (the normal `/login` page triggers it), so no manual database step is
needed. The account carries the internal `platform` sentinel role and lands on
`/platform` after sign-in.

| Role | Email | Password |
| --- | --- | --- |
| Superadmin (platform operator) | `trois4ever+stagingsuperadmin@gmail.com` | `200390` |

Operator pages (sign in at `/login` first):

- `https://staging.kiddyapp.net/platform` — daycare list, create
  daycare, activate/deactivate.
- `https://staging.kiddyapp.net/platform/pricing` — pricing v2 bands
  and founding-cohort configuration.
- `https://staging.kiddyapp.net/platform/daycares` — each row's
  billing gear opens `/platform/daycares/<id>/billing`; the invoice list is
  `/platform/daycares/<id>/invoices`.

`/platform` is deliberately not linked from the daycare owner portal: the
operator is not a tenant role, so use the direct URL. Removing an email from
`PLATFORM_ADMIN_EMAIL` cuts access immediately, even for a signed-in session.

Re-seed (repeatable — it wipes only this one fixture centre):

```bash
KIDDY_SEED_STAGING_PROJECT=pjubkhhuccoqboypgpty \
KIDDY_DATABASE_URL="<staging Postgres URL>" \
SESSION_SECRET="<any 32+ char value>" \
npx tsx scripts/seed-staging-founder.ts
```

The script refuses any target except a local `file:` SQLite URL or a Postgres
URL that matches the `KIDDY_SEED_STAGING_PROJECT` ref, so the production
database cannot be seeded by accident.

## Constraints

- Do not point staging at the production database.
- Do not edit the production Vercel project (`kiddy`), its database, or
  `sunshine.kiddyapp.net` as part of staging work.
- Staging has no `PUBLIC_APEX_DOMAIN`, so `staging.kiddyapp.net` serves a single
  generic tenant-free surface; use the login page above.
- Do not add DNS records or routes for `staging.kiddyapp.net` outside the
  `kiddy-web-staging` Worker entry in `wrangler.jsonc`.
