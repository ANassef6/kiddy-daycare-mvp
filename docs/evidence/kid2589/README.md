# KID-2589 — no-reload interactions: inline responses panel + in-place check-in/out

Date: 2026-12-17. Author: Cody.

Follow-up to KID-2587 / KID-2588. The founder reported two remaining interface
refreshes:

1. **Surveys:** the responses panel rendered at the bottom of the page below
   every survey card, and clicking **View responses** used a plain
   `<a href="?view=…#responses-panel">` navigation — a full document reload
   and a long scroll with many surveys.
2. **Check-in/out:** `checkInOutAction` ended with a `redirect(...)`, so every
   check-in or check-out from `/child/[id]`, `/portal/attendance` (or another
   surface using these controls) navigated/refreshed the entire page.

## Fix

Commit `8c43d9e` (`kid2589-no-reload-interactions`, pushed to `staging`).

### Inline response panels (client state, no navigation)

- **Surveys** (`components/SurveysList.tsx`): **View responses** is now a
  button toggle, not a link. The responses panel renders directly beneath the
  clicked survey card (`nextElementSibling`), loads that survey's responses on
  demand through the scoped server action `loadFormResponsesAction`, and keeps
  one panel open at a time. Clicking the same button (or **Clear**) collapses
  it. `history.replaceState` keeps `?view=<id>` shareable without reloading.
  Deep links `?view=<id>` still start with that survey expanded and retain
  KID-2588's `id="responses-panel"` anchor and `scroll-margin-top: 16px`.
- **Smart forms** (`components/FormsTable.tsx`,
  `components/FormSubmissionsPanel.tsx`): **View submissions** and the
  submissions-count badge expand the submission funnel inline under the clicked
  table row; **Clear** collapses it. Deep links `?view=<id>` start expanded
  under that row.
- **Inquiries** (`components/InquiriesList.tsx`): each form title is now a
  button that expands that form's submissions/funnel inline beneath the clicked
  inquiry row, using the already-loaded institute response rows. No funnel
  navigation link remains.
- New EN/AR key `common.loadFailed` for the inline load error state.

### In-place check-in/out

- `lib/actions.ts` `checkInOutAction`: client controls opt into inline mode by
  sending `inline=1`. A successful inline call returns
  `{ ok, childId, type, recordedAt, wasUpdate, override, overrideBy }` instead
  of redirecting; refusals still return `{ error }` exactly as before, and
  legacy callers without `inline=1` keep the old redirect.
- `components/CheckInButton.tsx` and `components/AttendanceCheckIn.tsx`:
  request inline mode, update their own button state from the result, and emit
  a `CheckInLiveEvent` on `lib/checkin-live.ts`. No `router.refresh()`,
  `revalidatePath`, or `window.location` navigation is used.
- `components/CheckInLiveParts.tsx`: the server-rendered status pieces update
  in place when a check-in/out event arrives:
  - parent/child page: attendance badge, checked-in/out times, and hiding the
    now-stale bus badge;
  - attendance roster: status badge and geofence-override badge, bus cell
    (stale manual write supersedes the bus ledger), checked-in time, and
    checked-out time.
  `components/BusStatusButtons.tsx` also subscribes so its on-bus dim/disable
  state follows an in-place manual check-in/out.

No database migration is part of this change.

## Regression tests

- `tests/unit/kid2589-inline-interactions.test.tsx` (9 tests):
  - surveys: no `?view=` anchors, deep-linked responses expand directly under
    that card (before the next card), panel uses `#responses-panel` and scroll
    margin; toggle button is a button with `aria-expanded`;
  - forms: funnel expands inline inside the table directly under the deep-linked
    row; Inquiries titles are inline buttons, not funnel links;
    `loadFormResponsesAction` returns serializable views and refuses a foreign
    form id;
  - check-in/out: inline check-in and check-out return the recorded timestamp
    without redirecting and write the ledger rows; a closed-day refusal keeps
    `{ error }` and writes nothing; client controls contain the inline flag and
    live-event emitter but no route refresh/navigation.
- `tests/unit/kid2587-view-responses.test.tsx` and
  `tests/unit/kid2588-scroll-responses.test.tsx` updated to pin the inline
  toggle/deep-link behavior while keeping the `#responses-panel` anchor checks.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` on all changed source/test files | exit 0 (2 pre-existing `<img>` warnings on `app/child/[id]/page.tsx`) |
| `npx vitest run tests/unit/kid2589-inline-interactions.test.tsx tests/unit/kid2587-view-responses.test.tsx tests/unit/kid2588-scroll-responses.test.tsx` | 15/15 pass |
| `npx vitest run tests/unit/kid2485-survey-recipients.test.tsx tests/unit/i18n.test.ts tests/unit/i18n-page-coverage.test.ts tests/unit/kid2496-attendance-render.test.tsx tests/unit/kid2505-children-checkin-dot.test.tsx tests/unit/kid2503-geofence.test.ts tests/unit/kid2413-qa-bugs.test.tsx tests/unit/kid2502-staff-checkin-notifications.test.ts tests/unit/kid2447-auto-checkout.test.ts` | 83/83 pass |
| `npx vitest run tests/unit/kid2496-attendance-render.test.tsx tests/unit/kid2502-staff-checkin-notifications.test.ts tests/unit/kid2505-children-checkin-dot.test.tsx tests/unit/kid2550-attendance-history.test.ts tests/unit/kid2568-closing-days.test.ts tests/unit/kid2587-survey-response-guards.test.tsx tests/unit/kid1385-pickup-teacher-notification.test.ts tests/unit/kid2447-auto-checkout.test.ts` | pass |
| `npx opennextjs-cloudflare build` | exit 0 |

Pre-existing unrelated baseline failures observed locally and also present
without this change: `kid2504-badge-render.test.tsx` (one assertion fails on
the `data-label="Checked out"` text in a row) and `kid2553-daily-tab-unified`
(`account-role-not-assignable: carer` from the KID-2566 role merge).

### Build inputs (staging)

- `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — from the existing public binding (not recorded)
- `KIDDY_CSP_MODE=enforce`
- `SESSION_SECRET` — build-only placeholder; the Worker keeps its runtime secret

