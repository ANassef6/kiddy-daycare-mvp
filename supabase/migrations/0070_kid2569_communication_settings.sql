-- KID-2569: Communication settings (Settings revamp P2).
--
-- The center-wide defaults live on `institute`:
--   * newsfeed_comments_enabled — the default for NEW newsfeed posts. A poster
--     can still turn comments off per post (newsfeed_post.allow_comments).
--   * messaging_staff_parent_enabled — staff <-> parent messaging. Default ON:
--     messaging already works, so this preserves current behavior.
--   * messaging_staff_staff_enabled — staff <-> staff messaging. Default ON.
--   * messaging_monitoring_enabled — owner/admin view-only monitoring of
--     staff <-> parent threads. Default OFF: monitoring is opt-in and its reads
--     are recorded in message_thread_view_log.
--
-- Existing newsfeed posts keep comments on: allow_comments defaults to 1,
-- which matches the implicit behavior before this migration.
--
-- `message_thread_view_log` is the monitoring audit trail: one row per
-- monitoring read (who viewed which staff <-> parent thread, when). It is
-- add-only and only written by the owner/admin monitoring surface.
--
-- Idempotent: safe to apply on every app startup.

ALTER TABLE institute ADD COLUMN IF NOT EXISTS newsfeed_comments_enabled SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE institute ADD COLUMN IF NOT EXISTS messaging_staff_parent_enabled SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE institute ADD COLUMN IF NOT EXISTS messaging_staff_staff_enabled SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE institute ADD COLUMN IF NOT EXISTS messaging_monitoring_enabled SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE newsfeed_post ADD COLUMN IF NOT EXISTS allow_comments SMALLINT NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_newsfeed_post_comments
  ON newsfeed_post (institute_id, allow_comments);

CREATE TABLE IF NOT EXISTS message_thread_view_log (
  id TEXT PRIMARY KEY,
  institute_id TEXT NOT NULL REFERENCES institute(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES message_thread(id) ON DELETE CASCADE,
  viewer_account_id TEXT REFERENCES account(id) ON DELETE SET NULL,
  viewer_name TEXT,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_thread_view_log_institute
  ON message_thread_view_log (institute_id, viewed_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_view_log_thread
  ON message_thread_view_log (thread_id, viewed_at DESC);

-- KID-1177 posture for a new table created after the hardening loop:
-- row-level security on, no policies (the server connects as the service
-- role), so anon/authenticated clients are denied by default.
ALTER TABLE message_thread_view_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE message_thread_view_log FROM anon, authenticated;
