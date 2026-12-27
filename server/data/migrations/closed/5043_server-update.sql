-- ============================================================================
-- 5043 — Updating the server from System Maintenance                (schema v5.43)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- App.ServerUpdate (server/classes/host/ServerUpdate.js) installs the latest
-- release when a person presses Update now, and goes back to the version it
-- was running when the new one does not work (design/Server_Update_Design.md).
-- Commands: system.admin, like the OS update ones. STATUS is a read the card
-- polls; NOW starts a run that restarts the server; FAILURE_LOG is the journal
-- of a version it went back from, which can name devices and people.
--
-- Notice: server.update_failed, whenever the server went back — even when a
-- person pressed the button, because the minutes it takes are long enough to
-- put the phone down (D14). {to_version} is the version that did not work,
-- {from_version} the one the server is back on, {reason} why, in a sentence.
-- A success sends nothing. Admins, by app notification, as Server Update
-- Available does.

INSERT INTO authz_command (command, capability) VALUES ('system.serverUpdate.status', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.serverUpdate.now', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.serverUpdate.failureLog', 'system.admin') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.abd60b93-38e6-4869-9537-85131047cafa', 'Server Update Did Not Work', 'Fires when an update started from System Maintenance did not work and the server went back to the version it was running. System Maintenance says why.', 1, '2026-12-17T00:00:00.000Z', 'server.update_failed', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.abd60b93-38e6-4869-9537-85131047cafa', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-12-17T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'The update to version {to_version} did not work, so the server went back to version {from_version}. {reason} System Maintenance has the details.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.abd60b93-38e6-4869-9537-85131047cafa', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.abd60b93-38e6-4869-9537-85131047cafa', 1, 'app_notification') ON CONFLICT DO NOTHING;
