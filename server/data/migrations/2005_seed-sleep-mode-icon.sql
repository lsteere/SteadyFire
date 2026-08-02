-- ============================================================================
-- 2005 — seed sleep mode icon   (schema v2.5)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Home, Away and Vacation all ship with an icon; Sleep shipped without one, so a
-- fresh install got three modes with icons and one blank. An oversight rather
-- than a preference — 'bed' was set on the live box and never migrated.
--
-- `icon IS NULL` guards it: a box where someone deliberately chose a different
-- icon keeps theirs, and re-applying is a no-op.
UPDATE mode SET icon = 'bed'
 WHERE mode_cid = 'Mode.019dd211-d047-79ee-9155-63ee078fa00c'
   AND icon IS NULL;
