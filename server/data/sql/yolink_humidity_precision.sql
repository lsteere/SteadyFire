-- ============================================================================
-- yolink_humidity_precision.sql
-- ----------------------------------------------------------------------------
-- Bump YoLink humidity (RelativeHumidityMeasurement 1029/0) resolution from
-- whole-percent to 0.1%. Temperature (1026/0) is already precision 1.
--
-- precision drives ValueResolver._resolveLinear's toFixed(): precision 0
-- rounded resolved humidity to whole numbers, so sub-1% changes never produced
-- a new value and weren't logged. precision 1 logs/charts humidity to 0.1%.
--
-- Idempotent (plain UPDATE; no-op once correct). Takes effect on next restart
-- (dictionaries load into memory only at startup).
-- ============================================================================

UPDATE attribute_dict
SET precision = 1
WHERE protocol = 'YoLink' AND cluster_id = 1029 AND attribute_id = 0;
