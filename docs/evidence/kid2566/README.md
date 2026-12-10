# KID-2566 staging cut — merge the carer ACCOUNT role into staff

Date: 2026-12-10 (UTC)
Task: KID-2567 (staging cut for KID-2566)
Owner: Cody

## Result

The carer→staff change is on `staging`, migration `0065` is applied to the
staging database, the staging Worker is deployed, and a former carer account
keeps full classroom-staff access. No `carer` account rows remain. Production
was not touched.

| Item | Value |
| --- | --- |
| Code branch | `staging` head `c72d014` (merge of `origin/kid2566-merge-carer` / PR #218, commit `e4fc7fe`) |
| Migration | `supabase/migrations/0065_kid2566_merge_carer_into_staff.sql` |
| Staging DB | Supabase `pjubkhhuccoqboypgpty` (eu-central-1) |
| Worker | `kiddy-web-staging` |
| Deployed version | `ea6c1182-db88-4c27-80b5-da9a4a128028` |
| Deploy message | `KID-2566-staging-c72d014` |
| Rollback target (previous version) | `ec86c83a-1539-4956-8f35-f2ec3012b53f` |
| Canonical staging URL | https://staging.kiddyapp.net |

## 1. Code on staging

- PR #218 (`kid2566-merge-carer`, `e4fc7fe`) was merged into the `staging`
  integration branch with a no-ff merge: `c72d014`.
- Merge was conflict-free on top of `55ff499` (KID-2565 staging head).
- Local checks on the merged tree:
  - `npx vitest run tests/unit/kid2566-merge-carer.test.ts` — 7/7 pass.
  - `npx tsc --noEmit` — exit 0.
  - `next lint` — exit 0 (only pre-existing `<img>` warnings).

## 2. Migration applied

The staging database was reached directly (Supavisor pooler, project
`pjubkhhuccoqboypgpty`) and migration `0065` was applied in a transaction.

Pre-migration state:

```
role=carer accounts: 2
  horizon-carer@kiddy-retest.test  (Blue Horizon Kids, staff job title "caregiver", room Drift)
  maple-carer@kiddy-retest.test    (Maple Grove Daycare, staff job title "caregiver", room Willow)
```

Executed:

```sql
UPDATE account SET role = 'staff' WHERE role = 'carer';
INSERT INTO public.schema_migrations(file, applied_at)
VALUES ('0065_kid2566_merge_carer_into_staff.sql', now())
ON CONFLICT (file) DO NOTHING;
```

Recorded result:

| Check | Value |
| --- | --- |
| `UPDATE` row count | **2** |
| Ledger row for `0065_kid2566_merge_carer_into_staff.sql` | inserted (`2026-12-10T10:59:25.216Z`) |
| `SELECT count(*) FROM account WHERE role='carer'` | **0** |
| Account roles after | admin 4, owner 4, parent 9, platform 2, staff 7, system 1 |

## 3. Worker deploy

Built with the staging public env (Supabase URL/anon key, Chatwoot base URL +
website token, staging `SESSION_SECRET`) and deployed from `c72d014`:

```
npx opennextjs-cloudflare build
npx wrangler deploy --env staging --message KID-2566-staging-c72d014
```

- Build exit 0 (`OpenNext build complete`).
- 45 assets uploaded; Worker bundle 2812.82 KiB gzip.
- `https://staging.kiddyapp.net/login` returned **200** after deploy.
- Current version `ea6c1182-db88-4c27-80b5-da9a4a128028`.
- Previous active version (rollback pointer) `ec86c83a-1539-4956-8f35-f2ec3012b53f`
  (`KID-2554`/pre-cut deploy, 2026-12-09T13:33Z).

## 4. Live verification (headless Chromium, staging.kiddyapp.net)

The former carer `horizon-carer@kiddy-retest.test` signed in after the
migration and deploy. Screenshots and the raw Playwright JSON are in this
folder (`result.json`, `result2.json`, `result3.json`).

| Check | Observed | Verdict |
| --- | --- | --- |
| Login lands on portal | `/portal/dashboard` | pass |
| Sidebar groups | Home, Children, Learning, Staff — **no Tools group** | pass |
| Children view | Imani Horizon (Drift) shown; Nova Horizon (Lagoon) absent | pass |
| Messages composer | `Classroom channels` shows only **Drift** (1 parent · 1 staff); Lagoon absent | pass |
| Newsfeed recipients picker | `My classrooms`; only **Drift** / Imani; **no "Everyone (whole center)"** | pass |
| Surveys recipients picker | `My classrooms`; only **Drift** / Imani; **no "Everyone (whole center)"** | pass |
| Forms recipients picker | `My classrooms`; only **Drift** / Imani; **no "Everyone (whole center)"** | pass |
| Console/network | no console errors, no failed requests | pass |

The carer account is now `account.role='staff'` while its staff-row job title
stays `caregiver`, so existing job-title labels are unchanged. The migration
only rewrites the ACCOUNT role.

## 5. Add-Staff form (owner session)

Signed in as `founder.owner@staging.kiddy.test`, opened `/portal/staff`,
expanded **Add staff**, and submitted:

- Role select default: **`staff`** (options: Staff, Admin).
- Probe: `KID-2566 AddStaff Probe`,
  `kid2566-addstaff-1796902458206@staging.kiddy.test`.
- Redirect: `/portal/staff?added=1&email=...`.

Database check for the created row:

```
email             = kid2566-addstaff-1796902458206@staging.kiddy.test
account.role      = staff
staff.role        = staff          (job title, not "carer")
staff.full_name   = KID-2566 AddStaff Probe
```

## 6. SQL proof

```sql
SELECT count(*) FROM account WHERE role='carer';
-- 0
```

## Artifacts

- `carer-dashboard.png` — post-migration staff dashboard sidebar (no Tools).
- `carer-children.png` — room-scoped children list.
- `carer-messages.png`, `messages-compose.png` / `.txt` — messages composer
  classroom channels (Drift only).
- `carer-newsfeed-picker.png`, `carer-surveys-picker.png`,
  `carer-forms-picker.png` — classroom-scoped audience pickers.
- `owner-staff-form-open.png`, `owner-staff-after.png` — Add-Staff flow.
- `result.json`, `result2.json`, `result3.json` — raw browser harness output.

## Constraints respected

- Production database (`sfetmfmtoubtdyyeyudd`) was not read or written.
- No production cut was performed; production waits for founder sign-off.
