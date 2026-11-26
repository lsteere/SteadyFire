-- ============================================================================
-- 5019 — The nightly database check tells the admins            (schema v5.19)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Maintenance.nightly runs the database's own consistency check every night
-- (the nightly upkeep, host/Upkeep.js). A problem it finds was a warning on the
-- Monitor and Home only, which a person sees only by looking; these say so.
-- Fired by Maintenance.js itself, Backup's way: database.integrity each night
-- the check finds a problem, with what it found as {message};
-- database.integrity_ok on the first night it passes after one. Admins, by app
-- notification and email.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.f9b730c6-7b39-4e1e-8ea0-7f2cbd069f27', 'Database Problem Found', 'Fires each night the database''s consistency check finds a problem. A bootable backup made before the problem started is the way back. Open System Maintenance to see it.', 1, '2026-11-25T00:00:00.000Z', 'database.integrity', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.f9b730c6-7b39-4e1e-8ea0-7f2cbd069f27', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-25T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'The nightly check found a problem in the database: {message} A bootable backup made before it started is the way back. Open System Maintenance to see it.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.f9b730c6-7b39-4e1e-8ea0-7f2cbd069f27', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.f9b730c6-7b39-4e1e-8ea0-7f2cbd069f27', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.f9b730c6-7b39-4e1e-8ea0-7f2cbd069f27', 1, 'email') ON CONFLICT DO NOTHING;

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.312de394-e1d3-4098-b4ab-f6462f693e41', 'Database Check Passing Again', NULL, 1, '2026-11-25T00:00:00.000Z', 'database.integrity_ok', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.312de394-e1d3-4098-b4ab-f6462f693e41', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-25T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'The database passed its nightly check again.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.312de394-e1d3-4098-b4ab-f6462f693e41', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.312de394-e1d3-4098-b4ab-f6462f693e41', 1, 'app_notification') ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.312de394-e1d3-4098-b4ab-f6462f693e41', 1, 'email') ON CONFLICT DO NOTHING;
