# KID-2587 — production cut

Status: **shipped to production on 2026-12-17.** The founder accepted the
staging sign-off card `03ebde29` at 2026-12-17T08:09:34Z, ran the owner
migration bundle in the production Supabase SQL Editor, and accepted the
confirmation card `c7dc8a6c` ("SQL applied - start the production deploy") at
2026-12-17T08:18:58Z. `staging` was merged into `master` and production is the
Cloudflare Worker `kiddy-web` behind `kiddyapp.net`.

## What shipped

- **Bug 1 — one response per parent, enforced server-side:**
  `submitFormAction` rejects a logged-in repeat with `/child/forms?already=<id>`
  and writes `respondent_key = account:<account_id>`. The public share-token
  path sets an HttpOnly `kiddy_form_respondent` UUID cookie and records the
  account when signed in, so replayed POSTs, logout replays, and cross-path
  repeats are rejected. `saveFormResponse` maps the unique violation to
  `DuplicateFormResponseError`; `saveFormResponse` writes the key.
- **Friendly localized state:** parent `/child/forms` and `/forms/f/<token>`
  render the EN/AR already-responded message instead of a second form.
- **Bug 2 — View responses:** `/portal/surveys` and `/portal/forms` compare
  `String(f.id)` with the normalized string view id, so the responses panel and
  forms funnel render again.
- **Migrations:**
  `0072_kid2587_form_response_dedupe.sql` adds `respondent_key` and the partial
  unique index `idx_form_resp_respondent_unique` on
  `(form_id, respondent_key) WHERE respondent_key IS NOT NULL`;
  `0073_kid2587_dedupe_form_responses.sql` removes the later duplicate rows per
  `(form_id, account_id)` (keeping the earliest, tie-break by id), backfills
  `respondent_key`, and adds the partial unique index `uq_form_resp_form_account`
  on `(form_id, account_id) WHERE account_id IS NOT NULL`. Anonymous responses
  (`account_id IS NULL`) are untouched.
- **Regression tests:** 11 tests in
  `tests/unit/kid2587-survey-response-guards.test.tsx` and
  `tests/unit/kid2587-view-responses.test.tsx`.

## Database (production)

Applied as the `postgres` owner from
[`prod-migration.sql`](./prod-migration.sql) at 2026-12-17T08:18:51.547Z, then
verified through a temporary read-only Worker probe (`kid2587-db-probe`,
deleted after use) connected through the production Hyperdrive binding.

| Check | Result |
| --- | --- |
| Ledger rows `0072_kid2587_form_response_dedupe.sql`, `0073_kid2587_dedupe_form_responses.sql` | present, `applied_at = 2026-12-17T08:18:51.547Z` |
| `form_response.respondent_key` column | present |
| `idx_form_resp_respondent_unique` | unique partial index on `(form_id, respondent_key) WHERE respondent_key IS NOT NULL` |
| `uq_form_resp_form_account` | unique partial index on `(form_id, account_id) WHERE account_id IS NOT NULL` |
| Remaining duplicate `(form_id, account_id)` groups | 0 |
| Kept rows | `mxqjmu9x-kzcb2m8a` (New uniform), `mx0v8geq-dhd303w4` (KID54 survey 963171), `mva3lxbz-tbuu2m1k` (QA Weekend Survey 073), each with `respondent_key = account:<account_id>` |
| Deleted duplicate rows | all 9 absent |
| Historical anonymous responses | untouched (3 rows, `account_id IS NULL`) |
| `SELECT COUNT(*) FROM form_response` | 9 |

## Cut

| Item | Value |
| --- | --- |
| Release PR | [#238](https://github.com/ANassef6/kiddy-daycare-mvp/pull/238) |
| Merge commit | `6de4e5ef6f2c3ab8d2db1b0d5746330504611988` |
| Merge method | merge commit into `master` |
| CI | Test + build + wrangler dry-run pass, audit pass |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2587-production-cut-master-6de4e5e` |
| Deployed version | `c7fa41f6-87ff-41df-a106-44cba18e4868` |
| Rollback target | `aedbd4cd-4f4a-4082-90fc-cf40a0c79aad` (KID-2586 cut) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — the existing public website-inbox token (not recorded)
- `SESSION_SECRET` — throwaway build-only value; the Worker keeps its runtime secret

## Live production checks

| Check | Result |
| --- | --- |
| `/`, `/login`, `https://www.kiddyapp.net/login` | `200` |
| `/portal/surveys`, `/portal/forms` | `307 -> /login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1` |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Chatwoot bundle smoke | OK — `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-2397c9d4a31d37a5.js`; token checked |
| Served portal layout chunk | `/_next/static/chunks/app/portal/layout-910e6d049315e59f.js`; SHA-256 `5aa9384881e8b7108dabb4a84dead1d561046827c080ecc3d8799447f89ee573` matches the local build artifact |
| Served surveys page chunk | `/_next/static/chunks/app/portal/surveys/page-84a8cc40da22ec55.js`; SHA-256 `e6331754a707b0ec456519691be1e29ed29c0d4ef27a173ee39a6fe0f47154b5` matches the local build artifact |

## Rollback

```sh
npx wrangler rollback aedbd4cd-4f4a-4082-90fc-cf40a0c79aad --name kiddy-web
```

Database rollback is not needed: the two partial unique indexes and the
`respondent_key` column are additive, and deleted legacy duplicates are not
restored on rollback.
