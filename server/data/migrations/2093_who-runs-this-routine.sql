-- ============================================================================
-- 2093 — who runs this routine                            (schema v2.93)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- `routine.getWatches` is now `routine.getInvokers`, because watches were never
-- the whole answer to the question it was asked.
--
-- Three kinds of thing run a routine: a watch fires it, a MODE runs it on
-- select or deselect, and another ROUTINE calls it as a step. The command
-- answered with the first kind only, so the editor's "Run by" list told a
-- routine that a mode ran every night, and one that another routine called
-- every time the front door opened, that nothing ran it at all.
--
-- ★★ THE NAME WAS THE BUG'S HOME. `getWatches` cannot return a mode without
-- lying about what it is, so the missing two kinds had nowhere to go and each
-- caller that needed them grew its own query instead — which is exactly what
-- the delete-impact probe had done, open-coding caller routines and still never
-- asking about modes. One question deserves one command whose name is the
-- question.
--
-- Capability is unchanged: it reads the same wiring the routine author edits.
--
-- Renaming the command without moving this row would leave Commands
-- .auditPolicy() reporting stale policy at every boot and the new name
-- unauthorized for everyone, which is exactly the drift that audit exists to
-- catch (see 2089).
INSERT OR IGNORE INTO "authz_command" ("command", "capability")
VALUES ('routine.getInvokers', 'routine.author');

DELETE FROM "authz_command" WHERE "command" = 'routine.getWatches';
