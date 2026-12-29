# KID-2586 — production cut

Status: **shipped to production on 2026-12-16.** The founder accepted the
staging test interaction `145ed387` at 2026-12-16T09:58:19Z ("Approve
production cut"), and `staging` was merged into `master`. Production is the
Cloudflare Worker `kiddy-web` behind `kiddyapp.net`.

## What shipped

- `components/PortalSidebar.tsx`: assemble the Tools group when
  `adminNav || customPages` so a custom role granted Tools pages sees the group;
  the existing `customPages` filter keeps only granted items, drops the group
  when none are granted, and re-points the header to the first granted item.
- **Account billing** and **Enhancements requests** stay behind the exact
  `role === "owner"` gate and never appear for custom roles.
- Built-in owner/admin and no-role staff navigation is unchanged.
- No database migration, no permission-matrix change, no server-guard change.
- Regression suite: `tests/unit/kid2586-tools-group.test.tsx` (8 tests) plus
  the related sidebar/permission suites.

## Cut

| Item | Value |
| --- | --- |
| Release PR | [#236](https://github.com/ANassef6/kiddy-daycare-mvp/pull/236) |
| Merge commit | `0e0f45ccf12ba6662732f267368a3c07dac6ecf6` |
| Merge method | merge commit into `master` |
| CI | verify pass, audit pass |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2586-production-cut-master-0e0f45c` |
| Deployed version | `aedbd4cd-4f4a-4082-90fc-cf40a0c79aad` |
| Rollback target | `d4da644c-1c2b-4bee-ad15-570f45f60599` (KID-2585 cut) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — the existing public website-inbox token (not recorded)
- `SESSION_SECRET` — throwaway build-only value; the Worker keeps its runtime secret

## Database

None. No new migration files and no schema change.

## Live production checks

| Check | Result |
| --- | --- |
| `/`, `/login`, `https://www.kiddyapp.net/login` | `200` |
| `/portal/report-center`, `/portal/tags`, `/portal/forms`, `/portal/surveys`, `/portal/performance`, `/portal/finance` | `307 -> /login` (routes exist, auth gate intact) |
| `/portal/account-billing`, `/portal/enhancements` | `307 -> /login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1` |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Chatwoot bundle smoke | OK — `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` in `/_next/static/chunks/app/layout-f7b406de30e4eedf.js`, token checked |
| Served portal layout chunk | `/_next/static/chunks/app/portal/layout-5b24346c31fecd6f.js`; SHA-256 `ebc76735773175935f243e6543cb47f307eca1279c5c26929920cdfee723f615` matches the local build artifact |
| Deployed Tools group code | served chunk assembles the group under `if(r||t)` (`adminNav || customPages`), pushes Account billing / Enhancements only for `"owner"===a`, and lists the six grantable Tools items |

## Rollback

```sh
npx wrangler rollback d4da644c-1c2b-4bee-ad15-570f45f60599 --name kiddy-web
```

No database step is needed.
