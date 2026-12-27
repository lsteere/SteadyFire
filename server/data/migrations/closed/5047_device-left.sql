-- ============================================================================
-- 5047 — Tell admins when a device leaves by itself            (schema v5.47)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Any app a device is shared with can take it out of this server, and a device
-- can be reset by hand. Either way it says it has left, and it is deleted here
-- with its settings — which, until now, nobody was told (user, 2026-12-22).
--
-- Notice: node.left, from Event.onNodeChange. Not sent when the removal was
-- asked for here (Remove Device, a re-pair, a protocol switched off).
-- {message} counts the watches and routines that used the device, or is empty.
-- Admins, by app notification.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.803f1e44-e1c7-49d4-9a86-1b75ef7a3234', 'Device Removed by Another App', 'Fires when a device leaves this server without anyone removing it here: another app it is shared with took it out, or it was reset. Its settings and its places in groups and kits are gone; watches and routines that used it need another device.', 1, '2026-12-22T00:00:00.000Z', 'node.left', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.803f1e44-e1c7-49d4-9a86-1b75ef7a3234', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-12-22T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, '{device_name} ({location}) was removed from this server by another app, or was reset. {message}', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.803f1e44-e1c7-49d4-9a86-1b75ef7a3234', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.803f1e44-e1c7-49d4-9a86-1b75ef7a3234', 1, 'app_notification') ON CONFLICT DO NOTHING;
