-- ============================================================================
-- 3076 — light sensor type 2 reads as Unknown   (schema v3.76)
-- The IKEA MYGGSPRAY motion sensor (firmware 1.1.4) reports Illuminance
-- Measurement's LightSensorType as 2. The spec defines only 0 (Photodiode)
-- and 1 (CMOS) and says a sensor of unknown type reports null, so 2 is a
-- reserved value; with no row for it every report logged MISSING_DATA.
-- It maps to Unknown, the spec's own meaning for a type the sensor cannot
-- state and the word the catalog already uses for one.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

INSERT INTO cluster_adapter_dict (protocol, cluster_id, attribute_id, internal_value, inbound_value, endpoint_type_id, endpoint_type_name, hot_value)
VALUES ('Matter', 1024, 4, 'Unknown', '2', 0, 'Default', 0);
