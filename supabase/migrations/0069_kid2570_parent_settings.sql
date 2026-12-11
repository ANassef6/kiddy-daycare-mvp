-- KID-2570 (Settings revamp P3 — Parents): three more center-level toggles
-- next to the existing KID-1329 "Allow parents to check in/out" flag.
--
-- Each flag defaults to ON so every existing center keeps exactly the behavior
-- it had before the settings revamp (the "default ON for existing centers"
-- rule). Anything but an explicit 0 counts as allowed, matching KID-1329.
--
--   allow_parent_media_tagging — parents may tag THEIR children in newsfeed
--     media they post. Media tagging is staff-only today, so the toggle plus
--     the server guard ship now and future parent tagging surfaces must read
--     this flag before writing a child tag.
--   allow_parent_child_data — parents may edit all profile/health fields of
--     their own child from the parent app (/child/<id>). Server-enforced.
--   allow_parent_child_contacts — parents may add, edit and remove their own
--     child's contacts (the contact table behind Pickup & contacts).
--
-- Idempotent: safe to apply on every app startup.

ALTER TABLE institute ADD COLUMN IF NOT EXISTS allow_parent_media_tagging SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE institute ADD COLUMN IF NOT EXISTS allow_parent_child_data SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE institute ADD COLUMN IF NOT EXISTS allow_parent_child_contacts SMALLINT NOT NULL DEFAULT 1;
