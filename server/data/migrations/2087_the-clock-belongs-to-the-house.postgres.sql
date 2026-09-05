-- ============================================================================
-- 2087 — the clock belongs to the house                    (schema v2.87)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- PostgreSQL variant of 2087 — see the SQLite file for why the key goes.
-- jsonb's `-` drops the key; the SQLite side spells it json_remove.
UPDATE user_account
   SET settings = (settings::jsonb - 'timezone')::text
 WHERE settings IS NOT NULL;
