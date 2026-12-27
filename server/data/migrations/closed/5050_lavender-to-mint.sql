-- ============================================================================
-- 5050 — The lavender category colour becomes mint             (schema v5.50)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Lavender and purple were too alike to someone red/green colour impaired
-- (user, 2026-12-22): the same hue, apart only in lightness. Mint takes its
-- place in shared/Categories.js CATEGORY_COLORS, so a category that wore
-- lavender wears mint.

UPDATE organizer_category SET color = 'mint' WHERE color = 'lavender';
