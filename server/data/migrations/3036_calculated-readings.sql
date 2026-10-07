-- ============================================================================
-- 3036 — calculated readings   (schema v3.36)
-- A value no device sends, computed from readings devices do send: dew point
-- and dew-point gap from a temperature and a humidity
-- (design/Ranges_Design.md §5, phase 1).
--
-- `host_cid` is the device whose page lists the reading. Inputs may come from
-- any device in the house — the crawl-space sensor reports temperature and
-- humidity on two separate services. Telemetry and rollups take the calc_cid
-- as their target_cid, as they already take a node's `.mesh_signal` key.
--
-- Humidity gains a semantic type. It was `int16u`, which says how it travels
-- and nothing about what it measures; `type` is the column temperature,
-- level and color_temp already use to say the latter, and the calculated
-- reading sheet finds its humidity inputs by it.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE calc_reading (
    calc_cid         text NOT NULL,
    name             text NOT NULL,
    kind             text NOT NULL,
    host_cid         text NOT NULL,
    -- Swing only (phase 5); NULL for every other kind.
    window_seconds   integer,
    created_at       text NOT NULL,
    CONSTRAINT calc_reading_pkey PRIMARY KEY (calc_cid)
);

CREATE TABLE calc_input (
    calc_cid         text NOT NULL,
    role             text NOT NULL,
    -- An attribute cid: cluster_cid.attribute_id.
    source_cid       text NOT NULL,
    CONSTRAINT calc_input_pkey PRIMARY KEY (calc_cid, role)
);

CREATE INDEX calc_input_source_idx ON calc_input (source_cid);

UPDATE attribute_dict SET type = 'humidity'
 WHERE cluster_id = 1029 AND attribute_id = 0;

INSERT INTO authz_command (command, capability)
SELECT 'calc.create', 'device.manage'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'calc.create');
INSERT INTO authz_command (command, capability)
SELECT 'calc.update', 'device.manage'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'calc.update');
INSERT INTO authz_command (command, capability)
SELECT 'calc.delete', 'device.manage'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'calc.delete');
