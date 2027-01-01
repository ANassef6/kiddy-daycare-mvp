-- KID-2660: homework becomes its own parent feature — per-child status
-- (Done / Pending / No reply yet) with last-update-wins and a short trail,
-- plus deadline reminders.
--
-- New tables:
--   homework_status         one row per (homework, child). `no_reply` is the
--                           automatic start state, so the table only stores
--                           rows someone actually updated; a missing row IS
--                           "no reply yet" (lazy resolution — reminders and
--                           both surfaces read the default, no mass backfill).
--   homework_status_history append-only trail of every status write, so the
--                           last-update-wins winner stays auditable.
--
-- The (homework_id, child_id) unique index makes setHomeworkStatus idempotent
-- under retries/races: the upsert updates the same row instead of inserting
-- duplicates.
--
-- Idempotent: safe to apply on every app startup. KID-1177 deny-by-default
-- posture (owner role exempt, anon/authenticated get nothing).

CREATE TABLE IF NOT EXISTS homework_status (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  homework_id TEXT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'no_reply' CHECK (status IN ('no_reply', 'done', 'pending')),
  updated_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  updated_by_role TEXT NOT NULL DEFAULT 'staff',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_homework_status
  ON homework_status (homework_id, child_id);
CREATE INDEX IF NOT EXISTS idx_homework_status_child ON homework_status (child_id);

CREATE TABLE IF NOT EXISTS homework_status_history (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  homework_id TEXT NOT NULL REFERENCES homework(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('no_reply', 'done', 'pending')),
  updated_by_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  updated_by_role TEXT NOT NULL DEFAULT 'staff',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_homework_status_history
  ON homework_status_history (homework_id, child_id, updated_at DESC);
