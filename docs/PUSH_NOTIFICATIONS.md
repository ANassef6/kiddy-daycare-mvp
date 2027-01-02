# Push notifications (web-push + Capacitor native push) and sound

Parent-facing push for the Next.js PWA/browser surface (web-push VAPID, KID-480)
and the Capacitor native apps (FCM Android / APNs iOS, KID-2640), plus an
in-app notification sound — including pushes for Chatwoot support messages.
Everything is best-effort: an unsupported browser or a missing push setup
never breaks messaging or the notification center.

> **Capacitor native apps (KID-2640)** use `@capacitor/push-notifications` and
> the `push_device` registry (migration `0077`). The send path is dual-stack:
> `push_subscription` rows go through web-push, `push_device` rows go through
> FCM HTTP v1 (Android) or APNs (iOS). See **Native push** below.

## How it works

1. **Permission + subscribe** — on `/child/settings` the parent uses the
   *Push notifications* card (`components/PushNotificationsCard.tsx`):
   browser permission prompt → `PushManager.subscribe` against the public
   VAPID key from `GET /api/push/public-key` → `POST /api/push/subscribe`
   stores the subscription.
2. **Storage** — `push_subscription` (migration `0032`, mirrored in the
   SQLite dev schema). `endpoint` is UNIQUE, so re-subscribing re-points the
   same device; deleting an account cascades.
3. **Emission** — every KID-474 in-app notification (`emitNotifications`,
   `lib/store.ts`) fans out a web push for the *freshly inserted* rows only.
   Per-activity opt-out stays in `notification_pref` (`channel = 'push'`;
   missing row defaults to enabled — granting browser permission is the
   consent, the settings table can still turn an activity off).
4. **Sound** — `public/sw.js` shows notifications (Android plays the default
   notification sound for background pushes); while the app is open,
   `components/NotificationSoundWatcher.tsx` polls `/api/notifications/unread`
   and plays the bundled `public/notification-sound.wav` once per new unread
   (toggle: *Play a sound for in-app notifications* in settings — stored in
   `localStorage["kiddy:notificationSound"]`).
5. **Test button** — *Send test notification* calls `POST /api/push/test`,
   which runs the exact production path (locale copy → subscription storage →
   VAPID send).

## Native push (KID-2640 — Capacitor apps)

The Capacitor shell loads the live site in a WebView, where the browser
`PushManager`/VAPID pipeline is dead. Native push runs in parallel:

1. **Plugin + first-launch registration** — `@capacitor/push-notifications`
   (9.0.3) is configured in `capacitor.config.ts` (`presentationOptions`
   shows foreground banners/sound). `components/NativePushRegistration.tsx`
   is mounted once in the root layout; it is a no-op on the web. On an
   authenticated surface (`/child`, `/portal`, `/platform`) it asks for
   notification permission once per app session, calls
   `PushNotifications.register()`, listens for `registration` /
   `registrationError` / `pushNotificationActionPerformed` /
   `appStateChange`, and POSTs the token to `POST /api/push/device`. Every
   launch re-registers the install (Android TWA web-push subscriptions were
   invalidated by the shell change), and app resume re-syncs the token.
2. **Device-token registry** — `push_device` (migration `0077`): one row per
   `(platform, token)` with `account_id`, `device_id` (install id) and
   `app_version`. Re-registering the same token re-points the row to the
   signed-in account; a fresh token on the same install retires the old row.
   `POST /api/push/device` (session-gated, rate-limited) stores the token;
   `DELETE /api/push/device` removes the caller's token.
3. **Dual-stack send** — `sendPushToAccounts` (`lib/push.ts`) queries BOTH
   `push_subscription` (web-push/VAPID) and `push_device` (FCM/APNs) for each
   fresh notification recipient and sends the same localized payload + deep
   link through each registered channel. Each attempt (including a missing
   provider config) is recorded in the `push_delivery` ledger (KID-2647).
   Provider "unregistered" responses (FCM 404 `UNREGISTERED`, APNs 410
   `Unregistered` / 400 `BadDeviceToken`) delete the dead `push_device` row.
4. **Notification taps** — the FCM/APNs payload carries a relative `url` in
   `data`. The app resolves it against its own origin and opens it only through
   `resolveCapacitorDeepLink` (same-origin guard).
5. **Settings card** — inside the shell, `PushNotificationsCard` shows the
   native OS permission state and an Enable / Send test button instead of the
   browser web-push flow. `ServiceWorkerRegister` skips registration in the
   shell. `/api/push/test` accepts any configured provider (VAPID, FCM, or
   APNs).

