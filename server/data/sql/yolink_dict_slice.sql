-- ============================================================================
-- YoLink dictionary seed — VERTICAL SLICE (Motion Sensor + AC Plug)
-- ============================================================================
-- Second protocol, added to test the protocol-neutral architecture.
--
-- Design decision (see project_yolink_adapter memory): YoLink devices reuse
-- Matter's CANONICAL cluster/attribute/endpoint-type IDs and system_names —
-- only the `protocol` PK column differs ('YoLink' vs 'Matter'). A YoLink motion
-- sensor therefore surfaces as the same OccupancySensing(1030) cluster as a
-- Matter one, and the entire domain + client layer treats them identically.
--
-- The YoLink adapter (YoLink.js) normalizes YoLink's flat device state to the
-- SAME raw representation Matter uses (OnOff -> "true"/"false", Occupancy ->
-- 0/1, battery -> Matter's 0–200 half-percent scale), so these rows are exact
-- mirrors of the Matter rows. No client change; no new cluster vocabulary.
--
-- Slice scope: clusters 6 (On/Off), 1030 (OccupancySensing), 47 (PowerSource);
-- endpoint types 266 (On/OffPlug-inUnit) and 263 (OccupancySensor).
--
-- Idempotent: safe to re-run. Hand-run migration (see project_schema_location).
-- ============================================================================

BEGIN;

-- ── cluster_dict ────────────────────────────────────────────────────────────
INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain, is_deprecated, system_name, is_utility)
VALUES
    ('YoLink', 6,    6, 'On/Off',           'Attributes and commands for switching devices between On and Off states.', 'ON_OFF_CLUSTER',            'General',               0, 'On/Off',           0),
    ('YoLink', 47,   3, 'PowerSource',       'Describes the configuration and capabilities of a physical power source that provides power to the Node.', 'POWER_SOURCE_CLUSTER', 'CHIP', 0, 'PowerSource', 0),
    ('YoLink', 1030, 7, 'OccupancySensing',  'Interface to occupancy sensing functionality, including notifications of occupancy status.', 'OCCUPANCY_SENSING_CLUSTER', 'Measurement & Sensing', 0, 'OccupancySensing', 0)
ON CONFLICT (protocol, cluster_id) DO NOTHING;

-- ── attribute_dict ──────────────────────────────────────────────────────────
-- Only the attributes the slice actually emits get dict rows; ValueResolver
-- looks up each synthesized attribute here.
--   6/0    OnOff               (mapped, primary state of the plug)
--   1030/0 Occupancy           (mapped, primary state of the motion sensor)
--   47/12  BatPercentRemaining (numeric, Matter 0–200 half-percent scale)
INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, precision, define,
     min_value, max_value, is_writable, is_optional, is_nullable, is_deprecated,
     suppress, suppress_display, suppress_trigger, log_changes, suppress_routine, user_interactive,
     system_name, include_with_primary, is_telemetry)
VALUES
    ('YoLink', 6,    0,  'OnOff',               'boolean',  'mapped',  1, 0, 'ON_OFF',                          NULL, NULL,  0, 0, 0, 0,  0, 0, 0, 1, 0, 1, 'OnOff',               0, 0),
    ('YoLink', 1030, 0,  'Occupancy',           'OccupancyBitmap', 'mapped', 1, 0, 'OCCUPANCY',                NULL, '1',   0, 0, 0, 0,  0, 0, 0, 1, 0, 0, 'Occupancy',           0, 0),
    ('YoLink', 47,   12, 'BatPercentRemaining', 'int8u',    'numeric', 1, 0, 'POWER_SOURCE_BAT_PERCENT_REMAINING', NULL, '200', 0, 1, 1, 0, 0, 0, 1, 1, 1, 0, 'BatPercentRemaining', 0, 0)
ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

-- ── cluster_command_dict ────────────────────────────────────────────────────
-- On/Off control commands for the plug. result_type/result_value drive the
-- optimistic write-confirmation (Off -> OnOff False, On -> OnOff True).
INSERT INTO cluster_command_dict
    (protocol, cluster_id, command_id, name, direction, is_optional, is_provisional, description,
     suppress_routine, result_attribute_id, result_type, result_value, system_name)
VALUES
    ('YoLink', 6, 0, 'Off',    'client', 0, 0, 'Enter the Off state.',                0, 0, 'static',   'False', 'Off'),
    ('YoLink', 6, 1, 'On',     'client', 1, 0, 'Enter the On state.',                 0, 0, 'static',   'True',  'On'),
    ('YoLink', 6, 2, 'Toggle', 'client', 1, 0, 'Toggle between the On and Off state.', 0, 0, 'inverted', NULL,   'Toggle')
ON CONFLICT (protocol, cluster_id, command_id) DO NOTHING;

-- ── cluster_adapter_dict (inbound raw value -> internal/hot value) ───────────
-- The adapter emits canonical raw values, so these mirror Matter exactly.
INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value, zdisplay_name, endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    ('YoLink', 6,    0, 'Off',    'false', 'Off',    0,   'Default',      0),
    ('YoLink', 6,    0, 'On',     'true',  'On',     0,   'Default',      1),
    ('YoLink', 1030, 0, 'Clear',  '0',     'Clear',  0,   'Default',      0),
    ('YoLink', 1030, 0, 'Motion', '1',     'Motion', 0,   'Default',      1),
    ('YoLink', 1030, 0, 'Clear',  '0',     'Clear',  263, 'MotionSensor', 0),
    ('YoLink', 1030, 0, 'Motion', '1',     'Motion', 263, 'MotionSensor', 1)
ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_dict ──────────────────────────────────────────────────────
-- Reuse Matter's exact type IDs so primary_cluster_id (the primary-state
-- resolver) works unchanged.
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, code_name, scope, system_name, primary_cluster_id)
VALUES
    ('YoLink', 266, 'On/OffPlug-inUnit', 'Simple', 'MA-onoffpluginunit', 'Endpoint', 'On/OffPlug-inUnit', 6),
    ('YoLink', 263, 'MotionSensor',      'Simple', 'MA-occupancysensor', 'Endpoint', 'MotionSensor',      1030)
ON CONFLICT (protocol, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_cluster_dict ──────────────────────────────────────────────
-- Server clusters each synthesized endpoint type exposes.
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 266, 6,    1, 1),   -- plug:   On/Off
    ('YoLink', 263, 1030, 1, 1),   -- motion: OccupancySensing
    ('YoLink', 263, 47,   1, 1)    -- motion: PowerSource (battery)
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

COMMIT;
