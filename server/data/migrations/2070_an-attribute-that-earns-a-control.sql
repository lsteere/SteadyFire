-- ============================================================================
-- 2070 — an attribute that earns a control                 (schema v2.70)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- "Does this attribute deserve a control on the service page" gets its own
-- column. Until now it was DERIVED from `user_interactive`, which answers a
-- completely different question: "a report of this attribute that nothing else
-- explains means A PERSON PHYSICALLY OPERATED THE DEVICE."
--
-- The two agreed on every row that existed, which is exactly why they were
-- conflated. `user_interactive` is set on six rows — Local/Matter/YoLink OnOff,
-- Matter/YoLink CurrentLevel, Matter LockState — every one of them attribute 0,
-- every one is_writable=0. Those are the things a hand flips, turns and throws
-- AT the device, and they are also the things that obviously deserve a control.
--
-- ★ THE ROW WHERE THEY DIVERGE IS THE FIRST ONE THIS PROJECT NEEDS.
-- Thermostat SystemMode (513.28) earns a control — it is the only way to turn
-- the thermostat off or switch heat to cool — and NOBODY EVER PHYSICALLY
-- OPERATES IT in the sense the other flag means. Seeding user_interactive to
-- render it would have started declaring routine-driven and device-autonomous
-- mode changes as physical human touches, feeding false origins to the override
-- machinery and the event history.
--
-- So: derive nothing, overload nothing, ask the new question in a new column.
-- See _ATTR_FLAG_MEANING in command/Catalog.js for both meanings side by side,
-- and dictFlags.test.js, which now requires this column to declare one.

ALTER TABLE attribute_dict ADD COLUMN earns_control integer NOT NULL DEFAULT 0;

-- The six that earn a control today, named explicitly rather than copied from
-- user_interactive. A SET-clause copy would have made the new column a mirror
-- of the old one — same rows, same drift, and no record of which answer was
-- being given.
UPDATE attribute_dict SET earns_control = 1
 WHERE (protocol = 'Local'  AND cluster_id = 6   AND attribute_id = 0)   -- OnOff
    OR (protocol = 'Matter' AND cluster_id = 6   AND attribute_id = 0)   -- OnOff
    OR (protocol = 'Matter' AND cluster_id = 8   AND attribute_id = 0)   -- CurrentLevel
    OR (protocol = 'Matter' AND cluster_id = 257 AND attribute_id = 0)   -- LockState
    OR (protocol = 'YoLink' AND cluster_id = 6   AND attribute_id = 0)   -- OnOff
    OR (protocol = 'YoLink' AND cluster_id = 8   AND attribute_id = 0);  -- CurrentLevel

-- And the one this column was added for.
UPDATE attribute_dict SET earns_control = 1
 WHERE protocol = 'Matter' AND cluster_id = 513 AND attribute_id = 28;   -- SystemMode
