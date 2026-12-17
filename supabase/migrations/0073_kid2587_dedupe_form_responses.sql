-- KID-2587 follow-up (founder decision 2026-12-17): keep the FIRST response
-- per (form, account) and delete later duplicates, then enforce the
-- one-response rule with a unique index.
--
-- Runs after 0072, whose keyed partial index allows legacy NULL-keyed rows,
-- so it applies cleanly before this cleanup. The earliest row is kept by
-- created_at (id breaks the tie), matching the production audit of the
-- affected "New uniform" survey and the other duplicate groups found there.
DELETE FROM form_response fr
USING form_response keep
WHERE fr.account_id IS NOT NULL
  AND keep.account_id = fr.account_id
  AND keep.form_id = fr.form_id
  AND (
    keep.created_at < fr.created_at
    OR (keep.created_at = fr.created_at AND keep.id < fr.id)
  );

-- Backfill the respondent key on the kept account rows so both unique rules
-- cover them.
UPDATE form_response
SET respondent_key = 'account:' || account_id
WHERE account_id IS NOT NULL AND respondent_key IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_form_resp_form_account
  ON form_response (form_id, account_id)
  WHERE account_id IS NOT NULL;
