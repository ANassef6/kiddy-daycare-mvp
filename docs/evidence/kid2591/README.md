# KID-2591 — remove the "Communication" heading from the Settings sidebar

Date: 2026-12-18. Author: Cody.

Founder direction (KID-215, 2026-12-18 07:09Z + 07:20Z): the non-clickable
"COMMUNICATION" caption in the expanded Settings sidebar group must go. The
Newsfeed posts and Messenger pages, routes, permissions and custom-role grants
stay exactly as they are.

## Change

- `components/PortalSidebar.tsx`: dropped `section: t("nav.settingsCommunication")`
  from both Settings items. `Newsfeed posts` (`/portal/settings/newsfeed`) and
  `Messenger` (`/portal/settings/messenger`) now render directly under
  **Settings**, after `Parents`, with every item and href unchanged.
- `lib/i18n.ts`: removed the now-unused `nav.settingsCommunication` key from
  both EN (`Communication`) and AR (`التواصل`) dictionaries.
- `tests/unit/kid2585-settings-center-heading.test.tsx` (5 tests): asserts no
  Settings section caption in the nav model or rendered EN/AR HTML, unchanged
  item labels/hrefs/order, the unused dictionary keys absent, and unchanged
  custom-role filtering for the six Settings items.
- No database migration, no auth/gating change, no page or route change.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint components/PortalSidebar.tsx lib/i18n.ts tests/unit/kid2585-settings-center-heading.test.tsx` | exit 0 |
| `npx vitest run tests/unit/kid2585-settings-center-heading.test.tsx tests/unit/kid2569-communication-settings.test.ts tests/unit/kid2586-tools-group.test.tsx tests/unit/kid2580-settings-save-authz.test.ts` | 4 files, 35/35 pass |
| Sidebar/settings/i18n batch (kid2585, kid2569, kid2586, kid2580, kid2486, kid2502, kid255, kid2571, kid2406, i18n, i18n-page-coverage, kid472-parent-support-nav, kid368) | 82/83 pass; the one red is the pre-existing `kid368-def004-ar-i18n` newsfeed markup assertion (`0 likes · 0 comments`), already recorded as a baseline failure in KID-2590 |
| `npx opennextjs-cloudflare build` (staging inputs) | exit 0 |

### Build inputs (staging)

- `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — existing public binding (not recorded)
- `KIDDY_CSP_MODE=enforce`
- `SESSION_SECRET` — build-only placeholder; the Worker keeps its runtime secret

## Staging cut

| Item | Value |
| --- | --- |
| Branch / commit | `kid2591-sidebar-caption` / `staging` head `2a36ec5` |
| Worker | `kiddy-web-staging` |
| Deployed version | `8ad950ce-adf9-4f8d-9b65-80ea696397e7` |
| Deploy message | `KID-2591-staging-2a36ec5` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | 200 |
| Chatwoot bundle smoke | OK — exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-a8a3ab6d3c8c2bae.js`; token checked |
| Chunk SHA-256 verification | 12 served chunks referenced by `/portal/settings` match the local `.open-next` build — [`chunk-sha-verify.json`](./chunk-sha-verify.json) |

## Automated staging verification

Raw checks are in [`staging-verification.json`](./staging-verification.json).

| Check | Result |
| --- | --- |
| Signed-out `/portal/settings`, `/portal/settings/newsfeed`, `/portal/settings/messenger` | `307 -> /login` (routes exist, auth gate intact) |
| Owner fixture login (`founder.owner@staging.kiddy.test`) via `/api/mobile/login` | 200, role `owner` |
| Signed-in `GET /portal/settings` | 200 |
| Settings sidebar captions | zero `portal-nav-section` captions, zero "Communication" text in the rendered `<aside>` |
| Settings item order in rendered `<aside>` | `General` → `Opening` → `Closings` → `Parents` → `Newsfeed posts` → `Messenger` |
| All six Settings hrefs | present and unchanged |
| Served portal layout chunk | `/_next/static/chunks/app/portal/layout-6e4f79de9e70b888.js`; SHA-256 matches local build, no `settingsCommunication` key, `settingsNewsfeed` / `settingsMessenger` present |

## Production cut

The founder pre-authorized an immediate production push with no staging gate.
`staging` was merged into `master` at merge commit `51a018a` (PR #246); CI
Verify and `audit` passed. Production was deployed and verified — full cut
record, live checks, Chatwoot bundle smoke and SHA-verified chunks are in
[`prod-cut.md`](./prod-cut.md). No database migration is part of this change.
