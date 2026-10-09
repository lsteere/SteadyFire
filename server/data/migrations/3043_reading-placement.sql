-- ============================================================================
-- 3043 — where a reading shows   (schema v3.43)
-- design/Ranges_Design.md §5.6
--
-- ONE system for where a service's readings appear (decided 2026-10-08). Every
-- reading a service or kit shows — and the "worst level" across its Ranges —
-- has a PLACEMENT: under the picture, as a chip, or hidden. The catalog
-- supplies the defaults (endpoint_type_dict.headline_caption,
-- attribute_dict.display_in_ui); this table holds only what a person changed,
-- so a catalog default still reaches every service nobody has touched.
--
--   host_cid   the service (endpoint cid) or kit it shows on
--   item_key   a reading's cid — an attribute cid (cluster_cid.attribute_id)
--              or a calculated reading's — or 'level' for the worst level
--   placement  'picture' | 'chip' | 'hidden'
--
-- At most one 'picture' per host: the server sends the last one back to its
-- default when another is put there.
--
-- kit.headline_cid was this choice for kits alone ("the reading the card shows
-- first"), so it moves here as a 'picture' row and the column goes. A kit's
-- headline — the reading it is ABOUT — now comes from the member whose type it
-- looks like.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE reading_placement (
    host_cid         text NOT NULL,
    item_key         text NOT NULL,
    placement        text NOT NULL,
    CONSTRAINT reading_placement_pkey PRIMARY KEY (host_cid, item_key),
    CONSTRAINT reading_placement_check CHECK (placement IN ('picture', 'chip', 'hidden'))
);

INSERT INTO reading_placement (host_cid, item_key, placement)
SELECT kit_cid, headline_cid, 'picture' FROM kit WHERE headline_cid IS NOT NULL;

ALTER TABLE kit DROP COLUMN headline_cid;

INSERT INTO authz_command (command, capability)
SELECT 'reading.setPlacement', 'device.manage'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'reading.setPlacement');
