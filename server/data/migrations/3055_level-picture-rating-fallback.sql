-- ============================================================================
-- 3055 — a level picture follows the device until a Range takes over   (schema v3.55)
--
-- 1. Level rows are EQUAL to a level, and only the last is "that level or
--    worse". With "at least" every row worked only because the stricter ones
--    stood before it — and the Air Quality kit's (3053) stood in the opposite
--    order, so its first row (good: 0 or more) held for every level and the
--    kit always looked Good. Equal rows cannot be put in a wrong order.
--
-- 2. With no Range attached, the picture follows the DEVICE'S OWN RATING —
--    the attribute rows after the level rows (shared/ImageStates.js
--    pictureSubject reads one set or the other, never both). Unknown matches
--    none and shows the plain artwork. The kit reads a member's rating.
--
-- 3. An air-quality sensor fills the kit's measurement role (its headline is
--    the rating, cluster 91), so a kit can carry the rating it falls back to.
--
-- 4. The worst level is never a chip now: it sits under the picture or
--    nowhere. A stored "chip" for it is a choice the app no longer offers.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

DELETE FROM endpoint_type_image_dict
 WHERE (protocol = 'Matter' AND endpoint_type_id = 44)
    OR (protocol = 'Kit'    AND endpoint_type_id = 1);

INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value, subject)
VALUES
    ('Matter', 44,  1, 'good',          NULL, NULL, 'eq',  '0', NULL, 'level'),
    ('Matter', 44,  2, 'fair',          NULL, NULL, 'eq',  '1', NULL, 'level'),
    ('Matter', 44,  3, 'moderate',      NULL, NULL, 'eq',  '2', NULL, 'level'),
    ('Matter', 44,  4, 'poor',          NULL, NULL, 'eq',  '3', NULL, 'level'),
    ('Matter', 44,  5, 'verypoor',      NULL, NULL, 'eq',  '4', NULL, 'level'),
    ('Matter', 44,  6, 'extremelypoor', NULL, NULL, 'gte', '5', NULL, 'level'),
    ('Matter', 44,  7, 'good',          91,   0,    'eq',  'Good',          NULL, 'attribute'),
    ('Matter', 44,  8, 'fair',          91,   0,    'eq',  'Fair',          NULL, 'attribute'),
    ('Matter', 44,  9, 'moderate',      91,   0,    'eq',  'Moderate',      NULL, 'attribute'),
    ('Matter', 44, 10, 'poor',          91,   0,    'eq',  'Poor',          NULL, 'attribute'),
    ('Matter', 44, 11, 'verypoor',      91,   0,    'eq',  'VeryPoor',      NULL, 'attribute'),
    ('Matter', 44, 12, 'extremelypoor', 91,   0,    'eq',  'ExtremelyPoor', NULL, 'attribute'),
    ('Matter', 44, 13, 'hot',           NULL, NULL, 'eq',  NULL, NULL, 'attribute'),
    ('Kit',     1,  1, 'good',          NULL, NULL, 'eq',  '0', NULL, 'level'),
    ('Kit',     1,  2, 'fair',          NULL, NULL, 'eq',  '1', NULL, 'level'),
    ('Kit',     1,  3, 'moderate',      NULL, NULL, 'eq',  '2', NULL, 'level'),
    ('Kit',     1,  4, 'poor',          NULL, NULL, 'eq',  '3', NULL, 'level'),
    ('Kit',     1,  5, 'verypoor',      NULL, NULL, 'eq',  '4', NULL, 'level'),
    ('Kit',     1,  6, 'extremelypoor', NULL, NULL, 'gte', '5', NULL, 'level'),
    ('Kit',     1,  7, 'good',          91,   0,    'eq',  'Good',          NULL, 'attribute'),
    ('Kit',     1,  8, 'fair',          91,   0,    'eq',  'Fair',          NULL, 'attribute'),
    ('Kit',     1,  9, 'moderate',      91,   0,    'eq',  'Moderate',      NULL, 'attribute'),
    ('Kit',     1, 10, 'poor',          91,   0,    'eq',  'Poor',          NULL, 'attribute'),
    ('Kit',     1, 11, 'verypoor',      91,   0,    'eq',  'VeryPoor',      NULL, 'attribute'),
    ('Kit',     1, 12, 'extremelypoor', 91,   0,    'eq',  'ExtremelyPoor', NULL, 'attribute'),
    ('Kit',     1, 13, 'hot',           NULL, NULL, 'eq',  NULL, NULL, 'attribute');

INSERT INTO kit_type_role_cluster_dict (endpoint_type_id, role, cluster_id, sort)
VALUES (1, 'measurement', 91, 14);

DELETE FROM reading_placement
 WHERE item_key = 'level' AND placement = 'chip';
