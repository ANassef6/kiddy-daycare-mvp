# KID-2588 — scroll the responses panel into view after View responses

Date: 2026-12-17. Author: Cody.

Follow-up to KID-2587. KID-2587 fixed the id comparison so the responses panel
renders, but the panel is server-rendered below every survey card on
`/portal/surveys` (and the submissions funnel on `/portal/forms` is a full
page). Clicking **View responses** / **View submissions** was a plain page
navigation with no fragment, so the browser landed at the top and the founder
saw no visible change.

## Fix

Commit `a78438c` (`kid2588-scroll-responses`, pushed to `staging`).

- `/portal/surveys`: the responses panel now has `id="responses-panel"` with
  `scroll-margin-top: 16px`; each **View responses** link points to
  `/portal/surveys?view=<id>#responses-panel`. When a view is active, a
  "Viewing responses: <title>" bar with a Clear link to `/portal/surveys`
  renders above the created-surveys list.
- `/portal/forms`: the submissions funnel wrapper has `id="responses-panel"`
  with `scroll-margin-top: 16px`; the submissions-count badge, the **View
  submissions** button and the Inquiries form-title link all point to
  `/portal/forms?view=<id>#responses-panel`.
- New localized key `surveysAdmin.viewingResponses` in EN and AR.

## Regression tests

- `tests/unit/kid2588-scroll-responses.test.tsx` (4 tests): View responses
  link carries the `#responses-panel` hash; active survey view renders the
  anchor, scroll margin, viewing bar and localized "No responses yet." state;
  View submissions links carry the hash; active forms funnel renders the
  anchor and scroll margin.
- `tests/unit/kid2587-view-responses.test.tsx` updated to pin the anchor/hash.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` on changed files | exit 0 |
| `npx vitest run tests/unit/kid2588-scroll-responses.test.tsx tests/unit/kid2587-view-responses.test.tsx` | 6/6 pass |
| `npx vitest run tests/unit/i18n.test.ts tests/unit/i18n-page-coverage.test.ts tests/unit/kid2485-survey-recipients.test.tsx` | 28/28 pass |

## Staging deploy

| Item | Value |
| --- | --- |
| Branch | `kid2588-scroll-responses` (pushed to `staging`) |
| Commit | `a78438c` |
| Worker | `kiddy-web-staging` |
| Deployed version | `83a4242e-6e9d-457c-88a9-6ab47ec820a5` |
| Deploy message | `KID-2588-staging-a78438c` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | HTTP 200 |
| Chatwoot bundle smoke | OK — exit 0, `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-c6f823be38c8394e.js`; token checked |

## Browser verification (staging.kiddyapp.net)

Playwright headless Chrome, logged in as the staging Founder Test Daycare owner.
Both pages start at `scrollY = 0`, then click the real link for the KID-2587
fixtures left in staging (`KID-2587 Uniform test` survey with 1 response;
`KID-2587 Share link test` form with 1 submission).

| Viewport | Page | Result | `window.scrollY` | `#responses-panel` top | Screenshot |
| --- | --- | --- | --- | --- | --- |
| Desktop 1366×768 | `/portal/surveys` | URL hash present, panel in viewport | 780 | 537 | [`surveys-desktop.png`](./surveys-desktop.png) |
| Desktop 1366×768 | `/portal/forms` | URL hash present, funnel in viewport | 56 | 22 | [`forms-desktop.png`](./forms-desktop.png) |
| Mobile 390×844 | `/portal/surveys` | URL hash present, panel in viewport | 2461 | 670 | [`surveys-mobile.png`](./surveys-mobile.png) |
| Mobile 390×844 | `/portal/forms` | URL hash present, funnel in viewport | 577 | 16 | [`forms-mobile.png`](./forms-mobile.png) |

- Zero console errors or page errors in all four runs.
- `scroll-margin-top` computed as `16px` on both anchors.
- Survey panel text after click: `Responses to “KID-2587 Uniform test”` with
  the single response `f0: Medium` and no blank panel.
- Forms funnel text after click: `Form funnel — KID-2587 Share link test` with
  the single `Anonymous` submission.
- Empty state is pinned in the unit test (`No responses yet.` inside the
  anchored panel).

## Founder test and production cut

Pending founder sign-off on staging. Production cut waits for that approval,
then follows `docs/STAGING.md`: merge/push `staging` to `master`, build with the
Chatwoot build values, deploy `kiddy-web`, and re-run
`node scripts/verify-chatwoot-bundle.mjs https://kiddyapp.net`.
No database migration is part of this change.
