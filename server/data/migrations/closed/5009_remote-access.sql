-- ============================================================================
-- 5009 — Remote access: its commands and its four notices          (schema v5.9)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- design/Remote_Access_Design.md §4.5 and §4.3 item 12.
--
-- Commands: all system.admin. STATUS is a read; the rest act at once.
--
-- Notices: the remote_access subsystem is alerting (shared/Subsystems.js), so
-- HealthMonitor fires remote_access.unreachable / .reachable on confirmed
-- transitions. Two more are not transitions and are fired by RemoteAccess.js
-- itself with the reason as {message}: .displaced (another server connected as
-- this house — D20; the credential is replaced within seconds, so a debounced
-- "down" would never show it) and .certificate (14, 7 and 2 days before expiry
-- while renewal fails). Admins, by app notification and email, like Backup's.

INSERT INTO authz_command (command, capability) VALUES ('system.remote.status', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.remote.redeem', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.remote.connect', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.remote.disconnect', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.remote.rotate', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.remote.acceptName', 'system.admin') ON CONFLICT DO NOTHING;
INSERT INTO authz_command (command, capability) VALUES ('system.remote.remove', 'system.admin') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.48f0520d-d6fa-4bc7-81b4-309b82b76c13', 'Remote Access Down', 'Fires when this server has lost its connection to the remote-access relay, or the relay has refused it. Phones away from home cannot reach the house until it is back; the house''s own address on the home Wi-Fi still works.', 1, '2026-11-20T00:00:00.000Z', 'remote_access.unreachable', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.48f0520d-d6fa-4bc7-81b4-309b82b76c13', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-20T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'Remote access is down: phones away from home cannot reach the house. Open Server Config → Remote Access to see why.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.48f0520d-d6fa-4bc7-81b4-309b82b76c13', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.48f0520d-d6fa-4bc7-81b4-309b82b76c13', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.48f0520d-d6fa-4bc7-81b4-309b82b76c13', 1, 'email') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.4e2f3138-3e06-4841-8c34-01c72bc88fc5', 'Remote Access Restored', NULL, 1, '2026-11-20T00:00:00.000Z', 'remote_access.reachable', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.4e2f3138-3e06-4841-8c34-01c72bc88fc5', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-20T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'Remote access is working again.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.4e2f3138-3e06-4841-8c34-01c72bc88fc5', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.4e2f3138-3e06-4841-8c34-01c72bc88fc5', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.4e2f3138-3e06-4841-8c34-01c72bc88fc5', 1, 'email') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.0a556f78-d80e-4d40-9051-e1c2d67d51c9', 'Remote Access Taken Over', 'Fires when another server connected to the relay as this house. That means this house''s relay credential was copied. This server replaces the credential at once, so the other one can no longer connect; if the other one replaced it first, remote access stops until a new code is entered.', 1, '2026-11-20T00:00:00.000Z', 'remote_access.displaced', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.0a556f78-d80e-4d40-9051-e1c2d67d51c9', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-20T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, '{message} Open Server Config → Remote Access.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.0a556f78-d80e-4d40-9051-e1c2d67d51c9', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.0a556f78-d80e-4d40-9051-e1c2d67d51c9', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.0a556f78-d80e-4d40-9051-e1c2d67d51c9', 1, 'email') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.2440e2bb-b214-4365-afc4-54050600b6cd', 'Remote Access Certificate Not Renewing', 'Fires 14, 7 and 2 days before the house''s remote-access certificate expires, while it is failing to renew. When it expires, phones away from home cannot open the house.', 1, '2026-11-20T00:00:00.000Z', 'remote_access.certificate', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.2440e2bb-b214-4365-afc4-54050600b6cd', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-20T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, '{message} Open Server Config → Remote Access to see why.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.2440e2bb-b214-4365-afc4-54050600b6cd', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.2440e2bb-b214-4365-afc4-54050600b6cd', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.2440e2bb-b214-4365-afc4-54050600b6cd', 1, 'email') ON CONFLICT DO NOTHING;
