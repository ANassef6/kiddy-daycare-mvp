# KID-2618 — Observations: no push, not clickable, video attach error

Date: 2026-12-24. Source: KID-215 founder report 2026-12-24T15:34Z (screenshot:
"Something went wrong" when attaching a video to an observation). Also covers
the residual founder report that observation notifications had no push and did
not open the observation on staging.

Status: **diagnosed and fixed on staging; video attach, in-app notification,
real FCM push, tap-through and push subscription recovery verified live.**

## Diagnosis of the discrepancy

1. **What staging was serving.** The staging Worker was already running the
   post-KID-2609/KID-2611 code (`ee4b92ef-be3e-48f5-a87d-3bccb68722c5` before
   the KID-2620/2621 redeploy; `sw.js` carried the KID-2609 deep-link changes;
   `/api/push/public-key` was non-empty; the `sunshine.kiddyapp.net/*` zone
   route pointed at `kiddy-web-staging`). No stale pre-fix build was found.
2. **Video attach error — reproducible.** `ObservationModal` rendered a file
   input named `attachments`, but `createObservationAction` never read it. The
   bytes were posted through the Next server action, whose body ceiling is 6 MB
   (`serverActions.bodySizeLimit: "6mb"`). A 7 MB video POST returned HTTP 500
   and rendered `app/error.tsx` ("Something went wrong"); a 200 KB video
   returned 303 but the attachment was silently dropped. This is distinct from
   KID-2607 (R2 CORS) and from the concurrent Cloudflare 1102 CPU errors
   (KID-2617).
3. **No observation push on Sunshine testers — device/server drift.** KID-2595
   cloned the Sunshine centre into staging but explicitly did **not** copy
   `push_subscription` / `notification_pref` rows. A tester's browser on the
   same origin (`sunshine.kiddyapp.net`) still held its PushManager
   subscription, so `/child/settings` showed "Push notifications are on for
   this device." without ever re-registering it with the staging database ->
   server had no endpoint to send to. A VAPID key change would create the same
   dead state (encrypted for the old key).
4. **Click-through.** On the current staging build the whole observation row
   opens `/child/learning#observation-<id>` (KID-2609). The live check clicked
   the row body and arrived at the new observation anchor. Likely causes for
   the founder's observation-specific report: the observation with the video
   never existed (the 500 above), an old cached page before KID-2609's
   whole-row link, or an interrupted request during the concurrent 1102 storm.

## Changes (commit `01c5e3c`, follow-up `94bfa51`)

- **Observation attachment pipeline**
  - `lib/media-upload.ts` / `lib/media-authz.ts` / client upload helpers: new
    `observation` upload purpose (tenant-only, folder
    `observations/<instituteId>/<uuid>.<ext>`, 4 MB photo/document ceiling,
    30 MB video ceiling on the shared direct-to-R2 path).
  - `components/ObservationModal.tsx`: wraps the form in `MediaUploadForm`
    (`directUpload: { purpose: "observation", fileField: "attachments" }`), so
    photos compress, videos are validated, and files stream straight to private
    R2 storage as `attachmentsRef` instead of entering the server-action body.
  - `lib/media-prepare-client.ts`: if a direct upload fails, files over 5 MB
    now show a retryable form error instead of falling back to a multipart
    body that would 500 the page.
  - `lib/actions.ts`: `createObservationAction` finalizes every
    `attachmentsRef` (tenant folder + HEAD size/MIME), also accepts the small
    multipart fallback, enforces video duration, rate-limits uploads, and
    stores `{ ref, name, kind }` on the observation.
  - `supabase/migrations/0074_kid2618_observation_attachments.sql` (+ SQLite
    mirror + embedded Postgres migrations): additive `attachments TEXT` JSON
    column on `learning_observation`.
  - `components/ObservationAttachments.tsx` + `lib/observation-attachments.ts`:
    signed-URL rendering of images, playable videos and document links on
    `/portal/learning`, `/child/learning`, `/portal/children/[id]` and
    `/portal/children/[id]/development`. Portal learning now shows
    `error=observationAttachment` if a file is refused.
  - `lib/i18n.ts`: EN/AR `learning.attachmentError`.
