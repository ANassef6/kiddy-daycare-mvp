# KID-2599 — /platform rows: audited Enter as admin primary, Public site secondary

Date: 2026-12-23. Author: Cody.

Founder decision (KID-215, 2026-12-23T10:44Z, "Both"): on the `/platform`
daycares list the primary row action must run the audited operator flow
(KID-236), while the KID-230 public URL stays as a clearly-labeled secondary
link so the two meanings (public site vs audited operator view) stay distinct.

## Code change

Commit `a9538f8` (branch `kid2599-platform-primary-enter`, merged to `staging`):

- `app/platform/page.tsx`: for linkable daycares (apex + prefix + non-reserved
  label), the row now renders the existing `enterDaycareAsAdminAction` form as
  the **primary** action (`btn btn-primary`, "Enter as admin") first. The
  `daycarePublicUrl` link is demoted to a secondary `small` link labeled
  **"Public site ↗"** (`target="_blank"`), still after the primary action.
  Unlinkable rows keep the existing no-prefix/apex-missing hint (no dead link).
- `lib/i18n.ts`: new `platform.publicSite` label in both EN ("Public site") and
  AR ("الموقع العام"); `platform.openDaycare` remains present and dictionaries
  stay key-aligned.
- `tests/unit/kid2599-platform-primary-enter.test.tsx` (new, 4 tests): primary
  button is `btn btn-primary` inside the action form with the row's
  `instituteId`; public link is labeled "Public site", points at
  `https://sunshine.<apex>`, opens blank, and renders after the primary action;
  no "Open daycare" text remains in the row; unlinkable rows keep the hint;
  EN/AR labels aligned.
- `tests/unit/kid230-platform-open-links.test.ts`: i18n expectation updated to
  cover both `platform.publicSite` (KID-2599 secondary label) and
  `platform.openDaycare`.
- KID-236 semantics untouched: same mint action, same single-use grant,
  tenant-host consumption, host-only operator-view cookie, audit rows and
  refusal paths. No schema/migration change.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` on changed files | exit 0 |
| `npx vitest run tests/unit/kid2599-platform-primary-enter.test.tsx tests/unit/kid230-platform-open-links.test.ts tests/unit/kid236-operator-entry.test.ts` | 3 files, 38/38 pass |
| Platform/i18n batch (kid199-platform-rework, kid203, kid227, kid230, kid236, kid2477, kid2599, i18n, i18n-page-coverage) | 9 files, 89/89 pass |
| Platform render batch (kid737, kid2486, kid1204, kid746) | 56/56 pass |
| `npx opennextjs-cloudflare build` (staging inputs) | exit 0 |

## Staging cut

| Item | Value |
| --- | --- |
| Branch / commit | `kid2599-platform-primary-enter` / `staging` head `a9538f8` |
| Worker | `kiddy-web-staging` |
| Deployed version | `294644b5-0734-4a8a-ae8f-61fbb24fec34` |
| Deploy message | `KID-2599-staging-a9538f8` |
| Canonical URL | https://staging.kiddyapp.net/platform |
| `GET /login` | 200 |
| Chatwoot bundle smoke | OK (exit 0) |
| Build inputs | `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`, existing `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`, `KIDDY_CSP_MODE=enforce`, build-only placeholder `SESSION_SECRET` |

## Signed-in superadmin verification on staging

Script: [`kid2599-verify.cjs`](./kid2599-verify.cjs) (credentials read from
run-local env; redacted from screenshots). Raw results:
[`staging-verification.json`](./staging-verification.json).

| # | Check | Result |
| --- | --- | --- |
| P1 | `https://staging.kiddyapp.net/login` renders | pass |
| P2 | Superadmin sign-in lands on `https://staging.kiddyapp.net/platform` | pass |
| P3 | Sunshine row has 1 `btn-primary` "Enter as admin", 1 "Public site" link to `https://sunshine.kiddyapp.net` (`target=_blank`), 0 "Open daycare" links, primary rendered before secondary | pass |
| P4 | Primary click lands at **`https://sunshine.kiddyapp.net/portal/dashboard`** | pass |
| P5 | Banner reads `Viewing Sunshine Daycare as platform operator` with Exit button | pass |
| P6 | Returned to `https://staging.kiddyapp.net/platform` for the secondary check | pass |
| P7 | Secondary "Public site" click opens a new tab at `https://sunshine.kiddyapp.net/` showing the Sunshine-branded public site (brand image present) | pass |

Screenshots:

- [`platform-row-primary-enter.png`](./platform-row-primary-enter.png) — row
  layout: primary "Enter as admin" button above secondary "Public site" link.
- [`enter-as-admin-dashboard-banner.png`](./enter-as-admin-dashboard-banner.png)
  — final URL `/portal/dashboard` on the Sunshine tenant host with the operator
  banner.
- [`public-site-secondary.png`](./public-site-secondary.png) — public site
  opened by the secondary link.

### Staging environment note

KID-2595 set staging's `PUBLIC_APEX_DOMAIN=kiddyapp.net` to serve the Sunshine
TWA host. Because the staging apex and the production apex share that domain,
the KID-236 **Exit** POST on staging redirects to `https://kiddyapp.net/platform`
(production apex) instead of the staging apex; this is pre-existing KID-2595
staging config, not changed by KID-2599. The verification therefore returned to
staging `/platform` directly rather than clicking Exit. Production's Exit
behavior (and KID-236 refusals/audit) is unchanged and covered by the passing
KID-236 unit suite.

## Production cut

The founder signed off on staging via KID-215 (comment
`a9731c76-1b02-4ddc-bf4a-5a55729eb57a`, 2026-12-23T13:39Z). `staging` merged
into `master` (PR [#248](https://github.com/ANassef6/kiddy-daycare-mvp/pull/248),
merge commit `101e94d`) and production was deployed as Worker version
`09086e63-a31e-44cf-9df4-232c27ac4a0d`. See [`prod-cut.md`](./prod-cut.md) and
[`prod-verification.json`](./prod-verification.json).
