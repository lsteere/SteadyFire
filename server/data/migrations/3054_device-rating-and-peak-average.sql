-- ============================================================================
-- 3054 — a device's own rating, and Peak/Average off the watch picker   (schema v3.54)
-- design/Roadmap.md step 0, decisions D2 and D3
--
-- attribute_dict gains rates_attribute_id: this attribute is the DEVICE'S OWN
-- RATING of another attribute of the same cluster — a concentration cluster's
-- LevelValue (Low … Critical) grades its MeasuredValue. Null on everything else.
--
-- D2: once the rated value wears a Range, the Range is how the house grades it,
-- so the device's rating stops being offered as a watch source (never removed
-- from a watch that already uses it). The same fact names it
-- "CO₂ · Device rating" wherever an attribute is named (client readingLabel).
--
-- D3: the Peak and Average values and their windows are by-products of the
-- measured value, worth a glance and never a trigger.
--
-- The 10 concentration clusters: CO, CO₂, NO₂, O₃, PM2.5, formaldehyde, PM1,
-- PM10, TVOC, radon.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

ALTER TABLE attribute_dict ADD COLUMN rates_attribute_id integer;

UPDATE attribute_dict SET rates_attribute_id = 0
WHERE cluster_id IN (1036, 1037, 1043, 1045, 1066, 1067, 1068, 1069, 1070, 1071)
  AND attribute_id = 10;   -- LevelValue rates MeasuredValue

UPDATE attribute_dict SET suppress_watch = 1
WHERE cluster_id IN (1036, 1037, 1043, 1045, 1066, 1067, 1068, 1069, 1070, 1071)
  AND attribute_id IN (3, 4, 5, 6);   -- Peak, PeakWindow, Average, AverageWindow
