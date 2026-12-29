-- KID-2587: one response per parent per form/survey.
--
-- Logged-in parents could submit the same form repeatedly, and the public
-- share-token path accepted every POST. The app now rejects a second response
-- for the same account and, on the public path, for the same respondent
-- browser cookie.
--
-- Production already contains duplicate responses from the defect and those
-- rows must be kept. `respondent_key` therefore starts NULL on every legacy
-- row, and only new submissions carry 'account:<account_id>' or
-- 'anon:<cookie_id>'. The app-level account check still treats an account
-- with legacy responses as already responded; the partial unique index below
-- enforces one keyed response per form in the database without colliding with
-- the retained duplicate rows (multiple NULLs are allowed).
ALTER TABLE form_response ADD COLUMN IF NOT EXISTS respondent_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_form_resp_respondent_unique
  ON form_response (form_id, respondent_key)
  WHERE respondent_key IS NOT NULL;
