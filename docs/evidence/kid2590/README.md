# KID-2590 — no-reload interactions, round 2: newsfeed like/comment + child status log

Date: 2026-12-17. Author: Cody.

Follow-up to KID-2589. The founder asked for the same no-reload treatment on
the remaining redirect-based interactions: newsfeed likes, newsfeed comments
and child status saves/deletes. All three actions still ended with
`redirect(...)`, so every tap reloaded the whole page and lost the scroll
position.

## Fix

Commit `92f06ed` (`kid2590-inline-interactions`, pushed to `staging`).

### Newsfeed like (parent `/child/newsfeed`, staff `/portal/newsfeed`, child profile feed)

- `lib/actions.ts` `toggleLikeAction`: client buttons send `inline=1`. A
  successful inline call returns `{ ok, postId, liked, like_count, likers }`
  (likers read through the existing `listPostLikers` query) instead of
  redirecting; a refusal returns `{ ok: false, error: "forbidden" }`. The
  KID-2535 visibility gate, KID-112 family gate and KID-477 audit row are
  unchanged, and legacy callers without `inline=1` keep the old redirect.
- `components/NewsfeedLikeButton.tsx`: heart state flips optimistically and
  emits a `NewsfeedLikeEvent` on `lib/newsfeed-live.ts`; the server result
  reconciles state/likers and a refusal reverts the optimistic state and shows
  a localized inline message.
- `components/NewsfeedEngagement.tsx` (`NewsfeedLikersLive`): the like count
  and tappable likers disclosure follow the live event; the child profile feed
  reuses `NewsfeedLikersLive` for its liker list.

### Newsfeed comment

- `lib/actions.ts` `commentAction`: client composers send `inline=1`. Success
  returns `{ ok, postId, comment: { id, full_name, body, created_at } }`
  after the audit write; comments-off returns `{ ok: false, error: "closed" }`
  and visibility/write refusals return `{ ok: false, error: "forbidden" }`.
  The KID-2569 comments-off gate and KID-2535 visibility gate are unchanged.
- `components/NewsfeedEngagement.tsx`: on success the new comment appends
  under the post in place, the comment count increments and the controlled
  composer clears; refusals render localized inline messages instead of
  navigating to `?commentError=`.

### Child status save/delete (staff daily page)

- `lib/actions.ts` `saveChildStatusAction` and `deleteChildStatusAction`:
  client panel sends `inline=1`. Save returns
  `{ ok, entry: { id, kind, value, note, recorded_by_name, recorded_at, canDelete } }`
  or `{ ok: false, error: <existing guard code> }`; delete returns
  `{ ok, deletedId }` or `{ ok: false, error: "delete_forbidden" | "invalid" }`.
  Scope checks, KID-2454 sleep/duplicate/attendance guards, KID-2549 delete
  permission ladder and audit rows are unchanged; legacy callers keep the
  redirect, including date navigation which remains a normal navigation.
- `components/ChildStatusLog.tsx`: owns the status log list state; chip saves
  prepend the returned entry, delete removes the row and shows the inline
  deleted notice, and guard/refusal errors show localized inline messages.
  Chips/delete buttons keep their pending-disabled state.

### Localization

New EN/AR keys: `newsfeed.likeErrorForbidden`,
`newsfeed.commentErrorForbidden`, `profile.statusInvalidError`. Existing
guard error keys (`profile.statusSleepStateError`, `statusNoSleepError`,
`statusDuplicateError`, `statusNotCheckedInError`, `statusCheckedOutError`,
`statusDeleteForbiddenError`, `newsfeed.commentsDisabled`) are used for the
remaining inline refusal paths. No database migration is part of this change.

## Regression tests

`tests/unit/kid2590-inline-interactions.test.tsx` (13 tests):

- inline like returns liked/count/likers and writes the like + audit rows;
  undo returns the empty liker state; an invisible post returns
  `{ ok: false, error: "forbidden" }` and writes nothing;
- inline comment returns the new comment and writes the comment + audit rows;
  comments-off returns `closed`; an invisible post returns `forbidden`; both
  write nothing;
- inline status save returns the new entry; sleep-state and duplicate guards
  return the existing error codes and write nothing; inline delete removes the
  row and writes the audit row; a teacher deleting another actor's entry gets
  `delete_forbidden` inline;
- renders the newsfeed client controls and status log panel, proves the client
  components request `inline=1` with no `router.refresh`/`window.location`/
  `revalidatePath`, and confirms every EN/AR refusal key is present.

## Local checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` on all changed source/test files | exit 0 (4 pre-existing `<img>` warnings) |
| `npx vitest run tests/unit/kid2590-inline-interactions.test.tsx` | 13/13 pass |
| `npx vitest run tests/unit/kid2535-authz-hardening.test.ts tests/unit/kid2454-child-status-guards.test.tsx tests/unit/kid2487-newsfeed-likes-tags.test.ts tests/unit/kid2569-communication-settings.test.ts tests/unit/kid2589-inline-interactions.test.tsx tests/unit/i18n.test.ts tests/unit/i18n-page-coverage.test.ts` | 72/72 pass |
| `npx vitest run tests/unit/kid2498-children-status-filter.test.ts tests/unit/kid472-daily-report-date-nav.test.tsx tests/unit/kid472-newsfeed-batching.test.ts tests/unit/kid2413-qa-bugs.test.tsx` | 33/33 pass |
| `npx opennextjs-cloudflare build` | exit 0 |

