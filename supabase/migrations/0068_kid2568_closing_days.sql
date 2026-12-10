-- KID-2568: a per-institute registry of planned closing days.
--
-- The legacy `institute.closing_days` column only stored a flat JSON array of
-- dates for the whole daycare. The new registry models what the Closings page
-- actually needs:
--   * scope — the whole daycare (`daycare`) or one classroom (`classroom`);
--   * a single date (`start_date = end_date`) or an inclusive date range;
--   * a title/note shown on the banner and the notifications;
--   * the admin account that created it (audit).
--
-- `room_id` is NULL for daycare-scope closings and must reference the room for
-- classroom-scope ones. ON DELETE CASCADE: removing a room drops its closings.
--
-- Legacy seed data is absorbed in code (lib/closing-days.ts): the first read
-- turns non-empty `institute.closing_days` arrays into daycare-scope rows and
-- clears the column, so nothing reads the legacy format anymore.
--
-- Idempotent: safe to apply on every app startup.

CREATE TABLE IF NOT EXISTS closing_day (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'daycare',
  room_id TEXT REFERENCES room(id) ON DELETE CASCADE,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  title TEXT,
  note TEXT,
  created_by TEXT REFERENCES account(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_closing_day_institute ON closing_day (institute_id);
CREATE INDEX IF NOT EXISTS idx_closing_day_room ON closing_day (room_id);

-- KID-1177 posture for a new table created after the hardening loop:
-- row-level security on, no policies (the server connects as the service
-- role), so anon/authenticated clients are denied by default.
ALTER TABLE closing_day ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE closing_day FROM anon, authenticated;
