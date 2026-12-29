# KID-2536 — F-05 CSP enforcement rollout (staging)

Status: **staging enforces the CSP** (Worker version `5617c246-677a-4aa6-8b62-d9e45960ca75`, branch commit `ab9ae75`). Production enforcement is **not deployed** — it stays behind a separate board approval cut.

## Why this change

The F-05 finding was that staging/production shipped a Report-Only CSP with `unsafe-inline`, so it could not stop script injection. The rollout direction (founder delegation on KID-215, 2026-12-01) is: scan the collected violation reports, fix any recurring first-party/edge violation before flipping, enforce on staging, run the full AR/EN regression pass, and keep `report-uri` in enforce mode. `unsafe-inline` stays for this rollout; nonce-based CSP is a separate, larger task.

## 1. Violation scan (7-day window, Workers Observability)

The collector logs one bounded line per report (`fmt: "KID-1178/F-03 csp-violation"`) and also emits one invocation log per POST. I queried Cloudflare Workers Observability (`POST /accounts/{id}/workers/observability/telemetry/query`, `view: events`) filtered by `$metadata.service` and `$metadata.trigger = "POST /api/csp-report"`, then grouped the parsed `source` objects. Aggregated output is committed as [`violation-scan.json`](./violation-scan.json).

| Environment | Report POSTs | Violation lines | Recurring classes |
| --- | ---: | ---: | --- |
| Production (`kiddy-web`, sunshine/apex) | 49 | 46 | `script-src-elem` → `static.cloudflareinsights.com` (25); `img-src` → `sfetmfmtoubtdyyeyudd.supabase.co` branding images (21) |
| Staging (`kiddy-web-staging`) | 130 | 120 | `script-src-elem` → `static.cloudflareinsights.com` (66); `img-src`/`media-src` → `pjubkhhuccoqboypgpty.supabase.co` signed media (34/15); `img-src` → `r2-private` raw refs (5) |

Both recurring classes were policy gaps, not app-code regressions:

1. **Supabase storage was missing from the baked policy.** The Workers build carries `NEXT_PUBLIC_SUPABASE_URL` only as a runtime secret, so the build-time CSP never included the project origin. The wildcard pair was also nested inside `if (supabase)`, so it was skipped too. Every branding image, child/staff photo, message attachment and newsfeed photo/video therefore reported a violation on normal authenticated pages. Fixed in `next.config.mjs:156-175`: the `https://*.supabase.co`/`.in` (and `wss:` connect) wildcards are now unconditional; the exact project origin is still added when the build knows it.
2. **Cloudflare Web Analytics is injected by the zone edge.** `static.cloudflareinsights.com/beacon.min.js` was blocked as `script-src-elem` on every page. Fixed in `next.config.mjs:180-185`: allow the beacon script and its RUM endpoint `https://cloudflareinsights.com`.

The `r2-private` reports are raw storage refs rendered as `<img src="r2-private:…">` (a pre-existing app rendering fallback, e.g. when signing returns null) — the browser cannot load that scheme whether or not CSP enforces, so it is not a CSP breaker. Not touched here; worth a separate cleanup ticket.

## 2. Policy change

`next.config.mjs` still ships `script-src 'self' 'unsafe-inline'` and `style-src 'self' 'unsafe-inline'` per the rollout scope guard. Everything else is unchanged (`object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`, Chatwoot/R2/FCM origins, `report-uri /api/csp-report`). Staging's deploy workflow now sets `KIDDY_CSP_MODE: enforce` (`.github/workflows/cloudflare-verify.yml:72`). The enforcement switch is still build-time, so rollback is: set it back to `report-only` and rebuild/redeploy.

The served staging header is in [`staging-header.txt`](./staging-header.txt):

```
content-security-policy: default-src 'self'; script-src 'self' 'unsafe-inline'
  https://static.cloudflareinsights.com https://chatwoot.kiddyapp.net; ...
  img-src 'self' data: blob: https://*.supabase.co https://*.supabase.in
  https://chatwoot.kiddyapp.net https://85c675833ff17bc65e8b5b5ae43455cd.r2.cloudflarestorage.com;
  ... report-uri /api/csp-report
```

Unit tests: `tests/unit/kid1178-security-headers-csp.test.ts` → **15/15 passed**; `tsc --noEmit` clean.

## 3. Staging regression pass (real Chromium, enforcing header)

Logged in with the staging fixtures; every page load recorded `securitypolicyviolation` events, console refusals, page errors and non-2xx responses. Raw sanitized output is in [`verification.json`](./verification.json); screenshots are under `screenshots/`.

| Surface | Pages | CSP violations | Notes |
| --- | ---: | ---: | --- |
| Owner portal | 14 | **0** | dashboard, children, newsfeed, messages, drive, attendance, rooms, staff, account, account-billing, finance, report-center, settings, tags |
| Parent/child portal | 8 | **0** | home, newsfeed, messages, drive, notifications, incidents, consents, forms |
| Platform operator | 3 | **0** | `/platform`, `/platform/daycares`, `/platform/pricing` |
| Owner portal, Arabic | 5 | **0** | `<html lang="ar" dir="rtl">` on dashboard, children, newsfeed, messages, report-center (switched via `/switch-app-lang`, restored to English afterwards) |

Cross-origin resources loaded under enforcement:

- **R2**: signed newsfeed images/video returned `200`/`206`.
- **Supabase storage**: legacy signed newsfeed images/video returned `200`/`206` — the exact URLs that were violating before the fix.
- **Chatwoot**: SDK script, iframe launcher/bubble and widget API calls all `200`; `script`/`iframe`/`bubble` all present in the DOM.
- **Presigned upload**: `POST /api/media/presign` → `200` with an upload URL for the owner and parent fixtures; platform operator → `403` (no tenant, expected).
- **CSV export**: `GET /api/export?type=children` → `200`.
- **Push worker**: `navigator.serviceWorker.register("/sw.js")` succeeded under `worker-src 'self' blob:`.

### Enforcement proof

- An injected external script (`https://example.com/kid2536-csp-probe.js`) is **blocked** (`script-src-elem`, `disposition: enforce`), with the expected console refusal and a report to `/api/csp-report`.
- An injected **inline** script still runs, by design: `unsafe-inline` is in scope for this rollout. The plan's original "injected inline script is blocked" acceptance line is therefore not achievable without the separate nonce/hash task; the external-origin block is the enforcement proof for this cut.

### Post-enforcement report window

In the hour after the cut, the only staging `/api/csp-report` entries are the two intentional `example.com` probe reports; no normal-flow violations were reported (`violation-scan.json` covers the pre-cut baseline, this paragraph is the post-cut check).

### Non-CSP observations

- `/platform` logged a minified React hydration warning (`#418`) during the run; it is not a CSP refusal and was not introduced by this change.
- The `r2-private` raw-ref rendering noted above is pre-existing.

## 4. Production (separate gated cut — not done here)

Production remains on the Report-Only header. Enforcement is a separate board approval card per the standing flow, and the founder tests staging first. Before that cut, the same Supabase/Insights policy fix (this branch) must be cherry-picked to `master`; the current production policy still lacks the Supabase wildcard and will keep reporting those images.

## Reproduce

```sh
npx vitest run tests/unit/kid1178-security-headers-csp.test.ts
curl -sI https://staging.kiddyapp.net/login | grep -i '^content-security-policy:'
```
