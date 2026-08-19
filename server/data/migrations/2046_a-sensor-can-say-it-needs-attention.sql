-- ============================================================================
-- 2046 — a sensor can say it needs attention                  (schema v2.46)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Two facts every YoLink battery sensor has been reporting since the day it was
-- paired, both thrown away at the adapter because nothing here gave them a home:
--
--   * `state.alarmState.detectorError` — the device saying ITS OWN SENSOR is
--     faulty. Only LeakSensor reports it (checked live against all 12 types in
--     the account; no other type carries an alarmState block at all).
--   * a battery level low enough to need replacing. The LEVEL was already
--     mapped (47.12 BatPercentRemaining) but a percentage cannot be watched for
--     "getting low" — a watch matches a VALUE, not a slope — so the threshold
--     has to exist as a state of its own before anyone can be told about it.
--
-- ★ WHY THESE ARE ATTRIBUTES AND NOT `SITUATIONS`. The header over SITUATIONS
-- in shared/Severity.js draws exactly this line: that table is for things with
-- no device event to watch (a subsystem down, the server failing at something
-- it cannot retry). Migration 0020 REMOVED four keys of precisely the present
-- shape — condition.leak/smoke/CO/freeze — because a thing the world does, that
-- a device reports, is expressed by a watch directly and better. A faulty
-- detector and a flat cell are reported by the device. So they land here, as
-- ordinary watchable attributes, and the existing watch → routine → Tell
-- Someone pipeline does the alerting. No new subsystem, and the user picks the
-- response tier per device with the controls they already have.

-- Matter's home for "this sensor is not trustworthy". The cluster exists for
-- protocol 'Matter' already; YoLink had no row, which is the only reason the
-- flag had nowhere to land.
INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain,
     is_deprecated, is_utility, is_common)
VALUES
    ('YoLink', 128, 2, 'BooleanStateConfiguration',
     'Configuration and fault reporting for a boolean sensor.',
     'BOOLEAN_STATE_CONFIGURATION_CLUSTER', 'General', 0, 0, 0);

-- ⚠ suppress_watch = 0 ON BOTH, AND THAT IS THE POINT. The Matter row for
-- BatReplacementNeeded carries suppress_watch = 1, which removes an attribute
-- from the watch-source picklist (_resolveEndpointAttrRows in
-- server/classes/client/command/_shared.js). Copying that flag would have
-- shipped an attribute that is dutifully stored, logged, and impossible to
-- alert on — the whole reason for adding it, quietly absent.
--
-- suppress_routine = 1 mirrors 47.12: neither is writable, so neither is
-- something a routine can SET. is_telemetry = 0 follows migration 2008 — these
-- are states to be watched, not series to be charted.
INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, unit, value_category,
     multiplier, precision, conversion_type, min_value, max_value,
     is_writable, is_optional, is_nullable, suppress_watch, log_changes,
     suppress_routine, user_interactive, is_telemetry, display_in_ui,
     coalesce_transitions)
VALUES
    ('YoLink', 128, 7, 'SensorFault', 'boolean', NULL, 'mapped',
     1, 0, NULL, NULL, NULL,
     0, 1, 1, 0, 1,
     1, 0, 0, 0,
     0),
    ('YoLink', 47, 15, 'BatReplacementNeeded', 'boolean', NULL, 'mapped',
     1, 0, NULL, NULL, NULL,
     0, 1, 1, 0, 1,
     1, 0, 0, 0,
     0);

-- The words a person actually reads — in the watch picker, on the card, in the
-- log. endpoint_type_id 0 / 'Default' is the universal row: battery replacement
-- means the same thing on a door sensor as on a valve, so it is said once here
-- rather than copied per type.
--
-- hot_value marks the state that should read as ATTENTION-WORTHY, the same way
-- 'Leak Detected' does on 69.0 — so the icon system lights these without
-- anything device-specific being taught about them.
INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value,
     endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    ('YoLink', 47, 15, 'Battery OK',   'false', 0, 'Default', 0),
    ('YoLink', 47, 15, 'Battery Low',  'true',  0, 'Default', 1),
    ('YoLink', 128, 7, 'Sensor OK',    'false', 0, 'Default', 0),
    ('YoLink', 128, 7, 'Sensor Fault', 'true',  0, 'Default', 1);

-- LeakSensor is the only type that reports alarmState, so it is the only type
-- that gains the cluster. is_required 0: a sensor that has not reported since
-- boot must still index as a valid service, the same rule the Siren's battery
-- and signal clusters follow (migration 2010).
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 67, 128, 0, 1);
