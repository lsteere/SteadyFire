-- ============================================================================
-- 3070 — what uses a mode                                   (schema v3.70)
-- The mode editor lists everything that uses the mode: the watches and Do
-- schedules that fire only in it, and the routines that switch to it or test
-- it. mode.getUsedBy is filed under routine.author, with the editor's other
-- read (mode.getActions) and the delete it shares a reader with.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO authz_command (command, capability)
SELECT 'mode.getUsedBy', 'routine.author'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'mode.getUsedBy');
