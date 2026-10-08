-- ============================================================================
-- 3037 — Ranges   (schema v3.37)
-- A Range is a named, reusable set of BANDS over a reading: "Crawl space dew
-- gap" — Dry / Damp / Pipes sweating / Condensing. The server decides which
-- band each reading is in, and every surface reads that one answer
-- (design/Ranges_Design.md, phase 2a: reading ranges, settle, dwell).
--
-- `measures` says what a Range is FOR, without a protocol: a cluster.attribute
-- pair ('1029.0', humidity — YoLink numbers its readings as Matter does) or a
-- calculated reading's kind ('calc.dew_gap'). A reading it does not measure
-- cannot wear it.
--
-- `unit` is the unit its bounds and settle are written in. A temperature (or a
-- temperature difference) may be °C or °F; anything else must be the reading's
-- own unit until unit conversion lands (phase 2d).
--
-- A band's upper edge is the next band's lower edge, so gaps and overlaps
-- cannot be expressed. `level` (0 Good … 5 Extremely poor) is how bad the band
-- is: it shades the tag and decides "worst". `band_id` is stable — watches
-- will point at it — while `sort` may change.
--
-- One Range per reading (range_attach.value_cid is the key).
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE range_ (
    range_cid        text NOT NULL,
    name             text NOT NULL,
    measures         text NOT NULL,
    unit             text,
    settle           real NOT NULL DEFAULT 0,
    description      text,
    created_at       text NOT NULL,
    CONSTRAINT range_pkey PRIMARY KEY (range_cid)
);

CREATE TABLE range_band (
    range_cid        text NOT NULL,
    band_id          integer NOT NULL,
    sort             integer NOT NULL,
    name             text NOT NULL,
    level            integer NOT NULL DEFAULT 0,
    -- In range_.unit. NULL on the first band, which has no lower edge.
    lower_bound      real,
    -- Must stay in the band this long before it counts. NULL = at once.
    dwell_seconds    integer,
    CONSTRAINT range_band_pkey PRIMARY KEY (range_cid, band_id),
    CONSTRAINT range_band_level_check CHECK (level BETWEEN 0 AND 5)
);

CREATE TABLE range_attach (
    -- An attribute cid (cluster_cid.attribute_id) or a calculated reading's cid.
    value_cid        text NOT NULL,
    range_cid        text NOT NULL,
    created_at       text NOT NULL,
    CONSTRAINT range_attach_pkey PRIMARY KEY (value_cid)
);

CREATE INDEX range_attach_range_idx ON range_attach (range_cid);

INSERT INTO authz_command (command, capability)
SELECT 'range.getAll', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.getAll');
INSERT INTO authz_command (command, capability)
SELECT 'range.get', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.get');
INSERT INTO authz_command (command, capability)
SELECT 'range.create', 'watch.author'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.create');
INSERT INTO authz_command (command, capability)
SELECT 'range.update', 'watch.author'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.update');
INSERT INTO authz_command (command, capability)
SELECT 'range.delete', 'watch.author'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.delete');
INSERT INTO authz_command (command, capability)
SELECT 'range.duplicate', 'watch.author'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.duplicate');
INSERT INTO authz_command (command, capability)
SELECT 'range.attach', 'device.manage'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'range.attach');
