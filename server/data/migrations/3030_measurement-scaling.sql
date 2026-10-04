-- ============================================================================
-- 3030 — measurements read in their real units   (schema v3.30)
-- Three Matter readings carried their wire scale in the UNIT text instead of
-- the multiplier, so the scale was printed beside the number and never applied:
-- a humidity of 52.98% read "5298" followed by "0.01% RH". Each now scales the
-- way its YoLink twin (and the temperature beside it) always has.
--   RelativeHumidityMeasurement  hundredths of a percent  -> %    (x0.01)
--   PressureMeasurement          tenths of a kilopascal   -> kPa  (x0.1)
--   ElectricalPowerMeasurement   Frequency in millihertz  -> Hz   (x0.001)
-- Rows whose multiplier also scales what a routine WRITES (transition times in
-- tenths of a second, thermostat calibration) are left as they are: changing
-- them would change what every saved routine sends.
--
-- Humidity history was recorded at the old scale, so it is rescaled with the
-- row; otherwise its chart would fall a hundredfold at the moment of the fix.
-- No pressure or frequency history exists to move.
--
-- Concentration readings (CO2, PM1, PM2.5, PM10, radon) drop to whole numbers.
-- Their unit is the DEVICE's choice (Matter.reportedUnit), but these five are
-- whole numbers in any unit a device offers for them. Formaldehyde, ozone, NO2,
-- CO and TVOC keep two places: in ppm they read like 0.03.
--
-- A null reading was recorded as 0 (Number(null) is 0; fixed in Event.js):
-- a Matter sensor reports null for a few seconds after a reboot while it warms
-- up, and every chart drew a spike to the floor there. Those zeros are removed
-- where they cannot be real — exactly 0, on a temperature, humidity, pressure or
-- air-concentration reading, between two readings both further than 5 from it.
-- (A plug's 0 W is left alone: a load really can drop out for a moment.) The
-- hours they fell in lose their rollup, and the maintenance sweep rebuilds
-- those hours from the cleaned readings with its own code — it rolls up every
-- missing hour, and it runs before raw readings are pruned.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

UPDATE attribute_dict SET multiplier = 0.01, unit = '%', precision = 1
 WHERE protocol = 'Matter' AND cluster_id = 1029 AND attribute_id IN (0, 1, 2, 3);

UPDATE attribute_dict SET multiplier = 0.1, unit = 'kPa', precision = 1
 WHERE protocol = 'Matter' AND cluster_id = 1027 AND attribute_id IN (0, 1, 2, 3);

UPDATE attribute_dict SET multiplier = 0.001, unit = 'Hz', precision = 1
 WHERE protocol = 'Matter' AND cluster_id = 144 AND attribute_id = 14;

UPDATE attribute_dict SET precision = 0
 WHERE protocol = 'Matter' AND cluster_id IN (1037, 1066, 1068, 1069, 1071)
   AND type = 'single';

UPDATE telemetry SET value = ROUND(CAST(value * 0.01 AS numeric), 2)
 WHERE target_cid LIKE 'Matter.%.1029.0';

UPDATE telemetry_rollup
   SET min_value = ROUND(CAST(min_value * 0.01 AS numeric), 2),
       max_value = ROUND(CAST(max_value * 0.01 AS numeric), 2),
       avg_value = ROUND(CAST(avg_value * 0.01 AS numeric), 2)
 WHERE target_cid LIKE 'Matter.%.1029.0';

CREATE TEMP TABLE telemetry_null_zero AS
SELECT target_cid, recorded_at
  FROM (SELECT target_cid, recorded_at, value,
               LAG(value)  OVER (PARTITION BY target_cid ORDER BY recorded_at) AS prev_value,
               LEAD(value) OVER (PARTITION BY target_cid ORDER BY recorded_at) AS next_value
          FROM telemetry
         WHERE target_cid LIKE 'Matter.%.1026.0'                  -- temperature
            OR target_cid LIKE 'Matter.%.1027.0'                  -- pressure
            OR target_cid LIKE 'Matter.%.1029.0'                  -- humidity
            OR target_cid LIKE 'Matter.%.1036.0' OR target_cid LIKE 'Matter.%.1037.0'
            OR target_cid LIKE 'Matter.%.1043.0' OR target_cid LIKE 'Matter.%.1045.0'
            OR target_cid LIKE 'Matter.%.1066.0' OR target_cid LIKE 'Matter.%.1067.0'
            OR target_cid LIKE 'Matter.%.1068.0' OR target_cid LIKE 'Matter.%.1069.0'
            OR target_cid LIKE 'Matter.%.1070.0' OR target_cid LIKE 'Matter.%.1071.0') AS t
 WHERE value = 0 AND ABS(prev_value) > 5 AND ABS(next_value) > 5;

DELETE FROM telemetry_rollup
 WHERE granularity = 'hour'
   AND EXISTS (SELECT 1 FROM telemetry_null_zero z
                WHERE z.target_cid = telemetry_rollup.target_cid
                  AND SUBSTR(z.recorded_at, 1, 13) || ':00:00Z' = telemetry_rollup.bucket);

DELETE FROM telemetry
 WHERE EXISTS (SELECT 1 FROM telemetry_null_zero z
                WHERE z.target_cid = telemetry.target_cid
                  AND z.recorded_at = telemetry.recorded_at
                  AND telemetry.value = 0);

DROP TABLE telemetry_null_zero;
