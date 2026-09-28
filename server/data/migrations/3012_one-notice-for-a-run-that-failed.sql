-- ============================================================================
-- 3012 — one notice for a run that failed   (schema v3.12)
-- A run that did not do everything it was asked, with nobody watching, now
-- says so in ONE notice: `run.failed`, or `run.failed.critical` when a device
-- involved is set to Wake me (Notification.closeRunReport). Before this, a
-- failed step in a watch-, schedule-, fob- or timer-started run told nobody —
-- found when a deliberately jammed lock reported nothing.
--
-- It absorbs two outcomes that had notices of their own, which are retired:
--   interlock.blocked                 a safety interlock refused a command
--   condition.unknown(.critical)      an If step could not check
-- One run is one piece of news: a refusal and a jam in the same "lock all" were
-- two notices in two formats. Their system routines are removed, not carried
-- over (user decision, 2026-09-28).
--
-- Retiring is done the way routine.delete does it, plus the two references the
-- cid registry holds for a routine: a favourite goes, and a Run Routine step
-- pointing at one is FLAGGED broken (policy 'flag'), never silently emptied.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.21cfcdac-9c53-40a8-8ca0-f519276edfe0', 'Routine Failed',
       'Fires when a routine, schedule or timer that nobody started from the app did not do everything it was asked — a step failed or could not be confirmed, a safety interlock refused, a device it needed was offline or deleted, an If step could not check, or it stopped with an error. It is as loud as the loudest device involved, and a safety interlock refusal is never quieter than this. Someone who started the run from the app is told on the spot instead.',
       1, '2026-09-28T00:00:00.000Z', 'run.failed', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'run.failed');

INSERT INTO routine (routine_cid, name, description, enabled, created_at, system_key, icon)
SELECT 'Rout.ad00a360-e5cb-46b9-ad6c-20ec38fa248c', 'Critical Routine Failed',
       'Fires when a routine, schedule or timer that nobody started from the app did not do everything it was asked, and a device involved is set to Wake me.',
       1, '2026-09-28T00:00:00.000Z', 'run.failed.critical', NULL
 WHERE NOT EXISTS (SELECT 1 FROM routine WHERE system_key = 'run.failed.critical');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel, created_at)
SELECT 'Rout.21cfcdac-9c53-40a8-8ca0-f519276edfe0', 1, 'notify',
       '{"channels":["app_notification","email"],"message":"{message}","audience":["all"]}',
       0, 'continue', 1, 0, '2026-09-28T00:00:00.000Z'
 WHERE EXISTS (SELECT 1 FROM routine WHERE routine_cid = 'Rout.21cfcdac-9c53-40a8-8ca0-f519276edfe0')
   AND NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.21cfcdac-9c53-40a8-8ca0-f519276edfe0');

INSERT INTO routine_action (routine_cid, execution_order, action_type, params,
                            is_dangling, on_error, enabled, is_parallel, created_at)
SELECT 'Rout.ad00a360-e5cb-46b9-ad6c-20ec38fa248c', 1, 'notify',
       '{"channels":["app_notification","email","tts"],"message":"CRITICAL - {message}","audience":["all"],"annunciator_cid":"@speaker","Volume":80}',
       0, 'continue', 1, 0, '2026-09-28T00:00:00.000Z'
 WHERE EXISTS (SELECT 1 FROM routine WHERE routine_cid = 'Rout.ad00a360-e5cb-46b9-ad6c-20ec38fa248c')
   AND NOT EXISTS (SELECT 1 FROM routine_action
                    WHERE routine_cid = 'Rout.ad00a360-e5cb-46b9-ad6c-20ec38fa248c');

-- ── Retire the three notices run.failed absorbed ────────────────────────────

DELETE FROM user_favorites
 WHERE cid IN (SELECT routine_cid FROM routine
                WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical'));

UPDATE routine_action
   SET is_dangling = 1, dangling_cid = target_routine_cid
 WHERE is_dangling = 0
   AND target_routine_cid IN (SELECT routine_cid FROM routine
                               WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical'));

DELETE FROM action
 WHERE action_cid IN (SELECT routine_cid FROM routine
                       WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical'));

DELETE FROM routine_condition
 WHERE routine_cid IN (SELECT routine_cid FROM routine
                        WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical'));

DELETE FROM routine_mod
 WHERE routine_cid IN (SELECT routine_cid FROM routine
                        WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical'));

DELETE FROM routine_action
 WHERE routine_cid IN (SELECT routine_cid FROM routine
                        WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical'));

DELETE FROM routine
 WHERE system_key IN ('interlock.blocked', 'condition.unknown', 'condition.unknown.critical');
