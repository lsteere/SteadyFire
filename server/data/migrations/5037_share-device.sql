-- ============================================================================
-- 5037 — Share a device with another app                       (schema v5.37)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Device Settings › Share with another app (user, 2026-12-10): a one-time
-- code another app (another server, a phone's home app) adds the device with,
-- and the list of apps it is in already. All three are device.manage, like
-- node.remove: whoever holds the code can add the device to an app of their
-- own, and a lock shared that way opens for them.
--
-- node.getSharing   which apps have it, how many it holds, a code still open
-- node.share        open it to one more app and return the code
-- node.stopSharing  close that code before it runs out

INSERT INTO authz_command (command, capability) VALUES ('node.getSharing',  'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('node.share',       'device.manage') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('node.stopSharing', 'device.manage') ON CONFLICT DO NOTHING;
