# KID-2620 — long-text clamp with See more on newsfeed and activities

Date: 2026-12-24. Source: KID-215 founder report on staging: long newsfeed
posts and activity text consumed most of the screen.

## Fix (commit `827b1b8`, on `staging`)

- `lib/text-clamp.ts`: shared display limit (`LONG_TEXT_DISPLAY_LIMIT = 200`
  characters) and `clampLongText()`. Text at or under the limit is returned
  untouched; longer text is cut at a word boundary (when one exists in the
  last 40% of the limit) and ends with `…`.
- `components/ExpandableText.tsx`: client disclosure that renders the
  clamped text plus a `See more` button, expands in place to the full text,
  and collapses back to the clamp with `See less`. It exposes
  `aria-expanded` and renders no control at all for short text.
- `lib/i18n.ts`: key-aligned `common.seeMore` / `common.seeLess` in EN and AR
  (`See more` / `See less`, `عرض المزيد` / `عرض أقل`).
- Applied to newsfeed posts (portal `/portal/newsfeed`, parent
  `/child/newsfeed`, child profile newsfeed), activities recent posts and
  event summaries (`/portal/learning/activities`), events and calendar
  descriptions, homework instructions, and observation bodies.
- Activities no longer hard-slices post bodies at 120 characters without an
  expansion control; all surfaces share the same component and limit.

## Automated checks

- `npx vitest run tests/unit/kid2620-long-text-truncation.test.tsx`:
  **12/12 pass** (clamp helper EN/AR, short text unaffected, expanded and
  collapsed markup, dictionary key parity, live page rendering).
- `npx opennextjs-cloudflare build`: exit 0.
- Deployed to staging: `kiddy-web-staging` version
  `ddfcdcab-c146-45f8-9728-77841e07591f`, message
  `KID-2620-staging-827b1b8`. KID-2621 then deployed on top at
  `f5e8c50e-8860-48d1-a1c1-8ecbbb4dd0a9` (`KID-2621-staging-9716e25`), which
  includes `827b1b8`; that was the live version during the verification below.

## Live staging verification (2026-12-24)

Chromium headless via Playwright against `https://staging.kiddyapp.net`, with
`founder.owner@staging.kiddy.test` and `founder.parent@staging.kiddy.test`.
Full machine-readable results: `verification.json` (**29/29 pass**).

- Created an over-limit post (`KID-2620 LONG EN …`, >500 chars) and a short
  post (`KID-2620 SHORT EN …`) as owner.
- **Owner EN `/portal/newsfeed`**: long post shows clamped text ending in `…`
  with `See more` and `aria-expanded="false"`; the unique tail
  `EN-TAIL-MARKER-2620` is absent before expansion. Clicking `See more`
  reveals the full text with `See less` and `aria-expanded="true"`;
  clicking `See less` restores the clamp. The short post shows its full text
  and no toggle.
- **Owner AR `/portal/newsfeed`**: clamped text shows `عرض المزيد`; expanding
  reveals the full text and `عرض أقل`; collapse restores the clamp.
- **Parent EN `/child/newsfeed`** (390×844 viewport): long post clamps with
  `See more`, expands to full text, collapses back; short post has no toggle.
- **Parent AR `/child/newsfeed`**: `عرض المزيد` clamps, expands to full text
  with `عرض أقل`, and collapses back.
- **Activities `/portal/learning/activities`**: EN long post clamps with
  `See more`, expands and collapses; short post unaffected. AR shows
  `عرض المزيد`, expands to full text with `عرض أقل`.

Account languages were restored to English after the Arabic checks.
