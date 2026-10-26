-- ============================================================================
-- 3082 — the in-app notes agent is gone: chat, flags, reply  (schema v3.82)
--
-- The Notes page used to hand work to a headless coding agent: a flag on a
-- card or to-do item marked it as work, and a post in the Notes chat woke
-- scripts/notes-agent.sh to read the flags and answer in the chat. The agent
-- is retired, and everything that existed only to feed it goes with it:
--
--   note_message           the chat thread (chat.get / chat.post)
--   note.flagged,
--   note_item.flagged      the flags (note.getFlagged), and the rule that
--                          locked a flagged card's text to dev.tools holders
--   note.reply, status,
--   status_at              the per-card exchange the chat replaced in 3.x and
--                          never dropped
--
-- The AI interface that OPERATES the app (mcp-bridge, the `ai` role,
-- mcp.getTools) is untouched — it never depended on any of this.
--
-- The authz rows go too, or Commands.auditPolicy() reports stale policy for
-- three commands that no longer have handlers on every boot.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

DROP TABLE IF EXISTS note_message;

-- SQLite refuses to drop an indexed column.
DROP INDEX IF EXISTS idx_note_flagged;

ALTER TABLE note      DROP COLUMN flagged;
ALTER TABLE note      DROP COLUMN reply;
ALTER TABLE note      DROP COLUMN status;
ALTER TABLE note      DROP COLUMN status_at;
ALTER TABLE note_item DROP COLUMN flagged;

DELETE FROM authz_command WHERE command IN ('chat.get', 'chat.post', 'note.getFlagged');
