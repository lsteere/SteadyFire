-- ============================================================================
-- 3044 — time ranges   (schema v3.44)
-- design/Ranges_Design.md §1.2, §6.3
--
-- A Range of the second kind: bands over HOW LONG A STATE HAS LASTED, rather
-- than over a value. "Exterior door, timing Open: under 10 min Open · 10–60 min
-- Left open · 60 min and over Left open long". When the door is not Open it is
-- in no band — a time range speaks only about the state it times.
--
--   kind         'reading' (bands by value — every Range before this one) or
--                'time' (bands by how long `timed_value` has lasted)
--   timed_value  time kind only: the internal value being timed ('Open')
--
-- A time Range's bands reuse range_band.lower_bound as SECONDS since the state
-- began; they carry no wait, and the Range no unit and no settle. What a Range
-- measures and the state it times are chosen once, when it is made.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE range_ ADD COLUMN kind text NOT NULL DEFAULT 'reading'
    CONSTRAINT range_kind_check CHECK (kind IN ('reading', 'time'));

ALTER TABLE range_ ADD COLUMN timed_value text;
