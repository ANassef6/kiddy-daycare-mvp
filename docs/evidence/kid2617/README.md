# KID-2617 — recurring Cloudflare 1102 on sunshine.kiddyapp.net (staging Worker)

Date: 2026-12-24 (UTC). Author: Cody.

Scope source: KID-215 founder report 2026-12-24T15:34Z (screenshot error 1102,
`sunshine.kiddyapp.net`). Since KID-2595, `sunshine.kiddyapp.net` serves the
staging Worker `kiddy-web-staging`, so all closed-track tester traffic shares
the same Workers Free CPU limits as staging.

## 1. Diagnosis re-validated on the current build

**Root cause is unchanged: Workers Free, not a code bug in a single route.**
The current build adds settings/roles and notification work, but every route
still stops at the Workers Free CPU ceiling under a sustained session.

Evidence checked 2026-12-24 before the mitigation deploy:

| Check | Result |
| --- | --- |
| Account subscriptions (Cloudflare API) | `Teams Free Base` + `R2 Paid` only; **no Workers Paid** |
| `kiddy-web-staging` script settings | no `limits` block / no `cpu_ms` override; observability on |
| Worker version before this change | `f5e8c50e-8860-48d1-a1c1-8ecbbb4dd0a9` (`KID-2621-staging-9716e25`) |
| `exceededCpu` events on 2026-12-24 to 16:15Z | **55** |
| Founder burst 13:58–14:16Z | **32** `exceededCpu` (HTTP 503) in 18 minutes |
| Routes in the founder burst | `/child/settings`, `/child`, `/child/notifications`, `/api/locale`, `/api/chatwoot/identity`, `/api/notifications/unread`, `/login`, `/portal/consents`, `/portal/learning`, `/manifest.webmanifest`, `/brand-icon.svg` |
| Logged CPU on failed requests | 9–50 ms, most at the 10 ms cap |
| 10-day analytics | 25 `exceededResources` on 2026-12-17; 55 on 2026-12-24; zero on 12-18..12-23 |

KID-2580's F-5 work is an authorization change only (granted-page saves); it
does not reduce per-request CPU. The new notification/category/push work and
KID-2608/2609/2611 are real traffic on staging, but the failing paths include
tiny ones (`/manifest.webmanifest`, `/brand-icon.svg`, `/api/locale`, `/login`),
so trimming one page alone cannot remove the plan-level ceiling.

### Reproduced before the mitigation

2026-12-24T15:46Z, staging session for `founder.parent@staging.kiddy.test`,
warmed once, then **40 requests with 20 concurrent workers** (alternating
`GET /child` and `GET /child/settings`):

- **11 / 40 failed with HTTP 503 (Cloudflare 1102) = 27.5%**
- Workers Logs for 15:45–15:48Z: 12 `exceededCpu` events, 11 HTTP 503s
- Successful latency p50 ~1.95 s, max ~7.1 s

## 2. Code-level mitigations deployed (staging)

Commit: `d8bfd61` (`KID-2617: trim per-request CPU with request memo, hot
tenant cache and sweep throttle`), on `staging`; Worker version
`75fae305-c265-4392-ba66-4a758e4e787a`, deploy message
`KID-2617-staging-d8bfd61`, deployed 2026-12-24T16:12:01Z.

What changed (no schema change, no production data touched):

1. **Per-request memo (`lib/request-memo.ts`, wired in `worker.ts`)** — one
   `AsyncLocalStorage` map per Worker invocation. Session-token HMAC verify,
   `getAccount`/`accountProfile`, institute/subdomain lookups, tenancy
   resolution, family access, unread count, withdrawal check, i18n contexts,
   center schedule and the tenant decision are resolved once per request
   instead of once per layout + metadata + page + helper. Any database write
   (`queryRun` with `rowCount > 0`, committed transaction) evicts the memo, so
   read-after-write stays fresh. Outside Workerd requests (tests/Node/Vercel)
   the memo is inactive.
2. **Short isolate TTL cache (`lib/hot-cache.ts`, 30 s)** — `institute` rows
   and `subdomain -> institute id` mappings (including negative hits) skip the
   repeated DB round trips on warm isolates. All owning write paths
   (`updateInstitute`, `setInstituteSubdomain`, `setInstituteActive`,
   `seedInstitute`) invalidate the affected keys; the cache is disabled in
   tests.
3. **Withdrawal sweep throttled (`lib/require.ts`)** — the two-UPDATE last-date
   sweep now runs at most once per 60 s per isolate on Workers instead of on
   every authenticated navigation. The per-account `isAccountAccessWithdrawn`
   check still runs on every request, so withdrawn access remains immediate.
4. **Duplicate title/branding lookup removed (`lib/theme.ts`)** —
   `brandNameForTitle` reuses `getBranding` (host/session rule identical) so
   metadata and the root layout share the already-cached resolution.
5. **`/api/locale` uses locale-only lookup (`lib/i18n-session.ts`)** — drops
   the tenant-timezone + institute queries the LocaleGuard response never uses.
6. **Manifest and fallback icon cacheable** — `Cache-Control: public,
   max-age=300, s-maxage=300, stale-while-revalidate=3600` (5-minute window,
   same as `/api/branding`), keeping repeat PWA asset fetches off the Worker.

