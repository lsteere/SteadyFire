-- ============================================================================
-- 3075 — routine steps and links have no params              (schema v3.75)
-- The last phase of design/Json_Params_Removal_Design.md. Every setting that
-- lived in routine_action.params and action.params is a column or a row now
-- (3072 answers, 3073 Tell Someone, 3074 arguments), and nothing reads either
-- blob, so both columns go.
--
-- Measured 2026-10-25 before writing: no params left on this box after 3074,
-- and nothing on the remote Pi that 3072–3074 cannot move.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE routine_action DROP COLUMN params;
ALTER TABLE action         DROP COLUMN params;
