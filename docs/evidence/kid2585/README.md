# KID-2585 — remove the "Center" heading from the Settings sidebar

Date: 2026-12-14. Author: Cody.

Founder direction (KID-215, 2026-12-14T17:52Z): the "Center" submenu heading
in Settings does nothing and looks odd — remove it on staging and production.

## Change

- `components/PortalSidebar.tsx`: dropped `sectionLabel: t("nav.center")` from
  the Settings group. `General` (`/portal/settings`), `Opening`
  (`/portal/settings/opening`), `Closings` (`/portal/settings/closings`) and
  `Parents` (`/portal/settings/parents`) now render directly under **Settings**
  with every item and href unchanged.
- The `Communication` section heading for `Newsfeed posts` and `Messenger` is
  kept as-is (meaningful grouping). After the change it is the only
  `portal-nav-section` caption in the Settings group; no visual
  inconsistency was observed in EN or AR, desktop or mobile.
- `lib/i18n.ts`: `nav.center` / `المركز` keys stay in both dictionaries (no
  other live reference; kept to avoid breaking dictionary contract tests).
  Comment updated.
- Tests: `tests/unit/kid2585-settings-center-heading.test.tsx` (4 tests) pins
  the removed group caption, unchanged item labels/hrefs, the retained
  Communication section, and rendered EN + AR sidebar output.
- No database migration, no auth/gating change.

## Staging cut

| Item | Value |
| --- | --- |
| Branch | `kid2585-settings-heading` |
| Commit | `912ee25` |
| Staging head | `912ee25` |
| Worker | `kiddy-web-staging` |
| Deployed version | `8994b40a-55b3-41ab-b065-ee936db13cc8` |
| Deploy message | `KID-2585-staging-912ee25` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | 200 |
| Chatwoot bundle smoke | OK — base URL inlined in `layout-d7af315e7b9b8bff.js`, token checked |

## Live verification (staging.kiddyapp.net)

Owner session (`founder.owner@staging.kiddy.test`):

| Route | HTTP |
| --- | --- |
| `/portal/settings` | 200 |
| `/portal/settings/opening` | 200 |
| `/portal/settings/closings` | 200 |
| `/portal/settings/parents` | 200 |
| `/portal/settings/newsfeed` | 200 |
| `/portal/settings/messenger` | 200 |

Sidebar rendered output / screenshots:

| Check | Result |
| --- | --- |
| EN desktop (1280×900) | Only section caption is `COMMUNICATION`; `General / Opening / Closings / Parents` sit directly under `Settings`; no `Center`. `staging-en-desktop.png` |
| EN mobile (390×844) | Same grouping; no horizontal overflow (`scrollWidth === innerWidth === 390`). `staging-en-mobile.png` |
| AR desktop (1280×900, RTL) | Only section caption is `التواصل`; `عام / أوقات العمل / أيام الإغلاق / أولياء الأمور` sit directly under `الإعدادات`; no `المركز`. `staging-ar-desktop.png` |
| AR mobile (390×844, RTL) | Same grouping; no horizontal overflow. `staging-ar-mobile.png` |
| Auth gating unchanged | Teacher session: `/portal/settings` and `/portal/settings/opening` still 307 → `/portal/dashboard`; Settings group hidden from teacher sidebar. `/portal/settings/closings` and `/portal/settings/parents` remain reachable as before (code untouched). |

Staging account language was switched back to `en` after the AR capture.

## Local checks

- `npx tsc --noEmit` — exit 0
- `npx eslint components/PortalSidebar.tsx lib/i18n.ts tests/unit/kid2585-settings-center-heading.test.tsx` — exit 0
- `npx vitest run tests/unit/kid2585-settings-center-heading.test.tsx` — 4/4 pass
- Targeted sidebar/settings suites (kid2580, kid2486, kid489, kid472 support-nav,
  kid221 AR consistency, kid246 account billing, kid2502) — 88/89 pass; the one
  red is the pre-existing time-dependent `kid246-account-billing` date format
  assertion (`2026-04-05` vs rendered `5 Apr 2026`), unrelated to this change.
