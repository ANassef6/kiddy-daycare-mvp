# KID-2552 — staging verification and production cut (2026-12-01/02)

Staging: `kiddy-web-staging` version `6c99c6e5-426c-4bf7-aa03-44203f57010c`
from `staging` head (merge of PR #208 + fixture-seed bypass commit).
Staging URL: https://staging.kiddyapp.net (Supabase project `pjubkhhuccoqboypgpty`).

Production: cut on 2026-12-02 after founder sign-off (confirmation accepted
2026-12-02T06:51:57Z on KID-2552) — see "Production cut" at the end.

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

## Production cut (2026-12-02)

Founder sign-off: confirmation accepted 2026-12-02T06:51:57Z on KID-2552
("Production cut needs your sign-off"). Note acknowledged on the cut: existing
Demo centers older than 30 days become read-only immediately (data kept).

| Item | Value |
| --- | --- |
| Cut branch | `kid2552-prod-cut` (from `master` `7ac48bd`; cherry-pick `4679140` → `e9a6255`) |
| PR | #209 — https://github.com/ANassef6/kiddy-daycare-mvp/pull/209 |
| Merge commit on `master` | `9531709` |
| Worker | `kiddy-web` |
| Hosts | `kiddyapp.net`, `www.kiddyapp.net`, `sunshine.kiddyapp.net` |
| Deployed version | `6eddaa80-50eb-479a-b273-551edd28ccd7` |
| Deploy message | `KID-2552-production-cut-master-9531709` |
| Previous version (rollback) | `a9c6b133-9885-45f2-89ef-c57a85588d8f` (KID-2540 cut) |

Build/deploy (public build inputs per the KID-2519 prod-cut record):

```sh
SESSION_SECRET=cloudflare-verify-build-placeholder-0a1b2c3d4e5f6071 \
NEXT_PUBLIC_SITE_URL=https://kiddyapp.net \
NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co \
NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net \
NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN=<public token, shipped in the live bundle> \
PUBLIC_APEX_DOMAIN=kiddyapp.net \
KIDDY_CSP_MODE=report-only \
  npx opennextjs-cloudflare build
npx wrangler deploy --message "KID-2552-production-cut-master-9531709"
```

The cut also carries the KID-2536 prep commit (`488d201`, CSP origin coverage
for Supabase storage + Cloudflare Insights) that had merged to `master` after
the KID-2540 deploy; production CSP stays `report-only` (the F-05 enforce
rollout is its own task).

## Automated checks (cut tree `e9a6255` / merge `9531709`)

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | clean |
| `npx vitest run` kid2552-demo-limits + kid2434-pricing-v2 + kid2448-bus-cycle + kid2532-bus-button-dim + kid221-arabic-consistency | 5 files / 67 tests pass |
| GitHub CI PR #209 | audit pass (51s); Test + build + wrangler dry-run pass (2m51s) |
| `npx opennextjs-cloudflare build` | green |
| Built bundle | Chatwoot base+token inlined, production Supabase URL inlined, `demo_room_limit`/`demo_child_limit`/`PlanLimitError`/"Bus off (Demo)" present; `localhost:3000` in zero client chunks; `supabase/migrations/0065_kid2552_demo_bus_gate.sql` shipped in the bundle |

## Post-deploy verification

| Check | Result |
| --- | --- |
| `https://kiddyapp.net/` | 200 |
| `https://kiddyapp.net/login` | 200 (triggers the bootstrap pass → `ensureSchema` applies 0065 through the `schema_migrations` ledger) |
| `/portal/attendance`, `/platform` | 307 → `/login` (auth gates intact) |
| Headers | `server: cloudflare`, `x-opennext: 1`, CSP `report-only` present |
| Deployed script strings | `demo_room_limit` ×6, `demo_child_limit` ×8, `PlanLimitError` ×4, `demo.trial_days` ×8, `Bus off (Demo)` ×6, 0065 SQL + SQLite mirror marker present |

The 0065 migration flips the existing `pricing_config` row
(`demo.bus_tracking` → `0`), so production Demo centers stop getting bus
tracking on the first request after the deploy, and the operator toggle on
`/platform/pricing` renders unchecked. The DB row state itself was not
directly queried in this run (no projected production DB credential); the
operator pricing page shows the live value on the next visit.

## Rollback

```sh
npx wrangler rollback a9c6b133-9885-45f2-89ef-c57a85588d8f --name kiddy-web
```
