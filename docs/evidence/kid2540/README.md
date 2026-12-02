# KID-2540 — Production cut: restore the Chatwoot support widget on kiddyapp.net

Status: **shipped to production and verified.**
Board approval `efa663b6-47b3-4187-8396-a4619df84596` was approved
2026-11-30T14:51:55Z before any deploy.

## What was cut

The KID-2538 build guard and deploy smoke check were cherry-picked onto a clean
branch from `master`, merged, and deployed with both Chatwoot build values
exported in the build shell.

| Item | Value |
| --- | --- |
| Cut branch | `kid2540-prod-cut` (from `master` `6c5c847`; cherry-pick `c8ee67d` → `65b9ded`) |
| PR | #196 — https://github.com/ANassef6/kiddy-daycare-mvp/pull/196 |
| Merge commit on `master` | `56bcc12` |
| Build | `npx opennextjs-cloudflare build` with `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net` and `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` exported (from the company secret binding) |
| Worker | `kiddy-web` |
| Deployed version | `a9c6b133-9885-45f2-89ef-c57a85588d8f` |
| Deploy message | `KID-2540-production-cut-master-56bcc12` |
| Previous version (rollback) | `7d717048-26b6-46b4-8785-207cee4ed0d9` (KID-2532 cut) |
| Hosts | `kiddyapp.net`, `www.kiddyapp.net`, `sunshine.kiddyapp.net` |

No secret value is printed in this evidence. The build used the CI placeholder
`SESSION_SECRET` (build-only boot check); the real runtime secret is a Worker
secret and was not touched. The Chatwoot token is a public client-side value
and was never written to the repo, logs, or this evidence.

## Verification

| Check | Result |
| --- | --- |
| PR #196 CI — Test + build + wrangler dry-run | pass (2m4s) |
| PR #196 CI — audit | pass (1m4s) |
| `npx tsc --noEmit` on the cut tree | exit 0 |
| `npx vitest run tests/unit/kid2538-chatwoot-build-env.test.ts tests/unit/kid2538-chatwoot-bundle-smoke.test.ts` | 2 files / 20 tests pass |
| Production build with the Chatwoot pair | exit 0; `layout-d710fe2ba378acdc.js` contains `https://chatwoot.kiddyapp.net` |
| Post-deploy bundle smoke | **OK** (see below) |
| Signed-in live check, 4 routes | pass (see below) |

### Post-deploy bundle smoke

```
$ NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN=<binding> \
    node scripts/verify-chatwoot-bundle.mjs https://kiddyapp.net
KID-2538 smoke: OK — https://chatwoot.kiddyapp.net is inlined in the deployed
bundle (/_next/static/chunks/app/layout-d710fe2ba378acdc.js; token checked).
```

Exit code 0. The token was checked without printing it.

### Signed-in live check (Playwright, production)

Signed in to `https://kiddyapp.net` with the production demo staff account
(`trois4ever+bluestaff@gmail.com`; password from the run environment, never
recorded). The bubble state is read from the live Chatwoot DOM after the SDK
loads and the visibility scheduler settles. `visible` requires a non-zero
bubble with no `woot--hide` class.

| Route | Final URL | Expected | Observed | Bubble size |
| --- | --- | --- | --- | --- |
| Parent home | `/child` | visible | **visible** | 64 × 64, bottom-right |
| Owner dashboard | `/portal/dashboard` | visible | **visible** | 64 × 64, bottom-right |
| Portal messages | `/portal/messages` | hidden | **hidden** (`__kiddyChatwootBubbleHidden=true`, 0 × 0) | — |
| Child messages | `/child/messages` | hidden | **hidden** (`__kiddyChatwootBubbleHidden=true`, 0 × 0) | — |

Console and network:

- 0 failed requests, 0 non-2xx responses across all four routes.
- No Chatwoot, CSP, or mixed-content errors.
- The only console message is the pre-existing
  `Permissions-Policy ... 'interest-cohort'` warning, unrelated to Chatwoot.

Screenshots: `parent-home.png`, `owner-dashboard.png`,
`portal-messages.png`, `child-messages.png`. Raw probe output:
`live-check.json`.

### Credential scope note

The workspace has a production staff demo credential but no separate
production parent/owner credential (same limitation recorded by KID-2487,
KID-2519, KID-2527). The acceptance criterion is "bubble visible for a
signed-in production user"; the staff session renders the parent home
(`/child`) and the portal dashboard (`/portal/dashboard`), and both are verified
live. The two hidden routes are verified live under the same session.

## Rollback

```sh
npx wrangler rollback 7d717048-26b6-46b4-8785-207cee4ed0d9 --name kiddy-web
```

This returns production to the KID-2532 cut (widget off). The code on `master`
keeps the KID-2538 guard, so a rollback of the Worker does not remove the
build-time protection; a later rebuild still requires the Chatwoot pair unless
`KIDDY_CHATWOOT_OFF=1` is set.