### Events that push

| Event | Activity (notification_pref) | Deep link |
|---|---|---|
| New message | `messages` | `/child/messages[?thread=<id>]` |
| Daily report | `daily_report` | `/child/<childId>` |
| Announcement (newsfeed post) | `newsfeed` | `/child/newsfeed` |
| Chatwoot agent reply | `messages` | `/child/support` |
| Consent request | `consents` | `/child/consents#consent-<id>` |
| Activity (event) | `activities` | `/child/events#event-<id>` |
| Observation | `observations` | `/child/learning#observation-<id>` |
| **Manual child check-in / check-out (KID-2640)** | `attendance` | `/child/<childId>#attendance` |
| Bus on / off, bus arrival auto check-in | `attendance` | `/child/<childId>#attendance` (**portal** for staff) |
| Auto check-out (staff/owner recipients) | `attendance` | `/portal/attendance` |
| Pickup time set/changed (teachers) | `attendance` | `/portal/children/<childId>` |
| Staff check-in / check-out (owner/admin) | `attendance` | `/portal/staff/<staffId>` |
| Closing day created/updated/cancelled | `attendance` | `/child#closings` (**portal** settings) |
| Fee reminder / attendance exception (KID-2644) | `billing` / `attendance` | `/child/<childId>#invoices` / `#attendance` |
| Invoice created | `billing` | `/child/<childId>#invoices` |
| Contract drafts ready (platform operator) | `billing` | `/platform` |

Manual check-in and check-out notifications are emitted inside
`registerCheckInOut` (`lib/store.ts`), the single user-facing manual write used
by the web action (`lib/actions.ts checkInOutAction`) and the mobile API
(`POST /api/mobile/children/[id]/check-in`). Recipients are the child's linked
parent accounts (the same audience as bus transitions); kind is `check_in` /
`check_out`; ref is `manual-checkin-<childId>-<localDay>-<HH:MM>` (retries
dedupe, a moved time or new day emits fresh). Bus/auto paths keep their own
notifications and are not duplicated.

### Audit of every push send path (KID-2640)

Every server-side push send funnels through `emitNotifications` →
`sendPushToAccounts`; there are no direct provider calls elsewhere:

| Call site | Kinds | Notes |
|---|---|---|
| `lib/store.ts` notifications (messages, reports, newsfeed, consents, activities, observations, invoices, bus, auto-checkout, pickup time, closings, staff check-in/out, **manual check-in/out**) | all parent/staff kinds above | Fresh rows only; per-activity `notification_pref` channel `push` gates both stacks |
| `lib/reminders.ts` | `fee_reminder`, `attendance_exception` | Quiet-hours/digest rows set `push: false` for the in-app row; immediate sends go through the same fan-out |
| `lib/contract.ts` | `contract_draft` | Platform operator recipient |
| `app/api/chatwoot/webhook/route.ts` | `message` (support replies) | Dedupe ref `chatwoot-<conversation>-<message>` |
| `app/api/push/test/route.ts` | `test` | Calls `sendPushToAccounts` directly (rate-limited) to exercise the exact production path; now accepts VAPID, FCM, or APNs config |

A source sweep (`grep -rn "sendPushToAccounts\\|web-push\\|pushSubscription\\|sendFcmMessage\\|sendApnsMessage" app lib`) shows only `lib/push.ts` invokes web-push/FCM/APNs. Any new notification must use `emitNotifications` so it lands in the in-app bell and both push stacks automatically.

Pushes reuse the KID-474 locale pipeline: the raw, locale-unaware payload is
rendered per account language at send time (`notificationViewCopy` +
`feedCopyFor`), so an Arabic parent gets Arabic titles.

The same activity keys are the per-channel settings rows: `/child/settings`
(Email / In-app / Push for parents) and `/portal/account` (Email / In-app for
staff/admin). A missing preference row defaults to enabled for In-app and Push
and off for Email.

## Environment / secrets (never commit values)

