# KID-2580 — F-5 settings-page save authorization + F-6 staging 1102

Date: 2026-12-14 (UTC)
Source: KID-2577 security retest report (comment `13098dae`, 03:11Z)
Owner: Cody
Staging: https://staging.kiddyapp.net
Staging commit: `0fc19ab` (merge of `kid2580-p2-fixes` into `staging`)
Worker version: `b20fab9a-b361-4159-8ba2-2742682d6d27`

## F-5 — authorization table

Before: the four settings pages redirected every non-admin to the dashboard,
and their save actions called `requireAdmin()` with no page key. A custom role
could not use them even when granted the page.

After: the four pages are grantable, the page guards accept the matching page
grant, and the save actions pass that page key to `requireAdmin`.

| Surface | Page key | Owner / admin | Custom role with key | Custom role without key | Built-in staff (no role) |
| --- | --- | --- | --- | --- | --- |
| Settings > Closings (create/edit/cancel) | `settings-closings` | allow | allow | deny → dashboard | deny → dashboard |
| Settings > Parents (four toggles) | `settings-parents` | allow | allow | deny → dashboard | deny → dashboard |
| Settings > Newsfeed posts | `settings-newsfeed` | allow | allow | deny → dashboard | deny → dashboard |
| Settings > Messenger (toggles + monitor) | `settings-messenger` | allow | allow | deny → dashboard | deny → dashboard |
| Settings > General (profile, branding, logo) | none (admin-only) | allow | deny → dashboard | deny → dashboard | deny → dashboard |
| Settings > Opening (working hours editor) | none (admin-only) | allow | deny → dashboard | deny → dashboard | deny → dashboard |
| Staff > Roles CRUD (`create/update/deleteRoleAction`) | none (admin-only) | allow | deny → dashboard | deny → dashboard | deny → dashboard |
| Staff role assignment (`assignStaffRoleAction`) | none (admin-only) | allow | deny → dashboard | deny → dashboard | deny → dashboard |

The table lives in `SETTINGS_SAVE_ACTION_KEYS` (`lib/permissions.ts`) and the
server actions read it through `settingsSavePageKey`. The dashboard is always
forced onto every custom role, so the denial landing page can never loop.

### Code changes

- `lib/permissions.ts`: added the four `customGrantOnly` catalog pages, the
  `SETTINGS_SAVE_ACTION_KEYS` table and `settingsSavePageKey`.
- `components/PortalSidebar.tsx`: the Settings group is built for admin or
  custom-role accounts; the existing custom-role filter keeps only granted
  pages. Built-in staff still see no Settings group.
- `app/portal/settings/{closings,parents,newsfeed,messenger}/page.tsx` and
  `messenger/monitor/page.tsx`: page guards accept the matching page grant.
- `lib/actions.ts`: `saveClosingDayAction`, `cancelClosingDayAction`,
  `saveParentSettingsAction`, `saveNewsfeedSettingsAction` and
  `saveMessengerSettingsAction` pass their page key; role CRUD/assignment pass
  the table's `null` entry, so they stay built-in-admin-only.
- General and Opening stay out of the grantable matrix; their actions are not
  changed.

### Tests

`tests/unit/kid2580-settings-save-authz.test.ts` (12/12):

- table → catalog key mapping; General/Opening are not grantable.
- granted custom role saves Parents, Newsfeed, Messenger, and creates/cancels a
  Closings row; the state is read back from the store.
- a custom role without the page grant is refused.
- built-in staff with no role is refused.
- role CRUD and role assignment are refused for a custom role.
- a built-in admin still saves and creates roles.
- the sidebar shows only the granted Settings items.

Targeted suites: kid2580, kid2571, kid2576, kid2569, kid2570, kid2579 — all
pass. `npx tsc --noEmit` exit 0. ESLint on the changed directories exit 0.

### Live staging verification

Fixture created for this test: role **KID-2580 Settings** (Dashboard + the four
Settings pages) assigned to `founder.teacher@staging.kiddy.test` (Nour Teacher).
The owner account is unchanged.

| Check (teacher session, custom role) | Result |
| --- | --- |
| `GET /portal/settings/parents` | `200` |
| Save Parents (all four toggles) | `303 → ?saved=1`, "Parent permissions saved.", all four read back as checked |
| `GET /portal/settings/newsfeed` | `200` |
| Save Newsfeed (comments 1 → 0 → 1) | `303 → ?saved=1`; checkbox read back off, then restored on |
| `GET /portal/settings/messenger` | `200` |
| Save Messenger (toggle staff↔parent 1 → 0 → 1, monitoring 0 → 1 → 0) | `303 → ?saved=1`; states read back, then restored |
| `GET /portal/settings/closings` | `200` |
| Create closing day 2026-12-26 | `303 → ?saved=1`; row rendered |
| Cancel the same closing day | `303 → ?cancelled=1`; row gone |
| `GET /portal/settings/opening` | `307 → /portal/dashboard` |
| `GET /portal/staff/roles` | `307 → /portal/dashboard` |
| POST create-role as the custom role | `303 → /portal/dashboard`; role count unchanged |
| Owner: General/Opening/Parents/Closings/Newsfeed/Messenger/Roles | all `200` |

