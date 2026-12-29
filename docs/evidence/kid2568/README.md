# KID-2568 — Settings revamp P1: sidebar Settings group + closing-day registry

## What shipped (staging `staging.kiddyapp.net`)

Branch `kid2568-staging`, staging head `abfc773`
(`91b5dfd` KID-2568 settings+closings, `9531509` parent closure banner,
merged with KID-2571 work on `origin/staging`).

- Migration `supabase/migrations/0068_kid2568_closing_days.sql` — `closing_day`
  table (scope daycare/classroom + room, inclusive date range, title/note,
  created_by), indexes, KID-1177 RLS posture. Renumbered 0067→0068 because
  KID-2571 took `0067_`.
- Sidebar: sixth admin-only **Settings** group after Tools with the Center
  submenu — General (`/portal/settings`), Opening (`/portal/settings/opening`),
  Closings (`/portal/settings/closings`). The old top-right "Center settings"
  user-menu entry is removed (`components/PortalAccountMenu.tsx`).
- Closing-day registry page with create / edit / cancel (daycare-wide or one
  classroom; single date or inclusive range; title + note).
- Notification fan-out on create/edit/cancel to all parents + all staff
  (`notifyClosingDay`, kinds `closing_created/updated/cancelled`).
- Check-in gating via one shared gate (`closingGateFor` + store wrappers):
  parent/staff web action, staff status action, mobile route, bus morning-off
  auto check-in. Classroom scope affects only that room's children.
- Closure banner on the home surfaces for the affected scope:
  staff/admin dashboard + parent home (`/child`) + child check-in screen
  (`/child/[id]`), via the shared `components/ClosingDayBanner.tsx`.

## Deploy record

| Deploy | Worker version | Commit |
| --- | --- | --- |
| 2026-12-10 ~18:29 (settings+closings) | `76bff7e0-2fda-457f-b6fd-ff395922d0ad` | `91b5dfd` |
| 2026-12-10 20:19 (parent banner) | `7f00236b-2c6a-4aa9-826b-2676a82f256a` | `abfc773` |
| Rollback pointer (pre-cut, 2026-12-09) | `33269763-9497-4965-9f5f-077171aa1248` | — |

- `https://staging.kiddyapp.net/login` → 200 after both deploys.
- Chatwoot bundle smoke: OK (`node scripts/verify-chatwoot-bundle.mjs
  https://staging.kiddyapp.net` — base URL inlined in the deployed layout
  chunk).

## Live verification on staging (Skyvern headless browser + mobile API)

| Check | Result |
| --- | --- |
| Owner creates closing day (daycare scope, 2026-12-10, "Founder smoke closure") through the Closings UI | done via Skyvern run `tsk_606643517373640462`; row later enforced server-side (see below) |
| Parent mobile check-in on the closed day | HTTP 422 `{"error":"Founder Test Daycare is closed on 2026-12-10 — check-in is not available."}` |
| Parent notifications page | closure notification "Founder Test Daycare … closed on 2026-12-10" visible (Skyvern run `tsk_606645037792061784`) |
| Parent child page closure banner | amber banner "Founder Test Daycare is closed on 2026-12-10." above the check-in card — `staging-parent-childpage-closure-banner.png` (run `tsk_606667569190496650`) |
| Owner cancels the closing day | done via Skyvern run `tsk_606668522673236836` (confirmations recorded in the run) |
| Parent mobile check-in after cancel | no longer the closure refusal — request proceeds to the next gate (geofence: "Location is required…", HTTP 422), i.e. the day is open again |

Note: the mobile-API check-in after cancel returns the geofence refusal
because a scripted call has no device position — that is the expected next
gate, not a defect.

## Tests

- `tests/unit/kid2568-closing-days.test.ts` — 14 tests: pure scope/range gate,
  store gate per check-in path, banner scoping, legacy seed absorption,
  create/edit/cancel fan-out with replay dedupe. All pass.
- `tests/unit/kid199-account-menu.test.tsx` updated for the removed menu entry.
- `npx tsc --noEmit` clean. Targeted suites (kid1329, kid199, kid2568) green;
  full-suite reds verified pre-existing on staging HEAD (kid205, kid239,
  kid2432, kid246, kid2496, kid2504, kid2549, kid2553, kid368, kid472-composer,
  kid489-instapay, parent-account-enhancements) — none new.
