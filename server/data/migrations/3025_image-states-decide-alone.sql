-- ============================================================================
-- 3025 — image states are the only thing that picks a picture   (schema v3.25)
-- Migration 3024 put an ordered rule list in front of the old hot/cold axis.
-- This retires the axis, so one place decides the image:
--
--   · Every type whose image attribute had a hot value gets that value as its
--     rule ("hot when On"). Seeded from the polarity in effect — a type's own
--     override rows where it has them, else the generic pair — so every card
--     looks the same as before. A type that already has rules is left alone.
--   · A type with rules and none holding is COLD (the rules say when it is
--     active); a type with no rules is hot while online — what the always-hot
--     flag and the no-hot-value types already showed.
--   · endpoint_type_dict.icon_always_hot and .identity_attribute_id go. The
--     first is "no rules" now; the second named the attribute a rule names.
--
-- cluster_adapter_dict.hot_value stays: it still colours a value shown as TEXT
-- (a type with no artwork) bright or dim. It no longer touches an image.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

-- Local Annunciator
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Local', 61009, 1, 'hot', 6, 0, 'eq', 'Sounding', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Local' AND endpoint_type_id = 61009);

-- Matter DoorLock
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 10, 1, 'hot', 257, 0, 'eq', 'Locked', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 10);

-- Matter ContactSensor
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 21, 1, 'hot', 69, 0, 'eq', 'Open', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 21);

-- Matter On/OffLight
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 256, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 256);

-- Matter DimmableLight
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 257, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 257);

-- Matter On/OffLightSwitch
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 259, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 259);

-- Matter DimmerSwitch
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 260, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 260);

-- Matter OccupancySensor
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 263, 1, 'hot', 1030, 0, 'eq', 'Motion', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 263);

-- Matter On/OffPlug-inUnit
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 266, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 266);

-- Matter DimmablePlug-inUnit
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 267, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 267);

-- Matter ColorTemperatureLight
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 268, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 268);

-- Matter ExtendedColorLight
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'Matter', 269, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 269);

-- YoLink DoorSensor
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 21, 1, 'hot', 69, 0, 'eq', 'Open', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 21);

-- YoLink LeakSensor
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 67, 1, 'hot', 69, 0, 'eq', 'Leak Detected', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 67);

-- YoLink DimmerSwitch
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 260, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 260);

-- YoLink MotionSensor
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 263, 1, 'hot', 1030, 0, 'eq', 'Motion', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 263);

-- YoLink On/OffPlug-inUnit
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 266, 1, 'hot', 6, 0, 'eq', 'On', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 266);

-- YoLink GarageDoor
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 61006, 1, 'hot', 6, 0, 'eq', 'Open', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 61006);

-- YoLink Valve
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 61007, 1, 'hot', 6, 0, 'eq', 'Open', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 61007);

-- YoLink Siren
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 61008, 1, 'hot', 6, 0, 'eq', 'Sounding', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 61008);

-- YoLink Annunciator
INSERT INTO endpoint_type_image_dict (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id, comparison_operator, internal_value, threshold_value)
SELECT 'YoLink', 61009, 1, 'hot', 6, 0, 'eq', 'Sounding', NULL
 WHERE NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict WHERE protocol = 'YoLink' AND endpoint_type_id = 61009);

ALTER TABLE endpoint_type_dict DROP COLUMN icon_always_hot;
ALTER TABLE endpoint_type_dict DROP COLUMN identity_attribute_id;
