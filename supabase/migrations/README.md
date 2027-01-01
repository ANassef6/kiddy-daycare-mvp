# Migrations

One file per numeric version prefix, applied in filename order. The Supabase
CLI ledger (`supabase_migrations.schema_migrations`) keys rows on the numeric
version alone, so two files sharing a prefix fail the Supabase Preview check.
The app ledger (`lib/db.ts`, `public.schema_migrations`) keys on the full file
name. `tests/unit/kid2432-migration-versions.test.ts` pins both rules.

## KID-2506 duplicate-prefix cleanup (2026-11-26)

Parallel branches landed with duplicate numeric prefixes. They were renumbered
order-preserving into the next free versions; contents are unchanged and every
statement is idempotent, so the app re-applying a renamed file is a no-op.

| Old file | New file |
| --- | --- |
| `0055_kid2481_room_photo.sql` | `0061_kid2481_room_photo.sql` |
| `0056_kid2483_staff_schedule_date_rooms.sql` | `0062_kid2483_staff_schedule_date_rooms.sql` |
| `0056_kid2484_staff_schedule_index.sql` | `0063_kid2484_staff_schedule_index.sql` |

`0055_kid2478_bulk_upload.sql` stays `0055` and `0056_kid2480_event_classroom.sql`
stays `0056` — those are the versions the live Supabase ledgers already record.

## KID-2571 follow-up: the app reads the embedded list, not the directory

The app's Postgres runner (`ensurePgSchema` in `lib/db.ts`) does not read this
directory at runtime — it applies the committed mirror
`lib/pg-migrations.generated.ts`. The raw files never reached the deployed
Cloudflare Worker bundle (the OpenNext/Wrangler packaging drops untraced fs
paths), so runtime directory reads silently no-oped: pending migrations never
reached staging and two features 500'd there on 2026-12-10.

After adding a migration to this directory, regenerate the mirror:

```sh
node scripts/generate-pg-migrations.mjs
```

`tests/unit/kid2571-pg-migrations-embedded.test.ts` fails when the mirror drifts
from this directory.

## KID-2640 duplicate-prefix cleanup (2026-12-29)

Two migrations merged to staging on 2026-12-29 reused prefixes already
recorded in production (`0065_kid2552`, `0065_kid2566`, `0066_kid2554`).
They had not reached production yet, so the new files were renumbered
order-preserving (contents unchanged, both idempotent):

| Old file | New file |
| --- | --- |
| `0065_kid2644_reminders.sql` | `0075_kid2644_reminders.sql` |
| `0066_kid2647_push_delivery.sql` | `0076_kid2647_push_delivery.sql` |

`0077_kid2640_push_device.sql` (native push device registry) follows them.
The mirror `lib/pg-migrations.generated.ts` was regenerated.
