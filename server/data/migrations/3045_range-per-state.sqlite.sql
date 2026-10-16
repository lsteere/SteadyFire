-- ============================================================================
-- 3045 — a state reading wears one time Range PER STATE   (schema v3.45)
-- design/Ranges_Design.md §6.3
--
-- A door can be timed while it is Open AND while it is Closed — "left open"
-- and "not opened in a week" are two Ranges on one reading. range_attach was
-- keyed by the reading alone, which allowed one Range per reading; it is keyed
-- by (reading, Range) now. The rule — one READING Range per reading, one TIME
-- Range per reading per timed state — is App.Range's, checked on every attach,
-- since what a Range times lives on range_, not here.
--
-- A door is in one state at a time, so at most one of its time Ranges is
-- counting at any moment: the reading still has ONE band.
--
-- SQLite cannot alter a primary key, so the table is rebuilt.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE range_attach_new (
    -- An attribute cid (cluster_cid.attribute_id) or a calculated reading's cid.
    value_cid        text NOT NULL,
    range_cid        text NOT NULL,
    created_at       text NOT NULL,
    CONSTRAINT range_attach_pkey PRIMARY KEY (value_cid, range_cid)
);

INSERT INTO range_attach_new (value_cid, range_cid, created_at)
SELECT value_cid, range_cid, created_at FROM range_attach;

DROP TABLE range_attach;
ALTER TABLE range_attach_new RENAME TO range_attach;
