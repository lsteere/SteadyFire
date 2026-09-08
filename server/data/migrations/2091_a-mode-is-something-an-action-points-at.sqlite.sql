-- ============================================================================
-- 2091 — a mode is something an action points at          (schema v2.91)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- A Change Mode step kept the mode it switches to in `params` as
-- {"mode_cid":"Mode.…"} while `target_cid` — the column that means "the thing
-- this action acts on" — sat NULL. It moves to target_cid, which is where every
-- other action already names its subject.
--
-- ★★ THIS IS NOT TIDYING, IT IS THE CID REGISTRY'S ONE REQUIREMENT. The registry
-- polices dangling references by walking declared COLUMNS, and auditCidCoverage
-- finds them by NAME (`cid` or `*_cid`, see listCidColumns) — so a cid buried in
-- a JSON blob is invisible to the boot audit built to notice exactly this, and
-- invisible to the sweep that repairs it. Delete a mode and every routine that
-- switched into it kept a pointer to a record that no longer existed: no flag,
-- no warning, no entry in the Broken inventory. The step simply threw at the
-- moment it next ran, inside whatever the routine was halfway through.
--
-- ★★ THE REGISTRY ALREADY DECLARED THIS AND HAD FOR ITS WHOLE LIFE.
-- routine_action.target_cid reads `accepts: ['endpoint', 'group', 'mode']` — the
-- design always said a mode is a legitimate target — and nothing had ever
-- written one there, so the 'mode' arm was dead the day it was typed. The
-- entry's policy is `flag`: the action is marked dangling, the engine skips it
-- (Routine.executeRoutine reads is_dangling before dispatching), and the user
-- re-points it. That behaviour needs no new code, only the cid in the column the
-- registry can see.
--
-- ★ THE ALTERNATIVE — teaching the sweep to reach into JSON — is refused by
-- precedent in this same registry. watch_mod's cid was once a JSON array in a
-- column called `value`, invisible for exactly this reason, and migration 0024
-- moved it to a real `ref_cid` column with the ruling recorded beside it: "Keep
-- it a cid. A modifier needing more than a cid to say what it means needs its
-- own storage, not a second shape in here." Same leak, same fix.
--
-- clear_mode is untouched: it names no mode, so it has nothing to dangle.
--
-- params is emptied rather than left beside the new column. Two copies of one
-- fact is how the reader that was never updated goes on answering with the stale
-- one — and here the stale one is the copy the registry cannot police.
UPDATE routine_action
   SET target_cid = json_extract(params, '$.mode_cid'),
       params     = NULL
 WHERE action_type = 'set_mode'
   AND json_extract(params, '$.mode_cid') IS NOT NULL;

-- A mode that was ALREADY deleted before this ran leaves the moved cid pointing
-- at nothing, which is the very state this exists to make visible. Flag it here
-- rather than waiting for the next sweep: the sweep runs on deletion, and the
-- deletion that orphaned these rows has already happened.
UPDATE routine_action
   SET is_dangling  = 1,
       dangling_cid = target_cid
 WHERE action_type = 'set_mode'
   AND target_cid IS NOT NULL
   AND is_dangling = 0
   AND target_cid NOT IN (SELECT mode_cid FROM mode);
