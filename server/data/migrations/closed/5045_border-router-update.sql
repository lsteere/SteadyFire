-- ============================================================================
-- 5045 — The border router updates with the server                  (schema v5.45)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A border router SteadyFire installed is updated to the version a release
-- pins (deploy/otbr-release) by itself, after a Server Update that worked, and
-- by Update on the Thread card (App.BorderRouterInstall; Update reuses the
-- network.installBorderRouter command, so no new permission). When the new
-- version does not reach the radio, deploy/setup-otbr.sh puts the previous one
-- back.
--
-- Notice: border_router.update_failed, when an update nobody pressed did not
-- work — nobody is watching that one. {to_version} is the version it tried,
-- {message} what happened, in a sentence (the previous version put back, or
-- not). An update somebody pressed shows on the card instead, and a success
-- sends nothing. Admins, by app notification, as Server Update Did Not Work.

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon) VALUES ('Rout.cb7c175a-b7d2-4333-a79f-def741dfae3e', 'Border Router Update Did Not Work', 'Fires when the border router could not be updated by itself after a server update. The Thread card in Matter Config says why.', 1, '2026-12-20T00:00:00.000Z', 'border_router.update_failed', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action (routine_cid, execution_order, action_type, target_cid, command, delay_ms, is_dangling, dangling_cid, target_routine_cid, on_error, enabled, created_at, is_parallel, condition_match, annunciator_cid, answer, answer_type, message, attribute_id, repeat_times, repeat_seconds) VALUES ('Rout.cb7c175a-b7d2-4333-a79f-def741dfae3e', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-12-20T00:00:00.000Z', 0, NULL, NULL, NULL, NULL, 'The border router could not be updated to version {to_version}. {message} The Thread card in Matter Config has the details.', NULL, NULL, NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_audience (routine_cid, execution_order, seq, kind, role, user_cid) VALUES ('Rout.cb7c175a-b7d2-4333-a79f-def741dfae3e', 1, 1, 'role', 'admin', NULL) ON CONFLICT DO NOTHING;
INSERT INTO routine_action_channel (routine_cid, execution_order, channel) VALUES ('Rout.cb7c175a-b7d2-4333-a79f-def741dfae3e', 1, 'app_notification') ON CONFLICT DO NOTHING;
