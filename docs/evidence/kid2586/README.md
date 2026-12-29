# KID-2586 — custom roles see the Tools sidebar group when granted

Date: 2026-12-16. Author: Cody.

Founder report (KID-215, screenshot `9cca6e70`, 2026-12-16T09:35Z): the
custom role `bluestaff` had every page granted, but its sidebar showed no
**Tools** group — Home / Children / Learning / Staff / Settings only — even
though Settings worked and the Tools pages were grantable in the role builder.

## Root cause and fix

`components/PortalSidebar.tsx` built the Tools group only inside
`if (adminNav)`. A custom-role account has `adminNav = false`, so the group was
never assembled and the later `customPages` filter (which maps each item href
to its `PAGE_CATALOG` key) had nothing to keep. The server guards already
accepted the granted Tools pages, so the sidebar and direct URL disagreed.

Change (`a55429d`):

- `components/PortalSidebar.tsx:108`: assemble the Tools group when
  `adminNav || customPages`, keeping the existing item list and the exact
  `role === "owner"` gate for **Account billing** and **Enhancements requests**
  unchanged. For a custom role, the existing filter keeps only the granted
  Tools items, drops the group when none are granted, and re-points the group
  header at the first granted item when Report center is not granted.
- Built-in owner/admin output is untouched (`customPages` is `null` for
  built-in roles); no-role staff still get no Tools group.
- No database migration, no permission-matrix change, no server-guard change.

`tests/unit/kid2586-tools-group.test.tsx` (8/8):

- Custom role granted all six Tools pages sees the Tools group with exactly
  Report center, Smart list, Smart form, Surveys, Performance, Finance in
  **EN and AR** (both `portalNav` and rendered sidebar markup).
- Owner-exclusive Account billing / Enhancements never appear for a custom
  role.
- Header fallback: Finance-only → `/portal/finance`; Tags + Surveys →
  `/portal/tags`; Dashboard-only → no Tools group.
- Owner, built-in admin, and no-role staff nav pinned against the pre-fix
  tree.
- Server guard `requirePortalPage`: all six Tools pages pass for a custom role
  granted them; each returns the 307 redirect to `/portal/dashboard` when
  ungranted; no-role staff get 307 → `/portal/no-access`; owner/admin keep
  their existing access; owner-exclusive URLs stay denied.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint components/PortalSidebar.tsx tests/unit/kid2586-tools-group.test.tsx` | exit 0 |
| `npx vitest run kid2586, kid2580, kid2571, kid2576, kid2585` | 37/37 pass |
| `npx opennextjs-cloudflare build` (Chatwoot pair exported) | exit 0 |

## Staging cut

| Item | Value |
| --- | --- |
| Branch | `kid2586-tools-group` |
| Code commit | `a55429d` |
| Staging head (code) | `a55429d` |
| Worker | `kiddy-web-staging` |
| Deployed version | `4029dcfd-9875-47e2-aa8a-cbcc2d5963e5` |
| Deploy message | `KID-2586-staging-a55429d` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | 200 |
| Chatwoot bundle smoke | OK — `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-f7b406de30e4eedf.js`; token checked |

## Live verification (staging.kiddyapp.net)

Fixture left in Founder Test Daycare for founder testing:

- Role **KID-2586 Tools** (`015de4c9-8d41-4159-80d5-0d2b2597da2c`): Dashboard
  + the six Tools pages (`report-center`, `tags`, `forms`, `surveys`,
  `performance`, `finance`).
- Staff login `kid2586.bluestaff@staging.kiddy.test` / `12345678`
  (staging-only fixture; password changed back to the staging default after
  the forced-change check cleared).

Bluestaff custom-role session:

| Check | Result |
| --- | --- |
| Sidebar on `/portal/report-center` (EN) | Groups `Home`, `Tools`; Tools items exactly `Report center, Smart list, Smart form, Surveys, Performance, Finance` |
| Sidebar on `/portal/report-center` (AR, account language switched to `ar` then restored to `en`) | Groups `الرئيسية`, `الأدوات`; Tools items exactly `مركز التقارير, القائمة الذكية, النموذج الذكي, الاستبيانات, الأداء, المالية` |
| Owner-exclusive / ungranted groups in sidebar | No Account billing, no Enhancements requests; Children / Learning / Staff / Settings groups hidden |
| `GET /portal/dashboard` | 200 |
| `GET /portal/report-center` | 200 |
| `GET /portal/tags` | 200 |
| `GET /portal/forms` | 200 |
| `GET /portal/surveys` | 200 |
| `GET /portal/performance` | 200 |
| `GET /portal/finance` | 200 |
| `GET /portal/account-billing` | 307 → `/portal/dashboard` |
| `GET /portal/enhancements` | 307 → `/portal/dashboard` |
| `GET /portal/settings/parents` | 307 → `/portal/dashboard` |
| `GET /portal/children` | 307 → `/portal/dashboard` |

Ungranted custom role (Nour Teacher, existing **KID-2580 Settings** role — no
Tools grants):

| Route | Result |
| --- | --- |
| `/portal/report-center` | 307 → `/portal/dashboard` |
| `/portal/tags` | 307 → `/portal/dashboard` |
| `/portal/forms` | 307 → `/portal/dashboard` |
| `/portal/surveys` | 307 → `/portal/dashboard` |
| `/portal/performance` | 307 → `/portal/dashboard` |
| `/portal/finance` | 307 → `/portal/dashboard` |

Owner regression (existing staging owner):

| Check | Result |
| --- | --- |
| `GET /portal/report-center` | 200 |
| Sidebar groups | `Home, Children, Learning, Staff, Tools, Settings` (unchanged) |
| Tools items on expanded group | `Report center, Smart list, Smart form, Surveys, Performance, Finance, Account billing, Enhancements requests` (unchanged) |

This document covers the staging cut and verification. After founder sign-off
(interaction `145ed387`, accepted 2026-12-16T09:58:19Z), the production cut
including the Chatwoot bundle check was completed; see
[`prod-cut.md`](prod-cut.md).
