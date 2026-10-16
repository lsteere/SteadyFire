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
-- The PostgreSQL variant swaps the key in place.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE range_attach DROP CONSTRAINT range_attach_pkey;
ALTER TABLE range_attach ADD CONSTRAINT range_attach_pkey PRIMARY KEY (value_cid, range_cid);
