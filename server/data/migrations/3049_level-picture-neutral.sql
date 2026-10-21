-- ============================================================================
-- 3049 — a level picture says "Good" only when a Range says so   (schema v3.49)
-- design/Roadmap.md step 2
--
-- The Air Quality Sensor's pictures follow the worst Range level (3038). Its
-- last rule was a plain default — 'good' — so a sensor with no Range attached,
-- or none in force, wore the Good picture: a verdict nothing had made.
--
-- Level 0 is now a rule of its own (the worst level in force is 0 or more —
-- false while no band is in force), and the default is the plain artwork.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

UPDATE endpoint_type_image_dict
   SET subject = 'level', comparison_operator = 'gte', internal_value = '0'
 WHERE protocol = 'Matter' AND endpoint_type_id = 44
   AND image_state = 'good' AND attribute_id IS NULL;

INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value, subject)
SELECT 'Matter', 44, MAX(sort) + 1, 'hot', NULL, NULL, 'eq', NULL, NULL, 'attribute'
  FROM endpoint_type_image_dict
 WHERE protocol = 'Matter' AND endpoint_type_id = 44;
