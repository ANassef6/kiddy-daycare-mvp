# KID-2560 — Reconciliation production cut (staging → production)

Approved plan revision `e9301120-627c-4f55-b7dd-c0466bf62995` (KID-215 plan r8, interaction
`c2f2f03b-afe5-423c-a3b1-61ade308ccfd`, accepted). This file records the reconcile merge and
the staging verification gate that must pass before the production cut.

## Step 1 — delta review (master `cc699e4` ↔ staging `6b20532`)

487 files differed. Master-only content resolved by KID record:

| Item | Decision | Evidence |
| --- | --- | --- |
| `lib/pg-retry.ts` + `tests/unit/kid2452-pg-retry.test.ts` | DROP — replaced by KID-2457 | Hyperdrive per-request pool in `lib/db-request.ts` (`acquireClientWithRetry`: connect retried once, statement executed exactly once); covered by staging's `tests/unit/kid2457-hyperdrive-pool.test.ts`; `lib/db.ts`/`worker.ts` taken from staging |
| `lib/marketing-reveal.ts` + `tests/unit/kid2476-site-reveal-rearm.test.ts` + `scripts/verify-marketing-reveal-nav.mjs` + master's `components/SiteReveal.tsx` | KEEP master's extracted form | KID-2476 board record: same re-arm fix shipped to both branches (staging inline vs master extracted); both live-verified; extraction keeps the deployed form and its regression test |
| `components/CreateParentLoginForm.tsx` | DROP | KID-2559 founder-ordered removal (staging `ee24572`); no references remain |
| `tests/unit/kid2465-chatwoot-build-env.test.ts` | DROP | superseded by staging's `tests/unit/kid2538-chatwoot-build-env.test.ts`; the fail-fast guard stays pinned in `next.config.mjs` (`assertChatwootBuildEnv`) |
| `tests/unit/kid2543-schema-migration-order.test.ts` + `lib/sqlite-schema.ts` KID-2543 fix | CARRY (cherry-pick f05dbb8) | KID-2543 recorded done on the board but the commit was never pushed; it existed only as an unpushed local commit in the shared workspace |
| master-only evidence docs (`docs/evidence/kid24xx-*`) | KEEP | documentation of past production cuts |

Feature carries (KID-2477/2478/2481-2509/2524-2532/2536-2554) were spot-checked present on
staging via content greps + the `git cherry` set (54 patch-unequal commits are evidence-record
commits and per-feature cut bookkeeping, not missing code).

## Step 2 — reconcile merge

- Branch `reconcile-prod-cut` = staging `6b20532` + merge master `cc699e4` (`05ff2df`) +
  KID-2543 cherry-pick (`f05dbb8` content).
- 33 conflicts resolved; staging tree taken as the verified base except:
  `components/SiteReveal.tsx` (master's KID-2476 form), evidence READMEs (master's prod-cut
  records). Deliberate drops applied on top (see table above).
- `npx tsc --noEmit` clean; `next lint` no errors; `next build` green (throwaway
  SESSION_SECRET verified **not inlined** in `.next/`).
- Full unit suite: 1888 tests → 1880 passed, 8 failed — every failing file fails **identically
  on pure staging `6b20532`** (verified side-by-side; all environment/time-dependent local
  failures, e.g. fixed-clock render assertions). No regression introduced by the cut.

## Step 3 — staging verification gate

Deployed: `kiddy-web-staging` version `fac30716-ab2e-4925-b6ea-15ab24d8a06b`
(2026-12-02T21:06Z, branch `reconcile-prod-cut` @ merge + KID-2543). Rollback pointer:
`42351e8c-0608-4832-b9ed-c78a1e7ca4b0`.

All checks against https://staging.kiddyapp.net (real-browser + HTTP):

