# KID-2589 — production cut

Status: **shipped to production on 2026-12-17.** The founder accepted the
staging sign-off card `aa775a46-2aff-4a1b-8814-0446eb15e0ca` at
2026-12-17T10:51:21Z. `staging` was merged into `master` and production is the
Cloudflare Worker `kiddy-web` behind `kiddyapp.net`. No database migration is
part of this change.

## What shipped

- **Surveys** (`/portal/surveys`): **View responses** toggles the responses
  panel inline directly below the clicked survey card through client state;
  one panel open at a time, the same button or **Clear** collapses it,
  `?view=<id>` updates with `history.replaceState`, and deep links start that
  card expanded with the KID-2588 `id="responses-panel"` anchor and
  `scroll-margin-top: 16px` kept.
- **Smart forms** (`/portal/forms`): **View submissions** and the
  submissions-count badge expand the submission funnel inline under the
  clicked table row; Inquiries form titles expand the funnel under the clicked
  inquiry row. No funnel navigation links remain.
- **Check-in/out**: client controls send `inline=1`; `checkInOutAction`
  returns `{ ok, childId, type, recordedAt, wasUpdate, override, overrideBy }`
  instead of redirecting. The button, attendance badge, checked-in/out times,
  stale bus badge, roster bus cell and on-bus button dim state update in place
  through the client event. Refusals keep the existing localized `{ error }`
  messages; legacy callers still redirect.
- Regression tests: `tests/unit/kid2589-inline-interactions.test.tsx` (9
  tests), updated `kid2587-view-responses` and `kid2588-scroll-responses`
  suites; `i18n` key `common.loadFailed` in EN and AR.

## Cut

| Item | Value |
| --- | --- |
| Founder sign-off | `aa775a46-2aff-4a1b-8814-0446eb15e0ca` accepted at 2026-12-17T10:51:21Z |
| Release PR | [#242](https://github.com/ANassef6/kiddy-daycare-mvp/pull/242) |
| Merge commit | `f7dc694c4f4f08b0126b7ee0fe9b8b53a4c0cfa3` |
| Merge method | merge commit into `master` |
| CI | Test + build + wrangler dry-run pass, audit pass |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2589-production-cut-master-f7dc694` |
| Deployed version | `051a15a0-1dd1-449d-a8f4-5de2281010b0` |
| Rollback target | `310f0d70-1ced-4150-8fcc-ebe18212287f` (KID-2588 cut) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — the existing public website-inbox token
  (not recorded)
- `SESSION_SECRET` — throwaway build-only value; the Worker keeps its runtime
  secret

## Live production checks

| Check | Result |
| --- | --- |
| `/`, `https://kiddyapp.net/login`, `https://www.kiddyapp.net/login` | `200` |
| `/portal/surveys`, `/portal/forms`, `/portal/attendance`, `/child/layla` | `307 -> /login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1`, HSTS present |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Chatwoot bundle smoke | OK — `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-43cc4f4aff7cf5c0.js`; token checked |
| Served layout chunk | `/_next/static/chunks/app/layout-43cc4f4aff7cf5c0.js`; SHA-256 `faba804cc481748da58e15e636661825aca6af562550264caf648e49048421dd` matches the local build artifact |

### Served chunk SHA-256 verification (matches local `.open-next` artifact)

| Chunk | SHA-256 |
| --- | --- |
| `app/portal/surveys/page-89310cee1ac8bcda.js` | `1238fc246ec69c85576dd0370b9ba5b52824f1fcc3c58cfcf0569d8cb57e806a` |
| `app/portal/forms/page-d538cec4f556d2dc.js` | `d8e08caeb4d94ea568b5e3604ce65357790f6e3c28c6f69e4a1024e515199f5e` |
| `app/child/[id]/page-35957cca09438283.js` | `249107cf733634f2851fca8a971e02c59d26d6c4e83d1321f579be5b2d96e7c0` |
| `app/portal/attendance/page-feddd7508d57fc09.js` | `d20c4b4c3f64e1fb84ed760332ecc1fb66b1d05029673a5412a323da648c3212` |
| `app/layout-43cc4f4aff7cf5c0.js` | `faba804cc481748da58e15e636661825aca6af562550264caf648e49048421dd` |

## Rollback

```sh
npx wrangler rollback 310f0d70-1ced-4150-8fcc-ebe18212287f --name kiddy-web
```

No database rollback is needed: this change has no schema or data migration.
