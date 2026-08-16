-- ============================================================================
-- 2040 — an argument is a leaf                            (schema v2.40)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Lift a Tell Someone step's Play arguments out of the `play` object 2039 put
-- them in, onto the top level beside its own fields.
--
-- ★★ THIS IS NOT TIDYING. Nesting them silently cost the step something a Play
-- row always had: RoutineParam._marksIn is DELIBERATELY shallow — "every
-- argument the editors can write is a leaf of this object", so that a nested
-- structure (a curve's rows) can never be mistaken for a "?" — which meant a
-- mark written inside `play` was invisible to markedKeys and bindParams. A step
-- could not ask its caller for the volume, the sound, the repeat count or the
-- duration. 2039 carried the old params across whole because that made the fold
-- trivially faithful; this is the other half of the move.
--
-- ⚠ THE FIX IS THE SHAPE, NOT THE SCANNER. Teaching _marksIn to descend would
-- buy this one action's parameterization at the price of the guarantee every
-- other action type relies on. Flattening restores the invariant instead.
--
-- ★ THE TWO KINDS OF KEY ARE TOLD APART BY CASE, and that is the project's own
-- naming law rather than a rule invented for this: data elements are snake_case
-- (channels, message, audience, annunciator_cid), protocol arguments arrive from
-- the command dictionary PascalCase (Sound, Volume, Repeat, Duration). Nothing
-- has to keep a list in step with the dictionary, and no action field here may
-- ever be PascalCase — one would be sent to a speaker as an argument.
--
-- Verified against the live database before writing: every `play` object holds
-- only Sound / Message / Volume / Repeat / Duration, and no Tell Someone step
-- carries a top-level key that collides with one of them.

-- json_patch merges the nested object into the parent, then the now-duplicated
-- `play` key is removed. Message is dropped with it: the executor fills that
-- argument from the step's own sentence, so a stored copy is a second answer
-- that can only ever disagree (see Notify.playArgApplies).
UPDATE routine_action
SET params = json_remove(
        json_patch(params, json_extract(params, '$.play')),
        '$.play', '$.Message')
WHERE action_type = 'notify'
  AND json_extract(params, '$.play') IS NOT NULL;
