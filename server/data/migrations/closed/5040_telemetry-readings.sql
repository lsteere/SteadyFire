-- ============================================================================
-- 5040 — Sensor History's readings as a table                  (schema v5.40)
-- Hand-written migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Sensor History switches between its chart and a table of the raw readings
-- behind it (user, 2026-12-14). Whoever can read the chart can read the
-- readings it is drawn from, so it takes telemetry.getSeries' capability.
--
-- telemetry.getReadings   one page of a reading's raw values, newest first

INSERT INTO authz_command (command, capability) VALUES ('telemetry.getReadings', 'read') ON CONFLICT DO NOTHING;
