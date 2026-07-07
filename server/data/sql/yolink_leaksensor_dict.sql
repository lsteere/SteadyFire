-- ============================================================================
-- YoLink dictionary seed — Water leak sensor (LeakSensor)
-- ============================================================================
-- Models a YoLink LeakSensor as a single synthesized endpoint (service) from
-- the flat YoLink state blob:
--   endpoint 1 -> LeakSensor (type 67): BooleanState(69) + battery(47) + signal(54)
--
-- Reuses Matter's canonical BooleanState cluster + the WaterLeakDetector device
-- type (67), so the domain + client treat it identically to a Matter water leak
-- detector. The adapter (YoLink.js) maps YoLink's state "normal"/"alert" to the
-- same raw form Matter uses: StateValue true = leak detected (the hot/alarm
-- state), false = dry. It's a read-only sensor — no commands.
--
-- BooleanState(69) + its StateValue attribute were first seeded by
-- yolink_garage_dict.sql, and clusters 47 (PowerSource) / 54 (WiFi RSSI) by
-- yolink_dict_slice.sql / yolink_signal_dict.sql. They're re-declared here with
-- ON CONFLICT DO NOTHING so this migration is self-contained (a leak sensor may
-- be added without the garage slice). Idempotent; hand-run migration
-- (see project_schema_location).
-- ============================================================================

BEGIN;

-- ── cluster_dict (BooleanState) ─────────────────────────────────────────────
INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain, is_deprecated, system_name, is_utility)
VALUES
    ('YoLink', 69, 3, 'BooleanState', 'A single boolean state (e.g. a contact/leak sensor).', 'BOOLEAN_STATE_CLUSTER', 'General', 0, 'BooleanState', 0)
ON CONFLICT (protocol, cluster_id) DO NOTHING;

-- ── attribute_dict (StateValue) ─────────────────────────────────────────────
INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, precision, define,
     min_value, max_value, is_writable, is_optional, is_nullable, is_deprecated,
     suppress, suppress_display, suppress_trigger, log_changes, suppress_routine, user_interactive,
     system_name, include_with_primary, is_telemetry)
VALUES
    ('YoLink', 69, 0, 'StateValue', 'boolean', 'mapped', 1, 0, 'STATE_VALUE', NULL, NULL, 0, 0, 0, 0,  0, 0, 0, 1, 0, 0, 'StateValue', 0, 0)
ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

-- ── cluster_adapter_dict ────────────────────────────────────────────────────
-- LeakSensor (BooleanState): false=No Leak (dry), true=Leak Detected (hot/alarm).
-- Type-scoped rows (endpoint_type_id 67) so a leak reads "Leak Detected", not the
-- generic On/Off labels. internal_value doubles as the display label (there is no
-- separate display column). The generic Default rows for cluster 69 were first
-- seeded by yolink_garage_dict.sql; re-declared here so this migration stands alone.
INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value, endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    ('YoLink', 69, 0, 'Off',           'false', 0,  'Default',    0),
    ('YoLink', 69, 0, 'On',            'true',  0,  'Default',    0),
    ('YoLink', 69, 0, 'No Leak',       'false', 67, 'LeakSensor', 0),
    ('YoLink', 69, 0, 'Leak Detected', 'true',  67, 'LeakSensor', 1)
ON CONFLICT (protocol, cluster_id, attribute_id, inbound_value, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_dict ──────────────────────────────────────────────────────
-- Type 67 = Matter WaterLeakDetector, relabeled "LeakSensor" for YoLink
-- (matching the YoLink device-type string, as DoorSensor/MotionSensor do).
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, code_name, scope, system_name, primary_cluster_id)
VALUES
    ('YoLink', 67, 'LeakSensor', 'Simple', 'MA-water-leak-detector', 'Endpoint', 'LeakSensor', 69)
ON CONFLICT (protocol, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_cluster_dict ──────────────────────────────────────────────
-- Server clusters the leak sensor exposes.
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 67, 69, 1, 1),   -- leak sensor: BooleanState
    ('YoLink', 67, 47, 0, 1),   -- leak sensor: PowerSource (battery)
    ('YoLink', 67, 54, 0, 1)    -- leak sensor: WiFi RSSI (signal)
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

COMMIT;
