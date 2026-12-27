-- ============================================================================
-- 5020 — Hear a sound before choosing it                         (schema v5.20)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The routine editor's sample button (notification.sound.sample) plays one
-- sound on the speakers a step names, so a person choosing it can hear it
-- first. Whoever may write a routine may hear what it would sound.

INSERT INTO authz_command (command, capability) VALUES ('notification.sound.sample', 'routine.author') ON CONFLICT DO NOTHING;
