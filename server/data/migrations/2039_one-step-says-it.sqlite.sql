-- ============================================================================
-- 2039 — one step says it                                 (schema v2.39)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Tell Someone absorbs the Play that always followed it.
--
-- ★★ THE PAIR WAS ALREADY THERE, IN THE DATA. Every Play on this database sat
-- immediately after a notify in the same routine — nine of ten as steps #1 and
-- #2 — and the two rows disagreed about is_parallel in EVERY instance (notify 1,
-- Play 0), because those were the two defaults and nobody chose them. That is
-- what an accidental split looks like. Announcing one thing is one step.
--
-- ⚠ `Play` IS NOT RETIRED AND NOT REWRITTEN. It stays a device command on an
-- annunciator, reachable from the card and from a Control step. This migration
-- moves the ones that were acting as a notify's second half; the ones that were
-- doing their own job are deliberately left alone (see step 3).
--
-- ⚠ THE SENTENCE MOVES ONTO THE ACTION. It lived on the routine, which is why a
-- step that spoke could not show what it said, and why `{message}` meant two
-- different things depending on which box it was typed in: the routine's own
-- sentence inside a Play argument, an INCOMING context value inside the
-- routine's message field (System Fault reads a fault string that way). The
-- second meaning goes with the move.
--
-- ⚠ routine.message_template IS BLANKED, NOT DROPPED. Same split 2036/2037 used:
-- data first, teardown as its own reviewable migration. Blanked rather than left
-- populated so there is one source of truth from the moment this lands —
-- Routine.executeRoutine falls back to the routine NAME, which is the documented
-- behaviour for a routine with no template and is only reachable now by a row
-- written by a stale client.

-- ── 1. The sentence becomes the announcement's own ──────────────────────────
-- Verified against the live database before writing: every notify action's
-- routine has a message, and no message contains a double quote or a backslash.
UPDATE routine_action
SET params = json_insert(
        CASE WHEN params IS NULL OR trim(params) = '' THEN '{}' ELSE params END,
        '$.message',
        COALESCE((SELECT r.message_template FROM routine r
                   WHERE r.routine_cid = routine_action.routine_cid), ''))
WHERE action_type = 'notify';

-- ── 2. The audience becomes one list ────────────────────────────────────────
-- Everyone / roles / people in a single multi-select, stored as prefixed tokens
-- so the list a user picked round-trips as the list they picked. The legacy
-- target_users/target_role keys are LEFT IN PLACE: _sendEmail still reads them
-- when no `audience` is present, so a half-deployed server keeps working.
UPDATE routine_action
SET params = json_set(params, '$.audience',
        json_array(
            CASE json_extract(params, '$.target_users')
                WHEN 'role'     THEN 'role:' || COALESCE(json_extract(params, '$.target_role'), '')
                WHEN 'specific' THEN 'user:' || COALESCE(json_extract(params, '$.user_id'), '')
                ELSE 'all'
            END))
WHERE action_type = 'notify'
  AND json_extract(params, '$.channels') LIKE '%email%';

-- ── 3. The adjacent Play folds in ───────────────────────────────────────────
-- ⚠ ADJACENCY IS THE TEST, AND IT IS WHAT KEEPS ORDER HONEST. A Play folds only
-- when it is the very next step after its notify. The intruder routine has
-- notify #1, a delay #2 and its Plays at #3/#4 — folding those would hoist a
-- siren in front of the delay that was put there to let people leave.
--
-- ⚠ ONLY A PLAY THAT SPEAKS THE ROUTINE'S OWN SENTENCE. A Play whose Message is
-- a literal ("Intruder! Leave immediately!") or a parameter mark ("?") is saying
-- something the routine does not, so folding it would silently replace its words
-- with the routine's. Those keep their own step and their own voice.
--
-- The Play's arguments are carried WHOLE into `play` rather than picked apart:
-- Sound / Volume / Repeat / Duration keep their spellings, and the executor
-- decides Message from the channels (see Routine._announceOnSpeaker).
UPDATE routine_action
SET params = json_set(
        json_set(params, '$.annunciator_cid',
            (SELECT p.target_cid FROM routine_action p
              WHERE p.routine_cid = routine_action.routine_cid
                AND p.execution_order = routine_action.execution_order + 1)),
        '$.play',
        json(COALESCE((SELECT p.params FROM routine_action p
                        WHERE p.routine_cid = routine_action.routine_cid
                          AND p.execution_order = routine_action.execution_order + 1), '{}'))),
    -- A step that makes a noise can never run beside the next line — one output
    -- has one queue — so the flag the split left at 1 is cleared here rather
    -- than left for the editor to refuse later.
    is_parallel = 0
WHERE action_type = 'notify'
  AND EXISTS (SELECT 1 FROM routine_action p
               WHERE p.routine_cid = routine_action.routine_cid
                 AND p.execution_order = routine_action.execution_order + 1
                 AND p.action_type = 'command' AND p.command = 'Play'
                 AND (json_extract(p.params, '$.Message') IS NULL
                   OR json_extract(p.params, '$.Message') = '{message}'));

-- The channels the folded Play was performing: a Sound to make, words to say,
-- or both. `"Sound":""` is the empty answer (Local.SOUND_NONE) and is NOT a
-- sound — a Play carrying it was only ever speaking.
UPDATE routine_action
SET params = json_insert(params, '$.channels[#]', 'sound')
WHERE action_type = 'notify'
  AND json_extract(params, '$.play.Sound') IS NOT NULL
  AND json_extract(params, '$.play.Sound') <> '';

UPDATE routine_action
SET params = json_insert(params, '$.channels[#]', 'tts')
WHERE action_type = 'notify'
  AND json_extract(params, '$.play.Message') IS NOT NULL;

-- ── 4. The folded rows go ───────────────────────────────────────────────────
DELETE FROM routine_action
WHERE action_type = 'command' AND command = 'Play'
  AND EXISTS (SELECT 1 FROM routine_action n
               WHERE n.routine_cid = routine_action.routine_cid
                 AND n.action_type = 'notify'
                 AND n.execution_order = routine_action.execution_order - 1
                 AND json_extract(n.params, '$.annunciator_cid') IS NOT NULL);

-- ── 5. Close the gaps the deletions left ────────────────────────────────────
-- execution_order is a rank, not an id: counting the rows at or before each one
-- renumbers 1,2,4 back to 1,2,3 without naming a single routine.
UPDATE routine_action
SET execution_order = (SELECT count(*) FROM routine_action b
                        WHERE b.routine_cid = routine_action.routine_cid
                          AND b.execution_order <= routine_action.execution_order);

-- ── 6. The routine stops holding a sentence ─────────────────────────────────
UPDATE routine SET message_template = '' WHERE message_template IS NOT NULL;
