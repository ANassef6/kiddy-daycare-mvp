# KID-2590 — production cut

Status: **shipped to production on 2026-12-17.** The founder accepted the
follow-up staging sign-off card `7802eeb7-b532-4204-820c-92adbc3f8125` at
2026-12-17T21:02:32Z. `staging` was merged into `master` and production is the
Cloudflare Worker `kiddy-web` behind `kiddyapp.net`. No database migration is
part of this change.

## What shipped

The full verification record is in [`README.md`](./README.md). In summary:

- **Bus transitions** (staff attendance roster): `On bus …`, `Arrived at
  daycare` and `Dropped off at home` update the bus cell, attendance status
  cells and row check-in/out control in place through `lib/bus-live.ts`; no
  `router.refresh()`, no `revalidatePath`, no navigation. The auto check-in/out
  side effect also emits the existing `CheckInLiveEvent` so the roster keeps
  its bus timestamp.
- **Newsfeed comments**: every feed (parent `/child/newsfeed`, staff
  `/portal/newsfeed`, child profile `/child/[id]`) shows comments beneath the
  post with a localized Hide/Show comments toggle; new comments append in
  place and clear the composer. `newsfeedForChild` returns comments and
  `comment_count` with the KID-2569 comments-off read gate intact.
- **Newsfeed likes and child status saves/deletes**: heart/count/likers and the
  staff daily status log update in place; refusal paths show localized EN/AR
  inline messages instead of `?likeError=` / `?commentError=` redirects.
- **Screen-activity audit**: attendance delete, daily report save, notifications
  read/read-all (bell badge too), incident acknowledgement, consent responses,
  parent form open/submit, newsfeed photo tags, form publish/share link,
  billing/supply/support/form-response status selects, and
  notification/parent/newsfeed/messenger settings saves now use inline mode.
  Server permission/policy/audit checks are unchanged; legacy non-inline
  callers keep redirects. Route-changing actions (date navigation, opening a
  thread, creating a new record that changes page context, uploads,
  login/logout) remain normal navigations.
- Regression tests: `tests/unit/kid2590-inline-interactions.test.tsx` (26
  tests), related 12-suite batch 125/125; tsc and eslint clean (pre-existing
  `<img>` warnings only).

## Cut

