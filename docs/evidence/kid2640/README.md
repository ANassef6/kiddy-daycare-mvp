# KID-2640 — P2 Push backend (FCM/APNs) + in-app native push

Date: 2026-12-29. Author: Cody. Parent: KID-2633 (Capacitor native apps v1).
P1: KID-2639 (done). Plan: approved Capacitor plan (revision 3d7f468a).

## Status: complete — founder device check passed 2027-01-01

The native push backend, device registry, dual-stack send path, Capacitor
first-launch re-registration, and the founder-added manual child check-in /
check-out parent notifications are implemented, verified locally, and deployed
to the staging Worker (PR #266 → `318d056`). On 2027-01-01 the corrected
Firebase credentials were validated, `FCM_SERVICE_ACCOUNT_JSON` was set on the
staging Worker, and the release-signed v9 / 9.0.0 AAB was built and uploaded to
the Play **internal** and **alpha** tracks. The founder device check passed on
2027-01-01 (interaction `fa2583e2-7d11-4945-9677-5723bcbf0646` accepted
23:49:52Z): permission prompt, test push, and manual check-in / check-out
notifications all verified. Public Play rollout remains gated on founder
sign-off (production Worker `FCM_SERVICE_ACCOUNT_JSON` + Play production track).

## Firebase credentials + v9 Play upload (2027-01-01)

- **Credential validation:** `FCM_SERVICE_ACCOUNT_JSON` is a valid Firebase
  service-account JSON for project `sunshine-kiddy`
  (`firebase-adminsdk-fbsvc@sunshine-kiddy.iam.gserviceaccount.com`).
  OAuth token exchange returned 200; an FCM send probe with an invalid token
  returned 400 `INVALID_ARGUMENT` (project auth accepted) — `fcm-auth-check.json`.
- **android/app/google-services.json:** materialized from the founder secret
  (project `sunshine-kiddy`, package `sunshine.kiddy.app`, gitignored). Note:
  the stored `GOOGLE_SERVICES_JSON_BASE64` value is the raw JSON file contents
  (not base64), so the build passed it via `GOOGLE_SERVICES_JSON`.
- **Staging Worker:** `FCM_SERVICE_ACCOUNT_JSON` set on `kiddy-web-staging`
  (`wrangler secret put --env staging`); confirmed by `wrangler secret list
  --env staging` (`staging-worker-secret.txt`). Production Worker not touched
  (still gated).
- **Signed v9 AAB:** `./gradlew bundleRelease` → **BUILD SUCCESSFUL**;
  `versionCode 9` / `versionName 9.0.0`, package `sunshine.kiddy.app`, cert
  `CN=Kiddy Release` SHA-256 `8C:E1:…:01:BD`, sha256
  `6cf084a2ee96487800c3b9a4cf97589beb62cbc948252a64e05517e5db0c4ccc`,
  3,937,509 bytes. Merged release manifest includes `POST_NOTIFICATIONS`,
  `INTERNET`, and `FirebaseMessagingService`; generated google-services values
  have `google_app_id`/project `sunshine-kiddy` (`aab-v9-build.txt`).
- **Play:** edit committed; bundle versionCode 9 recorded (`play-bundles-v9.json`);
  `internal` and `alpha` tracks both release `9 (9.0.0)` status `completed`
  (`play-tracks-v9.json`); `production` and `beta` remain empty.

## Staging deploy (PR #266, merge `318d056`)

- CI `Test + build + wrangler dry-run` and `dependency-audit`: **pass**.
- `Deploy staging Worker` workflow run `52596439526`: **success** (build +
  `wrangler deploy --env staging` + Chatwoot bundle check).
- Probes on both staging hosts (`https://staging.kiddyapp.net`,
  `https://sunshine.kiddyapp.net`):
  - `GET /login` → **200**
  - `POST /api/push/device` (no session) → **401**
    `{"error":{"code":"unauthorized","message":"Sign in to register a device for push."}}`
  - `POST /api/push/test` (no session) → **401**
    `{"error":{"code":"unauthorized","message":"Sign in to send a test push."}}`
- Staging Worker secrets checked with `wrangler secret list --env staging`
  after the founder binding: `FCM_SERVICE_ACCOUNT_JSON` present
  (`staging-worker-secret.txt`).

## What shipped

| Area | Change |
| --- | --- |
| Device-token registry | `push_device` (migration `0077_kid2640_push_device.sql`; SQLite mirror; regenerated `lib/pg-migrations.generated.ts`). One row per `(platform, token)` with `account_id`, `device_id`, `app_version`. |
| Registry library | `lib/push-devices.ts` — normalize/validate platform + token, `registerPushDevice` (re-points on account switch, retires old token per install), `removePushDevice`, `removePushDeviceByToken`. |
| Provider senders | `lib/push-native.ts` — FCM HTTP v1 (RS256 service-account OAuth JWT cached in memory, `messages:send`) and APNs token auth (ES256 JWT, HTTP/2, production/sandbox). Uses Web Crypto + fetch so it runs in the Worker and Node. Missing credentials degrade to a logged skip/failed ledger row. Stale-token errors classified for deletion. |
| Dual-stack fan-out | `lib/push.ts` `sendPushToAccounts` reads both `push_subscription` and `push_device`, shares one localized payload + same-origin deep link per account, records every attempt in `push_delivery` (attempt ordinal across both stacks), deletes FCM 404 UNREGISTERED / APNs 410 rows. |
| Device API | `app/api/push/device/route.ts` — session-gated, rate-limited `POST` (register/re-point) and `DELETE` (remove own token), standardized error shapes (401/422/429/502). `/api/push/test` now accepts any configured provider (VAPID/FCM/APNs). |
| Capacitor app | `@capacitor/push-notifications` 9.0.3; `components/NativePushRegistration.tsx` mounted in `app/layout.tsx` (no-op on web) — requests permission once on an authenticated surface (`/child`, `/portal`, `/platform`), registers, posts the token, resyncs on resume/token refresh, routes taps through `resolveCapacitorDeepLink`. Settings `PushNotificationsCard` shows native permission state + test button; `ServiceWorkerRegister` skips the web worker in the shell. |
| Android build | `capacitor.config.ts` PushNotifications presentation options; manifest `POST_NOTIFICATIONS`; `npx cap sync android` wired the plugin into `capacitor.settings.gradle` + `app/capacitor.build.gradle`; versionCode 9 / 9.0.0; `scripts/materialize-google-services.mjs` writes the gitignored `android/app/google-services.json` from a secret and verifies `sunshine.kiddy.app`; `google-services.json` ignored at root and in `android/`. |
| Manual check-in/out notifications | `lib/store.ts` `registerCheckInOut` emits `check_in` / `check_out` (activity `attendance`) to the child's linked parent accounts on every manual path (web `checkInOutAction` + `POST /api/mobile/children/[id]/check-in`), with localized EN/AR copy (new `feed.childCheckIn*` / `childCheckOut*` keys) and ref `manual-<checkin|checkout>-<childId>-<localDay>-<HH:MM>` (retry dedupe, changed time/new day fresh). Renders via Notifications bell (`notificationViewCopy`), routes to `/child/<childId>#attendance`, and pushes over the same dual-stack fan-out. Bus/auto-checkout paths unchanged. |
| Audit + docs | Every push call site audited (all funnel through `emitNotifications` → `sendPushToAccounts`; only `lib/push.ts` calls providers). `docs/PUSH_NOTIFICATIONS.md` updated with native architecture, event table, audit table, env vars, and the guided Firebase console steps; `docs/CAPACITOR.md` and `docs/DEPLOY_SECRETS.md` updated. |
| Migration hygiene | Renumbered staging-only duplicate-prefix migrations `0065_kid2644_reminders.sql` → `0075_…` and `0066_kid2647_push_delivery.sql` → `0076_…` (contents unchanged, idempotent; `0077_kid2640_push_device.sql` follows). Fixes the duplicate-prefix failure introduced by the earlier merges. |

## Local verification

- `NODE_ENV=development npx tsc --noEmit` → clean.
- Targeted + regression suites: `kid2640-native-push`, `kid2640-manual-checkin-notifications`, `kid2640-capacitor-push`, `kid2640-push-device-route`, `kid2647-push-delivery`, `kid2638-capacitor-spike`, `kid1178-abuse-guard`, `kid1385-pickup-teacher-notification` → **58/58 pass**.
- Broad related suite (48 files: push, notifications, attendance, check-in/out, capacitor, migrations, reminders, i18n, staff) → **456/460 pass**; the 4 failures are pre-existing on staging (`kid2432` duplicate `0065` between two production migrations, `kid2496` date-dependent Cairo dashboard fixture, `kid368` newsfeed likes markup) and unrelated to this change.
- `env … npx opennextjs-cloudflare build` → green (`OpenNext build complete`).
- `npx cap sync android` → found 4 plugins incl. `@capacitor/push-notifications@9.0.3`.
- `./gradlew assembleRelease` (no `google-services.json`, release config) → **BUILD SUCCESSFUL**; APK badging (`apk-badging.txt`): `sunshine.kiddy.app` versionCode 9 / 9.0.0, `INTERNET`, `POST_NOTIFICATIONS`, `com.google.android.c2dm.permission.RECEIVE`.
- `scripts/materialize-google-services.mjs` verified with a fixture: writes the gitignored file only when the package is `sunshine.kiddy.app`.

## Founder device check (passed — 2027-01-01)

The founder accepted the device check card (`fa2583e2-7d11-4945-9677-5723bcbf0646`,
accepted 2027-01-01T23:49:52Z; `founder-device-check.txt`) after verifying on
the Android device:

1. Installed/updated **Sunshine Daycare 9.0.0 (versionCode 9)** from Play
   internal / alpha.
2. Signed in as a parent and accepted the notification permission prompt.
3. Settings → Push notifications → **Send test notification** — the push
   arrived.
4. Manual child check-in and check-out — each arrived in the Notifications bell
   and as a push.

P2 acceptance is met: native push works in the Capacitor app on Android, web-push
is unchanged for browser/PWA users, and manual check-in/check-out send parent
notifications in-app and by push.

## Remaining for public rollout (gated, outside P2)

- Set `FCM_SERVICE_ACCOUNT_JSON` on the production Worker `kiddy-web` on founder
  sign-off.
- Promote the release from Play internal/alpha to the production track on
  founder sign-off (KID-2652 v10 export fix is also pending in the same app).
