-- ============================================================================
-- 5041 — A new release of the server tells the admins            (schema v5.41)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- App.UpdateCheck asks GitHub once a day for the latest release. A newer one
-- showed only as a badge on System Maintenance, seen only by someone who went
-- there (user, 2026-12-16). Fired once per release as server.update_available,
-- with {version} the release and {running} this server's. Admins, by app
-- notification only, as Firmware Update Available does: it lands in Home's
-- Notifications card, acknowledged there.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.325b1cd5-d257-4cd0-9f3f-b265c57a56a9', 'Server Update Available', 'Fires once when the daily update check finds a newer release of this server. System Maintenance shows how to install it.', 1, '2026-12-16T00:00:00.000Z', 'server.update_available', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.325b1cd5-d257-4cd0-9f3f-b265c57a56a9', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-12-16T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'Version {version} of the server is available; this server runs {running}. System Maintenance shows how to install it.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.325b1cd5-d257-4cd0-9f3f-b265c57a56a9', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.325b1cd5-d257-4cd0-9f3f-b265c57a56a9', 1, 'app_notification') ON CONFLICT DO NOTHING;
