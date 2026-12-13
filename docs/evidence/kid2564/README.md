# KID-2564 — Stop Supabase invite mail for contact/help inbox notifications

Evidence for the change that drops the contact/help email-notification channel
(`lib/contact-notify.ts` no longer calls Supabase GoTrue `inviteUserByEmail`).

## What changed

- `lib/contact-notify.ts`: the GoTrue invite path (and the
  "already registered" guard) is removed. `notifyPlatformInbox` now only
  builds and logs the forwardable notification content and returns
  `status: "skipped"` with a "channel disabled" detail. No network calls.
- `lib/actions.ts` (`submitContactAction`): the record-and-continue block is
  unchanged except for the comment; the skipped outcome is recorded on the
  `contact_request` row (`email_sent_at` NULL, `email_error` = disabled note).
  The dead static import was removed.
- `lib/invoice-notify.ts` (invoice-owner invites for real recipients) is
  untouched.
- `docs/CONTACT_AND_ACCOUNTS.md`: documents the dropped channel.
- Tests updated: `kid2407-contact-notify-split.test.ts`,
  `kid238-contact-inbox.test.ts` (no-mail pins, incl. with provider env set),
  `kid1177-rls-storage.test.ts` (contact-notify left the service-key
  allowlist).

Commits: `283b999` (code + tests), `458b52c` (docs), on branch
`kid2564-drop-invite-notify`, fast-forwarded to `staging`
(`staging` = `458b52c`).

## Test evidence

`npx vitest run tests/unit/kid2407-contact-notify-split.test.ts
tests/unit/kid238-contact-inbox.test.ts tests/unit/kid1177-rls-storage.test.ts`
→ 3 files / 45 tests passed (2026-12-08).
`tsc --noEmit` → clean. Broader run: `kid180-add-contact-auto-invite` 8/8,
`kid246-account-billing` 11/12 — the 1 failure (date-format drift in the
account-billing page test) reproduces on unmodified `origin/master`
(baseline run, stashed) and is unrelated to this change.

## Staging verification (2026-12-08)

Deploy: `npx opennextjs-cloudflare build` (Chatwoot values exported per
`docs/STAGING.md`) + `npx wrangler deploy --env staging`
(Version `bc6b8c8d-688f-40ac-b03a-a46c02ae6dac`).
`https://staging.kiddyapp.net/login` → 200; Chatwoot bundle smoke → OK.

1. **Submission lands in the database.** A visitor (unauthenticated) submitted
   the `/contact` form on staging (Name `KID-2564 Second Check`, email
   `kid2564.second@staging.kiddy.test`); the visitor saw the success state
   "Thanks — we're on it!" (`staging-contact-success.png`). The portal
   dashboard "Demo & inquiry requests" card for the owner fixture went from
   **3** (run `tsk_605752934429977706`, screenshot captured) to **4** after
   the submission (`staging-dashboard-inquiries-4.png`) — one new
   `contact_request` row.
2. **No invite mail path exists anymore.** The deployed code contains no
   `inviteUserByEmail` call for contact submissions; the unit suite pins that
   `notifyPlatformInbox` never even imports `@supabase/supabase-js`, including
   with the provider env fully configured. Combined with (1) — the row was
   created through the deployed new path with a successful visitor flow — no
   invite email can have been triggered by the submission.

Residual limit (recorded honestly): the notify mailbox itself
(`bluen.dev@gmail.com`) is not accessible to the agent, and the staging
GoTrue admin API key is not available to this run, so "absence of invite
mail" is evidenced by the code path (deployed + unit-pinned) rather than by
reading the mailbox or the GoTrue user list. The founder can confirm
silence in that mailbox after this deploy.

## Production cut (2026-12-08, founder-approved)

Founder approved the production cut (confirmation interaction
`21f8a598-fbd3-4ca8-b1b5-83c06c166bf5`, accepted 2026-12-08T09:52Z).

- Merge: `master` fast-forwarded `6bb6251` → `5e27e02` (the staging head; no
  divergence after the KID-2560 reconciliation). Master push = the cut.
- Deploy: `npx opennextjs-cloudflare build` (Chatwoot values exported; CI
  SESSION_SECRET build placeholder — runtime uses the Worker secret), then
  `npx wrangler deploy --env="" --message KID-2564-production-cut-master-5e27e02`.
  Production Worker `kiddy-web` version `fd1c7ff1-e776-4c4d-ab17-bbda8a071a44`.
  `wrangler deploy --dry-run`: 286 assets, production bindings intact
  (HYPERDRIVE `731fb486…`, self-reference `kiddy-web`).
- Live verification (2026-12-08T10:04Z): `https://kiddyapp.net/login` 200,
  `https://www.kiddyapp.net/login` 200; Chatwoot bundle smoke OK (exit 0);
  unauthenticated `POST /api/attendance/sweep` → 401 `{"ok":false}`;
  CSP (report-only), `X-Frame-Options: SAMEORIGIN` and HSTS present.
- Deployed-bundle check: the contact-notify chunks contain the
  "channel disabled" skip path, no `inviteUserByEmail` call and no
  `@supabase/supabase-js` import; the invite call survives only in the
  invoice-notify chunks (invoice owner invites — intentionally untouched).
