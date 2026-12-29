# KID-2579 — cross-tenant staff IDORs (F-1/F-2/F-3, +F-4)

Date: 2026-12-14. Author: Cody.

Source: KID-2577 security retest (pentester report 2026-12-14T03:11Z).
All four findings are in the staff-editing surface of `lib/actions.ts`.

## Fixes

| # | Action | Before | Fix |
| --- | --- | --- | --- |
| **F-1** | `updateStaffInfoAction` (`lib/actions.ts:6478`) | `requireAdmin("staff")`, then read/write by raw `staffId`; no tenant comparison. A foreign owner or foreign custom Staff-page manager could rewrite `full_name`/`last_date`, clear a custom role (`roleId=""`), and poison the victim's audit trail. | `assertInstituteOwned(me, "staff", staffId, "institute_id")` before the first read, the profile write, and the custom-role assignment. The audit event therefore carries the caller's tenant. |
| **F-2** | `logStaffStatusAction` (`lib/actions.ts:6394`) | Only `authAccount()` — no role, tenant, or self check. A parent could forge `staff_status` rows and notifications on any staff id, own or foreign. | Resolve the target staff row inside the request tenant first. Built-in admins and custom roles granted the Staff page manage the team (KID-2571); every other session may only record its own linked `staffId`. Refusal happens before any status row or notification. |
| **F-3** | `createStaffScheduleAction` / `deleteStaffScheduleAction` (`lib/actions.ts:6225` / `6299`) | Create checked `roomIds` but never `staffId`; delete took a raw schedule id. A foreign manager could add and remove another center's shifts. | Create: tenant-assert `staffId`. Delete: resolve `staff_schedule s JOIN staff st` and assert `st.institute_id` before the delete. |
| **F-4** | `uploadPhotoAction` staff branch (`lib/actions.ts:4982`) | Self-or-admin check existed (KID-2535), but `photoInstituteId` was read from the victim row, so a foreign admin could write onto another center's staff photo. | Tenant-assert the staff row before reading `photoInstituteId` or writing. |

No store-level write signature changed; the action boundary now proves the
target belongs to the request tenant before calling the store.

## Regression / exploit replay

`tests/unit/kid2579-staff-tenant-idor.test.ts` — 17 tests:

- F-1: foreign owner and foreign custom Staff-page manager are refused with
  `wrong-tenant`; victim row and audit trail untouched. Same-tenant owner edit
  and same-tenant custom Staff-page edit succeed, audit under the caller
  tenant.
- F-2: parent on own-tenant staff, parent on foreign staff, and foreign owner
  are refused with `error=scope`, no `staff_status` rows. Staff self check-in,
  staff-on-colleague refusal, and admin-on-colleague success are pinned.
- F-3: foreign create/delete refused with no row change; same-tenant admin
  create+delete and same-tenant custom Staff-schedule create succeed.
- F-4: foreign admin and staff-on-colleague refused; same-tenant admin upload
  stores an `r2-private:` photo ref.

Existing suites re-run green: KID-2503 geofence, KID-2534 consent/incident
IDOR, KID-2535 authz hardening, KID-2483 staff schedule, KID-2571 dynamic
roles, KID-2576 roles unification (67 tests).

`npx tsc --noEmit` clean; `npx eslint lib/actions.ts tests/unit/kid2579-staff-tenant-idor.test.ts`
clean. `next lint` is blocked in this shell by the KID-2538 Chatwoot build
guard (not a code error); the production build ran with both Chatwoot values.

## Staging

| Item | Value |
| --- | --- |
| PR | [#230](https://github.com/ANassef6/kiddy-daycare-mvp/pull/230) |
| Fix commit | `d59f45e` |
| Staging merge | `e9d2ab1` |
| Worker | `kiddy-web-staging` |
| Worker version | `867b1dbd-a651-4147-acad-e3e242d023b0` |
| Canonical host | `https://staging.kiddyapp.net` |
| `/login` | HTTP 200 |
| Chatwoot bundle check | `verify-chatwoot-bundle.mjs` exit 0 (base URL inlined, token present) |

## Production

The founder accepted the staging sign-off (interaction `6a42e585`,
2026-12-14T06:22:24Z). `staging` was merged into `master` (PR #232, merge
`09201f7`) and the `kiddy-web` Worker was deployed as version
`c39caaa7-93dc-42e4-9276-0bbb1dc09726`. The cut also carries KID-2580 F-5,
which was already staged. No database migration. See
[`prod-cut.md`](./prod-cut.md) for the live checks and the rollback target.
