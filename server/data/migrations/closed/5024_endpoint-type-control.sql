-- ============================================================================
-- 5024 — The catalog names the control a service type wears       (schema v5.24)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A thermostat's dial and a thermometer were chosen on the client by a table
-- keyed 'Matter.769', 'Matter.770', 'YoLink.770' — protocol names written into
-- the PWA, and a second protocol serving a type silently got the generic icon
-- until somebody added its line. The type's row says it now, and the client
-- keys its controls by this name alone (client/src/controls/index.js).
--
-- NULL is "no control of its own": the generic image treatment, as before.

ALTER TABLE endpoint_type_dict ADD COLUMN control text;

UPDATE endpoint_type_dict SET control = 'thermostat'
 WHERE protocol = 'Matter' AND endpoint_type_id = 769;
UPDATE endpoint_type_dict SET control = 'temperature_sensor'
 WHERE protocol IN ('Matter', 'YoLink') AND endpoint_type_id = 770;
