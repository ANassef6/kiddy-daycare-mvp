-- KID-2640 (P2 Capacitor native push): device-token registry for native apps.
--
-- Web browsers keep their VAPID subscription in `push_subscription` (0043).
-- Native Capacitor apps cannot use web-push inside the WebView, so each app
-- install registers the FCM (Android) / APNs (iOS) device token issued by
-- `@capacitor/push-notifications`:
--
--   account_id  the signed-in account that owns the device right now
--   platform    'android' | 'ios'
--   token       FCM registration token or APNs device token
--   device_id   client-generated install id (optional; used to drop an old
--               token when the same install re-registers)
--   app_version optional Capacitor app version (diagnostics)
--
-- A token is unique per platform (uq_push_device_token): when a different
-- account signs in on the same device, re-registering re-points that row to
-- the new account instead of creating a second copy. Deleting an account
-- cascades its device rows.
--
-- The send path (lib/push.ts) reads BOTH tables and fans out dual-stack:
-- `push_subscription` through web-push (VAPID), `push_device` through FCM
-- HTTP v1 (Android) or APNs HTTP/2 (iOS). Missing provider credentials are
-- recorded as failed push_delivery attempts, never thrown.
--
-- Idempotent: safe to apply on every app startup.

CREATE TABLE IF NOT EXISTS push_device (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('android', 'ios')),
  token TEXT NOT NULL,
  device_id TEXT,
  app_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_push_device_token
  ON push_device (platform, token);
CREATE INDEX IF NOT EXISTS idx_push_device_account
  ON push_device (account_id);
CREATE INDEX IF NOT EXISTS idx_push_device_install
  ON push_device (platform, device_id);

-- KID-1177 posture for a new table created after the hardening loop:
-- row-level security on, no policies (the server connects as the service
-- role), so anon/authenticated clients are denied by default.
ALTER TABLE push_device ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE push_device FROM anon, authenticated;
