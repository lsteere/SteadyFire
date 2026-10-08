-- ============================================================================
-- 3038 — the picture follows the worst band   (schema v3.38)
-- An image rule can test the service's WORST RANGE LEVEL instead of one of its
-- attributes (design/Ranges_Design.md §1.5, phase 2b). The level → image map
-- is stated once per device type, as ordinary first-match image rules:
-- "worst level ≥ 3 → poor".
--
-- `subject` says what a row tests: 'attribute' (every row until now) or
-- 'level'. A level row leaves cluster_id/attribute_id NULL, compares with
-- 'gte', and holds the level (0–5) in internal_value. The DEFAULT row stays
-- what it was: subject 'attribute' with no attribute.
--
-- The Matter air-quality sensor (type 44) stops taking its picture from the
-- device's own AirQuality rating (cluster 91), whose coarse Low/High levels
-- made it jump from Good to Poor. It takes the worst level of the Ranges on
-- its readings; with none attached, the default (good) holds. Its rating is
-- no longer printed as the picture's caption: the worst band is printed there,
-- and the rating becomes an ordinary chip ("Device rating").
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE endpoint_type_image_dict ADD COLUMN subject text NOT NULL DEFAULT 'attribute';

DELETE FROM endpoint_type_image_dict WHERE protocol = 'Matter' AND endpoint_type_id = 44;

INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value, subject)
VALUES ('Matter', 44, 1, 'extremelypoor', NULL, NULL, 'gte', '5', NULL, 'level'),
       ('Matter', 44, 2, 'verypoor',      NULL, NULL, 'gte', '4', NULL, 'level'),
       ('Matter', 44, 3, 'poor',          NULL, NULL, 'gte', '3', NULL, 'level'),
       ('Matter', 44, 4, 'moderate',      NULL, NULL, 'gte', '2', NULL, 'level'),
       ('Matter', 44, 5, 'fair',          NULL, NULL, 'gte', '1', NULL, 'level'),
       ('Matter', 44, 6, 'good',          NULL, NULL, 'eq',  NULL, NULL, 'attribute');

UPDATE endpoint_type_dict SET headline_caption = 'never'
 WHERE protocol = 'Matter' AND endpoint_type_id = 44;
