-- ---------------------------------------------------------------------------
-- 0015 — is_broken -> is_dangling (watch, routine_action)
-- ---------------------------------------------------------------------------
-- One nullable column was carrying two independent facts, and they overwrote
-- each other:
--
--   • the target was DELETED   — permanent, needs a human edit  (record.dangling)
--   • the target is OFFLINE    — transient, self-heals          (target.unavailable)
--
-- Both wrote is_broken/broken_cid, and every clear matched on broken_cid alone
-- rather than on the cause. So an action flagged because its target routine was
-- deleted had broken_cid OVERWRITTEN the next time an unrelated node named in
-- its target_cid went offline; when that node came back, clearActionsBrokenByNode
-- reset the row wholesale and the deleted-routine reference was silently
-- forgotten. The action then read as healthy and would try to run a routine that
-- no longer existed. A record broken for both reasons could only ever record one.
--
-- The fix is not a second flag for the two to fight over — it is to stop storing
-- the derivable one. "Target offline" is an O(1) lookup against the in-memory
-- node index, so it is now derived fresh at read time and has no column, no
-- setter and no clearer; nothing about it can go stale. What remains stored is
-- only the fact that is expensive to derive (it needs authority-table lookups)
-- and that changes only when a record is written or a target is removed.
--
-- Renamed rather than left alone because "broken" is exactly the ambiguity that
-- caused this: it invited the offline path to reuse a column it had no business
-- writing. is_dangling can only be read one way.
--
-- No backfill. Existing 1s were set by whichever cause fired last; the write path
-- re-derives the flag from actual existence on every save (see _danglingFields)
-- and the referential sweep re-derives it for rows nobody touches, so a row
-- currently flagged for a merely-offline target self-corrects rather than needing
-- a guess here about what it originally meant.
--
-- RENAME COLUMN preserves data in place on both supported dialects (SQLite
-- 3.25+, PostgreSQL), so this is a metadata-only change.
-- ---------------------------------------------------------------------------

ALTER TABLE watch RENAME COLUMN is_broken  TO is_dangling;
ALTER TABLE watch RENAME COLUMN broken_cid TO dangling_cid;

ALTER TABLE routine_action RENAME COLUMN is_broken  TO is_dangling;
ALTER TABLE routine_action RENAME COLUMN broken_cid TO dangling_cid;
