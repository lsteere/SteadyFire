-- ============================================================================
-- 2040 — an argument is a leaf                            (schema v2.40)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The PostgreSQL half of 2040. See the .sqlite.sql file beside this one for why
-- the arguments have to be leaves rather than a nested object — it is what makes
-- a "?" on the sound, the volume, the repeat or the duration reachable at all.
--
-- jsonb's `||` merges the nested object into the parent (later key wins), and
-- `-` drops one key per application, so the two removals chain.

UPDATE routine_action
   SET params = (
           ((params::jsonb || (params::jsonb -> 'play')) - 'play') - 'Message'
       )::text
 WHERE action_type = 'notify'
   AND params::jsonb ? 'play';
