# KID-2552 — staging verification evidence (2026-12-01)

Deployed: `kiddy-web-staging` version `6c99c6e5-426c-4bf7-aa03-44203f57010c`
from `staging` head (merge of PR #208 + fixture-seed bypass commit).
Staging URL: https://staging.kiddyapp.net (Supabase project `pjubkhhuccoqboypgpty`).

All evidence below was captured live against staging with the documented
fixture accounts. HTML evidence files are saved next to this README (grep
them; they are full server renders).

## 1. Demo room cap = 1 (data layer + UI banner)

- Owner of the demo **Founder Test Daycare** (2 rooms) POSTs the add-room
  server action on `/portal/rooms`.
- Result: `303` redirect to `/portal/rooms?error=demo_room_limit`
  (`rooms-add-room-303-headers.txt`).
- The page renders the banner
  (`rooms-room-limit-banner.html`):
  > The Demo plan allows 1 room(s) only. The room was not added. To add more,
  > upgrade to a paid plan — contact info@kiddyapp.net.

## 2. Demo child cap = 20, admin-editable, enforced on every path

- The platform operator saved `/platform/pricing` with
  `demoChildLimit=2` (both children already enrolled) and the owner POSTed the
  add-child action on `/portal/children`.
- Result: `303` redirect to `/portal/children?error=demo_child_limit`
  (`children-add-child-303-headers.txt`), banner
  (`children-child-limit-banner.html`):
  > The Demo plan allows up to 2 children. The child was not added. To add
  > more, upgrade to a paid plan — contact info@kiddyapp.net.
- The banner reads the **current** setting, so an operator change takes effect
  without a deploy. Limit restored to 20 afterwards
  (`pricing-settings-saved-303.html` shows the action's own 303).
- Bulk upload: covered by the unit/integration suite
  (`tests/unit/kid2552-demo-limits.test.ts` — over-cap sheets fail per row
  with `child-limit`; paid centers upload 3/3).

## 3. Bus tracking gated off for Demo, on for paid bands

- Demo center attendance roster (`attendance-demo-bus-hidden.html`):
  **0** rendered bus buttons; every roster row shows the
  **"Bus off (Demo)"** badge (title: "Bus tracking is not included in the
  Demo plan. Upgrade to a paid plan to enable it.").
- Paid center (monthly **Billing Test Daycare**, `attendance-paid-bus-buttons.html`):
  **44** rendered bus buttons, **no** plan-limit badge.
- The server rejects the action for Demo even without the UI
  (`setBusStatus` gate), covered by the unit suite.

## 4. Pricing settings page

- `pricing-page-before.html`: `demoBusTracking` **checked** (the pre-KID-2552
  always-on state, before the operator change).
- `pricing-page-after.html`: `demoBusTracking` **unchecked** — the shipped
  default now matches pricing plan v3 rule 10, and the operator toggle is
  back on the page. Other demo values unchanged (trial 30, room 1, child 20).

## 5. Trial expiry (30 days)

Covered by `tests/unit/kid2552-demo-limits.test.ts` (day 30 writable, day 31
read-only via the existing read-only state; data never deleted). Not
back-dated live on staging — the staging fixtures are younger than 30 days.

## Fixtures note

One child ("Paid Band Check", guardian "Guardian Paid") was created on the
Billing Test Daycare during the paid-path check; the center stays in the Core
band. Re-running `scripts/seed-staging-billing-fixture.ts` restores the
documented fixture.
