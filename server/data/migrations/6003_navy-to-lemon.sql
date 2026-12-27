-- ============================================================================
-- 6003 — The navy category colour becomes lemon yellow          (schema v6.3)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Asked for by the user, 2026-12-27. Lemon takes navy's place in
-- shared/Categories.js CATEGORY_COLORS, so a category that wore navy wears lemon.

UPDATE organizer_category SET color = 'lemon' WHERE color = 'navy';
