-- ============================================================================
-- 3051 — every kit has a type   (schema v3.51)
-- design/Kit_Types_Design.md
--
-- A kit type is a TYPE: a row in endpoint_type_dict under the pseudo-protocol
-- 'Kit' (a kit's own cid is "Kit.<uuid>", so parseId already reads its protocol
-- as Kit). Artwork, image rules, headline, caption and rank are the ordinary
-- columns, set in the Device Catalog — none are seeded: the user configures
-- every kit type's pictures. What a type adds is its ROLES (which services
-- fill it) and the calculated attributes it makes.
--
--   kit_type_role_dict          a slot: how many services fill it
--   kit_type_role_cluster_dict  which services: by their HEADLINE cluster,
--                               in priority order (the headline falls back
--                               along it — Kit_Types_Design §3.3)
--   kit_type_calc_dict          the calculated attributes the type makes
--                               while their inputs are present
--
-- One rule for every kit (§3.2): no two members share a headline cluster, so
-- a member's role is derived, never stored.
--
-- kit.endpoint_type_id is NULL here on purpose: the kit manager assigns it at
-- boot through shared/KitTypes.js, the same rule the editor uses, rather than
-- a second copy of that rule in SQL. A kit that fits no type is deleted there
-- through the normal path (its references swept) and logged by name.
-- Measured 2026-10-20: dev — Air Quality → 1, Garage Door → 2; remote Pi —
-- Garage Door → 2, Crawl Space → 1, Living Room (plug + light + thermostat)
-- fits none.
--
-- "Looks like" retires: the type decides the picture, rules and headline.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO endpoint_type_dict
    (protocol, endpoint_type_id, name, class, scope, superset, primary_cluster_id, service_image,
     primary_attribute_id, is_annunciator, is_overridable, headline_caption, service_rank)
VALUES
    ('Kit', 1, 'AirQualitySensor', 'Simple', 'Endpoint', NULL, NULL, NULL, 0, 0, 0, 'auto', 60),
    ('Kit', 2, 'GarageDoor',       'Simple', 'Endpoint', NULL, 69,   NULL, 0, 0, 0, 'auto', 50),
    ('Kit', 3, 'DoorAndLock',      'Simple', 'Endpoint', NULL, 257,  NULL, 0, 0, 0, 'auto', 50);

CREATE TABLE kit_type_role_dict (
    endpoint_type_id integer NOT NULL,
    role             text    NOT NULL,
    sort             integer NOT NULL,
    min_count        integer NOT NULL DEFAULT 1,
    -- NULL: no upper limit.
    max_count        integer,
    CONSTRAINT kit_type_role_dict_pkey PRIMARY KEY (endpoint_type_id, role)
);

CREATE TABLE kit_type_role_cluster_dict (
    endpoint_type_id integer NOT NULL,
    role             text    NOT NULL,
    cluster_id       integer NOT NULL,
    sort             integer NOT NULL,
    CONSTRAINT kit_type_role_cluster_dict_pkey PRIMARY KEY (endpoint_type_id, role, cluster_id)
);

CREATE TABLE kit_type_calc_dict (
    endpoint_type_id integer NOT NULL,
    kind             text    NOT NULL,
    CONSTRAINT kit_type_calc_dict_pkey PRIMARY KEY (endpoint_type_id, kind)
);

INSERT INTO kit_type_role_dict (endpoint_type_id, role, sort, min_count, max_count) VALUES
    (1, 'measurement', 1, 2, NULL),
    (2, 'door',        1, 1, 1),
    (2, 'opener',      2, 1, 1),
    (3, 'door',        1, 1, 1),
    (3, 'lock',        2, 1, 1);

INSERT INTO kit_type_role_cluster_dict (endpoint_type_id, role, cluster_id, sort) VALUES
    (1, 'measurement', 1026,  1),   -- temperature
    (1, 'measurement', 1029,  2),   -- humidity
    (1, 'measurement', 1027,  3),   -- pressure
    (1, 'measurement', 1037,  4),   -- CO₂
    (1, 'measurement', 1066,  5),   -- PM2.5
    (1, 'measurement', 1068,  6),   -- PM1
    (1, 'measurement', 1069,  7),   -- PM10
    (1, 'measurement', 1070,  8),   -- TVOC
    (1, 'measurement', 1036,  9),   -- CO
    (1, 'measurement', 1043, 10),   -- NO₂
    (1, 'measurement', 1045, 11),   -- ozone
    (1, 'measurement', 1067, 12),   -- formaldehyde
    (1, 'measurement', 1071, 13),   -- radon
    (2, 'door',          69,  1),   -- contact
    (2, 'opener',         6,  1),   -- On/Off: the YoLink opener, a relay, a plug
    (3, 'door',          69,  1),   -- contact
    (3, 'lock',         257,  1);   -- DoorLock

INSERT INTO kit_type_calc_dict (endpoint_type_id, kind) VALUES
    (1, 'dew_point'),
    (1, 'dew_gap');

ALTER TABLE kit ADD COLUMN endpoint_type_id integer;
ALTER TABLE kit DROP COLUMN look_like_protocol;
ALTER TABLE kit DROP COLUMN look_like_type_id;

INSERT INTO authz_command (command, capability)
SELECT 'kit.getTypes', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'kit.getTypes');
