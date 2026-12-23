# KID-2611 — parent push/in-app notifications for consents, activities and observations

Date: 2026-12-23. Re-issue of KID-2608 (its execution run hung without output).
Source: KID-215 founder report on staging: parents got no web-push for consent,
activity or observation events, and the parent notification-settings page had
no rows for those three categories.

Status: **fixed, deployed to staging, verified live with a real subscribed
browser receiving FCM web pushes.**

## Pre-check (staging + predecessor)

- `origin/staging` (at `7e6b8f4` at start, `ea92c39` after KID-2607 landed) did
  not contain the fix. KID-2555's consent/incident branch was never merged
  into staging and had no activity or observation notifications anyway.
- The predecessor KID-2608 worktree held uncommitted WIP with the core changes.
  It was recovered, applied on a fresh branch from staging, and its test was
  repaired for the KID-2552 Demo room cap (second room uses the internal test
  bypass).
- Staging Worker already has the VAPID pair: live
  `GET /api/push/public-key` returns a non-empty key.

## Fix (commit `e73c4db`)

- `lib/store.ts`: `createConsent` / `createConsents` notify the child's parent
  accounts with activity `consents`, kind `consent`; `createEvent` notifies the
  classroom's parents (or every parent for a center-wide activity) with
  activity `activities`, kind `event`; `createObservation` notifies the child's
  parents with activity `observations`, kind `observation`. All three use the
  shared `emitNotifications` pipeline, so in-app rows and push fan-out share
  the same per-account locale copy and per-channel preference gates.
- `lib/store.ts`: `PARENT_NOTIFICATION_ACTIVITIES` and
  `NOTIFICATION_ACTIVITIES` gain `consents`, `activities`, `observations`;
  `notificationViewCopy` renders localized titles/body for the new kinds;
  `ensureDefaultPushPrefs` creates explicit push rows for every category.
- `lib/notification-routes.ts`: observation notifications deep-link to
  `/child/learning#observation-<id>`; activity links accept activity ids too.
- `app/child/settings/page.tsx` and `app/portal/account/page.tsx`: labels for
  the three categories (EN/AR), so each row has Email / In-app / Push controls.
- `app/child/learning/page.tsx`: rendered observation rows carry the
  `observation-<id>` anchor used by the notification deep link.
- `lib/i18n.ts`: EN + AR labels and feed copy for consents, activities,
  observations.
- `tests/unit/kid2608-parent-notify-batch2.test.ts`: 9 tests pinging parent
  audiences, stable refs/tags, push deep links, locale copy, per-channel
  opt-outs, registry membership, EN/AR labels and existing-category regression.

## Deploy (staging)

| Item | Value |
| --- | --- |
| Branch / commit | `staging` @ `e73c4db` |
| Worker | `kiddy-web-staging` (version `9ffcd3cd-7c00-4f0c-a7a7-dac92e71d3a2`) |
| Deploy message | `KID-2611-staging-e73c4db` |
| Build inputs | `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`, existing `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`, `KIDDY_CSP_MODE=enforce`, build-only placeholder `SESSION_SECRET` |
| Smoke | `/login` 200; `/api/push/public-key` non-empty; `verify-chatwoot-bundle.mjs` OK (token checked) |

## Automated checks

- `npx vitest run tests/unit/kid2608-parent-notify-batch2.test.ts`: **9/9 pass**.
- Related notification/push/i18n/settings suites: **143/144 pass**. The one
  failure (`kid684-invoice-created-notification.test.ts` expects
  `app/child/notifications/page.tsx` to mention `parentNotificationHref`) is
  pre-existing on staging and unrelated to this change.
- `npx tsc --noEmit`: clean.
- `npx next build` and `npx opennextjs-cloudflare build`: green.
- `npm run lint`: no errors (only pre-existing `<img>` warnings).

## Live staging verification (2026-12-23)

Chromium 159 persistent profile as `founder.parent@staging.kiddy.test` (granted
notifications, real PushManager subscription against the staging VAPID key),
plus `founder.owner@staging.kiddy.test` creating the three records through the
UI. Full machine-readable results: `verification.json` (**13/13 pass**).

- **Settings rows EN**: `Messages, Daily reports, Newsfeed posts, Events,
  Attendance, Incidents, Billing, Consents, Activities, Observations`.
- **Settings controls**: 9 new checkboxes (`consents|activities|observations`
  × `email|inapp|push`); email off by default, in-app and push on.
- **Settings rows AR** (via the app language switch): `الرسائل، التقارير
  اليومية، منشورات الأخبار، الفعاليات، الحضور، الحوادث، الفواتير، الموافقات،
  الأنشطة، الملاحظات`.
- **Push subscription**: `POST /api/push/subscribe` 200; real FCM endpoint.
- **Created**: consent `KID-2611 consent 1798068347705`, activity
  `KID-2611 activity 1798068347705`, observation
  `KID-2611 observation 1798068347705` for Layla Founder.
- **In-app notifications**: all three appear in `/child/notifications` for the
  parent with localized titles and record text.
- **Web push received by the service worker** (real pushes shown in the
  subscribed browser, not just unit mocks):
  - `New consent request for Layla Founder` (also for Omar Founder), tag
    `consent-created-…`, link `/child/consents#consent-…`
  - `New activity: KID-2611 activity …`, body `2026-12-28 · Staging Yard`, tag
    `event-created-…`, link `/child/events#event-…`
  - `New observation for Layla Founder`, body `KID-2611 observation …`, tag
    `observation-created-…`, link `/child/learning#observation-…`
- Existing settings rows were re-rendered unchanged; an existing `messages`
  notification + push regression is covered by the unit suite.

## Relay

Reported to KID-215 (founder chat) with the staging verification summary.
