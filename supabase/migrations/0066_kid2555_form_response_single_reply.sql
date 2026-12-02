-- KID-2555: one reply per parent per form/survey.
--
-- A parent can currently insert the same form_response row repeatedly because
-- form_response had no uniqueness on (form_id, account_id). Collapse any
-- existing duplicates first, keeping the earliest reply (created_at, then id as
-- the deterministic tie-break), then enforce the rule with a partial unique
-- index. account_id stays nullable for the public (no-login) share link, and a
-- partial index deliberately leaves those rows unconstrained.

DELETE FROM form_response AS dup
WHERE dup.account_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM form_response AS keep
    WHERE keep.form_id = dup.form_id
      AND keep.account_id = dup.account_id
      AND (
        keep.created_at < dup.created_at
        OR (keep.created_at = dup.created_at AND keep.id < dup.id)
      )
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_form_response_form_account
  ON form_response (form_id, account_id)
  WHERE account_id IS NOT NULL;
