-- ============================================================================
-- 3047 — which states a time Range may time   (schema v3.47)
-- design/Ranges_Design.md §6.3
--
-- attribute_dict gains is_timeable: this is a SITUATION that lasts — a door
-- left open, a light left on, a lock left unlocked, a room occupied — so "how
-- long has it been this way" is worth a time Range.
--
-- Until now it was inferred from two flags that answer other questions: a
-- mapped value (how it resolves) whose changes are logged (whether history is
-- kept). That let in an air-quality sensor's own rating (Good … Extremely
-- Poor), where the device has already graded the air into levels — and a
-- Range grading how long the device has been grading is not a question anyone
-- asks; "bad air for too long" is a Range of ours on the measured value. It
-- also let in WindowCovering Type and a YoLink switch's BatReplacementNeeded.
--
-- Opt-in, so a new catalog row is not timeable by accident. mapped and
-- log_changes are still required (shared/Ranges.js isTimeable): one supplies
-- the states, the other recovers when a state began after a restart.
--
-- Measured: no time Range is attached to any reading this drops.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE attribute_dict ADD COLUMN is_timeable integer NOT NULL DEFAULT 0;

UPDATE attribute_dict SET is_timeable = 1
WHERE (cluster_id = 6    AND attribute_id = 0)   -- OnOff
   OR (cluster_id = 69   AND attribute_id = 0)   -- BooleanState StateValue (contact, leak)
   OR (cluster_id = 257  AND attribute_id = 0)   -- DoorLock LockState
   OR (cluster_id = 1030 AND attribute_id = 0);  -- OccupancySensing Occupancy
