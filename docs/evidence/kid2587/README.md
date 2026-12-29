# KID-2587 — duplicate survey responses allowed; "View responses" does nothing

Date: 2026-12-17. Author: Cody.

Founder report (KID-215, screenshot `8b5327f2`, 2026-12-17T06:55Z): a parent
replied to the survey "New uniform" three times, and clicking **View
responses** on `/portal/surveys` did nothing.

## Root causes and fixes

Commit `a9eff24` (`kid2587-survey-fixes`, merged into `staging`).

### Bug 1 — repeated responses

- `lib/actions.ts` `submitFormAction` inserted unconditionally, so a logged-in
  parent could POST the form repeatedly.
- `lib/actions.ts` `submitPublicFormAction` (the `/forms/f/<token>` share link)
  inserted unconditionally and stored no respondent identity at all.

Changes:

- **Logged-in path:** `submitFormAction` checks
  `findFormResponseForRespondent(formId, { accountId, respondentKey })` before
  saving and redirects to `/child/forms?already=<formId>` instead of inserting.
  `saveFormResponse` writes `respondent_key = account:<account_id>`.
- **Public share-link path:** each browser gets an HttpOnly
  `kiddy_form_respondent` UUID cookie on its first submit; the signed-in
  account id is recorded too when a session is present. The same
  account/cookie pair is checked before insert and catches replayed POSTs,
  logout replays, and cross-path repeats (logged-in → share link).
- **Database enforcement:** migration
  `0072_kid2587_form_response_dedupe.sql` adds nullable `respondent_key` and a
  partial unique index on `(form_id, respondent_key) WHERE respondent_key IS
  NOT NULL`. `saveFormResponse` maps the unique violation to
  `DuplicateFormResponseError` so concurrent submits are also rejected.
- **Duplicate cleanup (founder decision 2026-12-17):** migration
  `0073_kid2587_dedupe_form_responses.sql` keeps the earliest response per
  `(form_id, account_id)` (tie-break by `id`), deletes the later duplicates,
  backfills `respondent_key` for the kept account rows, and adds a direct
  unique index `uq_form_resp_form_account` on `(form_id, account_id) WHERE
  account_id IS NOT NULL`. It runs after `0072`; `0072`'s keyed index accepts
  the legacy NULL-keyed rows, so it cannot fail before the cleanup. Historical
  anonymous responses (`account_id IS NULL`) are untouched.
- **Localized state:** parent `/child/forms` shows the already-responded
  message and badge instead of a second form; the public link shows the
  already-responded card. New EN/AR strings live in `lib/i18n.ts`
  (`forms.alreadyResponded*`, `formsPublic.already*`).
- `lib/sqlite-schema.ts` mirrors the new column, cleanup, and both partial
  unique indexes; `lib/pg-migrations.generated.ts` was regenerated with the
  embedded migrations (73 files).

### Bug 2 — "View responses" never rendered

`app/portal/surveys/page.tsx` compared `f.id === viewId` and
`app/portal/forms/page.tsx` did the same, strict-comparing a numeric database
id with the string `searchParams.view`. Both now compare `String(f.id)` with
the normalized string view id, so the survey responses panel and the forms
submission funnel render again.

## Regression tests

- `tests/unit/kid2587-survey-response-guards.test.tsx` (9 tests):
  logged-in duplicate submit and direct action replay blocked; EN/AR
  already-responded state with no second form; legacy NULL-keyed response
  still blocked; cleanup keeps the earliest row and removes later duplicates
  (then backfills the key); store-level unique indexes reject duplicate writes;
  public share-token repeated submit blocked by cookie; different browser can
  still answer; signed-in parent blocked cross-path; logout replay blocked by
  the browser cookie.
