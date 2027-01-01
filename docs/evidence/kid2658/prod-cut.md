# KID-2658 — production cut

Status: **shipped to production on 2027-01-01.** The founder signed off on the
staging fix via the KID-2658 confirmation interaction
(`8b14c1b7-6794-4f3a-b4ef-02f95f4dc7c0`, accepted 2027-01-01T15:16:48Z).
`staging` was merged into `master` and production is the Cloudflare Worker
`kiddy-web` behind `kiddyapp.net`. No database migration is part of this
change.

## What shipped

The KID-2658 fix plus the whole staging batch accumulated since the last
production cut (KID-2599, PR #248, 2026-12-23):

- **KID-2658** — `app/portal/learning/activities/page.tsx`: Recent media rows
  are resolved through `signedUrlsForRefs()` before render (same pattern as
  child profile media, KID-2487). Private R2 refs (KID-2453) no longer render
  as broken image tiles with dead links; legacy public URLs pass through; an
  unsignable row is skipped instead of rendering a broken tile. Tile
  `<img src>` and the wrapping `<Link href>` both use the signed URL. Video
  tiles keep the intentional gray placeholder (no thumbnails exist). Unused
  `activities.recentNewsfeed` / `noPostsYet` / `admin` i18n keys removed
  (`lib/i18n.ts`). Sibling-surface audit found no other raw-ref renderers;
  `MediaDownloadAll` already receives pre-signed URLs.
- **KID-2642** — owner-only expense ledger and monthly net-profit view
  (`netProfit` present in the deployed script, 13 occurrences).
- **KID-2650** — parent child-photo and payment-proof uploads ride the shared
  media pipeline; MediaUploadForm re-encodes proofs as WebP on the device
  (`paymentProof` 116, `childPhoto` 10 occurrences in the deployed script).
- **KID-2651** — parent daily report shows the selected day's check-in/out
  ledger (`checkInOut` 25 occurrences in the deployed script).

The staging browser verification for KID-2658 (signed URLs on tiles, HTTP 200
`image/webp` media responses, working tile links, zero broken-image icons) is
on the KID-2658 issue with the screenshot attachment
(`6575f020-1565-4c3a-a2a0-5e723ae2b5b4`).

## Cut

| Item | Value |
| --- | --- |
| Founder sign-off | KID-2658 confirmation `8b14c1b7-6794-4f3a-b4ef-02f95f4dc7c0` accepted at 2027-01-01T15:16:48Z |
| Release PR | [#275](https://github.com/ANassef6/kiddy-daycare-mvp/pull/275) |
| Staging head | `3fb9d7f394beb8a81990e27e16e10b3bfedb0ca0` |
| Merge commit | `af3a1b0` (merged 2027-01-01T15:26Z) |
| Merge method | merge commit into `master` |
| CI (PR #275) | `Test + build + wrangler dry-run` pass; `audit` pass; `Deploy staging Worker` skipped on the PR run (staging deploys trigger on staging pushes, not PR runs) |
| Build | `npx opennextjs-cloudflare build` exit 0 from `af3a1b0` |
| Deploy | `npx wrangler deploy --env="" --message KID-2658-production-cut-master-af3a1b0` |
| Deployed version | `cbb96de4-0cc1-4f87-b19b-598954e57c04` |
| Rollback target | `09086e63-a31e-44cf-9df4-232c27ac4a0d` (KID-2599 cut) — superseded by any later prod deploy of this Worker; verify with `wrangler versions list` before rolling back |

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

Raw results: [`prod-verification.json`](./prod-verification.json); 11/11
served chunks referenced by `/` and `/login` match the local `af3a1b0` build
by SHA-256.

| Check | Result |
| --- | --- |
| `/`, `https://kiddyapp.net/login`, `https://www.kiddyapp.net/login` | `200` |
| `/platform`, `/portal/dashboard`, `/portal/learning/activities`, `/portal/attendance` | `307 -> https://kiddyapp.net/login` (routes exist, auth gate intact) |
| `https://sunshine.kiddyapp.net/`, `/login`, `/.well-known/assetlinks.json` | `200` |
| `https://sunshine.kiddyapp.net/portal/dashboard` | `307 -> https://sunshine.kiddyapp.net/login` |
| Host headers | `server: cloudflare`, `x-opennext: 1`, HSTS `max-age=2592000` |
| CSP | `content-security-policy-report-only` present; enforce header absent; Chatwoot origin allowed; R2 presign origin `85c675833ff17bc65e8b5b5ae43455cd.r2.cloudflarestorage.com` allowed in `img-src`/`media-src`/`connect-src` (required for the KID-2658 signed media URLs and KID-2607 direct uploads) |
| Chatwoot bundle smoke | OK — `scripts/verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; inlined in `/_next/static/chunks/app/layout-901335d37a023dd9.js` |
| Served chunk SHA-256 verification | 11/11 chunks referenced by `/` + `/login` match the local `.open-next` build for `af3a1b0` |
| Deployed Worker script | `GET /accounts/.../workers/scripts/kiddy-web` returned 43,474,953 bytes, SHA-256 `00938ded925a7f14bb96ae489e5ce10dc4243ab21f179ddf144263f87b28f803` |
| KID-2658 markers in deployed script | `activities.recentNewsfeed`: **0** occurrences (i18n key removed by this cut); `activities.recentMedia`: 2 occurrences |
| Staging batch markers in deployed script | `netProfit` 13, `paymentProof` 116, `childPhoto` 10, `checkInOut` 25 |

### Signed-in staff verification caveat

This run has no production staff credential (the granted Paperclip bindings
are the demo Sunshine staff/parent pairs, Cloudflare, Chatwoot and Supabase).
The signed-in Activities-page walkthrough was therefore executed on staging at
the identical code revision (`3fb9d7f`, screenshot on the KID-2658 issue:
tiles render real photos with zero broken-image icons and tile links open the
signed media), and production serves the exact same built code (11/11 chunk
SHA-256 match; `recentNewsfeed` key absent from the deployed Worker script).
Production media URLs are per-session signed and short-lived, so they are not
probeable without a session by design. No production data or credentials were
read or modified for this verification.

## Rollback

```sh
npx wrangler versions list --name kiddy-web   # confirm the KID-2599 version id first
npx wrangler rollback <version-id> --name kiddy-web
```

No database rollback is needed: this change has no schema or data migration.
