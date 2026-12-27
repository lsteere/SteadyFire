-- ============================================================================
-- 5052 — A dimmable plug can be overridden by hand              (schema v5.52)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The On/Off Plug-in Unit, the lights and the wall controls all offer manual
-- override; the Dimmable Plug-in Unit (267) was missed.

UPDATE endpoint_type_dict SET is_overridable = 1
 WHERE protocol = 'Matter' AND endpoint_type_id = 267;
