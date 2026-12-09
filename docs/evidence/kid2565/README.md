# KID-2565 — no horizontal scrolling in any view

Founders directive (KID-215 comment, 2026-12-09, with screenshot): the
attendance table's Actions column was cut off at a ~460px desktop-app window
and the check-in/out + bus buttons were unreachable without a sideways swipe.
Requirement: every view is fully usable with ZERO horizontal scrolling at
narrow widths (~460px, phones, and the 721–1023px sidebar gap), while the wide
desktop layout keeps its tables.

## What changed

- `app/globals.css` — the KID-2459 per-table swipe boxes
  (`table { display:block; overflow-x:auto }`) and the KID-227 forced
  `.table-scroll` min-width (720px) are retired. Replaced by a shared
  table→card pattern: at ≤720px every `table.data` row stacks into a card and
  each `<td data-label="…">` renders its column name above the value; wide
  tables (marked `table-wide` or wrapped in `.table-scroll`) card at
  ≤1023px so the sidebar gap is covered too. Narrow tabular tables get wrap
  rules (smaller padding, `white-space: normal`, wrapping action rows) so
  nothing clips between 721–1023px.
- All inventoried tables carry `data-label` attributes and `table-wide`
  where 5+ columns: finance (12 cols), platform daycare list (7),
  pricing reference, per-daycare invoices (10), child billing (9), forms (8),
  account-billing (7), enhancements (7), report-center performance/daily,
  staff, staff hours, tags builder, audit, attendance (7).
- Inline `overflowX: "auto"` wrappers removed everywhere
  (BulkUploadCard + its 620px min-width, invoices, enhancements,
  account-billing, consents); the child-profile tab strip wraps instead of
  scrolling (ChildProfileTabs).
- The daily report date-nav chips (KID-2553) wrap onto multiple lines
  instead of living in a nested swipe strip.
- Small 3–4-column tables (account prefs, child settings, working hours,
  password reset, contract queue) were verified to fit 460px as tables and
  stay tabular.
- Tests: `tests/unit/kid2459-mobile-responsive.test.ts` rewritten — the two
  old scroll-box pins now assert the card pattern (no `overflow-x` in the
  phone block, no `.table-scroll` min-width, labeled cards at ≤1023px,
  attendance data-labels), plus a regression sweep asserting no
  `overflowX:` inline style remains anywhere in `app/` or `components/`.

## Branches / deploys

| Item | Value |
| --- | --- |
| Branch | `kid2565-responsive` → merged to `staging` (merge `d4b3a7f`, chips fix `bac1c31`) |
| Staging Worker | `kiddy-web-staging` |
| Final Worker version | `ec86c83a-1539-4956-8f35-f2ec3012b53f` (2026-12-09) |
| Previous version (pre-chips-fix) | `33269763-9497-4965-9f5f-077171aa1248` |
| URL | https://staging.kiddyapp.net |

Builds: `npx opennextjs-cloudflare build` exit 0 (Chatwoot values exported per
`docs/STAGING.md`), `https://staging.kiddyapp.net/login` → 200 before testing.

## Automated matrix (headless Chromium, real staged views, 2026-12-09)

Logged in as the owner fixture and the platform operator, set the viewport to
460 / 720 / 1023px, loaded every inventoried view, and asserted:
`document.scrollingElement.scrollWidth ≤ innerWidth` AND no element with a
computed horizontal scroll box or clipped overflow (inputs excluded — text
inputs have `overflow-x: auto` by default). Full JSON: `results.json`;
full-page screenshots in `shots/`.

| View | 460 | 720 | 1023 |
| --- | --- | --- | --- |
| portal/attendance (the reported view) | OK | OK | OK |
| portal/finance (12-col transactions) | OK | OK | OK |
| portal/account-billing | OK | OK | OK |
| portal/forms | OK | OK | OK |
| portal/report-center | OK | OK | OK |
| portal/staff | OK | OK | OK |
| portal/staff/hours | OK | OK | OK |
| portal/tags | OK | OK | OK |
| portal/enhancements | OK | OK | OK |
| portal/audit | OK | OK | OK |
| portal/children/[id] (profile + date chips) | OK (after chips fix) | OK | OK |
| portal/children/[id]/billing | OK | OK | OK |
| portal/consents/[id] | OK | OK | OK |
| platform (daycare list) | OK | — | OK |
| platform/pricing | OK | — | OK |
| platform/daycares/[id]/settings/invoices (10 cols) | OK | — | OK |
| platform/daycares/[id]/settings (bulk upload) | OK | — | OK |

One regression found and fixed during verification: the KID-2553
`.daily-date-nav-chips` strip was a nested horizontal swipe box at 460px;
it now wraps (`bac1c31`), redeployed, re-verified OK.

Unit tests: `kid2459-mobile-responsive.test.ts` 12/12 green on this branch.
Pre-existing on the base commit and unrelated (untouched i18n dictionaries):
`i18n.test.ts` "both locales expose the same leaf keys" fails on
`homework.errorScope` — reproduces without any KID-2565 change.

## Screenshots

`shots/attendance-460.png` is the fixed case matching the founder report:
each child is a stacked card with labeled rows and every action (Check in /
Check out, On bus, Arrived) fully visible and tappable at 460px with zero
horizontal scroll. `shots/attendance-1280-desktop.png` shows the desktop
table (Child/Room/Status/Bus/Checked in/Checked out/Actions) unchanged.

## Design notes

- Attendance cards below 1024px, including the 721–1023px sidebar gap. The
  plan sketched a condensed 7-column table for that gap; carding was chosen
  instead because seven columns in a ~500px pane still squeezes the action
  buttons and the card pattern is the same mechanism every other view uses.
  The desktop table (≥1024px) is unchanged.
- Unlabeled 2-column key/value tables (`staff/[id]`, `children/[id]`
  profile cards) keep plain table layout; they fit at 460px.

## Production cut (2026-12-09, founder-approved)

Founder signed off on the staging verification (confirmation interaction
`fd498baa-cf16-4fd8-adbd-9923e57adce3`, accepted 2026-12-09T14:04Z).

- Merge: `master` `f144a2a` + `staging` head `55ff499` → merge commit
  `97a6cc3` (no conflicts; master's only divergent commit was the KID-2564
  evidence doc). The cut also carries KID-2543 (`f05dbb8`), which was already
  part of the signed-off staging head. Master push = the cut.
- Deploy: `npx opennextjs-cloudflare build` (Chatwoot values exported per
  `docs/CHATWOOT_WIDGET.md`; CI SESSION_SECRET build placeholder — runtime
  uses the Worker secret), then
  `npx wrangler deploy --env="" --message KID-2565-production-cut-master-97a6cc3`.
  Production Worker `kiddy-web` version
  `98ea6681-e0ac-431b-aa39-647f5bff8dc9`. Bindings intact: HYPERDRIVE
  `731fb486…`, WORKER_SELF_REFERENCE `kiddy-web`, ASSETS.
- Live verification (2026-12-09T14:11Z): `https://kiddyapp.net/login` 200,
  `https://www.kiddyapp.net/login` 200; Chatwoot bundle smoke OK, exit 0
  (base URL + token inlined in `layout-634c3540d06baedc.js`); unauthenticated
  `POST /api/attendance/sweep` → 401 `{"ok":false}`; CSP (report-only),
  `X-Frame-Options: SAMEORIGIN` and HSTS present.
- The responsive behavior itself was verified with the full 17-view ×
  460/720/1023px matrix on staging (same bundle source `55ff499`); production
  serves the identical app code plus the docs-only evidence commits.
