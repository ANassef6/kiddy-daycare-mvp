# KID-2591 — production cut

Status: **shipped to production on 2026-12-18.** Founder direction (KID-215,
2026-12-18 07:09Z + 07:20Z) asked for an immediate production push with
automated staging verification only (no founder staging gate). Production is
the Cloudflare Worker `kiddy-web` behind `kiddyapp.net`.

## What shipped

- Removed the `Communication` section caption from the Settings sidebar group
  in `components/PortalSidebar.tsx`: `General`, `Opening`, `Closings`,
  `Parents`, `Newsfeed posts` and `Messenger` render directly under **Settings**
  in that order, with every href unchanged.
- Removed the unused `nav.settingsCommunication` key from the EN and AR
  dictionaries.
- Pages, routes, permissions and custom-role grants are unchanged.
- No database migration and no auth/gating change.

## Cut

| Item | Value |
| --- | --- |
| Founder direction | KID-215 chat 2026-12-18 07:09Z + 07:20Z (immediate production push) |
| Release PR | [#246](https://github.com/ANassef6/kiddy-daycare-mvp/pull/246) |
| Merge commit | `51a018a` |
| Merge method | merge commit into `master` |
| CI | Verify (`Test + build + wrangler dry-run`) and `audit` pass; the PR's `Deploy staging Worker` job failed on the earlier staging push because CI has no `CLOUDFLARE_API_TOKEN` (same known issue as KID-2590) and was skipped on the evidence commit |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2591-production-cut-master-51a018a` |
| Deployed version | `a60a3483-711c-4826-88c5-5f1a2c8f094c` |
| Rollback target | `e15ad0b0-8a4d-4e9d-a6d9-1d9d7cf33c0f` (KID-2590 cut) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — the existing public website-inbox token (not recorded)
- `SESSION_SECRET` — throwaway build-only value; the Worker keeps its runtime secret

## Live production checks

| Check | Result |
| --- | --- |
| `/`, `https://kiddyapp.net/login`, `https://www.kiddyapp.net/login` | `200` |
| `/portal/settings`, `/portal/settings/opening`, `/portal/settings/closings`, `/portal/settings/parents`, `/portal/settings/newsfeed`, `/portal/settings/messenger` | `307 -> /login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1`, HSTS present |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Chatwoot bundle smoke | OK — `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-a8a3ab6d3c8c2bae.js`; token checked |
| Served portal layout chunk | `/_next/static/chunks/app/portal/layout-6e4f79de9e70b888.js`; SHA-256 `e31aabb04311f9679e37e0152cc3991b89ec8ddd7feba932908be8717d22ecb9` matches the local build artifact; contains `settingsNewsfeed` / `settingsMessenger` and the six Settings hrefs; no `settingsCommunication` key |
| Chunk SHA-256 verification | all 134 served page/layout chunks in `/_next/static/chunks/app/**` match the local `.open-next` build — [`prod-chunk-sha-verify.json`](./prod-chunk-sha-verify.json) |

### Key served chunk SHA-256 values (match local build)

| Chunk | SHA-256 |
| --- | --- |
| `/_next/static/chunks/app/layout-a8a3ab6d3c8c2bae.js` | `1fa213157b5388190bf8c2464945a726f2fdd823902de7f9a5715436d25b0d4c` |
| `/_next/static/chunks/app/portal/layout-6e4f79de9e70b888.js` | `e31aabb04311f9679e37e0152cc3991b89ec8ddd7feba932908be8717d22ecb9` |
| `/_next/static/chunks/app/portal/settings/page-d4e13e41defe72a0.js` | `13c043245a1acfbe721b561edda0bcad39b2f7a8e0cbf0a59f3a768cae16aa03` |
| `/_next/static/chunks/app/portal/settings/opening/page-c59f2003abea66fe.js` | `93652ca442fea0bd0b0cc80382c1b370e8926e490747326582ad1aa7fc14f414` |
| `/_next/static/chunks/app/portal/settings/closings/page-a9fb1b2ba6454628.js` | `335d27c01022ffa0620e6007a0413839e7f317bd9779a6d7591c5f60500cbf1f` |
| `/_next/static/chunks/app/portal/settings/parents/page-f527c0a1e8f074c3.js` | `7667533890681a668ff56b2db926d7f9ed1d178a7d05258ac3501157a3c7ae46` |
| `/_next/static/chunks/app/portal/settings/newsfeed/page-f527c0a1e8f074c3.js` | `7667533890681a668ff56b2db926d7f9ed1d178a7d05258ac3501157a3c7ae46` |
| `/_next/static/chunks/app/portal/settings/messenger/page-1fac50b7ba0b1bbc.js` | `df20293f45a0b5f2f039f8ec558337cd2b7867db6153148b2f2d8660af6df65e` |

## Rollback

```sh
npx wrangler rollback e15ad0b0-8a4d-4e9d-a6d9-1d9d7cf33c0f --name kiddy-web
```

No database rollback is needed: this change has no schema or data migration.
