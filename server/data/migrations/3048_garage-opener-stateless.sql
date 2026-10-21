-- ============================================================================
-- 3048 — the YoLink garage opener is a button, not a state   (schema v3.48)
-- design/Roadmap.md step 1
--
-- The YoLink Garage Door Controller's open/closed was YoLink flipping its own
-- record on every toggle it sent; it never saw the door. A plain momentary
-- relay has no such state at all. Its definition (GarageDoor.json) now maps no
-- state and declares cluster 6 stateless: it takes Toggle and nothing else,
-- and the door's state comes from the door sensor.
--
-- Its image rule ("hot when Open") tested the attribute that is gone and could
-- never hold again. A momentary button rests cold (the agreed rule, as for the
-- fob, type 15).
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

DELETE FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 61006;

INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value, subject)
VALUES ('YoLink', 61006, 1, 'cold', NULL, NULL, 'eq', NULL, NULL, 'attribute');
