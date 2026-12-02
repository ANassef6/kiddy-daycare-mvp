-- KID-2552: enforce the Demo limits promised by the pricing sheet
-- (pricing plan v3, 19 Nov 2026 — section 2; section 5 rules 5 and 10).
--
-- Bus tracking is excluded from Demo and included in every paid band. The
-- 0052 normalisation had set `demo.bus_tracking` to always-on; this restores
-- the approved policy value. The setting stays operator-editable on
-- /platform/pricing — this migration runs once, so operator changes persist.
--
-- The room cap (1), child cap (20) and 30-day trial are enforced in code
-- (lib/plan-limits.ts) reading the same admin-editable settings; only the
-- bus-tracking default needed a data change.

UPDATE pricing_config
SET value = '0', updated_at = CURRENT_TIMESTAMP
WHERE key = 'demo.bus_tracking';