Unit/regression coverage: `tests/unit/kid2617-request-cpu-mitigations.test.ts`
(8 tests: memo dedupe/serial/concurrent/reject eviction/invalidation, hot-cache
TTL/prefix invalidation/disabled-in-tests, and write-evicts-memo integration).
Targeted run including KID-2457/683/216/256 suites: **39/39 pass**.
`npx tsc --noEmit` and `npm run lint` (standard Chatwoot build env) exit 0.
The full suite still has pre-existing failures on `origin/staging`
(`kid246-account-billing` 1 and `kid2553-daily-tab-unified` 19); the same
failures reproduce on a clean `origin/staging` worktree.

## 3. Measured result after the deploy

Live smoke:

- `https://staging.kiddyapp.net/login` → 200; `https://sunshine.kiddyapp.net/login` → 200
- Sunshine manifest still returns `Sunshine Daycare` and the new public cache header
- `/.well-known/assetlinks.json` untouched (no domain/route change)
- `node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net` → OK

Controlled load (same script as the before run; 2026-12-24T16:12:34–16:12:50Z,
version `75fae305`, **two rounds × 40 = 80 requests**, 20 concurrent, same
warm session and same `/child` + `/child/settings` mix):

- **0 / 80 failures; 80/80 HTTP 200**
- latency p50 ~1.8 s, max ~6.6 s
- Workers Observability 16:12:01–16:16:15Z (post-deploy): **304 events,
  0 `exceededCpu`, 0 HTTP 503** (the only 404 is a normal missing path; 274 ok,
  27 log-only/none, 3 canceled)

Comparison: **before 11/40 (27.5%) 1102 → after 0/80 (0%)** in the same
controlled burst. The mitigations materially cut the failure rate, but they do
not remove the Free-plan ceiling under sustained multi-tester load; the
definitive fix remains Workers Paid.

## 4. Founder decision requested: Workers Paid

No Cloudflare plan change was made from this side. The standing recommendation
from KID-2508 / KID-2580 remains the definitive fix, and is now more important
because testers share the staging Worker:

**Exact founder click-list (manual billing step):**

1. Open
   `https://dash.cloudflare.com/85c675833ff17bc65e8b5b5ae43455cd/workers-and-pages`
2. Click **Plans**.
3. Select **Workers Paid** ($5/month) and complete checkout.
4. Optional check: open **kiddy-web-staging → Settings → CPU Limits** and
   confirm there is no 10 ms override.
5. Reply **done** on KID-215 (or answer the decision card on KID-2617).

If the reply is **done**, follow-up: add explicit `limits.cpu_ms` (e.g.
`30000`) to `wrangler.jsonc`, redeploy staging first, verify zero `exceededCpu`
under a sustained tester/load run, then cut production after founder sign-off.
If the reply is **keep free**, no plan/config change; record accepted risk and
keep these mitigations. Interim message to the founder: 1102s during testing
are this known Worker CPU limit, **not data loss**; retries succeed.

Relay to KID-215 is handled by the courier issue created from KID-2617
(same pattern as KID-2581).

## 5. Founder decision: Keep Workers Free (2026-12-24T19:45:24Z)

The founder answered decision card `ce2fb4b6-03cc-47d2-aa3a-af51393c98ba`
on KID-2617 with **Keep Workers Free**.

- **No plan or config change:** account `85c675833ff17bc65e8b5b5ae43455cd` is
  still `Teams Free Base` + `R2 Paid` only; `kiddy-web-staging` still has no
  `limits` / `cpu_ms` override. Production was not touched.
- **Accepted risk:** the Workers Free resource ceiling stays. Transient
  Cloudflare 1102 / HTTP 503 pages can still occur under concurrent tester
  load. They are this known limit, **not data loss**, and retries succeed.
- **Mitigations stay deployed:** the current staging deployment at the time of
  the decision is `KID-2619-staging-505fd45` (version
  `cd5f45c6-9ede-4be2-bfad-e598185d4044`, 2026-12-24T16:49:21Z), which includes
  the KID-2617 commit `8779c76` (request memo, 30 s hot cache, throttled
  withdrawal sweep, lean locale/branding lookups, cacheable manifest/icon).
- **Residual frequency (Cloudflare GraphQL `workersInvocationsAdaptive`,
  `kiddy-web-staging`, 16:12:01Z–20:00:00Z):** 2,236 invocations, **16
  `exceededResources` (0.7%)** — 1 in 16:12–16:15Z and 15 in 16:15–16:30Z,
  then **0 in 16:30–20:00Z (1,864 invocations)**. For comparison: 55
  `exceededCpu` events on the day before the deploy (32 in the 13:58–14:16Z
  founder burst); controlled burst went from 11/40 failed (27.5%) before to
  0/80 failed after.
- **Revisit trigger:** reopen if 1102 frequency rises with more tester traffic
  or a sustained multi-tester run produces frequent failures. The option
  remains Workers Paid ($5/month) plus an explicit `limits.cpu_ms` and a
  staging-first verification.

Relay of this decision to KID-215 is handled by courier KID-2627.
