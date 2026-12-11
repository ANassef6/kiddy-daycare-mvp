-- KID-2571: dynamic roles — the permission matrix (Settings revamp P4).
--
-- One custom role per daycare plus the link from a staff-side account to it.
--
-- `role` holds the role-builder output: a name and a JSON array of page keys
-- from the KID-2571 catalog (lib/permissions.ts), grouped by the sidebar's
-- main label in the builder UI. `is_system` marks immutable built-in rows;
-- the built-in admin/staff levels are constants today, so no system rows are
-- seeded — existing accounts keep their built-in behavior.
--
-- `account.role_id` is the assignment link. NULL means "no custom role": the
-- account keeps its built-in owner/admin/staff level byte-for-byte, so the
-- migration grants nobody anything they didn't already have. Custom roles are
-- additive. Owner accounts are never assigned a role — the owner is
-- implicitly all-access and can never be edited down.
--
-- Idempotent: safe to apply on every app startup.

CREATE TABLE IF NOT EXISTS role (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_system SMALLINT NOT NULL DEFAULT 0,
  permissions TEXT NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE account ADD COLUMN IF NOT EXISTS role_id TEXT REFERENCES role(id) ON DELETE SET NULL;
