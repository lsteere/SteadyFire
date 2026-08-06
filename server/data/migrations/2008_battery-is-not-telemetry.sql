-- ============================================================================
-- 2008 — battery level is not telemetry   (schema v2.8)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The Sensor History section on a device page charts every attribute flagged
-- attribute_dict.is_telemetry, and YoLink's BatPercentRemaining was the one
-- battery attribute in the catalog carrying that flag — so a YoLink device
-- offered a battery chart while the identical Matter attribute (cluster 47,
-- attribute 12) did not.
--
-- ★ TELEMETRY MEANS A CONTINUOUS SENSED MEASUREMENT — illuminance, temperature,
-- RMS current: a value that moves on its own and whose SHAPE OVER TIME is the
-- information. Battery is not that. It is a slow-moving health property read
-- off the device, and on YoLink it is not even continuous: the adapter maps a
-- 0–4 level to the Matter 0–200 scale by multiplying by 50 (YoLink.js), so the
-- series can only ever hold five distinct values. A chart of it is a staircase
-- with four steps in it, drawn from four data points a month.
--
-- ⚠ This does NOT change how battery is displayed. The battery indicator reads
-- the live cluster attribute through DeviceService.getBatteryLevel(), never the
-- telemetry store — so nothing about the level shown on a card or a device page
-- depends on the flag being cleared here.
--
-- Both flags move, because the divergence from Matter was the whole defect and
-- half a revert would leave battery changes recorded nowhere: Event.js routes a
-- change to the telemetry store when is_telemetry=1 and to the event_log audit
-- trail when log_changes=1 (auditedNow = log_changes && !isTelemetry). YoLink
-- sat at 1/0, Matter at 0/1. Clearing is_telemetry alone would silently drop
-- battery history entirely rather than move it, so log_changes is raised to
-- match — the same discrete "battery dropped a step" row Matter already writes.
UPDATE attribute_dict
   SET is_telemetry = 0,
       log_changes  = 1
 WHERE protocol     = 'YoLink'
   AND cluster_id   = 47
   AND attribute_id = 12;

-- The readings already captured under the old flag. They are unreachable now —
-- the chart list is built from is_telemetry, so nothing can render these — and
-- they would otherwise ride the retention rollup forever as dead rows. The
-- suffix pins cluster 47 / attribute 12 (PowerSource.BatPercentRemaining) on
-- any protocol; no other attribute can match it.
DELETE FROM telemetry
 WHERE target_cid LIKE '%.47.12';
