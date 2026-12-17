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
  Existing duplicate rows stay untouched with `respondent_key = NULL`; the
  account-id check still treats those parents as already responded, so no
  response data is deleted or rewritten.
- **Localized state:** parent `/child/forms` shows the already-responded
  message and badge instead of a second form; the public link shows the
  already-responded card. New EN/AR strings live in `lib/i18n.ts`
  (`forms.alreadyResponded*`, `formsPublic.already*`).
- `lib/sqlite-schema.ts` mirrors the new column and partial unique index;
  `lib/pg-migrations.generated.ts` was regenerated with the embedded migration.

### Bug 2 — "View responses" never rendered

`app/portal/surveys/page.tsx` compared `f.id === viewId` and
`app/portal/forms/page.tsx` did the same, strict-comparing a numeric database
id with the string `searchParams.view`. Both now compare `String(f.id)` with
the normalized string view id, so the survey responses panel and the forms
submission funnel render again.

## Regression tests

- `tests/unit/kid2587-survey-response-guards.test.tsx` (8 tests):
  logged-in duplicate submit and direct action replay blocked; EN/AR
  already-responded state with no second form; legacy NULL-keyed duplicate rows
  preserved and still blocked; store-level unique index rejects a duplicate
  write; public share-token repeated submit blocked by cookie; different
  browser can still answer; signed-in parent blocked cross-path; logout replay
  blocked by the browser cookie.
- `tests/unit/kid2587-view-responses.test.tsx` (2 tests): renders
  `/portal/surveys?view=` responses panel and `/portal/forms?view=` funnel with
  numeric row ids from a mocked store.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` on changed files | exit 0 |
| `npx next lint` (dev-mode + widget-off) | exit 0 (existing `<img>` warnings only) |
| `npx vitest run tests/unit/kid2587-*.test.tsx` | 10/10 pass |
| `npx vitest run tests/unit/kid2571-pg-migrations-embedded.test.ts` | pass |
| `node scripts/generate-pg-migrations.mjs` | wrote 72 migrations |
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

Production cut waits for founder sign-off on staging, per the standing release
flow. The production cut must run the Chatwoot bundle verification afterward.
