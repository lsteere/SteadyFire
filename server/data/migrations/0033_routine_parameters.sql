-- ============================================================================
-- 0033 — a routine may ask its caller for one value
-- ============================================================================
-- A routine that sets a value used to need one routine per value: a thermostat
-- schedule with five time-frames and distinct temperatures meant five routines
-- differing only in an integer. A routine can now leave one value unfilled
-- (marked "?" inside routine_action.params) and take it from whoever runs it.
--
-- The binding belongs to the REFERENCE, not to the routine: the same routine is
-- run at 72 by one time-frame and at 73 by the next. `action` is that reference
-- — the row joining a watch, a Do-schedule source, or a mode to what it runs —
-- so the value rides there.
--
-- Routine-to-routine calls need no column: routine_action.params already
-- exists, and a nested call's own params are bound by the same pass, so a
-- parameterized routine can hand its value to another one for free.
--
-- Nullable with no default: NULL means "this reference supplies nothing", which
-- is every row that exists today and every reference to an ordinary routine.
-- ============================================================================

ALTER TABLE action ADD COLUMN params text;

-- ----------------------------------------------------------------------------
-- routine.getParam — the prompt descriptor for a routine's "?"
-- ----------------------------------------------------------------------------
-- Answers "what should the value input look like": a picklist, a text field, or
-- a number with the bounds and unit the device actually reports. The watch, Do
-- and mode editors all call it when linking a parameterized routine.
--
-- ⚠ An unregistered command FAILS CLOSED in Commands.js, so a new handler
-- without this row would be denied for everyone. Capability is 'read', matching
-- routine.get / routine.getAll: this describes a routine, it does not change
-- one, and its callers are authoring a WATCH or a MODE rather than a routine.
--
-- Guarded so the migration is safe on a database where someone got there first.
-- ----------------------------------------------------------------------------

INSERT INTO authz_command (command, capability)
SELECT 'routine.getParam', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'routine.getParam');
