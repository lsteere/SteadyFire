-- ============================================================================
-- 3068 — special dates are kept by System Settings' Save   (schema v3.68)
-- The Special Dates page moved onto System Settings' Scheduling card, which has
-- a header Save: nothing is kept until it is pressed. So the user's dates are
-- written as ONE list, in one transaction (calendar.setCustom), instead of a
-- write per add, edit and delete. The three per-row commands had no other
-- sender and go.
--
-- calendar.setCustom is filed under system.admin, the capability of the page
-- that sends it (the principle of 3062). calendar.getAll stays where 3062 put
-- it: the watch and Allow editors read it.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'calendar.setCustom', 'system.admin'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'calendar.setCustom');

DELETE FROM authz_command
 WHERE command IN ('calendar.addCustom', 'calendar.updateCustom', 'calendar.deleteCustom');
