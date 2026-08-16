-- ============================================================================
-- 2041 — the routine stops holding a sentence             (schema v2.41)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The teardown half of 2039, and the expiry of two deploy-window fallbacks.
--
-- ⚠ A BLANKED COLUMN WITH AN OPEN WRITE PATH IS A TRAP, NOT A LEFTOVER, which is
-- why this is not merely tidying. 2039 emptied routine.message_template and left
-- it in place so the data move could be reviewed against rows that still
-- existed. But ROUTINE_CREATE/ROUTINE_UPDATE still accepted the field, and
-- executeRoutine still read it — so anything that wrote one would have
-- resurrected the old behaviour wholesale, including the bug 2039's companion
-- commit fixed: a routine template overwriting context.message, which is how
-- System Fault came to report its own NAME instead of the fault text Server.js
-- passes it. Dropping the column is what makes that unwritable rather than
-- merely unwritten.

-- ── 1. The column goes ──────────────────────────────────────────────────────
ALTER TABLE routine DROP COLUMN message_template;

-- ── 2. The pre-audience addressing keys go ──────────────────────────────────
-- 2039 wrote `audience` and deliberately LEFT target_users/target_role/user_id
-- in place, so a server mid-deploy could still address an email from them. That
-- window has closed: every stored row carries an audience, the editor writes
-- nothing else, and _sendEmail's branches for them go in the same commit. A key
-- nothing reads is a rule that looks like it is being followed.
--
-- ⚠ json_remove, NOT string surgery. Removing `"target_role":"admin",` by
-- replace() would depend on the role a routine happens to name today and on the
-- key's position in the object — two things no caller ever promised.
UPDATE routine_action
   SET params = json_remove(params, '$.target_users', '$.target_role', '$.user_id')
 WHERE action_type = 'notify';
