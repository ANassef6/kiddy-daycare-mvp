-- KID-2644: in-app fee and attendance reminders (no WhatsApp/SMS).
--
-- Three new tables plus one column on child_billing:
--
--   reminder_setting    one row per institute: the owner-configured fee
--                       reminder offsets (days before the due date, on the
--                       due date, days after) and the attendance cutoff time
--                       (center-local 'HH:MM'). Missing rows mean defaults.
--   reminder_response   one row per (notification, account): the parent's
--                       answer to a fee reminder (pay_now / will_pay /
--                       call_me) or an attendance prompt (running_late /
--                       absent_today). A response is NEVER an invoice
--                       status change — only staff or the payment flow
--                       marks an invoice paid.
--   reminder_pref       per parent account: daily digest toggle and quiet
--                       hours ('HH:MM'). Urgent reminders (attendance
--                       exceptions, due/overdue fee reminders) bypass both;
--                       non-urgent ones still land in the in-app inbox but
--                       skip immediate web push.
--   child_billing.paid_at  stamped when an invoice is marked paid so the
--                       days-to-collect metric can be computed honestly.
--
-- Idempotent: safe to apply on every app startup.

ALTER TABLE child_billing ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS reminder_setting (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  fee_before_days INTEGER NOT NULL DEFAULT 3,
  fee_on_due INTEGER NOT NULL DEFAULT 1,
  fee_after_days INTEGER NOT NULL DEFAULT 5,
  attendance_cutoff TEXT NOT NULL DEFAULT '09:00',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_setting_institute
  ON reminder_setting (institute_id);

CREATE TABLE IF NOT EXISTS reminder_response (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notification(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  child_id TEXT REFERENCES child(id) ON DELETE SET NULL,
  billing_id TEXT REFERENCES child_billing(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  response TEXT NOT NULL,
  will_pay_date TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One latest answer per (reminder, parent): a changed answer upserts.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_response_unique
  ON reminder_response (notification_id, account_id);
CREATE INDEX IF NOT EXISTS idx_reminder_response_institute
  ON reminder_response (institute_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reminder_pref (
  account_id TEXT PRIMARY KEY REFERENCES account(id) ON DELETE CASCADE,
  digest_enabled INTEGER NOT NULL DEFAULT 0,
  quiet_start TEXT,
  quiet_end TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