| Env var | Meaning |
|---|---|
| `VAPID_PUBLIC_KEY` / `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | public VAPID key served to browsers |
| `VAPID_PRIVATE_KEY` | private VAPID key used to sign push requests |
| `VAPID_SUBJECT` | optional `mailto:` contact for push services (defaults to a mailto) |
| `CHATWOOT_WEBHOOK_SECRET` | shared secret the Chatwoot webhook presents |
| `FCM_SERVICE_ACCOUNT_JSON` | **KID-2640** Firebase service-account JSON (raw or base64) for FCM HTTP v1; `project_id`, `client_email`, `private_key` are read from it |
| `FCM_PROJECT_ID` | optional override when the service-account JSON omits `project_id` |
| `APNS_KEY_P8` | **KID-2640 / P3** APNs auth key `.p8` PEM (raw or base64) |
| `APNS_KEY_ID` | APNs key id (10 characters) |
| `APNS_TEAM_ID` | Apple developer team id |
| `APNS_BUNDLE_ID` | iOS bundle id (set when P3 creates the iOS app) |
| `APNS_ENVIRONMENT` | `production` (default) or `sandbox` (debug builds) |

Native push is inert when its env vars are absent: `POST /api/push/device`
still stores tokens, the send path records `fcm_not_configured` /
`apns_not_configured` in `push_delivery`, and web-push keeps working unchanged.

### Firebase + FCM setup (founder console step, once per Firebase project)

These steps create the credentials needed for Android native push. They take
about 30–45 minutes in the Firebase console. Credential values go into
Paperclip Secrets / Worker secrets — never into the repository, a comment, or
an issue attachment.

1. **Create/choose the Firebase project.** Open
   <https://console.firebase.google.com> → **Add project** (e.g. `Kiddy
   Sunshine`). Google Analytics is optional.
2. **Register the Android app.** Project settings → **Your apps** → Android
   (`</>`) → Android package name **`sunshine.kiddy.app`** (must match
   `android/app/build.gradle`; the nickname can be `Sunshine Daycare`).
   Download **`google-services.json`**. Keep this file out of git — it is
   ignored by `.gitignore` and `android/.gitignore`.
3. **Enable Cloud Messaging.** Project settings → **Cloud Messaging** shows the
   FCM API is enabled by default for new projects (no extra toggle needed).
4. **Create the backend service account key.** Project settings → **Service
   accounts** → **Generate new private key** → download the JSON file. This is
   the `FCM_SERVICE_ACCOUNT_JSON` value. It is a real secret: store it only in
   Paperclip Secrets (name it, e.g., `fcm_service_account_json`) and bind it to
   the server deploy as `FCM_SERVICE_ACCOUNT_JSON`.
5. **Store the Android build config.** Base64-encode `google-services.json`
   and store it as a Paperclip secret (e.g., `google_services_json_base64`) so
   the Android build can materialize it with:
   ```sh
   GOOGLE_SERVICES_JSON_BASE64="<secret>" node scripts/materialize-google-services.mjs
   npx cap sync android
   ```
   The script verifies the package is `sunshine.kiddy.app` and writes the
   gitignored `android/app/google-services.json`.
6. **Set the Worker secret** (staging first, then production after sign-off):
   ```sh
   printf '%s' "<service-account-json>" | npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON --env staging
   ```
   (or paste the JSON value in the Cloudflare dashboard → Workers →
   `kiddy-web-staging` → Settings → Variables and Secrets → `FCM_SERVICE_ACCOUNT_JSON`).
7. **Verify.** After the code is deployed with the secret: open the native app
   signed in as a parent, accept the notification permission prompt, confirm a
   row exists in `push_device` for that account (`platform='android'`), and use
   the settings card's **Send test notification** — the device should show the
   push. Manual check-in / check-out from a staff or parent screen should also
   arrive in the Notifications bell and as a push.

### APNs setup (iOS, KID-2641)

The iOS app (`ios/App/`, bundle id `sunshine.kiddy.app`) uses
`@capacitor/push-notifications` over APNs token auth. The sender and env
contract are already in place from P2; the credentials need the founder-owned
Apple Developer account + Mac with Xcode gate. Full steps (APNs key creation,
`APNS_*` + `APPLE_TEAM_ID` secrets, TestFlight, `APNS_ENVIRONMENT`) live in
[docs/IOS_APP.md](IOS_APP.md).

The VAPID key pair must exist per deployment. Generate once:

```sh
npx web-push generate-vapid-keys
```

Store the values as Paperclip company secrets (never in the repo) and bind
them as env secrets so Vercel receives `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY` and `CHATWOOT_WEBHOOK_SECRET`. If they are missing the
app degrades gracefully: `GET /api/push/public-key` returns `""`, the
settings card shows "push is not set up yet", and emissions skip pushes with
a logged warning — messages/reports/announcements keep working.

## Chatwoot webhook setup

1. In Chatwoot → Settings → Integrations → Webhooks → **Add webhook**.
2. URL: `https://<your-domain>/api/chatwoot/webhook?token=<CHATWOOT_WEBHOOK_SECRET>`
   (the secret may equivalently be sent as header `X-Chatwoot-Webhook-Secret`
   or `Authorization: Bearer <secret>`; the `?token=` query is the easiest
   to configure inside Chatwoot).