- `tests/unit/kid2587-view-responses.test.tsx` (2 tests): renders
  `/portal/surveys?view=` responses panel and `/portal/forms?view=` funnel with
  numeric row ids from a mocked store.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` on changed files | exit 0 |
| `npx next lint` (dev-mode + widget-off) | exit 0 (existing `<img>` warnings only) |
| `npx vitest run tests/unit/kid2587-*.test.tsx` | 11/11 pass |
| `npx vitest run tests/unit/kid2571-pg-migrations-embedded.test.ts` | pass |
| `node scripts/generate-pg-migrations.mjs` | wrote 73 migrations |
| `node supabase/verify-migrations.mjs` | all migration checks pass (PGlite) |

Existing suites `kid2485`, `kid372`, `kid2413`, and `i18n-page-coverage` pass.
Two pre-existing failures remain on the branch and are unrelated to this fix:
`kid2432-migration-versions.test.ts` (duplicate `0065` migration prefixes from
earlier work) and `kid368-def004-ar-i18n.test.tsx` (newsfeed markup assertion).

## Staging cut

| Item | Value |
| --- | --- |
| Branch | `kid2587-survey-fixes` (pushed to `staging`) |
| Fix commit | `a9eff24` |
| Staging head | `a9eff24` |
| Worker | `kiddy-web-staging` |
| Deployed version | `f4beb1d7-65d0-4385-ace2-e4585a5d0607` |
| Deploy message | `KID-2587-staging-a9eff24` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | HTTP 200 |
| Chatwoot bundle smoke | OK — `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-2397c9d4a31d37a5.js`; token checked |
| Follow-up commit (0073 cleanup) | `0ee0f28` |
| Follow-up deploy version | `44ff6e68-9272-45ec-a152-956d379e948a` (`KID-2587-staging-0ee0f28`) |
| Follow-up checks | `/login` 200; Chatwoot smoke exit 0; `/portal/surveys?view=` still shows 1 response row and answer; parent already page still renders the message |

## Production data audit for the cleanup (read-only probe)

Temporary Worker `kid2587-db-probe` read production through Hyperdrive
(`kiddy_hyperdrive`) and was deleted after use. Production ledger ended at
`0071_kid2576_roles_unification.sql`; `form_response` has no `respondent_key`
column yet and the runtime role has no `CREATE` on `public` (DDL must be
applied by the owner before the cut; see `prod-migration.sql`).

Affected survey **New uniform** (`mxqf4gni-3qoo4ufr`), parent **nouran Nabil**
(`nourane98nabil@gmail.com`), three rows:

| Action | Row id | Created at (UTC) | Answers |
| --- | --- | --- | --- |
| keep (first) | `mxqjmu9x-kzcb2m8a` | 2026-12-16T19:48:46.171Z | `{"f0":"Red","f1":"yes"}` |
| delete | `mxqjmz76-m5lyvrt4` | 2026-12-16T19:48:52.555Z | `{"f0":"Red","f1":"yes"}` |
| delete | `mxqjn38o-oa8b1t35` | 2026-12-16T19:48:57.797Z | `{"f0":"Blue","f1":""}` |

Two older duplicate groups also block a direct `(form_id, account_id)` unique
index; migration `0073` dedupes them as well (all same parent, same survey):

**KID54 survey 963171** (`mu8j57nu-ljzugroo`), parent **nouran Nabil** —
keep `mx0v8geq-dhd303w4` (2026-11-28T20:31:29.925Z); delete
`mx0v8ib0-3eybqspo` (20:31:32.347Z), `mx0v8ivf-s2nyws60` (20:31:33.029Z),
`mx0v92bw-r01g4i4a` (20:31:58.245Z), `mxazomy6-3tnjavpc` (2026-12-05T22:33:45.045Z),
`mxazotnz-txny4zem` (22:33:53.734Z), `mxazoygz-vgj2t7ke` (22:34:00.015Z).

**QA Weekend Survey 073** (`mu7eq23j-rs6qau23`), parent **Grace Nguyen** —
keep `mva3lxbz-tbuu2m1k` (2026-10-15T22:16:26.158Z); delete
`mva3mieg-hgbcacgu` (2026-10-15T22:16:53.463Z).

Total rows removed by `0073`: 9 (2 in the affected survey, 6 + 1 older
duplicates). Kept rows are verified again after the production cut.

## Live verification (staging.kiddyapp.net)

Fixture left in **Founder Test Daycare**:

- Survey **KID-2587 Uniform test** (`mxr8y9ak-25m1dy36`), audience Everyone
  (whole center). Parent fixture answered once as **Mona Founder**; the
  response list shows the single answer `f0: Medium`.
- Form **KID-2587 Share link test** (`mxr8zykm-vtwxmk76`), parent link
  `/forms/f/mxr9081v-adl99lkp`. One anonymous response was recorded.

Verified live:

| Check | Result |
| --- | --- |
| Owner -> `/portal/surveys?view=mxr8y9ak-25m1dy36` | HTTP 200; responses panel renders with **1 response(s)** and one row (`Mona Founder`, `f0: Medium`) |
| Parent -> `/child/forms?open=mxr8y9ak-25m1dy36` first submit | HTTP 303 -> `/child/forms?sent=mxr8y9ak-25m1dy36` |
| Parent direct replay of `submitFormAction` | HTTP 303 -> `/child/forms?already=mxr8y9ak-25m1dy36`; response count stays 1 |
| Parent -> `/child/forms?already=...` | HTTP 200; "You have already responded to this survey." visible, no `formId` form rendered |
| Public link first anonymous submit | HTTP 303 -> `/forms/f/mxr9081v-adl99lkp?sent=1`; HttpOnly `kiddy_form_respondent` cookie set |
| Public link second submit (same browser) | HTTP 303 -> `/forms/f/mxr9081v-adl99lkp?already=1`; one response row remains |
| Public link revisit with cookie | HTTP 200; "You have already responded to this survey." visible, no second form |
| Owner -> `/portal/forms?view=mxr8zykm-vtwxmk76` | HTTP 200; funnel renders with **1 total** and `field_0: Anonymous one` |
| Arabic copy | Pinned in unit tests via `ar.forms.alreadyResponded` / `ar.formsPublic.alreadyBody` |

Production cut completed on 2026-12-17 after founder sign-off (staging card
`03ebde29` accepted 2026-12-17T08:09:34Z; production deploy confirmed by
`c7dc8a6c` accepted 2026-12-17T08:18:58Z); see [`prod-cut.md`](prod-cut.md).
