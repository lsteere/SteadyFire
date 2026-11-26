-- ============================================================================
-- 5023 — A pairing can be seen and stopped from Home              (schema v5.23)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Every pairing now runs through App.Pairing, which lists it on Home while it
-- runs and keeps a failure there until it is dismissed. Whoever may pair a
-- device (device.manage, like discovery.commission) may see, stop and dismiss
-- one.

INSERT INTO authz_command (command, capability) VALUES ('pairing.getAll',  'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('pairing.stop',    'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('pairing.dismiss', 'device.manage') ON CONFLICT DO NOTHING;
