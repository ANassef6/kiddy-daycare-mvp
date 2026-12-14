# KID-2585 — production cut

Status: **shipped to production on 2026-12-14.** Founder direction
(KID-215, 2026-12-14T17:52Z) pre-authorized the staging + production cut;
staging was verified EN + AR, desktop + mobile, then merged into `master`.
Production is the Cloudflare Worker `kiddy-web` behind `kiddyapp.net`.

## What shipped

- Removed the `Center` section caption from the Settings sidebar group in
  `components/PortalSidebar.tsx`: `General`, `Opening`, `Closings` and
  `Parents` render directly under `Settings`.
- Retained the `Communication` section heading for `Newsfeed posts` and
  `Messenger`, and kept every item and href unchanged.
- No database migration and no auth/gating change.

## Cut

| Item | Value |
| --- | --- |
| Release PR | [#234](https://github.com/ANassef6/kiddy-daycare-mvp/pull/234) |
| Merge commit | `b10dd4d` |
| Merge method | merge commit into `master` |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2585-production-cut-master-b10dd4d` |
| Deployed version | `d4da644c-1c2b-4bee-ad15-570f45f60599` |
| Rollback target | `c39caaa7-93dc-42e4-9276-0bbb1dc09726` (KID-2579 cut) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — the existing public website-inbox token (not recorded)

## Live production checks

| Check | Result |
| --- | --- |
| `/`, `/login` | 200 |
| `/portal/settings`, `/portal/settings/opening`, `/portal/settings/closings`, `/portal/settings/parents`, `/portal/settings/newsfeed`, `/portal/settings/messenger` | 307 → `/login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1` |
| Chatwoot bundle smoke | OK — base URL inlined in `/_next/static/chunks/app/layout-47be4746f1e5f9a1.js`, token checked |
| Served portal layout chunk | `/_next/static/chunks/app/portal/layout-9ce7195ed2a1fafd.js`; SHA-256 matches the local build artifact (`12e1c919...`) |
| Deployed portal-nav code | Settings group pushes its six items directly with `section: n("nav.settingsCommunication")` on Newsfeed/Messenger; no `nav.center` reference in the served chunk |

## Rollback

```sh
npx wrangler rollback c39caaa7-93dc-42e4-9276-0bbb1dc09726 --name kiddy-web
```

No database step is needed.
