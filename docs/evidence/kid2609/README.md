# KID-2609 — Notifications deep-link to their entity + settings channel labels

Date: 2026-12-23. Source: KID-215 founder report on staging (`KID-2609`,
re-issued in parallel as `KID-2612`, which stood down).

## What was wrong

1. **Click-through**
   - The parent notification center only linked the *title* text. Tapping the
     row body (the large tap target on a phone) did nothing.
   - `parentNotificationHref` had no route for several live kinds
     (`closing_created/updated/cancelled`, `pickup_time`, `consent_response`,
     `incident_acknowledged`, and the new `activity` / `observation` kinds), so
     those rows fell back to `/child/notifications` — a self-link that looks
     like "nothing happened".
   - The staff portal router (`staffHrefFor`) returned `null` for most kinds
     (consent, incident, event, observation, form/survey, closing), rendering
     those rows as non-clickable text.
   - Push deep links used the parent mapping for every recipient and `sw.js`
     focused an existing client without navigating relative/hash URLs, so a
     push opened from the mobile notification drawer could miss the entity.
2. **Settings page labels**
   - At `<=720px` the global rule `table.data thead { display: none }` hides
     the channel header row, and the parent settings cells had no `data-label`.
     On a phone the page showed three unlabeled checkboxes per activity.
   - The hint only said "Choose which activities notify you in the app." and
     never explained the Email / In-app / Push boxes or their defaults.
3. **New-category rows missing on staging (found during verification)**
   - KID-2611's new consent/activity/observation emitters passed
     `String(row.created_at)` as `createdAt`. Postgres returns TIMESTAMPTZ as a
     `Date` object, so `String(...)` became `"Wed Dec 23 2026 ..."` and the
     `notification` insert failed (`invalid input syntax for type timestamp
     with time zone`). SQLite unit tests passed because SQLite stores text.
     Normalizing `createdAt` in `emitNotifications` fixed in-app delivery for
     the three new categories on Postgres/staging.

## Fix

- `lib/notification-routes.ts`: role-aware route maps for every durable kind
  on both surfaces:
  - parent: consent/consent_response -> `/child/consents#consent-<id>`,
    event/activity -> `/child/events#event-<id>`, observation ->
    `/child/learning#observation-<id>`, incident -> `/child/incidents#incident-<id>`,
    message -> `/child/messages?thread=...`, newsfeed -> `/child/newsfeed#post-<id>`,
    forms/surveys -> `/child/forms?open=...`, closings -> `/child#closings`,
    billing/attendance/pickup/support/unknown-with-childId retained.
  - staff: all of the above land on the matching portal entity page
    (`/portal/consents/<batch>#consent-<id>`, `/portal/events#event-<id>`,
    `/portal/learning#observation-<id>`, `/portal/incidents#incident-<id>`,
    `/portal/newsfeed#post-<id>`, `/portal/messages`, `/portal/forms`,
    `/portal/surveys`, `/portal/settings/closings`, child billing, staff
    profile, support inbox) and never return `null`.
- `components/NotificationsCenter.tsx`, `app/portal/notifications/page.tsx`,
  `app/child/notifications/page.tsx`: the entire notification row body is the
  link (title + body + meta), so tapping anywhere opens the entity; the parent
  open route keeps the API redirect (marks read) and carries the entity target.
- `app/api/notifications/open/route.ts`: selects parent or staff route by the
  signed-in account role.
- `app/api/notifications/open/route.ts` + `lib/push.ts`: push deep link picks
  the parent/staff surface from the recipient role; `public/sw.js` resolves the
  absolute deep link, preserves query + `#anchor`, navigates an existing window
  and falls back to `openWindow(target.href)`.
- Entity anchors added where missing: `id="closings"` on the home closure
  banner; `observation-<id>` on parent/portal learning; `consent-<id>` on the
  portal consent detail recipient row; `batch-<id>` on the portal consent list;
  `incident-<id>` on portal incidents; `event-<id>` on portal events;
  `post-<id>` on portal newsfeed.
