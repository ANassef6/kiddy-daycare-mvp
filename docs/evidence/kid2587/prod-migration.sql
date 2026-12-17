-- KID-2587 production migration bundle (apply as the postgres/owner role in
-- the Supabase SQL editor before the production Worker cut).
--
-- Production reaches Postgres through Hyperdrive as `kiddy_hyperdrive`, which
-- has DML but no CREATE on `public`, so the DDL in 0072/0073 must be applied
-- as the owner. This script runs both files in order and records them in the
-- app ledger, so the cut Worker skips migration DDL. Safe to re-run.
BEGIN;

-- 0072_kid2587_form_response_dedupe.sql
ALTER TABLE form_response ADD COLUMN IF NOT EXISTS respondent_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_form_resp_respondent_unique
  ON form_response (form_id, respondent_key)
  WHERE respondent_key IS NOT NULL;

-- 0073_kid2587_dedupe_form_responses.sql
DELETE FROM form_response fr
USING form_response keep
WHERE fr.account_id IS NOT NULL
  AND keep.account_id = fr.account_id
  AND keep.form_id = fr.form_id
  AND (
    keep.created_at < fr.created_at
    OR (keep.created_at = fr.created_at AND keep.id < fr.id)
  );

UPDATE form_response
SET respondent_key = 'account:' || account_id
WHERE account_id IS NOT NULL AND respondent_key IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_form_resp_form_account
  ON form_response (form_id, account_id)
  WHERE account_id IS NOT NULL;

INSERT INTO schema_migrations (file, applied_at)
VALUES
  ('0072_kid2587_form_response_dedupe.sql', now()),
  ('0073_kid2587_dedupe_form_responses.sql', now())
ON CONFLICT (file) DO NOTHING;

COMMIT;
