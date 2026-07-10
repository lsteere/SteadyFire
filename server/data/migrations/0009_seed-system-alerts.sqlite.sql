-- ============================================================================
-- 0009 — Seed system default alerts (Bucket 3)
-- ============================================================================
-- The system alerts and their default actions have lived only in the
-- developer DB; a fresh install got an empty alert_ table, so every
-- Notification.triggerSystem(key) call (HealthMonitor network/border-router
-- transitions, node offline/online, system.error) silently no-op'd because
-- SYSTEM_ALERTS.get(key) returned undefined. The system_key strings are a
-- code contract — these rows must ship.
--
-- Conflict policy: INSERT OR IGNORE on the fixed alert_id / action_id. A box
-- that already carries these rows (incl. any pre-migration DB adopted at
-- head) keeps its own edits; only a truly empty table is seeded. system_key
-- is UNIQUE, so re-seeding can never duplicate a key.
--
-- The 4 recovery/reconnect alerts (border_router.reachable, network.reachable,
-- node.offline, node.online) ship is_active = 0 so a new install isn't chatty
-- on first reconnects; the user enables them when wanted. The 4 critical
-- alerts ship active. Rows exist either way so the keys always resolve.
-- ============================================================================

-- 8 system alerts
INSERT OR IGNORE INTO alert_
    (alert_id, name, description, priority, is_emergency, is_active, created_at, message_template, system_key)
VALUES
    ('Alert.a1b2c3d4-0002-4000-8000-000000000002', 'Border Router Restored', NULL, 'normal', 0, 0, '2026-06-05 00:24:26', 'Thread border router is back online.', 'border_router.reachable'),
    ('Alert.a1b2c3d4-0001-4000-8000-000000000001', 'Border Router Unreachable', NULL, 'urgent', 1, 1, '2026-06-05 00:24:26', 'Thread border router is unreachable. Thread devices are offline.', 'border_router.unreachable'),
    ('Alert.a1b2c3d4-0004-4000-8000-000000000004', 'Network Restored', NULL, 'normal', 0, 0, '2026-06-05 00:24:26', 'Network connection is back online.', 'network.reachable'),
    ('Alert.a1b2c3d4-0003-4000-8000-000000000003', 'Network Unreachable', NULL, 'urgent', 1, 1, '2026-06-05 00:24:26', 'Network connection is down.', 'network.unreachable'),
    ('Alert.4c6690c8-44cb-43c0-9e45-43a7af179330', 'Device Offline', NULL, 'normal', 0, 0, '2026-05-09 22:59:41', 'Device {node_name} is offline', 'node.offline'),
    ('Alert.7f3e9b1c-2a4d-4c6e-9b8a-1d2e3f4a5b6c', 'Critical Device Offline', 'Fires when a device flagged critical goes offline. Emergency — bypasses notification suppression.', 'urgent', 1, 1, '2026-06-01 14:54:48', 'CRITICAL: {node_name} is offline', 'node.offline.critical'),
    ('Alert.edfec414-3c17-4caa-9d76-a55fe5f0c8a0', 'Device Online', NULL, 'normal', 0, 0, '2026-05-09 22:59:42', 'Device {node_name} is back online', 'node.online'),
    ('Alert.eca99619-2caa-4bd2-ad01-957eb58d6f1e', 'System Error', NULL, 'normal', 0, 1, '2026-05-09 22:59:42', 'Error in {category}: {message}', 'system.error');

-- 22 default actions (app_notification always-on; audio needs a
-- default sound/target, email needs an admin with a channel — inert until then)
INSERT OR IGNORE INTO alert_action
    (action_id, alert_id, action_type, target_users, user_id, sound_type, sound_id, volume, is_active, target_role, audio_device_id, subject_template)
