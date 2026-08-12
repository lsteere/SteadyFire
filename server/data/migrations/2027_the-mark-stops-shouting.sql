-- ============================================================================
-- 2027 — the mark stops shouting                          (schema v2.27)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The auto-name marker changes from "*" to "·" (U+00B7 MIDDLE DOT).
--
-- ⚠ THIS REWRITES ROWS, NOT CALL SITES. The marker is not a display convention
-- the client paints on — it IS the flag, stored in the name itself, and the only
-- thing separating a name the server owns from one a user chose. Ship the new
-- character without this migration and every already-auto record reads as
-- hand-named: the sweep in AutoName.refreshAll stops matching them, so they
-- freeze at whatever wording they had and quietly go stale as the groups, modes
-- and routines they quote get renamed. That is the exact failure the move to
-- server-side derivation was made to end, reintroduced through the back door.
--
-- ★ WHY THE CHARACTER CHANGED. "*" was picked when the marker was TYPED — a user
-- handed a field to the generator by putting a "*" in front of it and took it
-- back by deleting it, so the character had to be on every keyboard. It is not
-- typed any more: an auto-named field now carries an Auto toggle that writes and
-- removes the marker and makes the field read-only while it is on. Once nothing
-- has to type it, the only remaining job is to be READ, and an asterisk is loud
-- for the job — it renders as a superscript star and reads as a footnote or a
-- required-field mark, neither of which is what it means.
--
-- "·" is Latin-1, so every font has it — no tofu box, and no colour-emoji
-- variant of the sort ✳ (U+2733) renders as on Android. Nothing on a keyboard
-- produces a stray middle dot, so reserving it costs a user nothing. And it is
-- not a LIKE wildcard, so the sweep still matches it literally with no ESCAPE
-- clause — a marker needing escaping would have had to be escaped identically at
-- four call sites, which is four chances to get it wrong.
--
-- Only `watch` and `routine` are touched because only they register a deriver
-- (AutoName._DERIVERS). Services are deliberately NOT auto-named — a service
-- with no name is NULL and the display layer derives its label from the endpoint
-- type — so there is nothing here to rewrite for them.

UPDATE watch
   SET name = '·' || substr(name, 2)
 WHERE name LIKE '*%';

UPDATE watch
   SET description = '·' || substr(description, 2)
 WHERE description LIKE '*%';

UPDATE routine
   SET name = '·' || substr(name, 2)
 WHERE name LIKE '*%';

UPDATE routine
   SET description = '·' || substr(description, 2)
 WHERE description LIKE '*%';

-- A row holding the bare placeholder "*" (written by AutoName.pending inside the
-- create/update transaction, before derivation runs after commit) becomes a bare
-- "·" — substr of a one-character string is the empty string. Still correctly
-- marked, so the sweep picks it up and fills in the wording, which is what that
-- placeholder is for.
