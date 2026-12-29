# KID-2608 — Parent push + in-app notifications and settings rows for consents, activities and observations

Date: 2026-12-23. Source: KID-215 founder report on staging
(`2026-12-23T22:29Z`).

## What was wrong

Both layers were missing for the three categories:

1. **Emission / push:** `createConsent` / `createConsents`, `createEvent`
   (the activity/event writer) and `createObservation` wrote their rows but
   never called `emitNotifications`, so no durable in-app notification and no
   web-push fan-out ran for them. The existing KID-474/KID-480 pipeline
   (preference gates, locale copy, VAPID send, deep links) had no send site
   for these three events.
2. **Settings registry:** `NOTIFICATION_ACTIVITIES` and
   `PARENT_NOTIFICATION_ACTIVITIES` had no `consents`, `activities` or
   `observations` entries, so `/child/settings` and `/portal/account` had no
   controllable rows for them.
3. **Postgres blocker found during staging verification:** the first emitter
   version passed `String(row.created_at)` as `createdAt`. Postgres returns
   `TIMESTAMPTZ` as a `Date`, so `String(...)` produced a human date string
   that the `notification` insert rejected (`invalid input syntax for type
   timestamp with time zone`). SQLite unit tests passed because SQLite stores
   text. `emitNotifications` now normalizes `createdAt` to ISO.

## Fix (on `staging`)

Code commits landed on `staging`:

- `e73c4db` — emit consent/activity/observation notifications through the
  shared pipeline, add the three categories to both registries and settings
  labels, add EN/AR copy, deep links (`/child/consents#consent-<id>`,
  `/child/events#event-<id>`, `/child/learning#observation-<id>`) and the
  `kid2608-parent-notify-batch2` test suite. Consent/activity audience is the
  linked `role='parent'` family accounts (a classroom activity reaches that
  classroom's parents; a center-wide activity reaches all parents; a legacy
  general consent with no child is a no-op).
- `8004955` — KID-2609 follow-up: whole-row deep links and labelled
  Email / In-app / Push settings columns on `/child/settings` (plus the parent
  labels for the three new rows EN + AR).
- `65e1f22` — normalize notification `createdAt` to ISO so the three new
  categories insert on Postgres/staging.

Deployed Worker: `kiddy-web-staging`, version
`ee4b92ef-be3e-48f5-a87d-3bccb68722c5`, deploy message
`KID-2609-staging-65e1f22`.

## Local tests

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | clean |
| `npx vitest run tests/unit/kid2608-parent-notify-batch2.test.ts tests/unit/kid2609-notification-deeplinks-labels.test.tsx tests/unit/kid472-parent-notifications.test.ts tests/unit/kid472-push-sound.test.ts tests/unit/kid2525-notification-routes.test.ts` | 5 files, 75/75 pass |
| `tests/unit/kid2609-notification-deeplinks-labels.test.tsx` includes the Postgres `String(Date)` timestamp regression | pass |

The new suite covers consent (batch + legacy), classroom vs center-wide
activity audience, observation audience, independent in-app/push opt-outs,
`ensureDefaultPushPrefs` rows, EN/AR labels/copy, route mapping, and an
existing `messages` category regression.

## Live verification on staging (`https://staging.kiddyapp.net`)

Script: [`live-push-verify.cjs`](./live-push-verify.cjs) (Playwright Chromium
against the live Worker; credentials come from the documented staging fixture).
Machine-readable result: [`live-push.json`](./live-push.json).

1. **Parent settings rows** — signed in as
   `founder.parent@staging.kiddy.test`; `/child/settings` lists 10 rows:
   Messages, Daily reports, Newsfeed posts, Events, Attendance, Incidents,
   Billing, **Consents**, **Activities**, **Observations**. Each new row has
   Email / In-app / Push checkboxes (`consents_email/inapp/push`,
   `activities_*`, `observations_*`); Email off, In-app/Push on by default.
   Screenshot: [`parent-settings.png`](./parent-settings.png).
2. **Real web-push subscription** — the same Chromium browser clicked
   *Enable push notifications*; `POST /api/push/subscribe` returned 200 and
   `PushManager.getSubscription()` returned a real FCM endpoint
   (`https://jmt17.google.com/fcm/send/...`). The Worker has VAPID keys
   (`/api/push/public-key` returns the configured public key).
3. **Create consent, activity, observation** — as
   `founder.owner@staging.kiddy.test`, created one of each through the real
   portal forms (consent for both linked children, center-wide activity,
   observation for Layla Founder).
4. **In-app + push receipts** — `serviceWorkerRegistration.getNotifications()`
   in the subscribed browser received the three pushes with the expected copy,
   tag and deep link:

| Category | Push title | Push body | Tag / click URL |
| --- | --- | --- | --- |
| Consent | `New consent request for Layla Founder` (and Omar) | `KID-2608 live consent 1798068049192` | `consent-created-<id>` → `/child/consents#consent-<id>` |
| Activity | `New activity: KID-2608 live activity 1798068049192` | `2026-12-24 · Staging Yard` | `event-created-<id>` → `/child/events#event-<id>` |
| Observation | `New observation for Layla Founder` | `KID-2608 live observation 1798068049192 — Layla counted to ten.` | `observation-created-<id>` → `/child/learning#observation-<id>` |

   `/child/notifications` also lists the same three rows in-app (same titles,
   bodies and entity links). Screenshot:
   [`parent-notifications.png`](./parent-notifications.png).
5. **Cleanup** — the run's probe subscription was removed again via
   `DELETE /api/push/subscribe` (200) and `PushSubscription.unsubscribe()`.

Result: **12/12 checks passed** (`live-push.json`).

## Honesty notes

- The subscribed device was a real Chromium browser with a real FCM web-push
  endpoint; it is not a physical Android phone/TWA. The service-worker
  `getNotifications()` list is the browser-side receipt of the push, with the
  same payload/url the production service worker shows.
- The consent batch targets both linked children, so the parent receives one
  consent notification per child (Layla + Omar); this matches per-child
  response tracking.