Pre-existing unrelated baseline failures observed locally and also present
without this change: `kid2549-status-log-delete.test.tsx` and
`kid2553-daily-tab-unified.test.tsx` fail on `account-role-not-assignable:
carer` from the KID-2566 role merge (same baseline recorded in KID-2589).

### Build inputs (staging)

- `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
- `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` — from the existing public binding (not recorded)
- `KIDDY_CSP_MODE=enforce`
- `SESSION_SECRET` — build-only placeholder; the Worker keeps its runtime secret

## Staging deploy

| Item | Value |
| --- | --- |
| Branch | `kid2590-inline-interactions`; `staging` head `92f06ed` |
| Worker | `kiddy-web-staging` |
| Deployed version | `cab050cc-98cb-4541-a529-21a980ee9c09` |
| Deploy message | `KID-2590-staging-92f06ed` |
| Canonical URL | https://staging.kiddyapp.net |
| `GET /login` | HTTP 200 |
| `GET /portal/newsfeed` (signed out) | 307 -> `/login` |
| `GET /child/newsfeed` (signed out) | 307 -> `/login` |
| Chatwoot bundle smoke | OK — exit 0; `https://chatwoot.kiddyapp.net` inlined in `/_next/static/chunks/app/layout-1fda6f61d4aa4b25.js`; token checked |

### Served chunk SHA-256 verification (matches local `.open-next` artifact)

| Chunk | SHA-256 |
| --- | --- |
| `app/portal/newsfeed/page-aa173b3410acbcc6.js` | `2884aa39d4c8a1a598df892f62452fcb1f7ea6195a78f0cff74184d0c911b6d2` |
| `app/child/newsfeed/page-421ccac725a9cb45.js` | `a8476e889e76120a6d8432dccc68e62b22e4785f4f0ed922189383b1dfae171b` |
| `app/portal/children/[id]/page-d289e9965e5191d2.js` | `3c090873a40dc878d7d11d3000ffb58b9c61bf9fdfa44e8ea7adc355ee384bd1` |
| `app/child/[id]/page-69c7ce209258abe2.js` | `676f9a7b8be160301d9b1fa1a2c71cd0e763102506f0f80c9fe04d65500414c6` |
| `app/layout-1fda6f61d4aa4b25.js` | `1962abb8e69b3eaa30df867d82533089cc1ff5cc29bba8ad3e2cdf343c0d9098` |

## Browser verification (staging.kiddyapp.net)

Headless Chromium via Playwright, logged in as the staging Founder Test
Daycare owner and parent fixtures. Each step set a unique `window` sentinel,
captured `performance.timeOrigin` and a `load` event listener before the
click, and compared `window.scrollY` after the action. A true no-reload result
requires the sentinel, time origin and zero load events to survive the click.
Raw results are in [`browser-verification.json`](./browser-verification.json).

| Flow | Result | Evidence |
| --- | --- | --- |
| Staff `/portal/newsfeed` like on a lower production-size feed card (scrollY 7931) | no reload; `♡ -> ♥`, `0 likes -> 1 likes`; unlike restores `♡` / `0 likes`; scrollY 7931 -> 7931 | [`staff-newsfeed-inline-desktop.png`](./staff-newsfeed-inline-desktop.png) |
| Staff `/portal/newsfeed` comment | no reload; comment appended under the post, count `4 -> 5`, composer cleared; scrollY 7931 -> 7931; URL stays `/portal/newsfeed` (no `?commentError=`) | same screenshot |
| Parent `/child/newsfeed` like | no reload; `♡ -> ♥`, `0 likes -> 1 likes`; unlike restores; scrollY 885 -> 885 | [`parent-newsfeed-inline-desktop.png`](./parent-newsfeed-inline-desktop.png) |
| Parent `/child/newsfeed` comment | no reload; comment appended, count `2 -> 3`, composer cleared; scrollY 885 -> 885; no `?commentError=` | same screenshot |
| `/portal/children/<Layla>?tab=daily` status chip save | no reload; entries `0 -> 1`; new Mood/Happy entry visible; empty state replaced; scrollY 703 -> 703 | [`status-inline-save-desktop.png`](./status-inline-save-desktop.png) |
| Status duplicate refusal | no reload; inline alert `That entry was not logged: it repeats the last entry within 60 seconds.`; entries stay 1; scrollY 703 -> 703; no `?error=` URL | [`status-inline-error-desktop.png`](./status-inline-error-desktop.png) |
| Status delete | no reload; confirmation accepted; entries `1 -> 0`; inline notice `Status entry deleted.`; empty state returns; scrollY unchanged; no `?deleted=` URL | [`status-inline-delete-desktop.png`](./status-inline-delete-desktop.png) |

Across the recorded run: **0 console errors, 0 page errors, 0 non-2xx/4xx/5xx
responses.** The test comment texts remain on the two staging QA posts; the
test status entry was deleted and Layla's checked-in/out state was restored.

## Founder test and production cut

Staging verification is complete and the founder sign-off card is pending.
Production cut (merge `staging` into `master`, Chatwoot bundle smoke and
SHA-verified chunks) will be recorded in `prod-cut.md` after founder sign-off.
No database migration is part of this change.