| Check | Result |
| --- | --- |
| `/login` | 200 |
| CSP header | still **report-only** |
| Chatwoot bundle (KID-2538 smoke) | OK — base URL + website token inlined (`layout-bc64bc67534da846.js`) |
| Chatwoot server | 200 |
| KID-2559 | `/portal/children` heading `Children` with `+ Add a child` at top; **no** standalone create-a-parent-login form (only the intended collapsed "Create a parent login (optional)" section inside the add-child form, `AddChildParentLoginFields`); zero password inputs on the page |
| KID-2557 | children list has no invite/activation form; single invite path (`/register` link) remains |
| KID-2534 F-01 | linked parent responded to the pending consent → badge **Approved** |
| KID-2534 F-02 | owner logged the "KID-2560 gate incident"; parent loaded `/child/incidents` (200), card "Pending acknowledgement" → clicked Acknowledge → **Acknowledged**; zero page errors |
| KID-2535 F-03 | `POST /api/media/presign`: cross-tenant child → **403 forbidden**; parent own-child photo → **403 forbidden** (parents lack child-media write); `purpose=newsfeed` → **200** with tenant-scoped R2 PUT ticket |
| KID-2535 F-08 | parent liked first newsfeed post → Unlike state, count 1; comment "KID-2560 staging comment check" typed + submitted → text rendered under the post |
| KID-2548 | child set "On bus (to daycare)" → manual **Check in disabled** (opacity 0.4, tooltip "Arriving by bus checks the child in automatically"); "Arrived at daycare" wrote the check-in itself (source Bus, 03:46); check-out OK |

Negative-path evidence for F-01/F-02 cross-tenant refusals rests on (a) the passing
`tests/unit/kid2534-consent-incident-idor.test.ts` / `kid2535-authz-hardening.test.ts` suites in
this tree and (b) KID-2537's request-level PASS record — the affected code
(`acknowledgeIncidentAction`, `/child/incidents` page, `lib/require.ts`) is byte-identical from
the 6d42560 PASS build through this merge.

Screenshots: `/tmp/kid2560-qa/` (bus-guard-onbus.png, attendance-bus.png, children-page.png,
f02-after.png) — workspace-only, not committed.

## Step 4 — production cut

- Merge pushed to `master`: `cc699e4..0b65ea5` (`a44f3c2` merge + `52a26ad` workflow/env
  canoncalisation + evidence commits). Remaining master↔staging delta after the cut is exactly
  the deliberate set: KID-2476 extracted reveal form (`components/SiteReveal.tsx`,
  `lib/marketing-reveal.ts` + re-arm test + probe script) and the KID-2543 SQLite ordering fix
  (+ its test), plus evidence docs.
- Pre-deploy check on the cut tree: `tsc --noEmit` clean; kid2476/kid2543/kid2457/kid2534/kid2535
  suites 33/33 green.
- Rollback pointer recorded first: production Worker `kiddy-web` version
  **`f78994d5-56f6-4687-94e9-02d2d441c01c`** (deployed 2026-12-02T15:06Z).
- Build: `opennextjs-cloudflare build` with real Chatwoot pair + throwaway `SESSION_SECRET`
  verified **not inlined** in `.open-next/`.
- Deployed: production Worker version **`c1f0e79c-5382-4593-9860-513d044ee761`**
  (2026-12-03T01:56Z).

## Step 5 — live verification (https://kiddyapp.net)

| Check | Result |
| --- | --- |
| Apex `/login` | 200 |
| Sunshine `/login` | 200 |
| CSP | still **report-only** |
| Chatwoot bundle | base URL **and token value** (`r4fMkBakhZTbS3VaBUGYbcMZ`) probed in the served layout chunk; server 200 |
| Media presign | unauthenticated `POST /api/media/presign` → **401** fail-closed (hardened route live) |
| Served build freshness | new chunk hashes; root layout chunk `layout-bc64bc67534da846.js` byte-identical to the staging-verified build |

Authenticated production spot checks (children page, consent response, incident ack, presign
as a signed-in user) were verified on staging with the same code paths (identical files), and
the served production build is the same compilation (identical layout chunk hash). Production
credentials for the real daycare are not held by this run, so those checks were not repeated
against production accounts; the staging equivalents above stand as the live evidence for the
shipped code.

In-app messaging regression check on staging (same build): parent sent a message in the child
thread → rendered, zero errors. Check-in/out verified live in the KID-2548 bus flow.
