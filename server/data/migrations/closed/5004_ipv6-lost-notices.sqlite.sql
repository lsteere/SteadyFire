-- ============================================================================
-- 5004 — say so when the LAN connection loses IPv6   (schema v5.4)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- HealthMonitor._checkLanIpv6 fires these on a confirmed loss and on its end.
-- A Wi-Fi drop can leave the interface with IPv4 only, so the network reads as
-- recovered while Wi-Fi Matter devices stay unreachable. Admins, by app and
-- email, like Memory Low: the network is still up, so both can be delivered.

INSERT OR IGNORE INTO "routine" ("routine_cid", "name", "description", "enabled", "created_at", "system_key", "icon")
VALUES ('Rout.a85b3dd5-bee7-4dbb-a642-46d5aa52ddff', 'IPv6 Lost',
        'Fires once when the server''s network connection has had no IPv6 address for several health checks in a row. Wi-Fi Matter devices, and Thread devices reached through another server''s border router, cannot be reached until it is back.',
        1, '2026-11-12T00:00:00.000Z', 'network.ipv6_lost', NULL);
INSERT OR IGNORE INTO "routine" ("routine_cid", "name", "description", "enabled", "created_at", "system_key", "icon")
VALUES ('Rout.39084d53-f431-4776-9c17-6e53f26e6f4f', 'IPv6 Restored', NULL,
        1, '2026-11-12T00:00:00.000Z', 'network.ipv6_restored', NULL);

INSERT OR IGNORE INTO "routine_action" ("routine_cid", "execution_order", "action_type", "target_cid", "command", "delay_ms", "is_dangling", "dangling_cid", "target_routine_cid", "on_error", "enabled", "created_at", "is_parallel", "condition_match", "annunciator_cid", "answer", "answer_type", "message", "attribute_id", "repeat_times", "repeat_seconds")
VALUES ('Rout.a85b3dd5-bee7-4dbb-a642-46d5aa52ddff', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-12T00:00:00.000Z', 0, NULL, NULL, NULL, NULL,
        'The server''s network connection has lost IPv6. Wi-Fi Matter devices can''t be reached until it is back. Restarting the server''s computer usually brings it back.', NULL, NULL, NULL);
INSERT OR IGNORE INTO "routine_action" ("routine_cid", "execution_order", "action_type", "target_cid", "command", "delay_ms", "is_dangling", "dangling_cid", "target_routine_cid", "on_error", "enabled", "created_at", "is_parallel", "condition_match", "annunciator_cid", "answer", "answer_type", "message", "attribute_id", "repeat_times", "repeat_seconds")
VALUES ('Rout.39084d53-f431-4776-9c17-6e53f26e6f4f', 1, 'notify', NULL, NULL, NULL, 0, NULL, NULL, 'continue', 1, '2026-11-12T00:00:00.000Z', 0, NULL, NULL, NULL, NULL,
        'The server''s network connection has IPv6 again.', NULL, NULL, NULL);

INSERT OR IGNORE INTO "routine_action_audience" ("routine_cid", "execution_order", "seq", "kind", "role", "user_cid")
VALUES ('Rout.a85b3dd5-bee7-4dbb-a642-46d5aa52ddff', 1, 1, 'role', 'admin', NULL);
INSERT OR IGNORE INTO "routine_action_audience" ("routine_cid", "execution_order", "seq", "kind", "role", "user_cid")
VALUES ('Rout.39084d53-f431-4776-9c17-6e53f26e6f4f', 1, 1, 'role', 'admin', NULL);

INSERT OR IGNORE INTO "routine_action_channel" ("routine_cid", "execution_order", "channel") VALUES ('Rout.a85b3dd5-bee7-4dbb-a642-46d5aa52ddff', 1, 'app_notification');
INSERT OR IGNORE INTO "routine_action_channel" ("routine_cid", "execution_order", "channel") VALUES ('Rout.a85b3dd5-bee7-4dbb-a642-46d5aa52ddff', 1, 'email');
INSERT OR IGNORE INTO "routine_action_channel" ("routine_cid", "execution_order", "channel") VALUES ('Rout.39084d53-f431-4776-9c17-6e53f26e6f4f', 1, 'app_notification');
INSERT OR IGNORE INTO "routine_action_channel" ("routine_cid", "execution_order", "channel") VALUES ('Rout.39084d53-f431-4776-9c17-6e53f26e6f4f', 1, 'email');
