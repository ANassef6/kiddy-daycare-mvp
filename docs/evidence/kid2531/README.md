# KID-2531 — P1 fixes from the KID-2528 QA regression

Status: **fixed on staging, verified, and cut to production.** Founder testers
validate on production.

Source: QA regression on KID-2528 (verdict FAIL, 2 × P1), issue KID-2531,
source conversation KID-215. Production impact: yes; both defects blocked
sign-off.

## What shipped

| Item | Fix |
| --- | --- |
| **D1** | `addStaffAction` maps the staff row role to the portal account role (`admin` → `admin`), so every `isAdminRole(session.role)` gate and the staff check-in/out fan-out see the admin. `updateStaffInfo` moves the linked `account.role` when a staff role changes, and does not rewrite it when an edit posts the unchanged role. |
| **D2** | `/child/newsfeed` classifies the stored media REF with `attachmentKind(mediaRefName(...))` (same helper as the staff feed) and renders `<video controls>` for video posts. Images keep the inline `<img>`; other files render a link. |
| **D3** | Ported `caf3bdc` to staging: `Permissions-Policy` now serves `geolocation=(self)` so the geofence can be founder-validated on staging. Production already had it. |
| **D5** | Upload progress copy is split by media kind: “Uploading photo…”, “Uploading video…”, “Uploading file…” (EN + AR). |

## Commits and deploys

### Staging

| Item | Value |
| --- | --- |
| PR | #187 (`kid2531-p1-fixes`) |
| Merge commit | `9ade39e` |
| Worker | `kiddy-web-staging` |
| URL | https://staging.kiddyapp.net |
| Deployed version | `6515737f-ce26-4bb6-be1e-ea7ce5dd36bb` |
| Previous version (rollback) | `be821ede-0cac-411e-90c7-2e92294eebae` |
| Pre-task version | `9e081270-7a40-41b1-88f5-e95e4c6736fd` |
| Deploy message | `KID-2531-p1-fixes-staging-9ade39e` |

Build/deploy:

```sh
npx opennextjs-cloudflare build
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=\
  postgres://user:password@localhost:5432/postgres \
  npx wrangler deploy --env staging
```

### Production

| Item | Value |
| --- | --- |
| PR | #188 (`kid2531-prod-cut`, cherry-picked `346f4af` onto `master`) |
| Merge commit | `5bbc85c` |
| Worker | `kiddy-web` |
| Hosts | `kiddyapp.net`, `www.kiddyapp.net`, `sunshine.kiddyapp.net` |
| Deployed version | `5784184d-0765-4e37-9b16-392ac0672719` |
| Previous version (rollback) | `987e8d3c-549e-4aee-a3cc-0dee03347d02` |
| Pre-KID-2527 rollback | `5a6b5576-c58d-42d7-9a44-1f703f82d273` |
| Deploy message | `KID-2531-production-cut-master-5bbc85c` |

D3 was already on `master`; the production cut carries D1, D2 and D5.

## Automated checks

Run on the production tree (`1a2f03a`, same tree as merge `5bbc85c`):

| Check | Result |
| --- | --- |
| `npx vitest run tests/unit/kid2531-p1-fixes.test.tsx tests/unit/kid495-temp-password.test.ts tests/unit/kid2502-staff-checkin-notifications.test.ts tests/unit/kid2509-direct-video-upload.test.ts tests/unit/kid1178-security-headers-csp.test.ts` | 5 files / 46 tests pass |
| `npx tsc --noEmit` | clean |
| `next lint` on changed files | only the pre-existing `<img>` warning |
| GitHub CI PR #187 / #188 | audit pass; Test + build + wrangler dry-run pass |
| `npx opennextjs-cloudflare build` | green on both trees |

The new `tests/unit/kid2531-p1-fixes.test.tsx` pins:

1. a UI-created admin gets `account.role = admin`, passes `isAdminRole`, and
   receives a `staff_checkin` notification;
2. a carer still gets a plain `staff` account;
3. a staff-role edit moves the linked account, and an unchanged role does not;
4. a parent sees `<video controls>` for a video post and `<img>` for a photo;
5. EN/AR upload copy selects photo/video/file by media kind.

Pre-existing suite issues not touched by this cut: `i18n.test.ts` reports the
EN/AR `homework.errorScope` mismatch, and `kid368` still expects the pre-KID-2487
`0 likes · 0 comments` markup.

## Live staging verification

Fixture accounts from `docs/STAGING.md`.

### D1 — UI-created admin

Created `kid2531.admin@staging.kiddy.test` through the real `addStaffAction`
form (role `admin`), then signed in through `/api/mobile/login`:

| Check | Result |
| --- | --- |
| Login response `account.role` | `admin` |
| `/portal/staff/schedule` | `200` (no redirect to the dashboard) |
| `/portal/staff/hours` | `200` |
| `/portal/rooms/<id>` | `200`; “Add photo” / file input rendered |
| `/portal/newsfeed` | `200`; picker prop `role = "admin"` (Everyone channel) |
| Staff check-in by the owner for `Nour Teacher` | `/portal/notifications` shows **Staff check-in: Nour Teacher** with the KID-2531 note |

### D2 — parent video post

Uploaded a 574,823-byte MP4 through the real newsfeed action as the owner,
targeted at the centre, then loaded `/child/newsfeed` as the linked parent
`founder.parent@staging.kiddy.test`:

| Check | Result |
| --- | --- |
| Parent newsfeed markup | `<video src="…" controls playsInline preload="metadata">` |
| Video URL | signed `kiddy-media-staging` R2 GET URL |
| `GET` with `Range: bytes=0-1023` | `206 Partial Content`, `Content-Type: video/mp4` |
| `Content-Range` | `bytes 0-1023/574823` (full uploaded byte length) |

### D3 — staging geolocation policy

`https://staging.kiddyapp.net/login` response header:

```
permissions-policy: camera=(), microphone=(), geolocation=(self), payment=(), usb=(), interest-cohort=()
```

## Production health checks (2026-11-28 ~14:42 UTC)

| Check | Result |
| --- | --- |
| `https://kiddyapp.net/` | `200` |
| `https://www.kiddyapp.net/` | `200` |
| `https://sunshine.kiddyapp.net/` | `200` |
| `/<host>/login` | `200` on all three; `x-opennext: 1`; `geolocation=(self)` |
| `/portal/dashboard`, `/child`, `/platform` | `307` → `/login` |
| `/api/mobile/login` with a bad credential | `401` JSON |
| `/api/attendance/sweep` without the secret | `401` |

Vercel remains the frozen rollback target; no Vercel alias or DNS change was
made.

## Rollback

If a regression appears, roll the Worker back to the recorded version:

```sh
# staging
npx wrangler rollback be821ede-0cac-411e-90c7-2e92294eebae --env staging

# production
npx wrangler rollback 987e8d3c-549e-4aee-a3cc-0dee03347d02
```

No database migration was added by this cut.

## Sign-off

Founder testers can validate on production:

1. Create a staff member with the **Admin** role, give them a login, and sign in
   as that admin. Schedule, hours, the “Everyone” recipients channel, room
   photo controls, and staff check-in notifications must all work.
2. Post a video from the staff newsfeed to a family, then open the parent
   newsfeed. The video must render with controls and play.
