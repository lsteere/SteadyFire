-- ============================================================================
-- YoLink dictionary seed — Dimmer switch
-- ============================================================================
-- A YoLink Dimmer presents as one service: On/Off (cluster 6) + brightness
-- (LevelControl cluster 8). Reuses Matter's canonical ids/scales:
--   CurrentLevel raw 0-254, conversion_type 'level' -> percent (YoLink.resolveConversion)
--   brightness command: MoveToLevel/MoveToLevelWithOnOff Level 0-254 -> YoLink
--                       brightness 0-100 (YoLink._commandToYoLink)
-- Endpoint type 260 is Matter's DimmerSwitch (primary cluster On/Off = 6). Matter
-- models 260's clusters as CLIENT (it controls a light); the YoLink dimmer hosts
-- its own on/off + brightness, so we synthesize them as SERVER (is_server 1).
-- Cluster 6 + its On/Off commands are already seeded by yolink_dict_slice.sql;
-- cluster 54 (RSSI) by yolink_signal_dict.sql.
--
-- The level commands carry NO strict result (result_type NULL): YoLink brightness
-- is 0-100 and round-trips through 0-254 with rounding, so a from_param confirm
-- could mismatch. The setState reply + report update CurrentLevel directly.
--
-- Idempotent; hand-run migration.
-- ============================================================================

BEGIN;

INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain, is_deprecated, system_name, is_utility)
VALUES
    ('YoLink', 8, 6, 'LevelControl', 'Control of a characteristic such as brightness over a range.', 'LEVEL_CONTROL_CLUSTER', 'General', 0, 'LevelControl', 0)
ON CONFLICT (protocol, cluster_id) DO NOTHING;

INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, precision, conversion_type, unit, define,
     min_value, max_value, is_writable, is_optional, is_nullable, is_deprecated,
     suppress, suppress_display, suppress_trigger, log_changes, suppress_routine, user_interactive,
     system_name, include_with_primary, is_telemetry)
VALUES
    ('YoLink', 8, 0, 'CurrentLevel', 'int8u', 'numeric', 1, 0, 'level', NULL, 'CURRENT_LEVEL', '1', '254', 0, 0, 1, 0,  0, 0, 0, 1, 0, 1, 'CurrentLevel', 0, 0)
ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

INSERT INTO cluster_command_dict
    (protocol, cluster_id, command_id, name, direction, is_optional, is_provisional, description,
     suppress_routine, result_attribute_id, result_type, result_value, system_name)
VALUES
    ('YoLink', 8, 0, 'MoveToLevel',          'client', 0, 0, 'Set brightness to the given level.',            0, NULL, NULL, NULL, 'MoveToLevel'),
    ('YoLink', 8, 4, 'MoveToLevelWithOnOff', 'client', 1, 0, 'Set brightness and turn on/off accordingly.',   0, NULL, NULL, NULL, 'MoveToLevelWithOnOff')
ON CONFLICT (protocol, cluster_id, command_id) DO NOTHING;

INSERT INTO cluster_command_arg_dict
    (protocol, cluster_id, command_id, argument_id, name, type, min_value, max_value, is_optional, is_nullable, notes)
VALUES
    ('YoLink', 8, 0, 0, 'Level', 'int8u', '0', '254', 0, 0, 'Brightness 0-254'),
    ('YoLink', 8, 4, 0, 'Level', 'int8u', '0', '254', 0, 0, 'Brightness 0-254')
ON CONFLICT (protocol, cluster_id, command_id, argument_id) DO NOTHING;

INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, code_name, scope, system_name, primary_cluster_id)
VALUES
    ('YoLink', 260, 'DimmerSwitch', 'Simple', 'MA-dimmerswitch', 'Endpoint', 'DimmerSwitch', 6)
ON CONFLICT (protocol, endpoint_type_id) DO NOTHING;

INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 260, 6,  1, 1),   -- On/Off
    ('YoLink', 260, 8,  1, 1),   -- LevelControl (brightness)
    ('YoLink', 260, 54, 0, 1)    -- RSSI (signal)
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

COMMIT;
