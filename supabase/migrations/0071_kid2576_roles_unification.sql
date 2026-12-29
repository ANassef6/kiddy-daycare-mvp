-- KID-2576: one role model. Owner locked to super-admin, strict access until
-- a custom role is assigned.
--
-- Founder decisions (KID-215 + interaction 7bb0cfcc, 2026-12-13):
--   * The custom-role builder is the ONLY role system. The legacy fixed
--     owner/admin/staff levels are no longer assignable from any admin picker.
--   * A staff account with NO assigned custom role has NO portal access.
--   * Existing admin-tier accounts must NOT silently lose access: this
--     migration creates one "Administrator" custom role per center (the full
--     page checklist minus the owner-exclusive pages) and assigns it to every
--     existing `account.role = 'admin'` account that has no role yet.
--   * Staff-tier accounts are intentionally locked until an admin assigns a
--     role (the founder's explicit choice); the report surfaces the count.
--
-- Idempotent: safe to apply on every app startup. It is a DATA migration only
-- (no DDL), so the least-privilege runtime role can apply it too.

INSERT INTO role (id, institute_id, name, is_system, permissions)
SELECT gen_random_uuid()::text, i.id, 'Administrator', 0,
  '["dashboard","newsfeed","calendar","events","drive","children","attendance","consents","supplies","rooms","learning","learning-activities","learning-homework","staff","staff-schedule","staff-hours","report-center","tags","forms","surveys","performance","finance"]'
FROM institute i
WHERE NOT EXISTS (
  SELECT 1 FROM role r WHERE r.institute_id = i.id AND r.name = 'Administrator'
);

-- Map every existing admin-tier login to the center's Administrator role,
-- but never overwrite an explicit assignment that is already there.
UPDATE account a
SET role_id = r.id
FROM staff s
JOIN role r ON r.institute_id = s.institute_id AND r.name = 'Administrator'
WHERE a.staff_id = s.id
  AND a.role = 'admin'
  AND a.role_id IS NULL;
