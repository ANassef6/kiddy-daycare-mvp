# KID-2568 — Settings revamp P1 production cut (2026-12-11, founder-approved)

Founder signed off on the staging verification (confirmation interaction
`194b458d-d6e3-4c86-b666-ab2ee4a8f8b3`, accepted 2026-12-11T07:58Z). This cut
promotes the signed-off staging head to production.

- Merge: `master` `faa262d` (KID-2565 evidence doc, master's only divergent
  commit) + `staging` head `ef275ae` → merge commit `d13182f` (no conflicts).
  The cut also carries the already-staged KID-2566 and KID-2571 changes that
  were live on the signed-off staging Worker. Master push = the cut.
- App-code identity: `git diff d13182f ef275ae -- . ':!docs'` is empty —
  production serves the identical app code the founder tested on staging
  (only docs/evidence commits differ).
- Deploy: `npx opennextjs-cloudflare build` (Chatwoot values exported per
  `docs/CHATWOOT_WIDGET.md`; runtime SESSION_SECRET comes from the Worker
  secret), then `npx wrangler deploy --env=""
  --message KID-2568-production-cut-master-d13182f`.
  Production Worker `kiddy-web` version `31b88cb2-74bf-492e-9e77-99480b277a2e`
  (2026-12-11). Bindings intact: HYPERDRIVE `731fb486…`,
  WORKER_SELF_REFERENCE `kiddy-web`, ASSETS; cron `*/5 * * * *` re-armed.
- Migration: `0068_kid2568_closing_days.sql` is in the embedded Postgres
  migration mirror (`lib/pg-migrations.generated.ts`), so the Worker applies
  it at startup; legacy `institute.closing_days` seed data is absorbed.
- Live verification (2026-12-11): `https://kiddyapp.net/login` → 200 and
  `https://www.kiddyapp.net/login` → 200; Chatwoot bundle smoke OK, exit 0
  (base URL + token inlined in `layout-5893fd7a2fd6075a.js`); new
  `/portal/settings/closings` route registered (307 to login when
  unauthenticated); unauthenticated `POST /api/attendance/sweep` →
  401 `{"ok":false}` (server healthy, migrations applied, fail-closed).
- Feature-level verification (closing-day create → notification fan-out →
  check-in refusal → cancel reopens) was performed live on staging per the
  staging evidence; production serves the identical bundle.