The save flow was also driven in a real browser (Skyvern): the teacher's
sidebar showed Settings > Center > Parents only before the role was widened,
and the save showed "Parent permissions saved.".

## F-6 — staging Cloudflare 1102

Verdict: **platform/plan-level**, not a code path in the four cuts. The account
is still on **Workers Free** (`Teams Free Base` + `R2 Paid`; no `Workers Paid`
subscription), and neither Worker has a `limits.cpu_ms` override. This matches
the KID-2507 diagnosis and the founder's 2026-11-26 decision to defer Workers
Paid until the first real client (KID-2508 / KID-2510).

Evidence (Cloudflare API, account `85c675833ff17bc65e8b5b5ae43455cd`):

| Item | Value |
| --- | --- |
| Account subscriptions | `Teams Free Base`, `R2 Paid` only |
| `kiddy-web` script settings | no `limits` block, observability on |
| `kiddy-web-staging` script settings | no `limits` block, observability on |
| Staging script modified | 2026-12-13T16:16Z |
| Production script modified | 2026-12-13T19:21Z |

Workers analytics (`workersInvocationsAdaptive`):

| Window | Worker | Outcome | Requests | CPU p50 |
| --- | --- | --- | --- | --- |
| 2026-12-14 03:00–04:00Z (retest hour) | staging | `exceededResources` | 48 | 10,000 µs |
| 2026-12-14 03:00–04:00Z | staging | `success` | 20 | 9,895 µs |
| 2026-12-14 03:00–04:00Z | production | `success` | 18 | 94,391 µs |
| 2026-12-13 00:00–2026-12-14 06:00Z | staging | `exceededResources` | 1,020 | 10,000 µs |
| 2026-12-13 00:00–2026-12-14 06:00Z | staging | `success` | 1,765 | 12,954 µs |
| last 7 days | staging | `exceededResources` | 1,030 | 10,000 µs |
| last 7 days | production | `exceededResources` | 0 | — |

The failing requests stop at exactly the Free-plan 10 ms CPU ceiling
(`cpuTimeP50 = 10,000 µs`), while the same code on production succeeds when its
traffic is low. This is load-dependent per-isolate CPU exhaustion, not a bad
route or the 5-minute cron. A Next.js SSR render needs more than 10 ms of CPU
under a sustained burst; the pentester's retest burst produced the same
signature.

### Founder steps (not performed; Workers Paid is a platform change)

1. Open the Cloudflare dashboard for account `85c675833ff17bc65e8b5b5ae43455cd`
   → **Workers & Pages**.
2. Open **Plans** (Workers & Pages → Plans) and select **Workers Paid**
   ($5/month). Complete checkout.
3. Optional check: open **kiddy-web-staging → Settings → CPU Limits** and
   confirm there is no 10 ms override.
4. Reply **done** on the issue. I will then set an explicit
   `limits.cpu_ms` (for example `30000`) in `wrangler.jsonc`, redeploy staging
   first, and verify with a sustained load test and zero `exceededCpu`.

If the answer is **keep Free**, no change is made. The accepted risk remains:
intermittent 1102s under sustained bursts, with retries succeeding. This item
is parked on that decision.

### Decision — Keep Workers Free (2026-12-14T06:21Z)

The founder answered the F-6 decision card (`082cfaf6`) with **Keep Workers
Free**. No Cloudflare plan change was made and no `wrangler.jsonc` change was
made. The accepted risk is recorded here as the standing disposition:
intermittent Worker 1102s on staging under sustained CPU bursts (Free plan 10 ms
limit), with retries succeeding; production traffic stays below the threshold.
F-6 is closed on this accepted-risk decision and can be reopened if the founder
later activates Workers Paid.

The Workers Paid steps above remain the reference procedure if the plan is
changed later.

## Fixtures / cleanup

- New role `KID-2580 Settings` in Founder Test Daycare, assigned to Nour
  Teacher (`founder.teacher@staging.kiddy.test`). It is left in place so the
  founder can test all four Settings pages with a non-admin account.
- The parent toggles, newsfeed comments, messenger toggles and closing-day
  registry were restored to their previous state after the save checks.
- The KID-2577 retest fixtures (`Retest Scout`, `Retest StaffMgr`, and the
  retest logins) were already present and are untouched.