- `lib/store.ts`: `normalizeNotificationCreatedAt` converts `Date`/human-date
  strings to ISO before inserting a notification (fixes the Postgres failure).
- `app/child/settings/page.tsx`: `data-label` on every activity/channel cell
  (Email / In-app / Push) for the stacked mobile cards, `scope="col"` +
  channel tooltips, and per-checkbox `aria-label` (`Notify by <channel> for
  <activity>`). New rows for Consents / Activities / Observations from the
  parallel push task are labelled EN + AR.
- `app/portal/account/page.tsx`: same `data-label`/`aria-label` polish for the
  staff Email / In-app table and labels for the new categories.
- `lib/i18n.ts`: EN + AR hint copy now explains that each row is one activity
  and defines Email, In-app and Push (including the default state: Email off,
  In-app/Push on). Staff hint explains its two channels too.

## Tests / gates

| Check | Result |
| --- | --- |
| `npx vitest run tests/unit/kid2609-notification-deeplinks-labels.test.tsx` | 17/17 pass |
| `tests/unit/kid2608-parent-notify-batch2.test.ts` | pass on the combined branch |
| `kid2525-notification-routes`, `kid685-portal-notifications`, `kid684-invoice-created-notification`, `kid1385-pickup-teacher-notification`, `kid472-parent-notifications` | 84 tests pass together with the new suite |
| `npx tsc --noEmit` | clean |
| `KIDDY_CHATWOOT_OFF=1 npx next lint` | 0 errors (pre-existing `<img>` warnings only) |
| `npx opennextjs-cloudflare build` | green |

## Staging deploy

| Item | Value |
| --- | --- |
| Branch | `staging` |
| Commits | `8004955` (routes + labels + UI), `65e1f22` (Postgres timestamp normalization) |
| Worker | `kiddy-web-staging` |
| Version | `ee4b92ef-be3e-48f5-a87d-3bccb68722c5` |
| Deploy message | `KID-2609-staging-65e1f22` |
| URL | https://staging.kiddyapp.net |

The parallel push task (`KID-2611`, `e73c4db`) is included in the staging head,
so consent / activity / observation notifications exist and carry the new
settings rows.

## Live verification (2026-12-23, mobile viewport 390×844, Chromium)

As owner `founder.owner@staging.kiddy.test`, created a consent, an activity
(event) and an observation. As parent `founder.parent@staging.kiddy.test`,
opened `/child/notifications` and tapped the **body** (not the title) of each
row:

| Category | Row tapped | Resulting URL |
| --- | --- | --- |
| Consent | `New consent request for Layla/Omar Founder` | `/child/consents#consent-<id>` (page shows the new consent) |
| Activity (event) | `New activity: KID-2608 activity verify ...` | `/child/events#event-<id>` (page shows the activity) |
| Observation | `New observation for Layla Founder` | `/child/learning#observation-<id>` (page shows the observation) |
| Message | `Message from ...` | `/child/messages?thread=<threadId>` |
| Newsfeed | `New post from ...` | `/child/newsfeed#post-<id>` |
| Closing notice | `Closing: Founder Test Daycare` | `/child#closings` |
| Activity's newsfeed mirror | `New post from Founder Test Owner` | `/child/newsfeed#post-<id>` |

Settings page at 390px:

| Locale | Channel cell labels (`::before`) | Checkbox `aria-label` | Three-box hint |
| --- | --- | --- | --- |
| EN | `Activity`, `Email`, `In-app`, `Push` | `Notify by Email for Messages`, `Notify by In-app for Messages`, `Notify by Push for Messages` | "Each row is one activity... Email ... In-app ... Push ... Email is off by default; In-app and Push are on by default." |
| AR | `النشاط`, `البريد الإلكتروني`, `داخل التطبيق`, `إشعار فوري` | `إشعار عبر البريد الإلكتروني لـ الرسائل`, ... | "كل صف نشاط واحد... البريد الإلكتروني... داخل التطبيق... الإشعار الفوري..." |

Screenshots: `notifications-parent-mobile.png`,
`settings-parent-en-mobile.png`, `settings-parent-ar-mobile.png`.
Machine-readable check summary: `verification.json`.
