-- ============================================================================
-- 3066 — no time-in-state counter chip   (schema v3.66)
-- design/Time_In_State_Design.md §9.1
--
-- The "Open · 23m" chip said what the timestamp under the image already says:
-- the headline's last change is when its state began. The placement item
-- 'time_in_state' goes, and with it any choice stored for it. Measured
-- 2026-10-23: this box has none.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DELETE FROM reading_placement WHERE item_key = 'time_in_state';
