-- ============================================================================
-- 4003 — reading placement order   (schema v4.3)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Attributes sheet orders a service's attributes by drag, and the headline
-- can stay under the image on the page while leaving the cards.
--
--   sort_order   — where the attribute sits among the others; NULL = after
--                  every ordered one, in the catalog's order. The headline is
--                  always first and is never given one.
--   placement    — now NULL-able: a row may carry only an order. A row with
--                  neither is deleted (managers/Placement.js), so the table
--                  still holds only what a person chose.
--   'picture_page' — the headline under the image on the page, not on cards.
--
-- A CHECK and a NOT NULL cannot be altered in SQLite: the table is rebuilt.

CREATE TABLE reading_placement_new (
    host_cid         text NOT NULL,
    item_key         text NOT NULL,
    placement        text,
    sort_order       integer,
    CONSTRAINT reading_placement_pkey PRIMARY KEY (host_cid, item_key),
    CONSTRAINT reading_placement_check CHECK (placement IN ('picture', 'picture_page', 'chip', 'hidden'))
);

INSERT INTO reading_placement_new (host_cid, item_key, placement)
    SELECT host_cid, item_key, placement FROM reading_placement;

DROP TABLE reading_placement;
ALTER TABLE reading_placement_new RENAME TO reading_placement;

INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('reading.setOrder', 'device.manage');
