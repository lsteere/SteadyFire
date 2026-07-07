-- ============================================================================
-- YoLink dictionary seed — Temp/Humidity sensor (THSensor), MULTI-SERVICE
-- ============================================================================
-- Models a YoLink THSensor as TWO synthesized endpoints (services) from one
-- flat YoLink state blob — the first multi-service YoLink device, to exercise
-- the multi-service UI/domain path:
--   endpoint 1 → TemperatureSensor (type 770): TemperatureMeasurement(1026) + battery(47)
--   endpoint 2 → HumiditySensor   (type 775): RelativeHumidityMeasurement(1029)
--
-- Reuses Matter's canonical cluster/attribute/endpoint-type IDs + system_names
-- and raw value scales, so the domain + client treat these identically to a
-- Matter temp/humidity combo sensor. The adapter emits the same raw forms:
--   temperature → °C × 100   (multiplier 0.01)
--   humidity    → %RH × 100  (unit "0.01% RH")
-- Both are numeric (no cluster_adapter_dict) and is_telemetry=1, matching Matter
-- (measurements chart; battery stays event-log, is_telemetry=0).
--
-- Cluster 47 (PowerSource) + its BatPercentRemaining attribute were already
-- seeded by yolink_dict_slice.sql. Idempotent; hand-run migration.
-- ============================================================================

BEGIN;

-- ── cluster_dict ────────────────────────────────────────────────────────────
INSERT INTO cluster_dict
    (protocol, cluster_id, revision, name, description, define, domain, is_deprecated, system_name, is_utility)
VALUES
    ('YoLink', 1026, 4, 'TemperatureMeasurement',      'Measurement of temperature.',        'TEMPERATURE_MEASUREMENT_CLUSTER',       'Measurement & Sensing', 0, 'TemperatureMeasurement',      0),
    ('YoLink', 1029, 3, 'RelativeHumidityMeasurement', 'Measurement of relative humidity.',  'RELATIVE_HUMIDITY_MEASUREMENT_CLUSTER', 'Measurement & Sensing', 0, 'RelativeHumidityMeasurement', 0)
ON CONFLICT (protocol, cluster_id) DO NOTHING;

-- ── attribute_dict ──────────────────────────────────────────────────────────
-- Numeric measured values, mirroring Matter's raw scale + telemetry flag.
INSERT INTO attribute_dict
    (protocol, cluster_id, attribute_id, name, type, value_category, multiplier, precision, unit, define,
     min_value, max_value, is_writable, is_optional, is_nullable, is_deprecated,
     suppress, suppress_display, suppress_trigger, log_changes, suppress_routine, user_interactive,
     system_name, include_with_primary, is_telemetry)
VALUES
    ('YoLink', 1026, 0, 'MeasuredValue', 'temperature', 'numeric', 0.01, 1, '°C', 'MEASURED_VALUE', '-27315', NULL,    0, 0, 1, 0,  0, 0, 0, 1, 0, 0, 'MeasuredValue', 0, 1),
    -- Raw is %RH × 100 (Matter's 0.01%-RH scale). multiplier 0.01 + unit "%" so the
    -- resolved value is a real percentage (45, "45%") — correct for display AND for
    -- trigger comparisons. (Matter's own 1029/0 row uses multiplier 1, which would
    -- resolve to 4500 — a latent display bug there, fixed correctly here for YoLink.)
    ('YoLink', 1029, 0, 'MeasuredValue', 'int16u',      'numeric', 0.01, 1, '%',  'MEASURED_VALUE', NULL,     '10000', 0, 0, 1, 0,  0, 0, 0, 1, 0, 0, 'MeasuredValue', 0, 1)
ON CONFLICT (protocol, cluster_id, attribute_id) DO NOTHING;

-- Self-heal the humidity scale if an earlier version of this seed (multiplier 1,
-- unit "0.01% RH"; or precision 0) was already applied — ON CONFLICT above won't
-- update it. Precision 1 → resolve/log humidity to 0.1%. Idempotent; no-op once correct.
UPDATE attribute_dict SET multiplier = 0.01, precision = 1, unit = '%'
WHERE protocol = 'YoLink' AND cluster_id = 1029 AND attribute_id = 0;

-- ── endpoint_type_dict ──────────────────────────────────────────────────────
INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, code_name, scope, system_name, primary_cluster_id)
VALUES
    ('YoLink', 770, 'TemperatureSensor', 'Simple', 'MA-tempsensor',     'Endpoint', 'TemperatureSensor', 1026),
    ('YoLink', 775, 'HumiditySensor',    'Simple', 'MA-humiditysensor', 'Endpoint', 'HumiditySensor',    1029)
ON CONFLICT (protocol, endpoint_type_id) DO NOTHING;

-- ── endpoint_type_cluster_dict ──────────────────────────────────────────────
-- Server clusters each synthesized endpoint exposes. Battery rides on the
-- temperature endpoint (the device has one physical battery; getBatteryLevel
-- scans the whole node, so device-level battery still resolves).
INSERT INTO endpoint_type_cluster_dict
    (protocol, endpoint_type_id, cluster_id, is_required, is_server)
VALUES
    ('YoLink', 770, 1026, 1, 1),   -- temperature service: TemperatureMeasurement
    ('YoLink', 770, 47,   1, 1),   -- temperature service: PowerSource (battery)
    ('YoLink', 775, 1029, 1, 1)    -- humidity service: RelativeHumidityMeasurement
ON CONFLICT (protocol, endpoint_type_id, cluster_id) DO NOTHING;

COMMIT;
