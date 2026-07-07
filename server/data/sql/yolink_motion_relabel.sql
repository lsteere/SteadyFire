-- ============================================================================
-- YoLink: relabel endpoint type 263 as "MotionSensor" (was "OccupancySensor")
-- ============================================================================
-- YoLink YS7804-UC (and siblings) are MOTION sensors, not occupancy sensors.
-- The OccupancySensing cluster (1030) stays — it is the correct presence
-- cluster — only the device-type LABEL and the detected-state label change:
--   endpoint type 263:  "OccupancySensor" -> "MotionSensor"
--   state value (1030/0, inbound '1'):  "Occupied" -> "Motion"
--
-- YoLink rows only; Matter's own type 263 is a separate protocol row, untouched.
-- Repairs a DB seeded by the earlier yolink_dict_slice.sql (ON CONFLICT there
-- won't update existing rows). Idempotent.
-- ============================================================================

BEGIN;

UPDATE endpoint_type_dict
   SET name = 'MotionSensor', system_name = 'MotionSensor'
 WHERE protocol = 'YoLink' AND endpoint_type_id = 263;

UPDATE cluster_adapter_dict
   SET internal_value = 'Motion', zdisplay_name = 'Motion'
 WHERE protocol = 'YoLink' AND cluster_id = 1030 AND attribute_id = 0 AND inbound_value = '1';

UPDATE cluster_adapter_dict
   SET endpoint_type_name = 'MotionSensor'
 WHERE protocol = 'YoLink' AND cluster_id = 1030 AND attribute_id = 0 AND endpoint_type_id = 263;

COMMIT;