3. Subscribe only to the **`message_created`** event.
4. Verify (`curl` example, replace `<secret>`):

```sh
curl -s -X POST "https://<your-domain>/api/chatwoot/webhook?token=<secret>" \
  -H "Content-Type: application/json" \
  -d '{"event":"message_created","id":501,"message_type":1,
       "content":"Your request is confirmed.",
       "sender":{"type":"agent"},
       "contact":{"identifier":"<kiddy-account-id>","name":"Pat"},
       "conversation":{"id":77}}'
```

- `sender.type === "contact"` (the parent's own message) or
  `message_type === 0` is ignored — only agent replies notify.
- The contact is mapped by `identifier` (= Kiddy account id, the same id
  `lib/chatwoot-contacts.ts` upserts) then by email. Unmapped contacts return
  a clean `200 {handled:false, reason:"contact-not-mapped"}`.
- Notification dedupe ref: `chatwoot-<conversation_id>-<message_id>` —
  Chatwoot retries never duplicate.
- **Production instance status (2026-11-06):** webhook registered via the
  Chatwoot admin API on `chatwoot.kiddyapp.net` (account 1, webhook id 1,
  subscription `message_created`) with the live rotatable
  `CHATWOOT_WEBHOOK_SECRET`; the Chatwoot → Kiddy round trip (agent reply →
  webhook → mapped notification + best-effort push) was verified on
  production — see `docs/evidence/kid472-push-sound/README.md`. The secret
  is rotated by regenerating the value in the Vercel project env,
  redeploying, and PATCHing the Chatwoot webhook URL (webhook id 1).

## Unsupported devices / opt-out

- No `PushManager`/`Notification`/service worker → the card shows the
  unsupported hint; nothing is fetched, nothing breaks.
- Permission denied → hint + no server call.
- Web push on iOS: supported from iOS 16.4 for installed PWA/TWA contexts
  only; earlier/iOS Safari in-tab still gets in-app notifications + sound.
- Opt-out: turn the activity's *Push* column off (settings), or *Turn off*
  in the push card (browser unsubscribe + server row delete).

## Device-side state (KID-2618)

Web push needs two records: the browser's PushManager subscription and the
server `push_subscription` row. They can drift:

- **Host moved between deployments.** The Sunshine staging clone (KID-2595)
  kept the browser subscription on `sunshine.kiddyapp.net` but did not copy
  server subscription rows. Since KID-2618 the parent shell re-POSTs an existing
  subscription that matches the current VAPID key once per session, and the
  settings card syncs on load. A tester normally just opens the app once.
- **VAPID key changed.** A browser subscription encrypted for the old key cannot
  receive pushes signed by the new key. The settings card shows the stale hint
  and its Enable button unsubscribes the old endpoint and re-subscribes with the
  current key.
- **No browser subscription at all** (permission denied, app data cleared, iOS
  Safari in-tab): open `/child/settings` and tap *Enable push notifications*.
  Server-side permissions and settings toggles cannot create a device
  subscription on their own.

## Local dev notes

- The dev server serves `public/sw.js` at origin scope `/` over `localhost`
  (allowed) — Chrome treats `localhost` as secure for push.
- Without VAPID keys set, use the settings card to confirm the graceful
  degrade (it should show the "not configured" hint, not an error).
- **Native push local checks.**
  - `npx vitest run tests/unit/kid2640-*.test.ts` covers the device registry,
    FCM/APNs request shapes (real Web Crypto JWT signing against a fake
    fetch), dual-stack fan-out, stale-token deletion, the device API route and
    the manual check-in/out notifications.
  - The Android release build with native push requires the gitignored
    `android/app/google-services.json` (materialize it from the secret with
    `npm run android:google-services`, then `npx cap sync android`). Without
    the file the Gradle build still compiles but the Firebase plugin is not
    applied and `PushNotifications.register()` cannot obtain a token.
  - `android/app/build.gradle` is bumped to **versionCode 9 / 9.0.0** for the
    P2 build (above P1's 8 / 8.0.0).
