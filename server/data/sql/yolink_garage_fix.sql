-- ============================================================================
-- YoLink garage controller — drop custom OnOff labels (fix operate confirmation)
-- ============================================================================
-- Per the YoLink API, the GarageDoor controller has ONLY GarageDoor.toggle — a
-- contextless momentary pulse with no open/closed state. The custom Open/Closed
-- labels on its OnOff attribute (endpoint type 61006) made the operate
-- write-confirmation (which expects the generic On/Off value) never match the
-- resolved "Open" — producing a spurious "Confirmation timeout" even though the
-- door operated. Drop them so OnOff resolves via the generic On/Off rows.
--
-- The earlier yolink_garage_dict.sql seeded these rows; ON CONFLICT won't delete
-- them, so this removes them explicitly. Idempotent.
-- ============================================================================

BEGIN;

DELETE FROM cluster_adapter_dict
 WHERE protocol = 'YoLink' AND cluster_id = 6 AND endpoint_type_id = 61006;

COMMIT;
