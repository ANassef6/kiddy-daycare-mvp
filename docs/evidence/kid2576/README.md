# KID-2576 — Roles UI unification + strict access

Date: 2026-12-13 (UTC)
Task: KID-2576 (founder direction KID-215 comment 36c16fb1 + interaction 7bb0cfcc)
Owner: Cody

## What changed

- The standalone "Role assignment" card is gone from the staff profile. The
  Details **Role** field is now the single assignment control; it lists only
  the center's custom roles and an empty value clears the assignment.
- `/portal/staff/roles` lists only custom roles. The Built-in roles card is
  removed.
- The staff list Access column shows the assigned custom role name (or a dash);
  the Access roles panel and role filter group by the assigned custom role,
  with a separate "No role" bucket. The legacy fixed-role chips are dropped.
- Strict access (founder choice): an account with no assigned custom role and
  no owner/admin bypass cannot open any portal page. It lands on
  `/portal/no-access` ("No access yet — contact your admin") with no sidebar.
  The owner is always all-access; built-in admin keeps the mapped
  Administrator bypass.
- Owner can no longer be selected in any admin-reachable picker. The
  staff-edit store path refuses `role=owner`; the super-admin
  `createDaycare` path is the only owner producer.

## Migration 0071

`supabase/migrations/0071_kid2576_roles_unification.sql` (data only, no DDL):

1. Creates one custom role `Administrator` per center with the full page
   checklist minus the owner-exclusive pages (Account billing, Enhancements).
2. Assigns it to every existing `account.role = 'admin'` account that has no
   role yet (an explicit existing assignment is never overwritten).
3. Leaves staff-tier accounts locked until an admin assigns a role — the
   founder's explicit choice.

SQLite local fallback mirrors the same backfill in `lib/sqlite-schema.ts`.

### Staging migration counts (after deploy 4ce22dc)

| Center | Admin accounts | Admins mapped | Administrator roles | Staff accounts | Staff with no role (locked) |
| --- | --- | --- | --- | --- | --- |
| Billing Test Daycare | 0 | 0 | 1 | 0 | 0 |
| Blue Horizon Kids | 1 | 1 | 1 | 2 | 2 |
| Founder Test Daycare | 3 | 3 | 1 | 4 | 4 |
| Maple Grove Daycare | 1 | 1 | 1 | 2 | 2 |

Ledger row `0071_kid2576_roles_unification.sql` is present on staging.

## Checks

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | exit 0 |
| ESLint on changed files | exit 0 |
| `npx opennextjs-cloudflare build` (staging env) | exit 0 |
| Chatwoot bundle smoke on staging | exit 0 |
| Targeted vitest: kid2576, kid2571 (roles + embedded migration), kid2502 staff access, kid2531, kid2566, i18n suites | pass |
| Staff profile role select | only `No role — no portal access` + `Administrator`; no owner option |
| Roles page | no Built-in roles card; Administrator custom role listed |
| Staff list | `Administrator · 3`, `No role · 4`; owner row shows Owner; unassigned row shows dash |
| Teacher (no role) `/portal/dashboard` | 307 → `/portal/no-access`; screen renders, no sidebar |

## Staging deploy

| Item | Value |
| --- | --- |
| Staging head | `4ce22dc` (merged via PR #228, follow-up commit direct to `staging`) |
| Worker version | `85a31969-eac9-4ddd-9b1e-e7855fd9d322` |
| URL | https://staging.kiddyapp.net |
