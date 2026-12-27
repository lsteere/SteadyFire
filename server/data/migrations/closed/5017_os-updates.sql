-- ============================================================================
-- 5017 — Operating system updates: their commands and two notices (schema v5.17)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- App.OsUpdates (server/classes/host/OsUpdates.js). The switch and the time are
-- config keys, saved by system.config.set; these two are the card's own.
-- Commands: system.admin, like the backup ones. STATUS is a read; NOW starts a
-- run that may end in a reboot.
--
-- Notices: the os_updates subsystem is STATUS-ONLY (shared/Subsystems.js), so
-- OsUpdates.js fires these itself, Backup's way: .unreachable after every
-- failed SCHEDULED run, with the reason as {message}; .reachable after the
-- first good one that follows. A run started by hand fires neither. Admins, by
-- app notification and email, like Backup's.

INSERT INTO authz_command (command, capability) VALUES ('system.osUpdates.status', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.osUpdates.now', 'system.admin') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.b3fb4109-e896-4b90-a0b4-ee1d8591c902', 'OS Updates Not Working', 'Fires each time a scheduled installation of the operating system''s updates fails. Updates installed by hand do not fire it. Open System Settings → Operating System Updates to see why.', 1, '2026-11-25T00:00:00.000Z', 'os_updates.unreachable', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.b3fb4109-e896-4b90-a0b4-ee1d8591c902', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-25T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'The operating system''s updates could not be installed. {message} Open System Settings → Operating System Updates to see why.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.b3fb4109-e896-4b90-a0b4-ee1d8591c902', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.b3fb4109-e896-4b90-a0b4-ee1d8591c902', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.b3fb4109-e896-4b90-a0b4-ee1d8591c902', 1, 'email') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.8e1a14aa-d07e-4493-8c10-429c4df68e65', 'OS Updates Working Again', NULL, 1, '2026-11-25T00:00:00.000Z', 'os_updates.reachable', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.8e1a14aa-d07e-4493-8c10-429c4df68e65', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-25T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'The operating system''s updates are installing again.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.8e1a14aa-d07e-4493-8c10-429c4df68e65', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.8e1a14aa-d07e-4493-8c10-429c4df68e65', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.8e1a14aa-d07e-4493-8c10-429c4df68e65', 1, 'email') ON CONFLICT DO NOTHING;
