-- ============================================================================
-- 5042 — Button Names becomes one setting per place              (schema v5.42)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- My Settings' one Button Names choice (`tile_names`, v0.15.0) covered the mode
-- bar and the favourite routines together. Each now has its own setting, and
-- the Month view a third (user, 2026-12-17; client/src/utils/nameFit.js). A
-- person's choice carries to both tile settings, so nothing they see changes;
-- the calendar starts at its own default. Measured 2026-12-17: one account on
-- this box carries it.

UPDATE user_account
   SET settings = json_remove(
           json_set(settings,
                    '$.mode_names',    json_extract(settings, '$.tile_names'),
                    '$.routine_names', json_extract(settings, '$.tile_names')),
           '$.tile_names')
 WHERE json_extract(settings, '$.tile_names') IS NOT NULL;
