# KID-2579 — production cut

Status: **shipped to production on 2026-12-14.** The founder accepted the
staging sign-off (interaction `6a42e585`, 2026-12-14T06:22:24Z), and `staging`
was merged into `master`. Production is the Cloudflare Worker `kiddy-web`
behind `kiddyapp.net`.

This cut promotes the whole `staging` head, so it ships KID-2579 (staff IDORs
F-1/F-2/F-3/F-4) and KID-2580 F-5 (settings-page save authorization), which was
already staged and staging-verified. No database migration is included: both
changes are action-code only.

## What shipped

| # | Item | Source |
| --- | --- | --- |
| 1 | F-1 `updateStaffInfoAction` tenant assert before read/write/role assignment | KID-2579 `d59f45e` |
| 2 | F-2 `logStaffStatusAction` tenant + self/admin scoping | KID-2579 `d59f45e` |
| 3 | F-3 staff schedule create/delete tenant asserts | KID-2579 `d59f45e` |
| 4 | F-4 staff photo tenant assert before `photoInstituteId` | KID-2579 `d59f45e` |
| 5 | F-5 grantable Settings pages save under their page key | KID-2580 `f9bcda2` |
| 6 | Audit events written under the caller's institute | KID-2579 |
| 7 | Replay suites: `kid2579-staff-tenant-idor.test.ts` (17), `kid2580-settings-save-authz.test.ts` (12) | KID-2579 / KID-2580 |

## Cut

| Item | Value |
| --- | --- |
| Release PR | [#232](https://github.com/ANassef6/kiddy-daycare-mvp/pull/232) |
| Merge commit | `09201f7` |
| Merge method | merge commit into `master` |
| CI | verify pass, audit pass (the separate "Deploy staging Worker" job failed only because CI has no `CLOUDFLARE_API_TOKEN`; staging was deployed manually and verified in the fix run) |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2579-production-cut-master-09201f7` |
| Deployed version | `c39caaa7-93dc-42e4-9276-0bbb1dc09726` (2026-12-14T06:38:21Z) |
| Rollback target | `5e6d2557-f6bc-403d-9559-b6aa3e48aba0` (KID-2576 cut, 2026-12-13T19:21:20Z) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — the existing public website-inbox token
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`

## Database

None. No new migration files and no schema change.

## Live production checks

| Check | Result |
| --- | --- |
| `/`, `/login`, `/features`, `/contact` | `200` |
| `/portal/children`, `/portal/attendance`, `/portal/staff/schedule`, `/portal/staff/roles`, `/portal/settings/parents` | `307 -> /login` (route exists, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1` |
| `permissions-policy` | `camera=(), microphone=(), geolocation=(self), payment=(), usb=(), interest-cohort=()` |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Served layout chunk | `layout-28c9a75e75798fb9.js` |
| Chatwoot bundle smoke | `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0 (base URL inlined, token checked) |
| Deployed server bundle | contains the KID-372 tenant-refusal guard used by the staff asserts |

## Rollback

```sh
npx wrangler rollback 5e6d2557-f6bc-403d-9559-b6aa3e48aba0 --name kiddy-web
```

The rollback restores the pre-cut Worker. No database step is needed.
