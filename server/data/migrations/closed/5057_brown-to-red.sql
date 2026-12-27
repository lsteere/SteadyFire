-- ============================================================================
-- 5057 — The brown category colour becomes red                 (schema v5.57)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Asked for by the user, 2026-12-27. Red takes brown's place in
-- shared/Categories.js CATEGORY_COLORS, so a category that wore brown wears red.

UPDATE organizer_category SET color = 'red' WHERE color = 'brown';