| Item | Value |
| --- | --- |
| Founder sign-off | `7802eeb7-b532-4204-820c-92adbc3f8125` accepted at 2026-12-17T21:02:32Z |
| Release PR | [#244](https://github.com/ANassef6/kiddy-daycare-mvp/pull/244) |
| Merge commit | `1c5c9e15ffc6f2bf06a2b3c2b129eeb713ebef53` |
| Merge method | merge commit into `master` |
| CI | Verify (`Test + build + wrangler dry-run`) and `audit` pass; the PR's `Deploy staging Worker` job was skipped |
| Build | `npx opennextjs-cloudflare build` exit 0 |
| Deploy | `npx wrangler deploy --env="" --message KID-2590-production-cut-master-1c5c9e1` |
| Deployed version | `e15ad0b0-8a4d-4e9d-a6d9-1d9d7cf33c0f` |
| Rollback target | `051a15a0-1dd1-449d-a8f4-5de2281010b0` (KID-2589 cut) |

The older `Deploy staging Worker` failure shown on the PR came from the
earlier staging push of the same commit (CI has no `CLOUDFLARE_API_TOKEN`);
staging was deployed manually and verified before this cut.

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
| `/portal/newsfeed`, `/child/newsfeed`, `/portal/attendance`, `/portal/children/layla?tab=daily`, `/portal/settings`, `/portal/forms`, `/portal/surveys`, `/child/layla` | `307 -> /login` (routes exist, auth gate intact) |
| Host headers | `server: cloudflare`, `x-opennext: 1`, HSTS present |
| CSP | `content-security-policy-report-only`, Chatwoot allowed |
| Chatwoot bundle smoke | OK — `verify-chatwoot-bundle.mjs https://kiddyapp.net` exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-455d7be2dfd64e51.js`; token checked |
| Served layout chunk | `/_next/static/chunks/app/layout-455d7be2dfd64e51.js`; SHA-256 `00618ac4f616ae2b11ad95defbadb547a47a3c1ad69c9c8eae231cbad58d33b7` matches the local build artifact |
| Chunk SHA-256 verification | 17 served page/layout chunks match the local `.open-next` build — [`prod-chunk-sha-verify.json`](./prod-chunk-sha-verify.json) |

### Served chunk SHA-256 verification (matches local `.open-next` artifact)

| Chunk | SHA-256 |
| --- | --- |
| `/_next/static/chunks/app/child/[id]/page-3728f7bfded525fe.js` | `3fcfc4af52b7ff3846488ac2c5ad6fd9898036dd05421beaffd50d0593a7f61b` |
| `/_next/static/chunks/app/child/consents/page-76389651a25b807c.js` | `a55de7c1162bb48acf1d6c9300ad20e8f2cfb00f0b5e92d124c6c5e9531b47f1` |
| `/_next/static/chunks/app/child/forms/page-eaec2ce3d1bbbdc5.js` | `751554a63d481befc22bfe2e22d2ab91ccc42e0b2f34724d62d99bd8d27b5fd0` |
| `/_next/static/chunks/app/child/incidents/page-e6305eb8272984d2.js` | `fe947b3ed8b1f28cc515d23117354f62e071016aebf69f4d4129689483e35db8` |
| `/_next/static/chunks/app/child/newsfeed/page-f9f5c117a17166ac.js` | `5915b0cb17f9a8c9b4fb9d0754fd332919b95caafa5e55471a71324c8f3329a7` |
| `/_next/static/chunks/app/child/notifications/page-42eedfc3050bfc64.js` | `cfb303ffc41a0844397fdcb112ac77dc7b0fb5976e98d1829e89c683bb62aaaf` |
| `/_next/static/chunks/app/child/settings/page-cf10dde57b034d2d.js` | `f62d645ab726e7a2f8f1b55a062fc4f57abb193b8e908b6d15333b5e5d4fc1be` |
| `/_next/static/chunks/app/portal/attendance/page-3c16da30231685bd.js` | `09f30ccc80fbe5c217d44a4a2175797b6d92855de5bc82928c3d39dd28ff30cb` |
| `/_next/static/chunks/app/portal/children/[id]/page-89764ecd9836bff8.js` | `09be5a1d902cfeb2ac4369ea01eec575bc70c3b1a3091052fa2a3b9687c6ce0f` |
| `/_next/static/chunks/app/portal/forms/page-78f5c4d0366aeedb.js` | `8dbdcdc3fe84e620ac2428ca144aa301f94f826f8c1ceea381e1d10eadc799a4` |
| `/_next/static/chunks/app/portal/newsfeed/page-8cb95d30fee61535.js` | `a6fc86d08748f46a31818c1c0cb256a27185f04600aa818421a3864e63d1c8c5` |
| `/_next/static/chunks/app/portal/notifications/page-42eedfc3050bfc64.js` | `cfb303ffc41a0844397fdcb112ac77dc7b0fb5976e98d1829e89c683bb62aaaf` |
| `/_next/static/chunks/app/portal/settings/page-7696658ab78a61e3.js` | `95ff0899bdf1679d5dd204f570d97e177c9224d4716b39fff72eb725954e71de` |
| `/_next/static/chunks/app/portal/supplies/page-fc7a09622d0fd413.js` | `29dbf713a6fd9e201dbd96ca61fc239169682458fd8c6dd1775a2b55752f5626` |
| `/_next/static/chunks/app/portal/support-inbox/page-b3bce1316da4e9d1.js` | `9e3c05ab5bae843cb0c6c5bacb01dcd15a7c09ffa4f60690b9d8eab69647416c` |
| `/_next/static/chunks/app/portal/surveys/page-0af5d93399b40610.js` | `1c83cbd65ffe4b129d132bd3e8fef11e04f10e287cb720060e21874fa6de1a64` |
| `/_next/static/chunks/app/layout-455d7be2dfd64e51.js` | `00618ac4f616ae2b11ad95defbadb547a47a3c1ad69c9c8eae231cbad58d33b7` |

## Rollback

```sh
npx wrangler rollback 051a15a0-1dd1-449d-a8f4-5de2281010b0 --name kiddy-web
```

No database rollback is needed: this change has no schema or data migration.
