# KID-2649 — staging `/platform` ↔ `/login` redirect loop

Date: 2026-12-29. Author: Mika.

Founder report (KID-215, 2026-12-29T17:53Z): opening
`https://staging.kiddyapp.net/platform` ping-pongs between `/platform` and
`/login` without loading the page.

## Root cause

Asymmetric redirect pair:

1. `app/platform/layout.tsx` guard: a platform session must also pass the
   `PLATFORM_ADMIN_EMAIL` allowlist, else `redirect("/login")`.
2. `app/login/page.tsx` resume path (KID-2444): ANY valid session is sent to
   `homeForRole(role)`; `lib/auth.ts` maps the internal `platform` role to
   `/platform` without re-checking the allowlist.

A platform-role session whose email fails the allowlist bounces forever:
`/platform → /login → /platform → …`

**Runtime env was NOT the cause.** A temporary GitHub Actions diagnostic
(workflow dispatch, secret NAMES only, no values) confirmed that
`PLATFORM_ADMIN_EMAIL`, `PLATFORM_OPERATOR_PASSWORD` and `SESSION_SECRET` are
all still bound on the `kiddy-web-staging` Worker, and the KID-2603 rotation
was verified end-to-end on 2026-12-23. The most likely trigger is the
founder's stale 30-day platform session from before the 2026-12-23
credential rotation (its email `founder.superadmin@staging.kiddy.test` is no
longer allowlisted and its account row was deleted) — but the fix makes ANY
failing-allowlist platform session harmless instead of a loop.

## Fix (PR #264, merged to staging, deployed via the KID-2630 pipeline)

- `app/login/page.tsx` resume path applies the same guard as the platform
  layout: platform role + failing allowlist now renders the login form with
  an i18n'd notice (EN + AR, `login.operatorNotAllowed`) instead of
  redirecting.
- `lib/actions.ts` `loginAction` (both GoTrue and app-verify paths): a fresh
  sign-in whose account is platform-role but not on the allowlist returns the
  notice instead of minting a redirect to `/platform`.
- Regression tests in `tests/unit/kid2649-login-operator-loop.test.tsx`:
  platform session + failing allowlist → form renders, no redirect; platform
  session + allowlisted email → `/platform`; loginAction blocked/allowed
  paths; allowlist fallback pinned. Updated `kid2444` platform-resume test to
  set `PLATFORM_ADMIN_EMAIL`. Fixed the stale `next/headers` mock in `kid239`
  (pre-existing failure on staging tip since KID-2444).

## Live verification (against the deployed staging Worker, 2026-12-29 ~19:45Z)

Scripted the browser's exact RSC server-action POST for `loginAction` and ran
the flow headlessly (no browser binary available in the sandbox — used the
Next runtime's own `encodeReply`):

| Check | Result |
| --- | --- |
| `POST` login with the current staging operator credentials (docs/STAGING.md) | `303`, `kiddy_sess` minted, action redirect target `/platform` |
| `GET /platform` with the operator session | `200`, 203 KB, daycare-list markup present (`platform-session.html`) |
| `GET /login` while signed in as operator | `307 → /platform` (allowlisted resume works, no loop) |
| Login attempt with an empty password | `200` error state, no session; `GET /platform` → `307 → /login` (guard intact) |
| Anonymous `GET /platform` | `307 → /login`; `GET /login` renders the form |
| Tenant surface spot-check | `https://sunshine.kiddyapp.net/login` → `200` |

CI: `Cloudflare Workers verify` run 52590384111 green on merge (verify +
staging deploy), re-verified live after the concurrent PR #266 deploy.

## Constraints kept

- Staging only; no production change.
- No secret values printed, stored in board comments, or sent to third-party
  services; operator credentials remain per `docs/STAGING.md`.
- The temporary diagnostic workflow was removed from `master` and the branch
  after use.
