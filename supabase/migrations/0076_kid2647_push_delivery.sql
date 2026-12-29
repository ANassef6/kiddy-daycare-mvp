-- KID-2647: push delivery ledger (child of KID-2644).
--
-- One row per web-push send attempt (per account subscription) so the
-- owner analytics can compute an honest delivery-failure rate instead of
-- guessing from silence. Rows are written best-effort by the sender in
-- lib/push.ts: recording a delivery outcome never blocks, retries or
-- breaks the push itself, and rows are only written for real send
-- attempts (accounts with a subscription that pass the push opt-out gate).
--
--   attempt    1-based ordinal of the subscription attempt within one
--              fan-out for the account (a parent may have several browsers)
--   outcome    'delivered' | 'failed'
--   last_error short failure reason ('vapid_not_configured', transport
--              error text truncated to keep the ledger bounded)
--
-- Rows for an account whose VAPID keys are missing are recorded as failed:
-- the parent had a subscription and the center could not deliver — hiding
-- that would overstate the delivery rate. An account with no subscription
-- or an explicit push opt-out is not an attempt and gets no row.
--
-- Idempotent: safe to apply on every app startup.

CREATE TABLE IF NOT EXISTS push_delivery (
  id TEXT PRIMARY KEY,
  institute_id TEXT REFERENCES institute(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  activity TEXT,
  kind TEXT NOT NULL,
  ref TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  outcome TEXT NOT NULL CHECK (outcome IN ('delivered', 'failed')),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_delivery_institute
  ON push_delivery (institute_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_push_delivery_account
  ON push_delivery (account_id, created_at DESC);
