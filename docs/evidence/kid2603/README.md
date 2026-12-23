# KID-2603 — staging platform-operator credential change

Date: 2026-12-23. Author: Cody.

Founder decision on KID-215: change the staging platform-operator login from
`founder.superadmin@staging.kiddy.test` to the new personal staging operator
credentials. The new values exist **only** on staging and are recorded in
`docs/STAGING.md`; production was not changed.

## Changes

1. Updated the two Worker secrets on `kiddy-web-staging` (`--env staging`):
   - `PLATFORM_ADMIN_EMAIL`
   - `PLATFORM_OPERATOR_PASSWORD`
2. Staging database (`pjubkhhuccoqboypgpty`):
   - Deleted the old `founder.superadmin@staging.kiddy.test` operator row
     (`role = 'platform'`).
   - Kept its 10 `platform_access_log` audit rows (the `operator_account_id`
     foreign key is `ON DELETE SET NULL`; the audit trail is unchanged).
   - Confirmed `trois4ever+stagingsuperadmin@gmail.com` exists with the
     `platform` sentinel role and its password hash matches the new secret.
3. Updated `docs/STAGING.md` (secrets table, superadmin table, and staging-only
   credential note).

## Live verification

Verified with headless Chromium against `https://staging.kiddyapp.net`:

| Check | Result | Evidence |
| --- | --- | --- |
| Sign in with the new operator credentials | Lands on `/platform`; all five staging daycares render | [new-operator-platform.png](new-operator-platform.png) |
| Sunshine Daycare **Enter as admin** | Redirects to `https://sunshine.kiddyapp.net/portal/dashboard` with the operator-view banner (`Platform Operator Viewing Sunshine Daycare as platform operator`) and Exit control; a new `enter` row is recorded in `platform_access_log` for the new operator | [sunshine-operator-view.png](sunshine-operator-view.png) |
| Old operator credentials sign-in | Stays on `/login` and shows **Invalid email or password.** | [old-login-rejected.png](old-login-rejected.png) |

`sunshine.kiddyapp.net` is routed to the `kiddy-web-staging` Worker on the
`kiddyapp.net` zone, so the operator-view check exercised the staging Worker and
staging database.

No production secret, Worker, or database was modified.
