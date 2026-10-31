-- ============================================================================
-- 4006 — battery history   (schema v4.6)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- A device's battery is recorded as a time series, and charted from its
-- battery icon the way its signal is from the signal icon.
--
--   cluster_dict.describes_node — this cluster reports on the DEVICE (its
--     radio, its power), wherever it sits: never one of a service's
--     attributes. Wi-Fi diagnostics was told apart by name; a battery on a
--     functional endpoint (every YoLink sensor, some Matter devices) would
--     otherwise have become a reading of the service it rides on.
--
--   BatPercentRemaining — reported in half-percents (0–200). Resolved to a
--     percent here, as humidity's hundredths are, so the value stored and
--     charted is the one the icon shows. DeviceService.getBatteryLevel no
--     longer halves it.

ALTER TABLE cluster_dict ADD COLUMN describes_node INTEGER NOT NULL DEFAULT 0;

UPDATE cluster_dict SET describes_node = 1
 WHERE name IN ('PowerSource', 'Wi-FiNetworkDiagnostics');

UPDATE attribute_dict SET is_telemetry = 1, multiplier = 0.5, unit = '%'
 WHERE cluster_id = 47 AND name = 'BatPercentRemaining';
