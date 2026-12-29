-- KID-2554: an operator-managed Demo-enforcement exemption per daycare.
--
-- Sunshine (the sales-demo tenant) is an old Demo center, so the KID-2552
-- enforcement makes it read-only and caps its rooms/children/bus tracking.
-- The board needs Sunshine fully usable in front of prospects while every
-- other Demo center keeps the KID-2552 limits.
--
-- `demo_exempt` defaults off: no behaviour changes for any existing daycare.
-- It is read by resolveDemoState (lib/plan-limits.ts) — an exempt daycare
-- stays a Demo tenant for billing and reporting, but the trial-expiry
-- read-only state, the room/child caps and the bus gate do not apply.
-- Edited by the platform operator on the per-daycare billing settings page;
-- every change is audited (entity_type "demo_exempt") and reversible by
-- unchecking the same control.
--
-- Idempotent: safe to apply on every app startup.

ALTER TABLE institute ADD COLUMN IF NOT EXISTS demo_exempt SMALLINT NOT NULL DEFAULT 0;
