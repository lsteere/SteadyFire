-- ============================================================================
-- 5022 — The house can add its own sounds                         (schema v5.22)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Sounds page records or uploads a sound, renames one, lists it under
-- another heading, and deletes one nothing plays (App.Sound). Whoever may
-- write a routine chooses its sounds, so the same people may add them.

INSERT INTO authz_command (command, capability) VALUES ('sound.add',    'routine.author') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('sound.update', 'routine.author') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('sound.delete', 'routine.author') ON CONFLICT DO NOTHING;
