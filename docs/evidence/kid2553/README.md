# KID-2553 — one day selector on the child daily tab + deletable attendance

Status: **implemented on `kid2553-daily-tab` (based on `origin/staging`).**
Staging-first: production is not touched until the founder/board approves the
cut.

## What changed

### One day selector

The existing top navigator (`?date=`, arrows, date input, Today, day chips) is
now the only day control on the child daily tab:

- **Daily report** keeps its existing `?date=` binding.
- **Status log** reads `statusesForChild(childId, reportDate, …, centerTimeZone)`.
  The selected day is translated to the center's UTC half-open range, so rows do
  not drift out of the day near midnight. The card header shows the day.
- **Check-in / check-out history** drops its own From/To inputs and "Show
  history" button. It calls `attendanceHistoryForChild(childId, { from:
  reportDate, to: reportDate })`, newest first, and its header shows the day.

No schema change. Every read stays behind the page's existing
`isChildInScope`/tenant checks.

### Delete attendance records

New server action `deleteCheckInRecordAction`:

| Role | Allowed |
| --- | --- |
| owner / admin | any check-in/out row, any day, any source |
| staff (teacher) | own MANUAL row from the current center-local day only |
| carer (caregiver) / other | refused |

The action calls `assertChildInScope`, hard-deletes the `check_in` row, and
writes one `audit_event` (`entityType: attendance`, `action: delete`) with the
actor, child, center-local day, source, direction and overwritten actor. The
rendered trash button uses the same `canDeleteAttendanceRecord` helper, so the
affordance cannot drift from the server rule. Today's roster state follows from
the remaining rows; there is no special-casing.

### Mobile

- The navigator splits into two rows at `<=720px`: arrows/date/Today, then a
  horizontally scrollable day-chip strip.
- Status and attendance log rows stack time/actor at `<=480px`.
- No second date control exists to overflow the history card.

## Verification

- `npx tsc --noEmit` — clean.
- `KIDDY_CHATWOOT_OFF=1 npx next lint` (with the shell's Chatwoot values unset) —
  no errors; only the pre-existing `<img>` warnings.
- Targeted tests:
  - `tests/unit/kid2553-daily-tab-unified.test.tsx` — 14 passed (unified day,
    no second control, permission ladder, audit, affordance, mobile classes).
  - `tests/unit/kid2550-attendance-history.test.ts` — 8 passed.
  - `tests/unit/kid2549-status-log-delete.test.tsx` — 9 passed.
  - `tests/unit/kid2454-child-status-guards.test.tsx`,
    `tests/unit/kid472-report-today.test.tsx`,
    `tests/unit/kid2496-attendance-render.test.tsx` — passed.

### 360px mobile pass (EN + AR)

`docs/evidence/kid2553/mobile-pass.mjs` logs in as the demo owner, sets the
account language, loads the daily tab at 360×800 for today and a past day, and
fails when `document.documentElement.scrollWidth > clientWidth + 1`. It also
records the offending elements and the console errors.

```sh
LD_LIBRARY_PATH=/tmp/pwlibs/usr/lib/x86_64-linux-gnu:/tmp/sysroot/usr/lib/x86_64-linux-gnu \
BASE_URL=http://127.0.0.1:4620 CHILD_ID=<child-id> DAYS=today,2026-11-28 \
node docs/evidence/kid2553/mobile-pass.mjs
```

| Locale | Day | Width | Page overflow | Console errors | Screenshot |
| --- | --- | --- | --- | --- | --- |
| EN | today | 360 | none (`scrollWidth 360 = clientWidth 360`) | none | `shots/kid2553-daily-en-360-today.png` (+ `-full`) |
| EN | 2026-11-28 | 360 | none | none | `shots/kid2553-daily-en-360-past-2026-11-28.png` (+ `-full`) |
| AR | today | 360 | none | none | `shots/kid2553-daily-ar-360-today.png` (+ `-full`) |
| AR | 2026-11-28 | 360 | none | none | `shots/kid2553-daily-ar-360-past-2026-11-28.png` (+ `-full`) |

The day-chip strip is intentionally wider than the viewport and owns its own
horizontal scroll, so it does not widen the page.

## Production cut

Not part of this change. The staging evidence above is the input for a separate
production-cut task once the board approves.
