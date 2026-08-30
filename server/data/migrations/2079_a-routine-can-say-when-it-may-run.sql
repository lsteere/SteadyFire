-- ============================================================================
-- 2079 — a routine can say when it may run                 (schema v2.79)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- An Allow schedule could only ever be attached to a WATCH, and that gates one
-- WAY OF ASKING rather than the thing being done. A routine is reachable from
-- six places — a watch, a mode select/deselect, a Home tile, another routine's
-- Run Routine step, a system notice, the AI tools — and five of them had no
-- Allow available. Worse, the one that did put the constraint in the wrong
-- record: "never run the sprinklers after dark" is a fact about the sprinklers
-- routine, not about each of the four things that might ask for it, and spelling
-- it on every watch is N copies that drift apart.
--
-- ★ THE TABLE IS A SIBLING OF watch_mod, NOT A GENERALISATION OF IT. Widening
-- watch_mod to an owner_cid was the first thing tried and the registries refuse
-- it: CidReferences carries ONE flag_table per entry and Disableable ONE
-- label_join, both keyed on "this table has one kind of owner" — and the routine
-- side deliberately takes a DIFFERENT dangling policy from the watch side (see
-- below), which a single column cannot express. Same shape, same primary key,
-- so the two read as siblings.
--
-- ★ THE `modifier` COLUMN IS CARRIED EVEN THOUGH ONLY ONE VALUE IS ACCEPTED.
-- It costs a column, keeps the row shape identical to watch_mod's, and makes a
-- future mode-gate on a routine a data change rather than a schema change.
-- Today the only accepted value is 'schedule_allow'.
--
-- ★★ THERE IS NO `enabled` COLUMN, AND ITS ABSENCE IS THE DECISION. watch_mod
-- carries one so a modifier can be PARKED — the constraint kept on the record
-- but suspended. A routine already has that, and it is a better version of it: a
-- hand-run ignores the Allow outright, so "let the sprinklers run tonight" is
-- pressing Run rather than editing a rule and remembering to put it back. A park
-- switch here would be a second way to say the one thing, and the second way is
-- always the one that gets left switched off for a month. Its cost is not
-- hypothetical either: wholesale replacement on save resurrects any flag the
-- client does not send back, which is a live trap documented on watch_mod's own
-- write path, and the boot disable-coverage audit would demand a registry entry
-- for a switch nothing can ever throw.

-- ★ A DELETED ALLOW FAILS CLOSED WITH NO FLAG COLUMN. `routine` has no
-- is_dangling, and it does not need one: ScheduleAllow.isActive() loads the
-- schedule's segments and answers false when there are none, so a routine whose
-- Allow was deleted simply stops running on its own until someone re-points it.
-- That is the same argument already on record for service_interlock.target_cid —
-- the reference registry entry is `keep`, and the runtime is what refuses.
-- Contrast watch_mod, whose `or_member` policy flags the watch, because there an
-- empty modifier set reads as "no constraint" and would WIDEN the record.

CREATE TABLE routine_mod (
    routine_cid text NOT NULL,
    modifier    text NOT NULL,
    ref_cid     text NOT NULL,
    created_at  text,
    CONSTRAINT routine_mod_pkey PRIMARY KEY (routine_cid, modifier, ref_cid)
);