## Staging deploy

| Item | Value |
| --- | --- |
| Branch | `kid2589-no-reload-interactions`; `staging` head `8c43d9e` |
| Worker | `kiddy-web-staging` |
| Deployed version | `8e8f9174-efd2-4fbb-9bbb-dd3bcefc3acd` |
| Deploy message | `KID-2589-staging-8c43d9e` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | HTTP 200 |
| `GET /portal/surveys` (signed out) | 307 -> `/login` |
| Chatwoot bundle smoke | OK — exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-43cc4f4aff7cf5c0.js`; token checked |

### Served chunk SHA-256 verification (matches local `.open-next` artifact)

| Chunk | SHA-256 |
| --- | --- |
| `app/portal/surveys/page-822d33d6ab312da4.js` | `356e18fc530b0d6785995eec69b79a9c7f1bff1a66f9cc650d272d1d23ae373a` |
| `app/portal/forms/page-dfa9ca9d8875f910.js` | `f5901571fb16596d6e515634d2cdde6b4525a3d8f94aeb85976ae632fd08d11d` |
| `app/child/[id]/page-815125df1b6e457d.js` | `0b7731b67046dceebe7ae3203a9c080a2ae6049f891b28f4a161faa3f1596244` |
| `app/portal/attendance/page-4d9e33ed08635325.js` | `409bb880bb0e0ccfd4dcbbe9241cf709f25990bd6673731c22f06de57266eb78` |

## Browser verification (staging.kiddyapp.net)

Headless Chromium via Playwright, logged in as the staging Founder Test Daycare
owner. Each interaction set a unique `window` sentinel and captured
`performance.timeOrigin` + navigation count + `load` event count before the
click; a true no-reload result requires all of them to survive the click. Raw
results are in [`browser-verification.json`](./browser-verification.json).

| Flow | Result | Evidence |
| --- | --- | --- |
| Desktop `/portal/surveys`: View responses | no reload (`loads 2 -> 2`, same timeOrigin/sentinel); responses loaded; panel `nextElementSibling` of card, gap 16px, in viewport; scrollY kept 414 -> 414; `aria-expanded="true"`; URL `?view=` updated in place | [`surveys-inline-open-desktop.png`](./surveys-inline-open-desktop.png) |
| Surveys: click same button again | panel detached; same sentinel; URL cleared; `aria-expanded="false"` | raw JSON |
| Surveys deep link `?view=mxr8y9ak-25m1dy36` | starts expanded under card with `Responses to “KID-2587 Uniform test”` and `Mona Founder / f0: Medium` | [`surveys-deeplink-desktop.png`](./surveys-deeplink-desktop.png) |
| Desktop `/portal/forms`: View submissions | no reload (`loads 4 -> 4`); funnel panel inside the table in the next `<tr>` (gap 1px); shows `Form funnel — KID-2587 Share link test` and its `Anonymous` submission; URL `?view=` updated in place | [`forms-inline-open-desktop.png`](./forms-inline-open-desktop.png) |
| Forms: Clear | panel detached; no reload; URL cleared | raw JSON |
| `/portal/forms?view=inquiries`: form-title button | no reload (`loads 5 -> 5`); funnel expands under the clicked inquiry row (same wrapper, gap 0px); no funnel link exists | [`inquiries-inline-open-desktop.png`](./inquiries-inline-open-desktop.png) |
| `/child/<Layla>`: Check in then Check out | no reload on either click; button flipped `Check in -> Check out`, badge `Not checked in yet -> Checked in`, time line updated `Checked in at 12:37`; second click restored `Check in` / `Not checked in yet` | [`child-inplace-checkin-desktop.png`](./child-inplace-checkin-desktop.png) |
| `/portal/attendance`: Check in then Check out on Layla row | no reload on either click; row status `Checked in` + `Overridden by Founder Test Owner` + check-in time updated, button flipped to `Check out`; second click flipped back to `Check in` | [`attendance-inplace-checkin-desktop.png`](./attendance-inplace-checkin-desktop.png) |
| Mobile 390×844: surveys + forms | no reload; survey panel still next sibling of card (gap 16px); forms funnel expands inline with content | [`surveys-inline-open-mobile.png`](./surveys-inline-open-mobile.png), [`forms-inline-open-mobile.png`](./forms-inline-open-mobile.png) |

Across all runs: **0 console errors, 0 page errors, 0 non-2xx/4xx/5xx responses.**

## Founder test and production cut

The founder accepted the staging sign-off card
`aa775a46-2aff-4a1b-8814-0446eb15e0ca` at 2026-12-17T10:51:21Z. Production cut
completed on 2026-12-17 (release PR #242, merge commit `f7dc694`, Worker version
`051a15a0-1dd1-449d-a8f4-5de2281010b0`); see [`prod-cut.md`](prod-cut.md). No
database migration is part of this change.
