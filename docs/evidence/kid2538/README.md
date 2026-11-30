# KID-2538 — Chatwoot widget restored on staging (2026-11-30)

Directive: KID-215 founder comments ("Why chatwoot icon is not showing?" and
"Add it as a secret yourself and make sure this never happens again"). Staging
cut only; the production cut is a separate step after founder sign-off.

## Root cause

`components/ChatwootWidget.tsx` renders only when the **build-time**
`NEXT_PUBLIC_CHATWOOT_BASE_URL` + `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` values
are inlined into the client bundle. The deployed staging bundle contained the
env reads but no values (`window.__kiddyChatwootRan` false; layout chunk had no
`chatwoot.kiddyapp.net`), so the widget shipped off. The KID-2465 guard only
failed on a half-set pair, so a fully unset pair still built silently.

## Changes

| Change | Where |
| --- | --- |
| Strengthened build guard: a `NODE_ENV=production` build fails when both Chatwoot values are unset unless `KIDDY_CHATWOOT_OFF=1`; a half-set pair still fails; an opt-out plus values also fails | `next.config.mjs` (`assertChatwootBuildEnv`) |
| Post-deploy bundle smoke check: fetches the page, verifies the Chatwoot base URL (and token when supplied by env) inlined in `/_next/static/chunks/app/layout-*.js`, exits 1 otherwise | `scripts/verify-chatwoot-bundle.mjs`, `npm run chatwoot:verify-bundle` |
| CI: PR verify build explicitly opts out (`KIDDY_CHATWOOT_OFF: "1"`); the staging deploy job verifies the deployed bundle after `wrangler deploy` | `.github/workflows/cloudflare-verify.yml` |
| Runbooks now require exporting both `NEXT_PUBLIC_CHATWOOT_*` before the build, document the opt-out, and add the smoke step to every cut | `docs/CHATWOOT_WIDGET.md`, `docs/DEPLOY_SECRETS.md`, `docs/STAGING.md` |
| Tests: 10 guard cases, 10 smoke-check cases | `tests/unit/kid2538-chatwoot-build-env.test.ts`, `tests/unit/kid2538-chatwoot-bundle-smoke.test.ts` |

No secret values were added to code, docs, logs, comments, or this evidence.
The website token comes from the Paperclip secret `chatwoot_website_token`
bound to `env.NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`.

## Verification

Local gates on branch `kid2538-chatwoot-build-guard` (`c8ee67d`):

| Gate | Result |
| --- | --- |
| `npx tsc --noEmit` | clean (exit 0) |
| `npx next lint` | 0 errors (pre-existing `<img>` warnings only) |
| `npx vitest run` (KID-2538 + KID-306 + KID-1178 CSP) | 40/40 passed |
| Production build with neither value and no opt-out | blocked: `KID-2538: the production Chatwoot build is missing both ...` |
| Production build with `KIDDY_CHATWOOT_OFF=1` and neither value | passes (explicit off) |
| `npx opennextjs-cloudflare build` with both values exported | green; `.open-next/assets/_next/static/chunks/app/layout-40929a982051a0a5.js` contains the base URL and token |

Staging deploy (`kiddy-web-staging`):

| Item | Value |
| --- | --- |
| Worker version | `4729b1db-553f-46c7-a80f-5017c6e5b915` |
| Message | `KID-2538-chatwoot-widget-staging-c8ee67d` |
| Assets | 45 uploaded (102 unchanged) |
| Host | https://staging.kiddyapp.net |

Post-deploy checks:

```text
$ node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net
KID-2538 smoke: OK — https://chatwoot.kiddyapp.net is inlined in the deployed
bundle (/_next/static/chunks/app/layout-40929a982051a0a5.js; token checked).
```

- `GET https://staging.kiddyapp.net/login` → 200
- `GET https://chatwoot.kiddyapp.net/packs/js/sdk.js` → 200
- `GET https://staging.kiddyapp.net/api/chatwoot/identity` → 200
- CSP (report-only) includes `https://chatwoot.kiddyapp.net` in `script-src`,
  `connect-src` (+ `wss://`), `img-src`, and `frame-src`.

Signed-in browser checks (Playwright Chromium against the deployed host):

| Session | Route | Result |
| --- | --- | --- |
| Parent `founder.parent@staging.kiddy.test` | `/child` | `.woot-widget-bubble` visible, 64×64; `window.__kiddyChatwootRan === true` |
| Parent | `/child/messages` | `.woot-widget-bubble` 0×0, `.woot--bubble-holder` `display:none` |
| Parent | `/portal/support` | bubble visible, 64×64 |
| Owner `founder.owner@staging.kiddy.test` | `/portal/dashboard` | bubble visible, 64×64 |
| Owner | `/portal/messages` | `.woot-widget-bubble` 0×0, `.woot--bubble-holder` `display:none` |

No Chatwoot/CSP/mixed-content console errors. The only failed request seen was
`/api/chatwoot/identity` aborted by a navigation away from `/portal`; the parent
run (no mid-flight navigation) had zero failed Chatwoot requests.

Screenshots:

- `01-signed-in-child-home-bubble.png` — parent home with the launcher at
  bottom-right.
- `02-portal-dashboard-bubble.png` — owner dashboard with the launcher.
- `03-portal-messages-hidden.png` — `/portal/messages` with no launcher.

## Rollback

Deploy the previous `kiddy-web-staging` Worker version from the Cloudflare
dashboard or redeploy the prior `staging` commit. The guard/smoke script and
runbook changes can stay; only the Worker version needs to roll back.
