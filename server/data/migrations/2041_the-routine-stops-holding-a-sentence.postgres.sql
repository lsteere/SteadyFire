-- ============================================================================
-- 2041 — the routine stops holding a sentence             (schema v2.41)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The PostgreSQL half of 2041. See the .sqlite.sql file beside this one for why
-- a blanked column with an open write path is a trap rather than a leftover.

ALTER TABLE routine DROP COLUMN message_template;

-- jsonb's `-` takes a text[] and drops every named key in one application.
UPDATE routine_action
   SET params = ((params::jsonb) - ARRAY['target_users', 'target_role', 'user_id'])::text
 WHERE action_type = 'notify';
