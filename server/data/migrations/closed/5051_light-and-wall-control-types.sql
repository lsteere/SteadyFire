-- ============================================================================
-- 5051 — Images for the light types; wall controls finished     (schema v5.51)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- 1. IMAGES. A type's image is only what service_image names, and seven types
-- whose artwork exists named none: a dimmable light drew its value as text.
-- Only where none is set, so a choice made in the Device Catalog stands.

UPDATE endpoint_type_dict SET service_image = 'DimmableLight'
 WHERE protocol = 'Matter' AND endpoint_type_id IN (256, 257) AND service_image IS NULL;
UPDATE endpoint_type_dict SET service_image = 'ColorLight'
 WHERE protocol = 'Matter' AND endpoint_type_id = 268 AND service_image IS NULL;
UPDATE endpoint_type_dict SET service_image = 'OnOffLightSwitch'
 WHERE protocol = 'Matter' AND endpoint_type_id = 259 AND service_image IS NULL;
UPDATE endpoint_type_dict SET service_image = 'DimmerSwitch'
 WHERE protocol = 'Matter' AND endpoint_type_id = 260 AND service_image IS NULL;
UPDATE endpoint_type_dict SET service_image = 'OnOffPlug-inUnit'
 WHERE protocol = 'Matter' AND endpoint_type_id = 267 AND service_image IS NULL;
UPDATE endpoint_type_dict SET service_image = 'HumiditySensor'
 WHERE protocol = 'Matter' AND endpoint_type_id = 775 AND service_image IS NULL;

-- 2. WALL CONTROLS. Matter 1.4's types for a wired-in load controller, Mounted
-- On/Off Control (271) and Mounted Dimmable Load Control (272), had no headline,
-- image or image rule. Set up as the On/Off Plug-in Unit is, under the names
-- people use for them.

UPDATE endpoint_type_dict SET name = 'WallSwitch', is_overridable = 1
 WHERE protocol = 'Matter' AND endpoint_type_id = 271;
UPDATE endpoint_type_dict SET name = 'WallDimmer', is_overridable = 1
 WHERE protocol = 'Matter' AND endpoint_type_id = 272;

UPDATE endpoint_type_dict SET primary_cluster_id = 6, primary_attribute_id = 0
 WHERE protocol = 'Matter' AND endpoint_type_id IN (271, 272) AND primary_cluster_id IS NULL;

UPDATE endpoint_type_dict SET service_image = 'OnOffLightSwitch'
 WHERE protocol = 'Matter' AND endpoint_type_id = 271 AND service_image IS NULL;
UPDATE endpoint_type_dict SET service_image = 'DimmerSwitch'
 WHERE protocol = 'Matter' AND endpoint_type_id = 272 AND service_image IS NULL;

INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value, subject)
SELECT T.protocol, T.endpoint_type_id, 1, 'hot', 6, 0, 'eq', 'On', NULL, 'attribute'
  FROM endpoint_type_dict T
 WHERE T.protocol = 'Matter' AND T.endpoint_type_id IN (271, 272)
   AND NOT EXISTS (SELECT 1 FROM endpoint_type_image_dict I
                    WHERE I.protocol = T.protocol
                      AND I.endpoint_type_id = T.endpoint_type_id);

-- 3. SUPERSET names the type this one extends. It was spelled for reading
-- ('On/Off Plug-in Unit') and matched no row's name ('On/OffPlug-inUnit').
-- Dictionaries.pickEndpointType follows it now, so it holds the name itself.

UPDATE endpoint_type_dict SET superset = REPLACE(superset, ' ', '')
 WHERE superset IS NOT NULL;
