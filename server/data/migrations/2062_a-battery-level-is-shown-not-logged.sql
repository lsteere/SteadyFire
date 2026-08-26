-- ============================================================================
-- 2062 — a battery level is shown, not logged             (schema v2.62)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- PowerSource.BatPercentRemaining (47.12) stops writing event_log rows.
--
-- The battery level is ALREADY DISPLAYED — the indicator on the device card and
-- on the device page reads the live cluster attribute through
-- DeviceService.getBatteryLevel(), never a stored row. So every logged change
-- was a second, worse copy of something the UI shows continuously: a "battery
-- 88% → 86%" line in the audit trail beside the lock, the door and the routine
-- runs, telling the reader nothing the icon three inches away did not.
--
-- It is also the noisiest attribute a battery device reports. One Matter sensor
-- alone put 27 of the 36 rows here in, at a step of one percent every few hours,
-- and each one costs the audit trail a line of scroll.
--
-- ⚠ THIS DOES NOT MAKE BATTERY UNWATCHABLE. The watchable battery fact is
-- BatReplacementNeeded (47.15), seeded for exactly that in migration 2046 — a
-- boolean the device raises when it decides the cell is spent, which is the
-- question a routine actually asks. A percentage never was: suppress_watch = 1
-- on 47.12 on both protocols, and it stays set. Nothing loses a source here.
--
-- ⚠ AND IT DOES NOT MAKE IT A CHART EITHER. is_telemetry stays 0 — migration
-- 2008 cleared it deliberately (battery is a slow health property, not a
-- continuous measurement, and on YoLink it holds five distinct values). This
-- attribute is now recorded nowhere, which is the intent: it is read live.
--
-- Both protocols, because the divergence between them was the whole defect that
-- 2008 was written to fix and re-opening it would be a regression.
UPDATE attribute_dict
   SET log_changes = 0
 WHERE cluster_id   = 47
   AND attribute_id = 12;

-- The rows already written. They are the thing being complained about — a
-- cleared flag stops new lines but leaves the existing ones scrolling in the
-- log, so the request is only half honoured without this. The suffix pins
-- cluster 47 / attribute 12 on any protocol; no other attribute can match it.
DELETE FROM event_log
 WHERE event_type = 'attribute_change'
   AND target_cid LIKE '%.47.12';
