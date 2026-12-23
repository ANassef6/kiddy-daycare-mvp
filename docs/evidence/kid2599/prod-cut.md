# KID-2599 — production cut

Status: **shipped to production on 2026-12-23.** The founder signed off on
staging via KID-215 (comment `a9731c76-1b02-4ddc-bf4a-5a55729eb57a`,
2026-12-23T13:39Z: "Awesome, that worked. push to production"), relayed on
KID-2599 (comment `196c687b-4216-456e-8f0b-c8a133d77b61`). `staging` was merged
into `master` and production is the Cloudflare Worker `kiddy-web` behind
`kiddyapp.net`. No database migration is part of this change.

## What shipped

- **`/platform` daycare rows** (`app/platform/page.tsx`): for linkable daycares
  the primary row action is the audited `enterDaycareAsAdminAction` form
  rendered as `btn btn-primary` **Enter as admin**. The KID-230 public URL is
  demoted to a secondary small **Public site ↗** link (`target="_blank"`).
  Unlinkable rows keep the no-prefix/apex-missing hint. KID-236 semantics are
  unchanged: single-use grant minted on `/platform`, consumed on the tenant
  host, host-only operator-view cookie, audit rows and refusal paths.
- **`lib/i18n.ts`**: added `platform.publicSite` in EN ("Public site") and AR
  ("الموقع العام"); `platform.openDaycare` kept; both dictionaries stay
  key-aligned.
- **KID-2595 follow-through** in the same staging batch: `lib/subdomain.ts`
  reserves the `staging` host for staging's apex config and
  `docs/STAGING.md` / `docs/evidence/kid2595/` record it. No production
  behavior change (production apex has no `staging` daycare prefix).
- **Tests**: `tests/unit/kid2599-platform-primary-enter.test.tsx` (4 tests),
  updated `tests/unit/kid230-platform-open-links.test.ts`; KID-2599 + KID-230 +
  KID-236 pass 38/38; staging platform/i18n batch 89/89; platform render batch
  56/56.

The staging signed-in superadmin verification and screenshots are in
[`README.md`](./README.md) and
[`staging-verification.json`](./staging-verification.json).

## Cut

| Item | Value |
| --- | --- |
| Founder sign-off | KID-215 comment `a9731c76-1b02-4ddc-bf4a-5a55729eb57a` at 2026-12-23T13:39Z |
| Release PR | [#248](https://github.com/ANassef6/kiddy-daycare-mvp/pull/248) |
| Staging head | `a0dc1e1f6f9a7ab0b004d51101b809087a85c6ec` |
| Merge commit | `101e94df32b7c59e403ce09ee7aeca478d8a327e` (merged 2026-12-23T13:53:42Z) |
| Merge method | merge commit into `master` |
| CI (PR #248) | `Test + build + wrangler dry-run` pass; `audit` pass; `Deploy staging Worker` skipped on the PR run (the older staging-push job fails in CI because CI has no `CLOUDFLARE_API_TOKEN`; staging was deployed manually and verified before sign-off) |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2599-production-cut-master-101e94d` |
| Deployed version | `09086e63-a31e-44cf-9df4-232c27ac4a0d` |
| Rollback target | `a60a3483-711c-4826-88c5-5f1a2c8f094c` (KID-2591 cut) |

### Build inputs

- `NEXT_PUBLIC_SITE_URL=https://kiddyapp.net`
- `NEXT_PUBLIC_SUPABASE_URL=https://sfetmfmtoubtdyyeyudd.supabase.co`
- `PUBLIC_APEX_DOMAIN=kiddyapp.net`
- `KIDDY_CSP_MODE=report-only`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — existing public binding (not recorded)
- `SESSION_SECRET` — throwaway build-only value; the Worker keeps its runtime
  secret

## Live production verification

Raw results: [`prod-verification.json`](./prod-verification.json) (all 15
checks pass; 12/12 served chunks match the local `.open-next` build).

| Check | Result |
| --- | --- |
| `/`, `https://kiddyapp.net/login`, `https://www.kiddyapp.net/login` | `200` |
| `/platform`, `/portal/dashboard`, `/portal/attendance`, `/child/layla` | `307 -> https://kiddyapp.net/login` (routes exist, auth gate intact) |
| `https://sunshine.kiddyapp.net/`, `/login`, `/.well-known/assetlinks.json` | `200` |
| `https://sunshine.kiddyapp.net/portal/dashboard` | `307 -> https://sunshine.kiddyapp.net/login` |
| Host headers | `server: cloudflare`, `x-opennext: 1`, HSTS `max-age=2592000` |
| CSP | `content-security-policy-report-only` present; enforce header absent; Chatwoot origin allowed |
| Chatwoot bundle smoke | OK — `scripts/verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` inlined in `/app/layout-60166a4ef4996361.js`; token checked |
| Served layout chunk | `/_next/static/chunks/app/layout-60166a4ef4996361.js` matches the local build artifact |
| Served platform page chunk | `/_next/static/chunks/app/platform/page-2e89e1d433125fc4.js`; SHA-256 `e1c71c29f4f8346b952d39ae45989fb372e6c961f3e9eef8f4d214ed37c321fe`, matches the local build artifact |
| Chunk SHA-256 verification | 12/12 chunks referenced by `/` + `/login` plus the platform page/layout chunks match the local `.open-next` build |

### Deployed Worker script

`GET /accounts/.../workers/scripts/kiddy-web` returned 42,961,535 bytes,
SHA-256 `1a3077cf20861eec66d672fe44cb49b538b06ca7847167fa01880a8e81ddc4af`.
The deployed script contains the KID-2599 labels and keys:

| String | Occurrences |
| --- | --- |
| `Enter as admin` | 14 |
| `Public site` | 6 |
| `publicSite` | 14 |
| `openDaycare` | 12 |

### Signed-in superadmin verification caveat

This run has no production platform-operator credential (the granted Paperclip
bindings are the demo Sunshine staff/parent pairs, Cloudflare, Chatwoot and
Supabase). The signed-in superadmin browser walkthrough was therefore executed
on staging at the identical code revision (`a0dc1e1`, verified in
[`README.md`](./README.md): primary click lands at
`https://sunshine.kiddyapp.net/portal/dashboard` with banner "Viewing Sunshine
Daycare as platform operator", secondary link opens the Sunshine public site),
and production serves the exact same built chunks (12/12 SHA-256 match,
including the platform page chunk) with the new labels confirmed in the
deployed Worker script. No production data or credentials were read or
modified for this verification.

## Rollback

```sh
npx wrangler rollback a60a3483-711c-4826-88c5-5f1a2c8f094c --name kiddy-web
```

No database rollback is needed: this change has no schema or data migration.
