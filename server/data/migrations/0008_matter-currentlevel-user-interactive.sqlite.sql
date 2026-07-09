-- ============================================================================
-- 0008 — matter currentlevel user interactive
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Matter CurrentLevel (LevelControl 8/0) was user_interactive = 0, so a level
-- change made by physically pressing the dimmer's buttons arrived unstamped and
-- classified as an autonomous device report ('device' — blank icon in the event
-- log) instead of a physical user action ('physical' — user icon). App/routine
-- level changes are unaffected: they carry an origin stamp that overrides this
-- flag. YoLink's CurrentLevel is already user_interactive = 1; this brings
-- Matter in line.
UPDATE attribute_dict
   SET user_interactive = 1
 WHERE protocol = 'Matter' AND cluster_id = 8 AND attribute_id = 0;
