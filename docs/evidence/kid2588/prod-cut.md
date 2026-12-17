# KID-2588 — production cut

Status: **shipped to production on 2026-12-17.** The founder accepted the
staging sign-off card `fd01fd20-5341-4557-81c0-272b82201227` at
2026-12-17T09:20:24Z. `staging` was merged into `master` and production is the
Cloudflare Worker `kiddy-web` behind `kiddyapp.net`. No database migration is
part of this change.

## What shipped

- `/portal/surveys`: the responses panel carries `id="responses-panel"` with
  `scroll-margin-top: 16px`; **View responses** links go to
  `/portal/surveys?view=<id>#responses-panel`; a "Viewing responses: <title>"
  bar with a Clear link renders above the created-surveys list.
- `/portal/forms`: the submissions funnel wrapper carries
  `id="responses-panel"` with `scroll-margin-top: 16px`; the submissions-count
  badge, **View submissions** button and Inquiries title links include
  `#responses-panel`.
- Localized `surveysAdmin.viewingResponses` key in EN and AR.
- Regression tests: `tests/unit/kid2588-scroll-responses.test.tsx` (4 tests)
  and the updated `tests/unit/kid2587-view-responses.test.tsx`.

## Cut

| Item | Value |
| --- | --- |
| Release PR | [#240](https://github.com/ANassef6/kiddy-daycare-mvp/pull/240) |
| Merge commit | `1e5ebbfc5823f43a9473a87dc05512101c1bf76a` |
| Merge method | merge commit into `master` |
| CI | Test + build + wrangler dry-run pass, audit pass |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2588-production-cut-master-1e5ebbf` |
| Deployed version | `310f0d70-1ced-4150-8fcc-ebe18212287f` |
| Rollback target | `c7fa41f6-87ff-41df-a106-44cba18e4868` (KID-2587 cut) |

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
| `/portal/surveys`, `/portal/forms` | `307 -> /login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1` |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Chatwoot bundle smoke | OK — `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-03a2b2de0cef5c3e.js`; token checked |
| Served surveys page chunk | `/_next/static/chunks/app/portal/surveys/page-2ea351c056632f26.js`; SHA-256 `3de5f5fb8cf37b8efc49912100b5f880509899aae2ad81228c27709ebd8b1f62` matches the local build artifact |
| Served portal layout chunk | `/_next/static/chunks/app/portal/layout-57ccf75ffbed656a.js`; SHA-256 `73fb899a29ce041c3dbffb9693ee6797cd7a2380f31c37401d1530f623bbc7fd` matches the local build artifact |

## Rollback

```sh
npx wrangler rollback c7fa41f6-87ff-41df-a106-44cba18e4868 --name kiddy-web
```

No database rollback is needed: this change has no schema or data migration.