- **Push subscription recovery**
  - `components/ServiceWorkerRegister.tsx` + `lib/push-client.ts`: once per
    session, if permissions are granted and an existing subscription matches
    the current VAPID key, re-POST it to `/api/push/subscribe` — healing a
    missing server row (staging Sunshine clone, cleared DB) automatically.
  - `components/PushNotificationsCard.tsx`: compares
    `subscription.options.applicationServerKey` with `/api/push/public-key`;
    a mismatch shows a stale hint and Enable re-subscribes with the current key
    (dropping the old subscription first). Matching subscriptions are synced on
    load too.
  - `app/child/settings/page.tsx`, `app/platform/page.tsx`, `lib/i18n.ts`:
    `pushStale` hint EN/AR.
- Tests: `tests/unit/kid2618-observation-attachments.test.ts` (10 cases) plus
  KID-2444 push-card pin updated. Targeted suites **62/62 pass**;
  `npx tsc --noEmit` clean; lint 0 errors.
- `docs/PUSH_NOTIFICATIONS.md`: documents device-side re-subscribe state.

## Deploy

| Item | Value |
| --- | --- |
| Branch | `staging` |
| Commits | `01c5e3c`, `94bfa51` (includes KID-2617/KID-2620/KID-2621) |
| Worker | `kiddy-web-staging` |
| Version | `d052da76-263d-4445-939c-2578b11247f7` |
| Deploy message | `KID-2618-staging-94bfa51` |
| Build | `opennextjs-cloudflare build` green; `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, Chatwoot base/token, `KIDDY_CSP_MODE=enforce` |
| Migration | `0074_kid2618_observation_attachments.sql` applied by `ensurePgSchema` on first request |

## Live staging verification (2026-12-24, 16:29Z)

Chromium 159 (real FCM subscription as `founder.parent@staging.kiddy.test`) and
`founder.owner@staging.kiddy.test` creating observations through the UI.
Machine-readable summary: `verification.json` (**16/16 pass**) plus the
Sunshine-host probe.

| Check | Result |
| --- | --- |
| Parent push subscribe (`POST /api/push/subscribe`) | 200, real FCM endpoint |
| Observation + 11 MB `video/webm` via modal | created, no error page |
| `POST /api/media/presign` (`purpose: observation`) | 200, ref `r2-private:observations/...` |
| Browser `PUT` to staging R2 bucket | 200 (`Content-Type: video/webm`, allowed origin) |
| `POST /portal/learning` server action | 303 (no 500) |
| Portal observation row | `#observation-my1s1lcz-jdhiz40p`, `<video>` with signed R2 URL |
| Real web push received by service worker | `New observation for Layla Founder`, tag `observation-created-my1s1lcz-jdhiz40p`, url `/child/learning#observation-my1s1lcz-jdhiz40p` |
| In-app notification row | present in `/child/notifications` |
| Tap row body | lands on `/child/learning#observation-my1s1lcz-jdhiz40p`; observation and signed video visible |
| Server push row removed, then app reloaded | ServiceWorkerRegister auto-synced `POST /api/push/subscribe` 200 |
| Next observation after auto-heal | push received again |
| Sunshine host `presign` + R2 `PUT` (parent@example.test) | 200 / 200 |

Artifacts:

- `01-portal-observation-with-video.png` — portal learning row + playable video.
- `02-parent-notifications.png` — parent notification center with the observation row.
- `03-parent-observation-open.png` — parent learning surface after tapping the row body.
- `verification.json` — live checks + Sunshine-host probe.

## Tester note (device-side state)

Existing Sunshine testers whose browser subscription predates the staging
move: open the app once (any parent page) — the shell re-registers the existing
subscription automatically. If the card shows the stale hint, tap **Enable
push notifications**. If the browser has no subscription at all, open
`/child/settings` and enable push. Full details in `docs/PUSH_NOTIFICATIONS.md`.

## Relay

Reported to KID-215 (founder chat) via relay courier task **KID-2628**.
