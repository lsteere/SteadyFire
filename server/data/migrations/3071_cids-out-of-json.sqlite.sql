-- ============================================================================
-- 3071 — a Tell Someone step's speaker is a column           (schema v3.71)
-- A Tell Someone step named its speaker or group inside its params JSON,
-- where the cid registry cannot see it: removing the siren warned about
-- nothing and flagged nothing, a re-pair left every step on the old cid, and
-- the siren's own page could not list the steps that sound it.
--
--   routine_action.annunciator_cid   out of params. NOT target_cid: an offline
--                  target skips the whole step, and an unplugged speaker must
--                  not skip the email.
--
-- The rule from here on: a cid is a column, and a params blob holds values
-- only (CidReferences.auditJsonCids checks it at boot). The one known
-- exception — a caller's answer to "which mode?" — waits for params to go.
-- Measured 2026-10-25: 12 notify steps name a speaker.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

ALTER TABLE routine_action ADD COLUMN annunciator_cid text;

-- ---- A Tell Someone step's speaker ------------------------------------------

UPDATE routine_action
   SET annunciator_cid = json_extract(params, '$.annunciator_cid'),
       params          = json_remove(params, '$.annunciator_cid')
 WHERE action_type = 'notify'
   AND (CASE WHEN json_valid(params) THEN json_type(params, '$.annunciator_cid') END) IS NOT NULL;