VALUES
    -- border_router.reachable
    ('Action.019eaa17-85da-773b-9b08-1be3aa48abc5', 'Alert.a1b2c3d4-0002-4000-8000-000000000002', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.a1b2c3d4-0002-4000-8000-000000000021', 'Alert.a1b2c3d4-0002-4000-8000-000000000002', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL),
    -- border_router.unreachable
    ('Action.019eaa17-3cc8-7a9e-852f-5f78bdb8ff2c', 'Alert.a1b2c3d4-0001-4000-8000-000000000001', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.a1b2c3d4-0001-4000-8000-000000000012', 'Alert.a1b2c3d4-0001-4000-8000-000000000001', 'audio', 'specific', NULL, 'tts', NULL, NULL, 1, NULL, NULL, NULL),
    ('Action.a1b2c3d4-0001-4000-8000-000000000011', 'Alert.a1b2c3d4-0001-4000-8000-000000000001', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL),
    -- network.reachable
    ('Action.019eaa19-bd22-7aad-980e-6da30140fc48', 'Alert.a1b2c3d4-0004-4000-8000-000000000004', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.019eaa19-bd33-7028-84d9-d3cb01af0f1f', 'Alert.a1b2c3d4-0004-4000-8000-000000000004', 'audio', 'all', NULL, 'tts', NULL, 80, 1, NULL, NULL, ''),
    ('Action.a1b2c3d4-0004-4000-8000-000000000041', 'Alert.a1b2c3d4-0004-4000-8000-000000000004', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL),
    -- network.unreachable
    ('Action.019eaa1a-05dd-75fc-a1ae-486158c37ba0', 'Alert.a1b2c3d4-0003-4000-8000-000000000003', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.a1b2c3d4-0003-4000-8000-000000000031', 'Alert.a1b2c3d4-0003-4000-8000-000000000003', 'audio', 'specific', NULL, 'tts', NULL, NULL, 1, NULL, NULL, NULL),
    ('Action.a1b2c3d4-0003-4000-8000-000000000032', 'Alert.a1b2c3d4-0003-4000-8000-000000000003', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL),
    -- node.offline
    ('Action.019eaa1a-5c57-7594-97d0-72d089b45cd5', 'Alert.4c6690c8-44cb-43c0-9e45-43a7af179330', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.a1b2c3d4-0005-4000-8000-000000000005', 'Alert.4c6690c8-44cb-43c0-9e45-43a7af179330', 'audio', 'all', NULL, 'tts', NULL, NULL, 1, NULL, NULL, NULL),
    ('Action.65b2335b-9d6e-4112-8cf5-8c1657ee1755', 'Alert.4c6690c8-44cb-43c0-9e45-43a7af179330', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL),
    -- node.offline.critical
    ('Action.019eaa19-2fdc-7a13-8b06-a1c3fab3a9f4', 'Alert.7f3e9b1c-2a4d-4c6e-9b8a-1d2e3f4a5b6c', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.019eaa19-2f88-79d4-9fc1-7abbab56983e', 'Alert.7f3e9b1c-2a4d-4c6e-9b8a-1d2e3f4a5b6c', 'audio', 'all', NULL, 'tts', NULL, 80, 1, NULL, NULL, ''),
    ('Action.8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', 'Alert.7f3e9b1c-2a4d-4c6e-9b8a-1d2e3f4a5b6c', 'email', 'all', NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL),
    -- node.online
    ('Action.019eaa1a-ab89-7caf-84b7-c42f7ac1704e', 'Alert.edfec414-3c17-4caa-9d76-a55fe5f0c8a0', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.a1b2c3d4-0006-4000-8000-000000000006', 'Alert.edfec414-3c17-4caa-9d76-a55fe5f0c8a0', 'audio', 'all', NULL, 'tts', NULL, NULL, 1, NULL, NULL, NULL),
    ('Action.12dfd1c7-7f32-45cd-972d-b86a68367072', 'Alert.edfec414-3c17-4caa-9d76-a55fe5f0c8a0', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL),
    -- system.error
    ('Action.019eaa1b-0ef1-7c52-8c0e-d571788c718d', 'Alert.eca99619-2caa-4bd2-ad01-957eb58d6f1e', 'app_notification', 'all', NULL, 'chime', NULL, 80, 1, NULL, NULL, ''),
    ('Action.2e2dfcef-a468-46e3-aa84-5a6569910f28', 'Alert.eca99619-2caa-4bd2-ad01-957eb58d6f1e', 'email', 'role', NULL, NULL, NULL, NULL, 1, 'admin', NULL, NULL);
