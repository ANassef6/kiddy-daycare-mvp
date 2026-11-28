# KID-2532 — Dim the on-bus buttons when the child is checked in/out

Status: **shipped on staging, founder-verified, and cut to production.**

Source: founder request (comment 48186200, KID-215 conversation) and approved
plan revision `9d1d5079` (founder clarification Option A: dim only the two
"On bus" buttons). Issue KID-2532.

## What shipped

On the staff attendance roster (`app/portal/attendance/page.tsx` →
`components/BusStatusButtons.tsx`), each row now passes the child's attendance
state (`last_event`) into `BusStatusButtons` as `lastEvent`. The on-bus button
is dimmed (existing disabled/ghost treatment plus `opacity: 0.4`) and disabled
when the ride is moot:

| Button | Dimmed when | Untouched otherwise |
| --- | --- | --- |
| **On bus (to daycare)** (morning, `dayCount < 2`) | child already checked in (`last_event === "in"`) | not yet checked in |
| **On bus (home)** (afternoon, `dayCount >= 2`) | child already checked out (`last_event === "out"`) | not yet checked out |

- The off-bus buttons ("Arrived at daycare" / "Dropped off at home") are never
  dimmed — explicit Option A constraint.
- UI affordance only: no server/API change, no migration; the server already
  rejects invalid transitions.
- EN + AR labels unchanged.

## Commits and deploys

### Staging

| Item | Value |
| --- | --- |
| PR | #190 (`kid2532-bus-dim`, commit `ee77673` on `staging`) |
| Merge commit | `146b629` |
| URL | https://staging.kiddyapp.net |
| CI | audit pass; Test + build + wrangler dry-run pass |
| Founder verification | confirmation interaction `f3f27aaa-ae71-4ec2-8e97-cb700ea79d8b` accepted 2026-11-28T20:39:56Z ("Confirmed on staging — cut to production") |

### Production

| Item | Value |
| --- | --- |
| PR | #191 (`kid2532-prod-cut`, cherry-picked `ee77673` onto `master` as `550704d`) |
| Merge commit | `792aad5` |
| Worker | `kiddy-web` |
| Hosts | `kiddyapp.net`, `www.kiddyapp.net`, `sunshine.kiddyapp.net` |
| Deployed version | `7d717048-26b6-46b4-8785-207cee4ed0d9` |
| Deploy message | `KID-2532-production-cut-master-792aad5` |
| Previous version (rollback) | `5784184d-0765-4e37-9b16-392ac0672719` (KID-2531 cut) |

Build/deploy:

```sh
SESSION_SECRET=cloudflare-verify-build-placeholder-0a1b2c3d4e5f6071 \
  npx opennextjs-cloudflare build
npx wrangler deploy --message "KID-2532-production-cut-master-792aad5"
```

(Build uses the CI placeholder `SESSION_SECRET`; the real secret is a Worker
secret. Same build inputs as the CI "Test + build + wrangler dry-run" job.)

Staging and production had diverged, so the production cut cherry-picks the
single feature commit rather than merging `staging` (same pattern as the
KID-2531 cut).

## Automated checks

| Check | Result |
| --- | --- |
| `npx vitest run tests/unit/kid2532-bus-button-dim.test.tsx` | 4/4 pass (both dim states, both normal states) |
| Regressions `kid2448-bus-cycle`, `kid2496-attendance-render`, `kid2504-badge-render` | 18/18 pass (staging tree), 22/22 incl. new suite on the prod tree |
| `npx tsc --noEmit` | clean on both trees |
| GitHub CI PR #190 / #191 | audit pass; Test + build + wrangler dry-run pass |
| `npx opennextjs-cloudflare build` | green on the prod tree |
| Post-deploy smoke | `https://kiddyapp.net/` 200, `/login` 200, `/portal/attendance` auth-gated 307 |

## Rollback

```sh
npx wrangler rollback 5784184d-0765-4e37-9b16-392ac0672719
```
