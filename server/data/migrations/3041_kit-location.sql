-- ============================================================================
-- 3041 — a kit's own location   (schema v3.41)   design/Ranges_Design.md §5.5
--
-- A kit is one service on its own card, so it has a location of its own: its
-- members may sit on devices in different rooms. NULL = the first member's
-- device location, which is also what a deleted location falls back to
-- (Location.delete clears it, as it clears a device's).
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE kit ADD COLUMN location_id text;
